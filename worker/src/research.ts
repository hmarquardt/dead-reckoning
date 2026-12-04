/**
 * Autonomous licensed research (Phase 4.1).
 *
 * Why this exists: the licensed research pipeline must not depend on the MacBook.
 * Rather than porting the Python fitted-model stack, this module computes the
 * *descriptive* research the assignment prioritises -- population ecology, cohort
 * composition, lifecycle distribution, turnover, DEX concentration and data quality
 * -- directly from the licensed D1 store inside the ingestion Worker cron.
 *
 * Boundaries enforced here:
 *   - Licensed research gate (`DR_LICENSED_RESEARCH_ENABLED`) AND a live entitlement.
 *   - Aggregates only: every value below is a count, rate, ratio or bounded summary.
 *     No pool address, mint address, raw row or provider payload can be emitted.
 *   - Output is written to the PRIVATE archive bucket under `preview/research/**`.
 *     It never touches `publication/**`, so the independent publication writer and
 *     this licensed writer cannot overwrite each other's authorized results.
 *   - Horizons stay `insufficient_evidence` until the *archived* span and sample size
 *     actually support them; nothing is extrapolated.
 */

import { bytesToHex, sha256Bytes, utcIso } from "./core.ts";
import { type ArchiveBucket, type ArchiveEnv, DEFAULT_ARCHIVE_PREFIX } from "./archive.ts";
import {
  OWNER_INTERPRETATION_REFERENCE,
  PRESERVED_RESTRICTIONS,
  authorizedRetentionHours,
  isEntitlementActive,
  publicationEnabled,
  researchEnabled,
} from "./licensing.ts";

export const RESEARCH_SCHEMA_VERSION = "licensed-research/v1.0";
export const RESEARCH_PREFIX = "preview/research";
export const RESEARCH_ARTIFACT_CLASS = "restricted_derivatives";
/**
 * Correction record attached to every published edition. It is also consumed by the
 * historical recovery path, so the wording lives in exactly one place.
 */
export const EDITION_CORRECTIONS: readonly { at_utc: string; scope: string; detail: string }[] = [
  {
    at_utc: "2026-12-03T00:00:00Z",
    scope: "lifecycle_denominator",
    detail:
      "Editions published before this date classified 138 rows for 69 monitored pools: the per-pool first/last-row selection was not unique when a pool had both a discovery and a snapshot row at the same slot, so every pool was counted twice. The aggregation now selects exactly one row per pool and both denominators are published. Earlier artifacts are preserved unchanged.",
  },
];

export const ATTRIBUTION =
  "Data by Coingecko API - On-chain data provided by GeckoTerminal";

/** Horizons in hours. A horizon is only supported when retention, archived span and
 *  sample size all cover it: horizon + 1h lookback + 1h settlement margin. */
export const RESEARCH_HORIZONS: readonly number[] = [1, 6, 24, 72];
export const MIN_HORIZON_POOLS = 20;
export const MIN_HORIZON_MINTS = 5;

export interface ResearchEnv extends ArchiveEnv {
  DR_RESEARCH_MIN_WINDOWS?: string;
}

export interface LifecycleClass {
  state: string;
  pools: number;
  share: number;
}

export interface CohortRow {
  discovery_day_utc: string;
  pools: number;
  share: number;
  observed_pools: number;
  mean_latest_liquidity: number | null;
}

export interface HorizonReadiness {
  horizon: string;
  status: "insufficient_evidence" | "evidence_available";
  required_hours: number;
  authorized_retention_hours: number;
  archived_span_hours: number;
  pools: number;
  distinct_mints: number;
  reason: string | null;
}

export interface LicensedResearch {
  schema_version: string;
  artifact_id: string;
  generated_at_utc: string;
  access_scope: "private_preview";
  public_boundary: "blocked";
  provenance_tier: string;
  evidence_classification: string;
  methodology_version: string;
  licensing: Record<string, unknown>;
  attribution: string;
  observation_period: { start_utc: string | null; end_utc: string | null };
  population: Record<string, unknown>;
  cohorts: CohortRow[];
  lifecycle: {
    states: LifecycleClass[];
    definition: string;
    dominance_share: number;
  };
  turnover: Record<string, unknown>[];
  dex_concentration: Record<string, unknown>[];
  data_quality: Record<string, unknown>;
  horizon_readiness: HorizonReadiness[];
  limitations: string[];
  reproducibility: { query_version: string; aggregates_digest: string };
}

function num(row: Record<string, unknown> | null, key: string): number {
  return Number(row?.[key] ?? 0);
}

function round(value: number, digits = 4): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** Lifecycle classification, expressed once so the SQL stays auditable. */
const LIFECYCLE_CASE = `
  CASE
    WHEN latest_slot IS NULL THEN 'unobserved'
    WHEN latest_slot < ?2 THEN 'stale'
    WHEN first_liquidity IS NULL OR first_liquidity <= 0 THEN 'unclassified'
    WHEN trades_6h = 0 AND latest_liquidity <= first_liquidity * 0.5 THEN 'dormant'
    WHEN latest_liquidity <= first_liquidity * 0.25 THEN 'distressed'
    WHEN latest_liquidity <= first_liquidity * 0.75 THEN 'contracting'
    WHEN latest_liquidity >= first_liquidity * 1.25 THEN 'expanding'
    ELSE 'stable'
  END`;

interface PopulationRow {
  total_pools: number | null;
  selected_pools: number | null;
  distinct_base_mints: number | null;
  observations: number | null;
  observations_6h: number | null;
  windows_observed: number | null;
  first_slot: number | null;
  last_slot: number | null;
  recorded_gaps: number | null;
}

export interface ResearchSnapshot {
  population: PopulationRow;
  states: Map<string, number>;
  poolCount: number;
  dominance: number;
  cohorts: { day: string; pools: number; observed_pools: number }[];
  dex: { dex: string; pools: number; selected_pools: number }[];
  archived: { chunks: number; rows: number; first_slot: number; last_slot: number };
  archivedSpanHours: number;
}

/** Every aggregate in one place: no entity identifier is ever selected. */
export async function collectResearchSnapshot(
  db: D1Database,
  now: number,
): Promise<ResearchSnapshot> {
  const since6h = Math.trunc(now) - 6 * 3600;
  const staleBefore = Math.trunc(now) - 2 * 3600;

  const population = await db
    .prepare(
      `SELECT
         (SELECT count(*) FROM pools) AS total_pools,
         (SELECT count(*) FROM pools WHERE selected = 1) AS selected_pools,
         (SELECT count(DISTINCT base) FROM pools WHERE selected = 1) AS distinct_base_mints,
         (SELECT count(*) FROM observations) AS observations,
         (SELECT count(*) FROM observations WHERE received > ?1) AS observations_6h,
         (SELECT count(DISTINCT slot) FROM observations) AS windows_observed,
         (SELECT min(slot) FROM observations) AS first_slot,
         (SELECT max(slot) FROM observations) AS last_slot,
         (SELECT count(*) FROM gaps) AS recorded_gaps`,
    )
    .bind(since6h)
    .first<PopulationRow>();

  const perPool = await db
    .prepare(
      `WITH ranked AS (
         -- One row per (pool, slot, source) exists in observations, so a pool that
         -- was discovered and snapshotted in the same tick has two rows at its first
         -- slot. Selecting by slot alone therefore duplicated such a pool and doubled
         -- the lifecycle denominator (Phase 5 defect: 69 monitored pools reported as
         -- 138 classifications). ROW_NUMBER makes both endpoints exactly one row per
         -- pool, preferring the snapshot source over discovery at equal slots.
         SELECT o.pool, o.slot, o.liquidity, o.source,
                row_number() OVER (
                  PARTITION BY o.pool
                  ORDER BY o.slot ASC, (o.source = 'snapshot') DESC, o.source ASC
                ) AS rn_first,
                row_number() OVER (
                  PARTITION BY o.pool
                  ORDER BY o.slot DESC, (o.source = 'snapshot') DESC, o.source ASC
                ) AS rn_latest
         FROM observations o
       ),
       firsts AS (
         SELECT pool, slot AS first_slot, liquidity AS first_liquidity
         FROM ranked WHERE rn_first = 1
       ),
       latest AS (
         SELECT pool, slot AS latest_slot, liquidity AS latest_liquidity
         FROM ranked WHERE rn_latest = 1
       ),
       activity AS (
         SELECT pool,
                coalesce(sum(coalesce(buys_h1, 0) + coalesce(sells_h1, 0)), 0) AS trades_6h
         FROM observations WHERE received > ?1 GROUP BY pool
       )
       SELECT l.pool AS pool, l.latest_slot AS latest_slot,
              l.latest_liquidity AS latest_liquidity,
              f.first_liquidity AS first_liquidity,
              coalesce(a.trades_6h, 0) AS trades_6h,
              ${LIFECYCLE_CASE} AS state
       FROM latest l
       LEFT JOIN firsts f ON f.pool = l.pool
       LEFT JOIN activity a ON a.pool = l.pool
       JOIN pools p ON p.pool = l.pool
       -- Lifecycle describes the monitored panel, not the discovery frame: pools that
       -- were enrolled but never selected for sampling have no lifecycle evidence.
       WHERE coalesce(p.selected, 0) = 1`,
    )
    .bind(since6h, staleBefore)
    .all<Record<string, unknown>>();

  const states = new Map<string, number>();
  let dominance = 0;
  const poolRows = perPool.results ?? [];
  for (const row of poolRows) {
    const state = String(row.state ?? "unclassified");
    states.set(state, (states.get(state) ?? 0) + 1);
    if (state === "stable") dominance += 1;
  }

  const cohortRows = await db
    .prepare(
      `SELECT substr(datetime(first_seen, 'unixepoch'), 1, 10) AS day,
              count(*) AS pools,
              sum(CASE WHEN selected = 1 THEN 1 ELSE 0 END) AS observed_pools
       FROM pools GROUP BY day ORDER BY day`,
    )
    .all<{ day: string; pools: number; observed_pools: number }>();

  const dexRows = await db
    .prepare(
      `SELECT coalesce(dex, 'unknown') AS dex, count(*) AS pools,
              sum(CASE WHEN selected = 1 THEN 1 ELSE 0 END) AS selected_pools
       FROM pools GROUP BY dex ORDER BY pools DESC LIMIT 12`,
    )
    .all<{ dex: string; pools: number; selected_pools: number }>();

  const archived = await db
    .prepare(
      `SELECT count(*) AS chunks, coalesce(sum(row_count), 0) AS rows,
              coalesce(min(first_slot), 0) AS first_slot,
              coalesce(max(last_slot), 0) AS last_slot
       FROM archive_manifest`,
    )
    .first<{ chunks: number; rows: number; first_slot: number; last_slot: number }>();

  const archivedSpanHours = round(
    Math.max(0, Number(archived?.last_slot ?? 0) - Number(archived?.first_slot ?? 0)) /
      3600,
    2,
  );

  return {
    population: population ?? {
      total_pools: 0,
      selected_pools: 0,
      distinct_base_mints: 0,
      observations: 0,
      observations_6h: 0,
      windows_observed: 0,
      first_slot: 0,
      last_slot: 0,
      recorded_gaps: 0,
    },
    states,
    poolCount: poolRows.length,
    dominance,
    cohorts: cohortRows.results ?? [],
    dex: dexRows.results ?? [],
    archived: {
      chunks: Number(archived?.chunks ?? 0),
      rows: Number(archived?.rows ?? 0),
      first_slot: Number(archived?.first_slot ?? 0),
      last_slot: Number(archived?.last_slot ?? 0),
    },
    archivedSpanHours,
  };
}

export function buildResearchArtifact(
  snapshot: ResearchSnapshot,
  env: ResearchEnv,
  now: number,
  digest: string,
): LicensedResearch {
  const p = snapshot.population;
  const retention = authorizedRetentionHours(env, now);
  const distinctMints = Number(p.distinct_base_mints ?? 0);
  const poolCount = snapshot.poolCount;

  const horizonReadiness: HorizonReadiness[] = RESEARCH_HORIZONS.map((horizon) => {
    const required = horizon + 2;
    let reason: string | null = null;
    if (retention < required) reason = "retention_window_too_short";
    else if (snapshot.archivedSpanHours < required) reason = "archived_span_too_short";
    else if (poolCount < MIN_HORIZON_POOLS) reason = "insufficient_pools";
    else if (distinctMints < MIN_HORIZON_MINTS) reason = "insufficient_distinct_mints";
    return {
      horizon: `${horizon}h`,
      status: reason === null ? "evidence_available" : "insufficient_evidence",
      required_hours: required,
      authorized_retention_hours: retention,
      archived_span_hours: snapshot.archivedSpanHours,
      pools: poolCount,
      distinct_mints: distinctMints,
      reason,
    };
  });

  const states = [...snapshot.states.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([state, pools]) => ({
      state,
      pools,
      share: poolCount === 0 ? 0 : round(pools / poolCount),
    }));

  const totalPools = Number(p.total_pools ?? 0);
  const firstSlot = Number(p.first_slot ?? 0);
  const lastSlot = Number(p.last_slot ?? 0);

  return {
    schema_version: RESEARCH_SCHEMA_VERSION,
    artifact_id: `licensed-research-${utcIso(now).slice(0, 13).replace(":", "")}`,
    generated_at_utc: utcIso(now),
    access_scope: "private_preview",
    public_boundary: "blocked",
    provenance_tier: "coingecko_licensed_aggregates",
    evidence_classification: RESEARCH_ARTIFACT_CLASS,
    methodology_version: "observatory/phase4.1-worker-aggregates",
    licensing: {
      determination_ticket: "26850",
      grant_reference: OWNER_INTERPRETATION_REFERENCE,
      owner_interpretation: true,
      explicit_written_approval_claimed: false,
      raw_data_included: false,
      publication_scope: "private_preview_only",
      preserved_restrictions: Object.keys(PRESERVED_RESTRICTIONS).sort(),
    },
    attribution: ATTRIBUTION,
    observation_period: {
      start_utc: firstSlot > 0 ? utcIso(firstSlot) : null,
      end_utc: lastSlot > 0 ? utcIso(lastSlot) : null,
    },
    population: {
      total_pools: totalPools,
      selected_pools: Number(p.selected_pools ?? 0),
      distinct_base_mints: distinctMints,
      observations: Number(p.observations ?? 0),
      observations_6h: Number(p.observations_6h ?? 0),
      windows_observed: Number(p.windows_observed ?? 0),
      recorded_gaps: Number(p.recorded_gaps ?? 0),
      monitored_pools_with_observations: poolCount,
      denominators: {
        current_monitored_pools: Number(p.selected_pools ?? 0),
        pools_in_lifecycle_window: poolCount,
        discovery_frame_pools: totalPools,
        distinct_base_mints: distinctMints,
        lifecycle_definition:
          "One classification per pool: the latest sampled row in the working window, against that pool's first sampled row.",
      },
    },
    cohorts: snapshot.cohorts.map((row) => ({
      discovery_day_utc: row.day,
      pools: Number(row.pools),
      share: totalPools === 0 ? 0 : round(Number(row.pools) / totalPools),
      observed_pools: Number(row.observed_pools),
      mean_latest_liquidity: null,
    })),
    lifecycle: {
      states,
      definition:
        "Per pool: latest sampled liquidity against the first sampled liquidity, plus 6h trade inactivity. stale > 2h; dormant = no trades and <= 50% of first; distressed <= 25%; contracting <= 75%; expanding >= 125%; else stable.",
      dominance_share: poolCount === 0 ? 0 : round(snapshot.dominance / poolCount),
    },
    turnover: snapshot.cohorts.map((row) => ({
      day_utc: row.day,
      discovered_pools: Number(row.pools),
    })),
    dex_concentration: snapshot.dex.map((row) => ({
      dex: row.dex,
      pools: Number(row.pools),
      selected_pools: Number(row.selected_pools),
      share: totalPools === 0 ? 0 : round(Number(row.pools) / totalPools),
    })),
    data_quality: {
      windows_expected_6h: 24,
      windows_observed: Number(p.windows_observed ?? 0),
      observations_6h: Number(p.observations_6h ?? 0),
      recorded_gaps: Number(p.recorded_gaps ?? 0),
      archived_chunks: snapshot.archived.chunks,
      archived_rows: snapshot.archived.rows,
      archived_span_hours: snapshot.archivedSpanHours,
    },
    horizon_readiness: horizonReadiness,
    limitations: [
      "Descriptive aggregates only: no fitted model is deployed and no predictive-skill claim is made.",
      "Sampling is a bounded quota panel, not a probability sample of all Solana pools.",
      "The operational D1 cache bounds the in-Worker window at 24h; longer spans come from the private archive.",
      "Licensed aggregates are restricted derivatives and exist only inside the private boundary.",
    ],
    reproducibility: {
      query_version: "worker-aggregates/v1",
      aggregates_digest: digest,
    },
  };
}

/** Base58-shaped token: used only to *reject* an aggregate artifact that leaks one. */
const BASE58_ENTITY_RE = /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/;

/**
 * Editorial research digests, one per dated edition.
 *
 * These are *findings*, not model output: every figure is a recorded aggregate from the
 * two evidence lanes, every claim carries its denominator, and `classification` separates
 * descriptive observation, exploratory pilot scoring and operational notes. Nothing here
 * asserts causation or predictive skill, and no licensed row, pool identifier or
 * credential is included.
 */
export interface ResearchDigest {
  edition_date_utc: string;
  as_of_utc: string;
  headline: string;
  observation_windows: Record<string, string>;
  findings: {
    id: string;
    headline: string;
    detail: string;
    denominator: string;
    classification: string;
    lane: string;
  }[];
  units_and_attribution: Record<string, string>;
  evaluation_status: Record<string, string | number | boolean>;
  cross_lane_note: string;
  limitations: string[];
}

export const RESEARCH_DIGESTS: Readonly<Record<string, ResearchDigest>> = {
  "2026-12-04": {
    edition_date_utc: "2026-12-04",
    as_of_utc: "2026-12-04T15:30:00Z",
    headline:
      "Most one-hour liquidity halvings are not withdrawals — and the ones that look like data errors are persistent collapses",
    observation_windows: {
      coinGecko_window_utc: "2026-12-03T15:15:00Z to 2026-12-04T15:15:00Z (97 slots, 96/96 windows)",
      independent_window_utc: "2026-12-02T03:15:00Z to 2026-12-04T15:15:00Z (post-unit-epoch only)",
      ai_rounds_utc:
        "2026-12-04T04:00Z, 08:00Z and 12:00Z (three natural rounds; 00:00Z pre-fix round excluded)",
      measurement_epoch_start_utc: "2026-12-02T03:15:00Z",
    },
    findings: [
      {
        id: "apparent-crashes",
        headline: "47 apparent one-hour liquidity crashes in a 24-hour window",
        detail:
          "Across 6,292 one-hour windows with a valid baseline and a non-zero prior reserve, 47 pools " +
          "lost at least half of their provider-reported USD liquidity within one hour (0.75 percent). " +
          "The 6-hour rate is 56 of 3,824 windows (1.46 percent). These are apparent reserve events, " +
          "not yet a decomposition: the next three findings separate them by mechanism.",
        denominator: "6,292 one-hour windows, 26 distinct pools, 24 hours",
        classification: "descriptive",
        lane: "coingecko",
      },
      {
        id: "token-repricing",
        headline: "14 of the 47 are token repricing, not liquidity movement",
        detail:
          "In 14 of the 47 events the pool's quoted token price also fell by at least half, so the USD " +
          "liquidity decline is largely the token's own repricing measured through a USD reserve. " +
          "Reporting these as withdrawals would attribute a price move to liquidity behaviour. This " +
          "lane carries provider-reported USD values only; no exchange rate is ingested to decompose " +
          "further.",
        denominator: "14 of 47 declines, 11 distinct pools",
        classification: "descriptive",
        lane: "coingecko",
      },
      {
        id: "collapse-not-error",
        headline:
          "32 of the 47 collapse to 1 percent or less of their prior reserve, and none of them recovers",
        detail:
          "32 events show a reserve at or below 1 percent of its one-hour-earlier value (4 of them at " +
          "exactly zero) while the token price did not halve. Each was re-checked against following " +
          "slots: none recovers within two hours, the four exact-zero runs persist for 1.75, 10.25, " +
          "13.75 and 21.75 hours, and none returns above half of its prior reserve anywhere in the " +
          "window. Persistent, unrecovered zero or near-zero reserves are the expected signature of a " +
          "dead or delisted long-tail pool. These observations are therefore recorded as suspicious " +
          "but not corroborated as erroneous: the provider field alone cannot separate 'reserve is " +
          "zero' from 'pool no longer tracked'.",
        denominator: "32 of 47 declines, 12 distinct pools, 0 recoveries within 2 hours",
        classification: "descriptive",
        lane: "coingecko",
      },
      {
        id: "plausible-withdrawal",
        headline: "Exactly one of the 47 is a moderate partial withdrawal",
        detail:
          "One event shows a reserve between 25 and 50 percent of its prior value with a flat token " +
          "price (ratio 0.237) — the only observation in the window that looks like a partial " +
          "liquidity withdrawal rather than repricing or collapse.",
        denominator: "1 of 47 declines",
        classification: "descriptive",
        lane: "coingecko",
      },
      {
        id: "dormancy",
        headline: "The monitored panel is dormant, and that decides the swap outcomes",
        detail:
          "96.83 percent of durable pool-hours recorded zero trades; all 18 durable pools were dormant " +
          "for at least six hours and none revived inside the window; the high-liquidity stratum " +
          "stayed above 80 percent zero-tx hours. On this frame 'swap activity persists' is trivially " +
          "false and 'inactivity persists' trivially true, so those outcomes describe panel " +
          "composition rather than market behaviour.",
        denominator: "1,638 durable pool-hours across 18 pools",
        classification: "descriptive",
        lane: "coingecko",
      },
      {
        id: "measurement-epochs",
        headline: "Independent-lane reserve units change at a recorded epoch, and nothing is rewritten",
        detail:
          "Every independent-pool native quote-vault series steps between 2026-12-02T00:30Z and " +
          "03:15Z (18 of 20 pools), after which each series is constant between swaps. That is a " +
          "measurement-unit change at a deployment boundary, not a market event. Nine of the eleven " +
          "positive reserve outcomes ever recorded sit on that boundary because the frozen origin " +
          "balance was denominated in the pre-epoch units; they remain in the historical record, are " +
          "already published as excluded_legacy_timing, and are not counted as prospective evidence. " +
          "No ratio in this edition spans the epoch.",
        denominator: "20 independent pools, 2 epochs, 9 boundary positives preserved",
        classification: "operational",
        lane: "independent",
      },
      {
        id: "attestation",
        headline: "Three natural AI rounds were attested first attempt and all matured",
        detail:
          "The 04:00, 08:00 and 12:00 UTC rounds committed 320 leaves each and were verified on Devnet " +
          "on the first attempt, 569, 553 and 567 seconds before their deadlines, with the conventional " +
          "lane in the same ticks also verified. All three matured to 20 resolved reserve cases each " +
          "(0 positive) and 18 censored plus 2 negative swap cases. With zero positive outcomes, no " +
          "calibration, skill or ranking statement is supportable.",
        denominator: "3 verified natural rounds, 60 resolved reserve cases, 0 positives",
        classification: "operational",
        lane: "independent",
      },
    ],
    units_and_attribution: {
      coinGecko_lane:
        "Liquidity and token prices are provider-reported USD values per pool; every ratio is against " +
        "that pool's own value one hour earlier, and every denominator counts windows with both " +
        "endpoints valid and a non-zero baseline.",
      independent_lane:
        "Reserves are on-chain quote-vault integers reported as decimals-preserving values. No USD " +
        "price is ingested in this lane, so reserves are reported as ratios only and never summed " +
        "into dollars.",
      measurement_epoch:
        "Independent native-unit series change denomination at 2026-12-02T03:15:00Z. Observations on " +
        "either side of that epoch are preserved unchanged but must never be compared, differenced or " +
        "ratioed across it.",
      zero_reserve_caveat:
        "A provider reserve of exactly zero is reported as observed. It is not labelled erroneous: " +
        "persistence across all following slots is consistent with a dead or delisted pool, and the " +
        "field alone cannot distinguish the two.",
      attribution: "Data by Coingecko API - On-chain data provided by GeckoTerminal",
    },
    evaluation_status: {
      attested_scientifically_eligible_ai_cases: 60,
      exploratory_pilot_scored_cases: 40,
      positive_outcomes_in_ai_cohort: 0,
      censored_swap_cases_in_ai_cohort: 54,
      ranking_published: false,
      note:
        "Attested AI rounds are eligible and matured, but the cohort contains no positive outcome, so " +
        "Brier and log-loss figures measure calibration on negatives only. No ranking is published.",
    },
    cross_lane_note:
      "The two lanes are measured and reported separately and never pooled: CoinGecko figures are " +
      "licensed provider aggregates, Solana figures are independently sourced chain evidence.",
    limitations: [
      "One 24-hour window for the licensed lane; the durable panel is 18 of 70 monitored pools.",
      "Per-category event counts are small (1 to 32) and the categories are rule-based, not adjudicated.",
      "Provider reserve zero and pool delisting are indistinguishable from the licensed field alone.",
      "Independent-lane native units are not comparable across the 2026-12-02T03:15Z epoch.",
      "Zero positive outcomes in the attested AI cohort: no skill, calibration or ranking claim is made.",
    ],
  },
  "2026-12-03": {
    edition_date_utc: "2026-12-03",
    as_of_utc: "2026-12-03T14:30:00Z",
    headline:
      "An apparent liquidity collapse that is mostly a changing population and a common quote-side repricing",
    observation_windows: {
      coinGecko_reference_utc: "2026-12-02T23:00:00Z",
      coinGecko_window_utc: "2026-12-02T23:00:00Z to 2026-12-03T14:15:00Z",
      independent_window_utc: "2026-12-02T23:00:00Z to 2026-12-03T14:00:00Z (hourly rounds)",
      ai_pilot_cutoffs_utc: "2026-12-02T22:52:34Z and 2026-12-02T23:01:42Z",
    },
    findings: [
      {
        id: "denominator",
        headline: "The headline dollar decline is mostly panel turnover",
        detail:
          "The published USD total fell from about 2.02M to about 1.08M across the window, but the number of observed pools also moved between 59 and 73 per slot. Restricting to pools present at both ends leaves 22 pools with a median ratio of 0.923, not 0.5. A raw total over a changing population cannot measure a market move.",
        denominator: "22 paired pools of 59-73 observed per slot",
        classification: "descriptive",
        lane: "coingecko",
      },
      {
        id: "repricing",
        headline: "Matched pools show one common move, not many withdrawals",
        detail:
          "21 of 22 paired pools sit within 0.90-0.94 of their own baseline liquidity while their quoted token prices are unchanged within one percent. A near-uniform shift at flat prices is consistent with the quote asset repricing rather than 21 independent liquidity exits. Roughly 2.4 percent of the decline is price; the remainder is this common factor plus composition.",
        denominator: "22 paired pools",
        classification: "descriptive",
        lane: "coingecko",
      },
      {
        id: "native-units",
        headline: "Independent native-unit reserves rose rather than drained",
        detail:
          "In the 20-pool independent panel the mean raw quote-unit ratio rose from 1.000 to 1.222, with three pools above +20 percent and one below -20 percent; no pool halved. Quote assets are mixed (native wrapped SOL and exotics), so this lane carries no USD series and its reserves are never summed into dollars.",
        denominator: "20 fixed pools, hourly",
        classification: "descriptive",
        lane: "independent",
      },
      {
        id: "outlier",
        headline: "One pool is genuinely distressed",
        detail:
          "A single paired pool fell to 0.4675 of its baseline liquidity with its quoted price at 0.4498 - a real, pool-specific collapse rather than the common move. It is the only pool below 80 percent of baseline in the paired set.",
        denominator: "1 of 22 paired pools (4.5 percent)",
        classification: "descriptive",
        lane: "coingecko",
      },
      {
        id: "ai-pilot",
        headline: "AI probabilities were low; the night produced no positive outcome to test them",
        detail:
          "Three of five third-party models returned probabilities in the pilot rounds (means 0.04-0.18); persistence held 0.35. All 40 scored reserve cases resolved negative and all 40 swap cases were censored, so Brier differences measure how strongly each competitor believed a drop would happen, not discrimination. Two models returned no content at all.",
        denominator: "40 scored cases, 0 positives, 2 pilot rounds",
        classification: "exploratory_pilot",
        lane: "independent",
      },
      {
        id: "schedule-gap",
        headline: "Four scheduled AI rounds produced no predictions, and we can show why",
        detail:
          "The lane's evidence cutoff was sampled at tick start, before that tick had persisted its own snapshots (cutoff 1796256048, receipts 1796256057). The 00, 04, 08 and 12 UTC rounds found no eligible evidence and returned before dispatch, charging nothing. The cutoff now reads a fresh clock after persistence. Missed rounds stay missed: nothing was reconstructed or backdated.",
        denominator: "4 scheduled rounds, 0 dispatches, 0 USD charged",
        classification: "operational",
        lane: "independent",
      },
    ],
    units_and_attribution: {
      coinGecko_lane:
        "Liquidity and token prices are provider-reported USD values per pool; every share is against that pool's own 23:00Z value.",
      independent_lane:
        "Reserves are raw quote-vault integers with decimals preserved. No USD price is ingested in this lane, so reserves are reported as ratios only.",
      quote_repricing_caveat:
        "A uniform cross-pool ratio at flat token prices is consistent with a quote-asset repricing, but no SOL/USD rate is ingested to prove it. Treat it as an inference from cross-pool uniformity, not a measured decomposition.",
      attribution: "Data by Coingecko API - On-chain data provided by GeckoTerminal",
    },
    evaluation_status: {
      attested_scientifically_eligible_ai_cases: 0,
      exploratory_pilot_scored_cases: 40,
      positive_outcomes_in_window: 0,
      censored_swap_cases: 180,
      ranking_published: false,
      note:
        "Pilot Brier scores are exploratory and are not an evaluation. No AI model has demonstrated predictive skill, and no ranking is published until matched-case minimums are met with attested commitments.",
    },
    cross_lane_note:
      "The two lanes are measured and reported separately and never pooled: CoinGecko figures are licensed provider aggregates, Solana figures are independently sourced chain evidence.",
    limitations: [
      "Panels are small and rotate: 20 independent pools and 59-73 CoinGecko pools per slot, 22 paired end-to-end.",
      "One night, one reserve target, zero positive outcomes; the swap target was censored in every case.",
      "The common repricing is inferred from cross-pool uniformity; no exchange rate is ingested for the independent lane.",
      "Two of five AI models returned no output in the pilot rounds; coverage is reported, not adjusted.",
    ],
  },
};

export const RESEARCH_WRITER = "licensed-research-writer";

/** Public edition artifact (Phase 4.2). Narrowly scoped: aggregates only. */
export const PUBLIC_EDITION_SCHEMA_VERSION = "public-edition/v1.0";
export const PUBLIC_EDITION_KEY = "publication/licensed-edition.json";

/**
 * Per-date edition documents + index. The observatory enumerates these to build its durable
 * registry, so a new edition needs no operator step and history survives the single-key
 * artifact being overwritten by the next day's run.
 */
export const PUBLIC_EDITIONS_PREFIX = "publication/editions/";
export const PUBLIC_EDITION_MANIFEST_KEY = "publication/licensed-manifest.json";

/**
 * Build the dated, attributed, aggregate-only public research edition.
 *
 * This is the only licensed-derived artifact that may ever leave the private
 * boundary. Everything in it is a count, rate, ratio or bounded summary: no pool
 * address, no mint address, no raw row, no per-entity history. The authorization
 * block records the real basis (the owner's approved interpretation of ticket
 * #26850) and states explicitly that it is not written approval of every use.
 */
export function buildPublicEdition(
  snapshot: ResearchSnapshot,
  env: ResearchEnv,
  now: number,
): Record<string, unknown> {
  const p = snapshot.population;
  const editionDate = utcIso(now).slice(0, 10);
  const totalPools = Number(p.total_pools ?? 0);
  const monitored = Number(p.selected_pools ?? 0);
  const distinctMints = Number(p.distinct_base_mints ?? 0);
  const retention = authorizedRetentionHours(env, now);

  const lifecycle: Record<string, number> = {};
  for (const [state, count] of snapshot.states) lifecycle[state] = count;

  const dex: Record<string, Record<string, number>> = {};
  for (const row of snapshot.dex) {
    dex[String(row.dex)] = {
      pools_discovered: Number(row.pools),
      selected_pools: Number(row.selected_pools),
    };
  }

  const distressStates = (lifecycle.distressed ?? 0) + (lifecycle.dormant ?? 0);
  const windowsObserved = Number(p.windows_observed ?? 0);
  const horizons = RESEARCH_HORIZONS.map((horizon) => {
    const required = horizon + 2;
    let reason: string | null = null;
    if (retention < required) reason = "retention_window_too_short";
    else if (snapshot.archivedSpanHours < required) reason = "archived_span_too_short";
    else if (snapshot.poolCount < MIN_HORIZON_POOLS) reason = "insufficient_pools";
    else if (distinctMints < MIN_HORIZON_MINTS) reason = "insufficient_distinct_mints";
    return {
      horizon: `${horizon}h`,
      status: reason === null ? "evidence_available" : "insufficient_evidence",
      required_hours: required,
      archived_span_hours: snapshot.archivedSpanHours,
      reason,
    };
  });

  const panel = {
    presentation_mode: "live_authorized",
    evidence_classification: RESEARCH_ARTIFACT_CLASS,
    aggregate_only: true,
    attribution: ATTRIBUTION,
    observation_period: {
      start_utc: Number(p.first_slot ?? 0) > 0 ? utcIso(Number(p.first_slot)) : null,
      end_utc: Number(p.last_slot ?? 0) > 0 ? utcIso(Number(p.last_slot)) : null,
    },
    population: {
      monitored_pools: monitored,
      total_pools: totalPools,
      distinct_base_mints: distinctMints,
      observations: Number(p.observations ?? 0),
      windows_observed: windowsObserved,
      recorded_gaps: Number(p.recorded_gaps ?? 0),
      // Explicit denominators: a reader must never have to infer what a share is
      // divided by. current_monitored_pools is today's panel; lifecycle and distress
      // shares use pools_in_lifecycle_window (exactly one classification per pool).
      denominators: {
        current_monitored_pools: monitored,
        pools_in_lifecycle_window: snapshot.poolCount,
        discovery_frame_pools: totalPools,
        distinct_base_mints: distinctMints,
      },
      population_scope:
        "Cross-sectional: distinct pools observed in the current working window. Rotated-out historical pools appear only in the discovery frame, never in the lifecycle shares.",
    },
    lifecycle_distribution: lifecycle,
    lifecycle_definition:
      "Latest sampled liquidity against the first sampled liquidity for each monitored pool, plus 6h trade inactivity: stale > 2h; dormant = no trades and <= 50% of first; distressed <= 25%; contracting <= 75%; expanding >= 125%; else stable.",
    distress_incidence: {
      events: distressStates,
      n_subjects: snapshot.poolCount,
      denominator: "pools_in_lifecycle_window",
      current_monitored_pools: monitored,
      definition:
        "Pools whose latest sampled state is dormant or distressed, over the distinct pools classified in this window (one classification per pool).",
    },
    cohorts: snapshot.cohorts.map((row) => ({
      discovery_day_utc: row.day,
      pools: Number(row.pools),
      share: totalPools === 0 ? 0 : round(Number(row.pools) / totalPools),
      observed_pools: Number(row.observed_pools),
    })),
    dex_concentration: dex,
    data_quality: {
      windows_observed: windowsObserved,
      observations: Number(p.observations ?? 0),
      recorded_gaps: Number(p.recorded_gaps ?? 0),
      archived_rows: snapshot.archived.rows,
      archived_span_hours: snapshot.archivedSpanHours,
      retention_hours_authorized: retention,
      collection_windows_expected_per_day: 96,
    },
    horizons,
    // Dated editorial findings, attached only when a digest exists for this edition.
    research_digest: RESEARCH_DIGESTS[editionDate] ?? null,
    edition: {
      edition_date_utc: editionDate,
      slug: editionDate,
      title: `The Daily Reckoning · ${editionDate}`,
      summary:
        "Descriptive CoinGecko-derived population ecology for a bounded panel of long-tail Solana pools: lifecycle distribution, cohort composition, DEX concentration and data quality.",
      methodology_version: "observatory/phase4.2-worker-aggregates",
    },
    limitations: [
      "Descriptive aggregates only: no fitted model is deployed and no predictive advantage has been demonstrated.",
      "The panel is a bounded quota sample, not a probability sample of all Solana pools; no population life expectancy is claimed.",
      "Horizons appear only when the archived observation span and sample size support them.",
      "Published under the recorded CoinGecko ticket #26850 owner-approved interpretation; raw observations are never published.",
    ],
  };

  return {
    schema_version: PUBLIC_EDITION_SCHEMA_VERSION,
    artifact_id: `licensed-edition-${editionDate}`,
    edition_date_utc: editionDate,
    generated_at_utc: utcIso(now),
    provenance_tier: "licensed_derived_aggregates",
    evidence_classification: RESEARCH_ARTIFACT_CLASS,
    source_tiers: [RESEARCH_ARTIFACT_CLASS],
    mixed_source_contributed: false,
    presentation_mode: "live_authorized",
    methodology_version: "observatory/phase4.2-worker-aggregates",
    publication_authorization: {
      approved: true,
      scope: "dated_attributed_aggregate_research",
      grant_reference: OWNER_INTERPRETATION_REFERENCE,
      authority_source: "owner_approved_interpretation",
      explicit_written_approval_claimed: false,
      coingecko_licensing_status: "ticket_26850_owner_interpretation",
      determination_ticket: "26850",
    },
    licensing: {
      determination_ticket: "26850",
      publication_scope: "dated_attributed_aggregate_research",
      authority_source: "owner_approved_interpretation",
      explicit_written_approval_claimed: false,
      raw_data_included: false,
      preserved_restrictions: Object.keys(PRESERVED_RESTRICTIONS).sort(),
    },
    attribution: ATTRIBUTION,
    corrections: EDITION_CORRECTIONS,
    panels: { licensed_research: panel },
  };
}


/**
 * Narrow, self-contained edition document consumed by the observatory registry.
 *
 * Only already-published fields are copied: the dated headline, aggregate findings,
 * limitations, attribution, the correction record and provenance. No panel rows, no
 * identifiers, no licensed observations -- the card and metadata are built from this alone.
 */
export function buildEditionDocument(edition: Record<string, unknown>): Record<string, unknown> {
  const panels = (edition.panels ?? {}) as Record<string, Record<string, unknown>>;
  const panel = panels.licensed_research ?? {};
  const digest = (panel.research_digest ?? null) as Record<string, unknown> | null;
  const nested = (panel.edition ?? {}) as Record<string, unknown>;
  const findings = Array.isArray(digest?.findings)
    ? (digest.findings as Record<string, unknown>[])
    : [];
  const headline = typeof digest?.headline === "string" ? digest.headline : "";
  const slug = String(edition.edition_date_utc ?? nested.slug ?? "");
  const publishedAt = String(edition.generated_at_utc ?? "");
  return {
    schema_version: PUBLIC_EDITION_SCHEMA_VERSION,
    slug,
    edition_date_utc: slug,
    title: headline || String(nested.title ?? `The Daily Reckoning - ${slug}`),
    edition_title: String(nested.title ?? `The Daily Reckoning - ${slug}`),
    summary:
      String(nested.summary ?? "") ||
      "Descriptive CoinGecko-derived population ecology for a bounded panel of long-tail Solana pools.",
    published_at_utc: publishedAt,
    revision: "v1.0",
    revisions: [
      {
        version: "v1.0",
        at_utc: publishedAt,
        note: "Licensed edition built from archived aggregates by the ingest Worker.",
      },
    ],
    findings: findings.map((f) => String(f.headline ?? "")).filter(Boolean),
    findings_detail: findings,
    observation_windows: digest?.observation_windows ?? null,
    limitations: Array.isArray(panel.limitations) ? panel.limitations : [],
    corrections: edition.corrections ?? [],
    attribution: edition.attribution ?? null,
    licensing: edition.licensing ?? edition.publication_authorization ?? null,
    provenance: {
      artifact_id: edition.artifact_id ?? null,
      builder: "worker/src/research.ts",
      source: "licensed_derived_aggregates",
      generation: "automatic",
    },
  };
}

/** Acquire the research writer lease. Distinct from `collector_lease` (single-row,
 *  owned by the collector) and from the forecast Worker's `forecast_lease`, so the
 *  licensed writer and the independent writer can never block or overwrite each other. */
export async function acquireWriterLease(
  db: D1Database,
  name: string,
  now: number,
  ttlSeconds = 300,
): Promise<boolean> {
  await db
    .prepare(
      `INSERT OR IGNORE INTO writer_lease (name, owner, expires_at, updated_at)
       VALUES (?1, '', 0, ?2)`,
    )
    .bind(name, now)
    .run();
  const res = await db
    .prepare(
      `UPDATE writer_lease SET owner = ?1, expires_at = ?2, updated_at = ?3
       WHERE name = ?4 AND expires_at <= ?3`,
    )
    .bind(name, now + ttlSeconds, now, name)
    .run();
  return res.meta?.changes === 1;
}

export async function releaseWriterLease(
  db: D1Database,
  name: string,
  now: number,
): Promise<void> {
  await db
    .prepare("UPDATE writer_lease SET expires_at = ?1, updated_at = ?1 WHERE name = ?2")
    .bind(now, name)
    .run();
}

/** Refuse to write anywhere but the private preview prefix of the archive bucket. */
export function assertPrivatePrefix(key: string): void {
  if (!key.startsWith(`${RESEARCH_PREFIX}/`)) {
    throw new Error("research_artifact_outside_private_prefix");
  }
  if (key.startsWith("publication/") || key.startsWith("archive/licensed/")) {
    throw new Error("research_artifact_would_collide_with_authorized_writer");
  }
}

export interface ResearchPublishResult {
  ran: boolean;
  artifact_id: string;
  key: string;
  sha256: string;
  bytes: number;
  horizons: Record<string, string>;
  public_edition?: { key: string; sha256: string | null } | null;
  reason?: string;
}

/**
 * Build and write the licensed private preview, on the ingestion Worker cron.
 *
 * This is the answer to "how does licensed research run without the MacBook": the
 * same Worker that already collects licensed data computes the aggregates and writes
 * them into the private bucket. It never writes `publication/**` (owned by the
 * independent forecast Worker) and never writes `archive/licensed/**` (owned by the
 * archival copy pass), so no authorized result can be clobbered.
 */
export async function publishLicensedResearch(opts: {
  db: D1Database;
  bucket: ArchiveBucket | undefined;
  /** Publication bucket for the sanitized public edition (aggregates only). */
  publicBucket?: ArchiveBucket;
  env: ResearchEnv;
  now: number;
}): Promise<ResearchPublishResult> {
  const { db, bucket, env, now } = opts;
  if (!researchEnabled(env, now) || !isEntitlementActive(env, now)) {
    return {
      ran: false,
      artifact_id: "",
      key: "",
      sha256: "",
      bytes: 0,
      horizons: {},
      reason: "research_gate_closed",
    };
  }
  if (!bucket) {
    return {
      ran: false,
      artifact_id: "",
      key: "",
      sha256: "",
      bytes: 0,
      horizons: {},
      reason: "archive_bucket_unbound",
    };
  }
  if (!(await acquireWriterLease(db, RESEARCH_WRITER, now))) {
    return {
      ran: false,
      artifact_id: "",
      key: "",
      sha256: "",
      bytes: 0,
      horizons: {},
      reason: "writer_busy",
    };
  }
  try {
    const snapshot = await collectResearchSnapshot(db, now);
    const aggregatesDigest = bytesToHex(
      await sha256Bytes(
        JSON.stringify({
          population: snapshot.population,
          states: [...snapshot.states.entries()].sort(),
          cohorts: snapshot.cohorts,
          dex: snapshot.dex,
          archived: snapshot.archived,
        }),
      ),
    );
    const artifact = buildResearchArtifact(snapshot, env, now, aggregatesDigest);
    const body = `${JSON.stringify(artifact, null, 2)}\n`;
    // Safety net: an aggregate artifact may never carry an entity identifier.
    if (BASE58_ENTITY_RE.test(body)) {
      throw new Error("research_artifact_contains_entity_identifier");
    }
    const bytes = new TextEncoder().encode(body);
    const digest = bytesToHex(await sha256Bytes(bytes));
    const day = artifact.generated_at_utc.slice(0, 10).replace(/-/g, "/");
    const key = `${RESEARCH_PREFIX}/${day}/${artifact.artifact_id}.json`;
    assertPrivatePrefix(key);
    await bucket.put(key, body, {
      httpMetadata: { contentType: "application/json; charset=utf-8" },
    });
    // A separate, small index so an operator can find the newest preview without
    // reading the whole prefix. Written only after the artifact itself lands.
    const manifestKey = `${RESEARCH_PREFIX}/manifest.json`;
    assertPrivatePrefix(manifestKey);
    await bucket.put(
      manifestKey,
      `${JSON.stringify(
        {
          schema_version: RESEARCH_SCHEMA_VERSION,
          latest_artifact_id: artifact.artifact_id,
          latest_key: key,
          generated_at_utc: artifact.generated_at_utc,
          sha256: digest,
          bytes: bytes.length,
          access_scope: "private_preview",
          public_boundary: "blocked",
          attribution: artifact.attribution,
        },
        null,
        2,
      )}\n`,
      { httpMetadata: { contentType: "application/json; charset=utf-8" } },
    );
    // Public edition: the only licensed-derived artifact that crosses the boundary,
    // and only while the narrow publication gate is open. It is written to keys the
    // independent writer never touches, so neither writer can clobber the other.
    let publicEdition: { key: string; sha256: string | null } | null = null;
    if (opts.publicBucket && publicationEnabled(env, now)) {
      const edition = buildPublicEdition(snapshot, env, now);
      const editionBody = `${JSON.stringify(edition, null, 2)}\n`;
      const editionBytes = new TextEncoder().encode(editionBody);
      const editionSha = bytesToHex(await sha256Bytes(editionBytes));
      if (BASE58_ENTITY_RE.test(editionBody)) {
        throw new Error("public_edition_contains_entity_identifier");
      }
      await opts.publicBucket.put(PUBLIC_EDITION_KEY, editionBody, {
        httpMetadata: { contentType: "application/json; charset=utf-8" },
      });
      // Durable per-date artifacts + an index, so the observatory can enumerate every
      // published edition (and recover history) instead of only the newest one. Write-once
      // per date: a re-run must not rewrite a published edition's document, because the
      // observatory pins social cards to the content it first saw.
      const editionDoc = buildEditionDocument(edition);
      const editionDocBody = `${JSON.stringify(editionDoc, null, 2)}\n`;
      const docKey = `${PUBLIC_EDITIONS_PREFIX}${edition.edition_date_utc}.json`;
      const existingDoc = await opts.publicBucket.get(docKey);
      if (!existingDoc) {
        await opts.publicBucket.put(docKey, editionDocBody, {
          httpMetadata: { contentType: "application/json; charset=utf-8" },
        });
      }
      const indexPath = `${PUBLIC_EDITIONS_PREFIX}index.json`;
      const existingIndex = await opts.publicBucket.get(indexPath);
      let indexEntries: { slug: string; generated_at_utc: string; sha256: string }[] = [];
      if (existingIndex) {
        try {
          const parsed = JSON.parse(await existingIndex.text()) as unknown;
          if (Array.isArray(parsed)) {
            indexEntries = parsed.filter(
              (e): e is { slug: string; generated_at_utc: string; sha256: string } =>
                typeof (e as Record<string, unknown>)?.slug === "string",
            );
          }
        } catch {
          indexEntries = [];
        }
      }
      indexEntries = indexEntries.filter((e) => e.slug !== String(edition.edition_date_utc));
      indexEntries.push({
        slug: String(edition.edition_date_utc),
        generated_at_utc: String(edition.generated_at_utc),
        sha256: editionSha,
      });
      indexEntries.sort((a, b) => (a.slug < b.slug ? 1 : a.slug > b.slug ? -1 : 0));
      await opts.publicBucket.put(
        indexPath,
        `${JSON.stringify({ schema_version: PUBLIC_EDITION_SCHEMA_VERSION, editions: indexEntries }, null, 2)}\n`,
        { httpMetadata: { contentType: "application/json; charset=utf-8" } },
      );
      await opts.publicBucket.put(
        PUBLIC_EDITION_MANIFEST_KEY,
        `${JSON.stringify(
          {
            schema_version: PUBLIC_EDITION_SCHEMA_VERSION,
            artifact_id: edition.artifact_id,
            edition_date_utc: edition.edition_date_utc,
            sha256: editionSha,
            bytes: editionBytes.length,
            generated_at_utc: edition.generated_at_utc,
            provenance_tier: edition.provenance_tier,
            evidence_classification: edition.evidence_classification,
            presentation_mode: edition.presentation_mode,
            publication_authorization: edition.publication_authorization,
          },
          null,
          2,
        )}\n`,
        { httpMetadata: { contentType: "application/json; charset=utf-8" } },
      );
      publicEdition = { key: PUBLIC_EDITION_KEY, sha256: editionSha };
    }
    return {
      ran: true,
      artifact_id: artifact.artifact_id,
      key,
      sha256: digest,
      bytes: bytes.length,
      horizons: Object.fromEntries(
        artifact.horizon_readiness.map((h) => [h.horizon, h.status]),
      ),
      public_edition: publicEdition,
    };
  } finally {
    await releaseWriterLease(db, RESEARCH_WRITER, now);
  }
}
