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

export interface MatchedPopulationStats {
  paired_pools: number;
  median_liquidity_ratio: number | null;
  min_liquidity_ratio: number | null;
  max_liquidity_ratio: number | null;
  drops_50pct: number;
  repricing_driven_drops: number;
  collapse_1pct_drops: number;
  persistent_drawdowns_50pct: number;
  observed_recoveries_80pct: number;
  zero_liquidity_observations: number;
  pools_with_zero_liquidity: number;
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
  matched: MatchedPopulationStats;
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

  // Deterministic matched-population & drawdown/recovery aggregates (never emit pool IDs).
  const firstWindowSlot = Number(population?.first_slot ?? 0);
  const lastWindowSlot = Number(population?.last_slot ?? 0);
  const matched: MatchedPopulationStats = {
    paired_pools: 0,
    median_liquidity_ratio: null,
    min_liquidity_ratio: null,
    max_liquidity_ratio: null,
    drops_50pct: 0,
    repricing_driven_drops: 0,
    collapse_1pct_drops: 0,
    persistent_drawdowns_50pct: 0,
    observed_recoveries_80pct: 0,
    zero_liquidity_observations: 0,
    pools_with_zero_liquidity: 0,
  };

  const zeroRow = await db
    .prepare(
      `SELECT count(*) AS n_obs, count(DISTINCT o.pool) AS n_pools
         FROM observations o JOIN pools p ON p.pool = o.pool
        WHERE coalesce(p.selected, 0) = 1 AND o.liquidity = 0`,
    )
    .first<{ n_obs: number | null; n_pools: number | null }>();
  matched.zero_liquidity_observations = Number(zeroRow?.n_obs ?? 0);
  matched.pools_with_zero_liquidity = Number(zeroRow?.n_pools ?? 0);

  if (lastWindowSlot > firstWindowSlot) {
    const pairedRes = await db
      .prepare(
        `WITH ranked AS (
           SELECT o.pool, o.slot, o.liquidity, o.price,
                  row_number() OVER (
                    PARTITION BY o.pool
                    ORDER BY o.slot ASC, (o.source = 'snapshot') DESC, o.source ASC
                  ) AS rn_first,
                  row_number() OVER (
                    PARTITION BY o.pool
                    ORDER BY o.slot DESC, (o.source = 'snapshot') DESC, o.source ASC
                  ) AS rn_latest
             FROM observations o
             JOIN pools p ON p.pool = o.pool
            WHERE coalesce(p.selected, 0) = 1
         ),
         firsts AS (
           SELECT pool, slot AS first_slot, liquidity AS first_liq, price AS first_price
             FROM ranked WHERE rn_first = 1
         ),
         latest AS (
           SELECT pool, slot AS latest_slot, liquidity AS latest_liq, price AS latest_price
             FROM ranked WHERE rn_latest = 1
         ),
         mins AS (
           SELECT o.pool, min(o.liquidity) AS min_liq
             FROM observations o
             JOIN pools p ON p.pool = o.pool
            WHERE coalesce(p.selected, 0) = 1 AND o.liquidity IS NOT NULL
            GROUP BY o.pool
         )
         SELECT f.first_slot, l.latest_slot, f.first_liq, l.latest_liq,
                f.first_price, l.latest_price, m.min_liq
           FROM firsts f
           JOIN latest l ON l.pool = f.pool
           LEFT JOIN mins m ON m.pool = f.pool
          WHERE f.first_liq IS NOT NULL AND f.first_liq > 0 AND l.latest_liq IS NOT NULL`,
      )
      .all<{
        first_slot: number;
        latest_slot: number;
        first_liq: number;
        latest_liq: number;
        first_price: number | null;
        latest_price: number | null;
        min_liq: number | null;
      }>();

    const ratios: number[] = [];
    for (const r of pairedRes.results ?? []) {
      const ratio = Number(r.latest_liq) / Number(r.first_liq);
      const dipped50 = r.min_liq !== null && Number(r.min_liq) <= Number(r.first_liq) * 0.5;
      if (dipped50) {
        if (ratio <= 0.5) matched.persistent_drawdowns_50pct += 1;
        else if (ratio >= 0.8) matched.observed_recoveries_80pct += 1;
      }
      // Matched end-to-end panel: present in both earliest 2h block and latest 2h block.
      if (
        Number(r.first_slot) <= firstWindowSlot + 7200 &&
        Number(r.latest_slot) >= lastWindowSlot - 7200
      ) {
        ratios.push(ratio);
        if (ratio <= 0.5) {
          matched.drops_50pct += 1;
          const priceHalved =
            r.first_price !== null &&
            r.first_price > 0 &&
            r.latest_price !== null &&
            Number(r.latest_price) <= Number(r.first_price) * 0.5;
          if (priceHalved) matched.repricing_driven_drops += 1;
          else if (ratio <= 0.01) matched.collapse_1pct_drops += 1;
        }
      }
    }
    if (ratios.length > 0) {
      ratios.sort((a, b) => a - b);
      const mid = Math.floor(ratios.length / 2);
      const med =
        ratios.length % 2 === 1 ? ratios[mid] : (ratios[mid - 1] + ratios[mid]) / 2;
      matched.paired_pools = ratios.length;
      matched.median_liquidity_ratio = round(med, 4);
      matched.min_liquidity_ratio = round(ratios[0], 4);
      matched.max_liquidity_ratio = round(ratios[ratios.length - 1], 4);
    }
  }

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
    matched,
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
  digest_type?: "research_findings" | "research_status_update";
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
  "2026-12-05": {
    edition_date_utc: "2026-12-05",
    as_of_utc: "2026-12-05T15:56:00Z",
    digest_type: "research_findings",
    headline:
      "Half of the independent panel is frozen, deep drawdowns do not revert at 68 hours, and proving a negative now resolves 52.2 percent of swap windows",
    observation_windows: {
      independent_ecology_window_utc: "68 hours post-unit-epoch (272 observations per pool, 0 gaps)",
      transaction_coverage_comparison_utc:
        "24 h pre-change (2026-12-03T15:55Z to 2026-12-04T15:55Z) vs 24 h post-change (2026-12-04T15:55Z to 2026-12-05T15:55Z)",
      ai_competition_window_utc:
        "2026-12-04T00:00Z to 2026-12-05T12:00Z (10 natural rounds across epochs A and B)",
      licensed_archive_span_utc: "89.75 hours archived, 96/96 windows observed in 24 h",
    },
    findings: [
      {
        id: "frozen-panel-vs-counters",
        headline: "Half of the independent panel is reserve-immobile, and cached activity counters disagree with vault state",
        detail:
          "Across 68 hours and 272 finalized observations per pool, 10 of 20 monitored PumpSwap pools showed zero change in native quote reserve (median longest unchanged run: 68 hours), while the other 10 moved between 1 and 267 times (two repriced on 263 and 267 observations). Yet the cached swap, deposit and withdrawal counters read zero for every post-epoch observation, including the most active pools. Unchanged vault reserves establish observed reserve immobility, not proof of zero trading; transaction-verified inactivity comes only from finalized txcov/v1 signature sweeps.",
        denominator: "20 independent pools, 272 observations each (5,440 post-epoch snapshots)",
        classification: "descriptive",
        lane: "independent",
      },
      {
        id: "persistent-collapse-no-recovery",
        headline: "At 68 hours, the only deep native-unit drawdown is persistent and zero pools recovered",
        detail:
          "Applying a 50 percent decline threshold against each pool's own baseline native quote reserve across 68 hours yields 1 persistent collapse (falling to 0.1 percent of baseline and ending at 0.3 percent), 0 temporary drawdowns that recovered to 80 percent or higher, 3 active movers without a 50 percent drop (+59 percent, +96 percent, and -21 to -35 percent final ratios), and 16 flat pools (final ratio 0.99 to 1.00). At 20 pools and 1 collapse event, survival models remain statistically underpowered even though the observation grid and right-censoring discipline are ready.",
        denominator: "20 independent pools, 68 hours, 1 collapse event, 0 recoveries to >=80%",
        classification: "descriptive",
        lane: "independent",
      },
      {
        id: "informative-censoring-coverage",
        headline: "Proving a negative rose from 28.2 percent to 52.2 percent, exposing informative censoring",
        detail:
          "Expanding the per-tick coverage slice raised binary swap resolution from 28.2 percent (107 of 380 challenges) to 52.2 percent (188 of 360: 184 verified negatives with txcov/v1 digests and 4 positives, with 8 swap witnesses found). The remaining 47.8 percent (172 challenges) were explicitly censored with named causes: 154 unstarted windows (42.8 percent) dropped by burst-cohort queue timing and 18 incomplete sweeps (5.0 percent) on busy pools averaging 1.89 pages and 7.83 transaction fetches versus 1.05 pages and 0.18 transactions on quiet windows. Censoring is therefore informative rather than random missingness.",
        denominator: "360 post-change swap challenges vs 380 pre-change swap challenges (24 h each)",
        classification: "descriptive",
        lane: "independent",
      },
      {
        id: "longer-horizon-activation",
        headline: "Archive depth reached 89.75 hours while prospective issuance remained locked at 1 hour",
        detail:
          "Both the independent archive and licensed archive span 89.75 hours — exceeding the 8 h, 26 h and 74 h spans required for 6 h, 24 h and 72 h studies — yet all 98 historical rounds had horizon_hours = 1 because the forecast writer hardcoded one-hour issuance. Separating archive maturity from prospective forecast maturity unlocks 6 h, 24 h and 72 h native-unit reserve forecasting (threshold crossing, terminal decline and persistent distress) while keeping longer-horizon swap targets disabled until coverage suffices.",
        denominator: "89.75 h archived span; 83 conventional + 15 AI 1 h rounds vs 0 longer-horizon rounds prior to activation",
        classification: "operational",
        lane: "independent",
      },
      {
        id: "ai-competition-reliability",
        headline: "DeepSeek recovered in epoch B and 9 of 9 recent AI rounds verified on Devnet, with zero positives to score",
        detail:
          "After pinning non-reasoning provider routing (epoch B from 2026-12-04T04:00Z), DeepSeek achieved 8 of 9 valid responses including 6 consecutive successes with zero hidden reasoning tokens and mean cost falling from 2,156 to 619 micro-USD per request. Since the attestation scheduler repair, 9 of 9 scheduled AI rounds verified on Solana Devnet alongside the conventional lane. Total inference spend is $0.2467 of $10.00 (2.5 percent). Across 322 resolved AI cases there are 0 positive events; rankings remain withheld and one-hour AI frequency stays at 6 rounds per day.",
        denominator: "10 scheduled rounds (50 requests), 322 resolved cases, 278 censored, 0 positive events",
        classification: "operational",
        lane: "independent",
      },
      {
        id: "licensed-ecology-status",
        headline: "Licensed CoinGecko panel maintains 96/96 window continuity under strict aggregate separation",
        detail:
          "The licensed CoinGecko ingestion lane observed 96 of 96 windows over 24 hours with 89.75 hours archived in the private archive. All licensed lifecycle, cohort and distress aggregates remain strictly separated from independent Solana vault metrics, with zero raw observations or entity identifiers crossing the public boundary.",
        denominator: "96/96 collection windows in 24 h, 89.75 h archived span",
        classification: "descriptive",
        lane: "coingecko",
      },
      {
        id: "measurement-integrity-limits",
        headline: "Zero-liquidity readings never occurred on-chain, and single-epoch discovery precludes age-cohort splits",
        detail:
          "Zero quote_raw observations occurred in 0 of 5,440 post-epoch independent snapshots. All 20 independent pools share a single discovery date (2026-12-02), so older-versus-newer cohort comparisons cannot be constructed in the independent lane without improperly mixing licensed cohorts.",
        denominator: "0 of 5,440 post-epoch snapshots; 20 pools in 1 discovery epoch",
        classification: "operational",
        lane: "independent",
      },
    ],
    units_and_attribution: {
      independent_lane:
        "Reserves are on-chain quote-vault u64 integers reported as decimals-preserving native-unit ratios only; no USD price is ingested and reserves are never summed into dollars. Transaction inactivity is established only by complete txcov/v1 sweeps.",
      coinGecko_lane:
        "Licensed CoinGecko aggregates report provider-reported USD liquidity and lifecycle states on distinct monitored pools with explicit denominators.",
      activity_counters:
        "Cached snapshot swap/deposit/withdraw counters were unpopulated across post-epoch observations and are treated as unavailable rather than zero.",
      attribution: "Data by Coingecko API - On-chain data provided by GeckoTerminal",
    },
    evaluation_status: {
      attested_scientifically_eligible_ai_cases: 322,
      exploratory_pilot_scored_cases: 40,
      positive_outcomes_in_window: 0,
      censored_swap_cases_in_ai_cohort: 278,
      ranking_published: false,
      note:
        "322 AI cases are resolved and 278 censored across attested rounds, with 0 positive events. Discrimination is unmeasurable without positives; no model ranking or predictive-skill claim is published.",
    },
    cross_lane_note:
      "Licensed CoinGecko aggregates and independently sourced Solana PumpSwap measurements are computed, attributed and reported separately and are never pooled.",
    limitations: [
      "68 h of independent post-epoch history across 20 pools and 1 collapse event is insufficient for survival modelling or recovery-rate estimation.",
      "All 20 independent pools share a single discovery epoch (2026-12-02), precluding old-versus-new independent cohort comparisons.",
      "Unchanged vault reserves measure reserve immobility, not proof of zero trading; legacy cached activity counters are unpopulated.",
      "Zero positive outcomes in the attested AI cohort (plus a mid-window DeepSeek routing change separating epoch A and epoch B): no ranking or skill claim is made.",
      "Published under the recorded CoinGecko ticket #26850 owner-approved interpretation; raw observations are never published.",
    ],
  },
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
 * Deterministic, bounded daily research digest generator (Priority 3).
 *
 * Zero paid LLM calls. Produces strictly separated licensed (`coingecko`) and
 * independent (`independent`) aggregate findings across seven predeclared areas:
 *   1. Matched-population liquidity changes
 *   2. Lifecycle and distress transitions
 *   3. Native-unit reserve changes
 *   4. Persistent drawdowns and observed recoveries
 *   5. Transaction coverage and censoring
 *   6. Forecast competition progress
 *   7. Measurement-integrity observations
 *
 * When no substantive finding crosses evidence thresholds, explicitly publishes
 * a `research_status_update` rather than inventing a discovery or shipping an
 * empty shell.
 */
export function buildAutomatedResearchDigest(
  snapshot: ResearchSnapshot,
  independentBundle: Record<string, unknown> | null,
  editionDate: string,
  now: number,
): ResearchDigest {
  const p = snapshot.population;
  const m = snapshot.matched;
  const findings: ResearchDigest["findings"] = [];
  let substantiveCount = 0;

  const firstSlot = Number(p.first_slot ?? 0);
  const lastSlot = Number(p.last_slot ?? 0);
  const cgWindow =
    firstSlot > 0 && lastSlot > 0
      ? `${utcIso(firstSlot)} to ${utcIso(lastSlot)} (${Number(p.windows_observed ?? 0)} windows)`
      : "no active licensed window";

  const panels = (independentBundle?.panels ?? {}) as Record<string, Record<string, unknown>>;
  const obsPanel = panels.observatory ?? {};
  const indepEco = (obsPanel.independent_ecology ?? null) as Record<string, unknown> | null;
  const aiPanel = panels.ai_competition ?? {};
  const posPanel = panels.proof_of_signal ?? {};

  const observationWindows: Record<string, string> = {
    coinGecko_window_utc: cgWindow,
    licensed_archive_span: `${snapshot.archivedSpanHours} h archived (${snapshot.archived.rows} rows)`,
  };
  if (indepEco && typeof indepEco.window_hours === "number") {
    observationWindows.independent_ecology_window_utc =
      `${indepEco.observation_start_utc ?? "n/a"} to ${indepEco.observation_end_utc ?? "n/a"} ` +
      `(${indepEco.window_hours} h, ${indepEco.post_epoch_snapshots ?? 0} post-epoch snapshots)`;
  }

  // 1. Matched-population liquidity changes (licensed lane).
  if (m.paired_pools >= 5 && m.median_liquidity_ratio !== null) {
    const pctDelta = round((m.median_liquidity_ratio - 1) * 100, 1);
    const hasNotableMove = Math.abs(pctDelta) >= 5 || m.drops_50pct >= 1;
    if (hasNotableMove) substantiveCount += 1;
    findings.push({
      id: "matched-population-liquidity",
      headline:
        m.drops_50pct > 0
          ? `Matched licensed pools show ${m.drops_50pct} liquidity halving(s) across ${m.paired_pools} paired pools (median ratio ${m.median_liquidity_ratio})`
          : `Matched licensed panel held a median liquidity ratio of ${m.median_liquidity_ratio} across ${m.paired_pools} paired pools`,
      detail:
        `Restricting to ${m.paired_pools} monitored pools observed in both the opening and closing ` +
        `2-hour blocks of the working window removes panel-turnover artefacts. The paired median ` +
        `end-to-start USD liquidity ratio is ${m.median_liquidity_ratio} (range ${m.min_liquidity_ratio} ` +
        `to ${m.max_liquidity_ratio}), with ${m.drops_50pct} pool(s) at or below 50 percent of baseline ` +
        `(${m.repricing_driven_drops} accompanied by a >=50 percent token price decline and ` +
        `${m.collapse_1pct_drops} collapsing to <=1 percent without price halving).`,
      denominator: `${m.paired_pools} end-to-end paired pools of ${snapshot.poolCount} classified monitored pools`,
      classification: "descriptive",
      lane: "coingecko",
    });
  }

  // 2. Lifecycle and distress transitions (licensed lane).
  const distressed = (snapshot.states.get("distressed") ?? 0) + (snapshot.states.get("dormant") ?? 0);
  const stable = snapshot.states.get("stable") ?? 0;
  const contracting = snapshot.states.get("contracting") ?? 0;
  const expanding = snapshot.states.get("expanding") ?? 0;
  if (snapshot.poolCount >= 10) {
    const distressShare = round((distressed / snapshot.poolCount) * 100, 1);
    if (distressed > 0 || m.persistent_drawdowns_50pct > 0 || m.observed_recoveries_80pct > 0) {
      substantiveCount += 1;
    }
    findings.push({
      id: "lifecycle-and-distress",
      headline:
        `${distressed} of ${snapshot.poolCount} monitored licensed pools (${distressShare}%) are distressed or dormant`,
      detail:
        `One classification per monitored pool in the working window yields ${stable} stable, ` +
        `${contracting} contracting, ${expanding} expanding, and ${distressed} distressed/dormant ` +
        `pools. Within the same window, ${m.persistent_drawdowns_50pct} pool(s) fell <=50 percent ` +
        `and stayed <=50 percent at latest observation, while ${m.observed_recoveries_80pct} ` +
        `pool(s) dipped <=50 percent and recovered to >=80 percent of baseline.`,
      denominator: `${snapshot.poolCount} distinct monitored pools (current selected panel: ${Number(p.selected_pools ?? 0)})`,
      classification: "descriptive",
      lane: "coingecko",
    });
  }

  // 3 & 4. Native-unit reserve changes, reserve immobility, persistent drawdowns & recoveries (independent lane).
  if (indepEco) {
    const poolsPost = Number(indepEco.pools_with_post_epoch_history ?? 0);
    const imm = (indepEco.reserve_immobility ?? {}) as Record<string, unknown>;
    const nat = (indepEco.native_reserves ?? {}) as Record<string, unknown>;
    if (poolsPost >= 5) {
      const immobile = Number(imm.immobile_pools ?? 0);
      const moving = Number(imm.moving_pools ?? 0);
      const medRatio = nat.median_end_to_start_ratio;
      const meanRatio = nat.mean_end_to_start_ratio;
      const dd50 = Number(nat.drawdowns_50pct_any ?? 0);
      const persist = Number(nat.persistent_collapses ?? 0);
      const rec80 = Number(nat.observed_recoveries_80pct ?? 0);
      if (immobile > 0 || dd50 > 0 || persist > 0 || rec80 > 0) substantiveCount += 1;

      findings.push({
        id: "independent-native-reserves",
        headline:
          `${immobile} of ${poolsPost} independent pools are reserve-immobile; median native quote ratio is ${medRatio ?? "n/a"}`,
        detail:
          `Across ${indepEco.window_hours} h of post-unit-epoch finalized Solana snapshots, ` +
          `${immobile} of ${poolsPost} pools recorded zero native quote-vault changes (median ` +
          `longest unchanged run: ${imm.median_unchanged_run_hours ?? 0} h) and ${moving} moved. ` +
          `End-to-start native quote-reserve ratios average ${meanRatio ?? "n/a"} (median ` +
          `${medRatio ?? "n/a"}); reserves are never summed into USD. Observed reserve immobility ` +
          `is reported separately from transaction-verified inactivity and does not by itself prove zero trading.`,
        denominator: `${poolsPost} independent pools, ${indepEco.post_epoch_snapshots ?? 0} post-epoch snapshots`,
        classification: "descriptive",
        lane: "independent",
      });

      findings.push({
        id: "independent-drawdowns-recoveries",
        headline:
          `Independent panel recorded ${persist} persistent >=50% collapse(s) and ${rec80} recovery/recoveries to >=80%`,
        detail:
          `Using each pool's own post-epoch baseline in raw quote units, ${dd50} of ${poolsPost} ` +
          `pool(s) crossed below 50 percent during the ${indepEco.window_hours} h window: ${persist} ` +
          `remained below 50 percent at latest observation and ${rec80} recovered to >=80 percent. ` +
          `Zero quote_raw observations occurred in ${nat.zero_quote_raw_observations ?? 0} snapshots.`,
        denominator: `${poolsPost} independent pools over ${indepEco.window_hours} h`,
        classification: "descriptive",
        lane: "independent",
      });
    }

    // 5. Transaction coverage and censoring (independent lane).
    const txcov = (indepEco.transaction_coverage_24h ?? {}) as Record<string, unknown>;
    const binRes = Number(txcov.binary_resolved ?? 0);
    const cens = Number(txcov.censored ?? 0);
    const totSwap = binRes + cens;
    if (totSwap > 0) {
      const ratePct = round((binRes / totSwap) * 100, 1);
      substantiveCount += 1;
      findings.push({
        id: "transaction-coverage-censoring",
        headline: `Transaction coverage resolved ${ratePct}% of 24h swap challenges (${binRes} of ${totSwap})`,
        detail:
          `Under txcov/v1 over the trailing 24 hours, ${txcov.resolved_negative_verified ?? 0} swap ` +
          `challenges resolved negative on complete finalized signature sweeps, ` +
          `${txcov.resolved_positive ?? 0} resolved positive on finalized swap witnesses ` +
          `(${txcov.swap_witnesses_24h ?? 0} witnesses observed), and ${cens} were explicitly ` +
          `censored rather than guessed. Active window counts: ${txcov.windows_complete ?? 0} complete, ` +
          `${txcov.windows_witnessed_positive ?? 0} short-circuited positive, ` +
          `${txcov.windows_planned ?? 0} planned, ${txcov.windows_partial ?? 0} partial, ` +
          `${txcov.windows_failed ?? 0} failed.`,
        denominator: `${totSwap} settled swap challenges in trailing 24 h`,
        classification: "descriptive",
        lane: "independent",
      });
    }

    // 6. Forecast competition progress (independent lane).
    const horizonsList = Array.isArray(indepEco.horizons)
      ? (indepEco.horizons as Record<string, unknown>[])
      : [];
    const mhCount = horizonsList
      .filter((h) => Number(h.horizon_hours ?? 0) > 1)
      .reduce((acc, h) => acc + Number(h.rounds ?? 0), 0);
    const aiEval = (aiPanel.evaluation ?? {}) as Record<string, unknown>;
    const eligibleAi = Number(aiEval.eligible_resolved ?? 0);
    const aiRounds = Number(aiPanel.rounds ?? 0);
    const aiVerified = Number(aiPanel.verified_commitments ?? 0);
    if (aiRounds > 0 || mhCount > 0 || Number(posPanel.rounds ?? 0) > 0) {
      if (mhCount > 0 || eligibleAi > 0) substantiveCount += 1;
      const horizonSummary = horizonsList
        .map((h) => `${h.horizon_hours}h (${h.feature_version}): ${h.rounds} rounds, ${h.challenges} challenges, ${h.verified_rounds} verified`)
        .join("; ");
      findings.push({
        id: "forecast-competition-progress",
        headline:
          `Proof of Signal holds ${Number(posPanel.rounds ?? 0)} total rounds (${mhCount} longer-horizon) and ${aiRounds} AI rounds (${aiVerified} Devnet-verified)`,
        detail:
          `By horizon and protocol version: ${horizonSummary || "1h cohort active"}. ` +
          `Across AI rounds, ${eligibleAi} cases have resolved and ${Number(aiEval.censored ?? 0)} ` +
          `were censored. Rankings remain withheld until matched-case and positive-event minimums ` +
          `are satisfied within each separate (feature_version, target, horizon) cohort.`,
        denominator: `${Number(posPanel.challenges ?? 0)} total challenges, ${Number(posPanel.verified_commitments ?? 0)} verified Devnet commitments`,
        classification: "operational",
        lane: "independent",
      });
    }

    // 7. Measurement-integrity observations.
    const actCounters = (indepEco.activity_counters ?? {}) as Record<string, unknown>;
    findings.push({
      id: "measurement-integrity",
      headline: `Activity counters explicitly marked unavailable (${actCounters.unavailable_marked_rows ?? 0} new rows); ${m.zero_liquidity_observations} licensed zero-liquidity observations`,
      detail:
        `Independent vault-state snapshots do not measure per-pool 15-minute transaction counts: ` +
        `${actCounters.legacy_unmeasured_zero_rows ?? 0} historical rows are preserved as ` +
        `legacy_unmeasured_zero and ${actCounters.unavailable_marked_rows ?? 0} post-fix rows ` +
        `record NULL observed counters (unavailable_not_sampled). In the licensed lane, ` +
        `${m.zero_liquidity_observations} zero-liquidity observation(s) occurred across ` +
        `${m.pools_with_zero_liquidity} pool(s) with ${Number(p.recorded_gaps ?? 0)} recorded gap(s).`,
      denominator: `${indepEco.post_epoch_snapshots ?? 0} independent snapshots; ${Number(p.observations ?? 0)} licensed observations`,
      classification: "operational",
      lane: "independent",
    });
  } else {
    findings.push({
      id: "measurement-integrity-licensed",
      headline: `Licensed collection recorded ${Number(p.windows_observed ?? 0)} windows and ${Number(p.recorded_gaps ?? 0)} gaps`,
      detail:
        `The independent public aggregate bundle was not present when this edition was built, so ` +
        `this automated digest covers licensed aggregates only. ${m.zero_liquidity_observations} ` +
        `zero-liquidity observation(s) appeared across ${m.pools_with_zero_liquidity} monitored pool(s).`,
      denominator: `${Number(p.observations ?? 0)} licensed observations, ${snapshot.poolCount} monitored pools`,
      classification: "operational",
      lane: "coingecko",
    });
  }

  // Explicit status-update fallback when no substantive finding met evidence thresholds.
  const isStatusUpdate = substantiveCount === 0 || findings.length === 0;
  if (isStatusUpdate) {
    const statusFindings =
      findings.length > 0
        ? findings
        : [
            {
              id: "daily-research-status-update",
              headline: "No new threshold finding met evidence requirements in this observation window",
              detail:
                `Collection and archival are active (${Number(p.windows_observed ?? 0)} licensed ` +
                `windows observed, ${snapshot.archivedSpanHours} h archived across ${snapshot.poolCount} ` +
                `classified pools), but no monitored signal crossed the predeclared discovery ` +
                `thresholds. Publishing an explicit status update rather than fabricating a finding.`,
              denominator: `${snapshot.poolCount} monitored licensed pools, ${Number(p.observations ?? 0)} observations`,
              classification: "operational",
              lane: "coingecko",
            },
          ];
    return {
      edition_date_utc: editionDate,
      as_of_utc: utcIso(now),
      digest_type: "research_status_update",
      headline: `Daily research status update (${editionDate}) — no new threshold finding in the observation window`,
      observation_windows: observationWindows,
      findings: statusFindings,
      units_and_attribution: {
        coinGecko_lane:
          "Provider-reported USD liquidity and lifecycle states on distinct monitored pools.",
        independent_lane:
          "On-chain native quote-vault u64 integers as ratios only; transaction inactivity verified only by txcov/v1.",
        attribution: ATTRIBUTION,
      },
      evaluation_status: {
        attested_scientifically_eligible_ai_cases: Number(
          ((aiPanel.evaluation ?? {}) as Record<string, unknown>).eligible_resolved ?? 0,
        ),
        exploratory_pilot_scored_cases: 40,
        positive_outcomes_in_window: Number(posPanel.resolved_positive ?? 0),
        ranking_published: false,
        note: "Status update only; no predictive-skill or ranking claim is made.",
      },
      cross_lane_note:
        "Licensed CoinGecko aggregates and independently sourced Solana PumpSwap measurements are computed, attributed and reported separately and are never pooled.",
      limitations: [
        "No monitored threshold finding met evidence requirements in this window; this edition is an explicit research status update.",
        "Licensed aggregates reflect a bounded quota panel, not a probability sample of all Solana pools.",
        "Published under the recorded CoinGecko ticket #26850 owner-approved interpretation; raw observations are never published.",
      ],
    };
  }

  return {
    edition_date_utc: editionDate,
    as_of_utc: utcIso(now),
    digest_type: "research_findings",
    headline: findings[0].headline,
    observation_windows: observationWindows,
    findings,
    units_and_attribution: {
      coinGecko_lane:
        "Provider-reported USD liquidity and token prices on distinct monitored pools; paired ratios require presence in both opening and closing 2-hour blocks.",
      independent_lane:
        "On-chain native quote-vault u64 integers reported as ratios only and never summed into USD; reserve immobility is reported separately from txcov/v1 transaction-verified inactivity.",
      activity_counters:
        "Cached snapshot activity counters are not sampled per pool and are represented as unavailable rather than zero.",
      attribution: ATTRIBUTION,
    },
    evaluation_status: {
      attested_scientifically_eligible_ai_cases: Number(
        ((aiPanel.evaluation ?? {}) as Record<string, unknown>).eligible_resolved ?? 0,
      ),
      exploratory_pilot_scored_cases: 40,
      positive_outcomes_in_window: Number(posPanel.resolved_positive ?? 0),
      ranking_published: false,
      note:
        "Scores and rankings remain withheld until matched-case and positive-event minimums are satisfied within each separate target, horizon, and protocol-version cohort.",
    },
    cross_lane_note:
      "Licensed CoinGecko aggregates and independently sourced Solana PumpSwap measurements are computed, attributed and reported separately and are never pooled.",
    limitations: [
      "Automated deterministic digest over bounded panels; descriptive aggregates only with no causal or predictive-skill claim.",
      "Unchanged vault reserves indicate observed reserve immobility, not proof of zero trading.",
      "Provider zero-liquidity observations cannot distinguish zero reserve from delisting using the licensed field alone.",
      "Published under the recorded CoinGecko ticket #26850 owner-approved interpretation; raw observations are never published.",
    ],
  };
}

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
  independentBundle: Record<string, unknown> | null = null,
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
    // Reviewed editorial digest when present; otherwise bounded deterministic daily digest
    // (or explicit research_status_update when no new finding crosses thresholds — never an empty shell).
    research_digest:
      RESEARCH_DIGESTS[editionDate] ??
      buildAutomatedResearchDigest(snapshot, independentBundle, editionDate, now),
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


export type EditionRevisionKind = "initial" | "intraday_refresh" | "correction";

export interface EditionRevisionEntry {
  version: string;
  at_utc: string;
  kind?: EditionRevisionKind;
  note: string;
}

/**
 * Filter explicit editorial corrections scoped specifically to `slug`.
 * Global historical errata (such as the Dec 3 lifecycle denominator fix) remain
 * recorded in `corrections`, but do not mark later unrelated editions as corrected.
 */
function editionScopedCorrections(corrections: unknown, slug: string): Record<string, unknown>[] {
  if (!Array.isArray(corrections)) return [];
  return corrections.filter((entry): entry is Record<string, unknown> => {
    if (!entry || typeof entry !== "object") return false;
    const rec = entry as Record<string, unknown>;
    return rec.edition_slug === slug || rec.slug === slug;
  });
}

/**
 * Substantive presentation signature for per-date edition documents.
 * Routine hourly updates that only tick rolling operational counters while leaving
 * the headline, summary, lead finding, and explicit edition-scoped corrections
 * unchanged do not mint redundant edition or social-card revisions.
 */
export function substantiveEditionSignature(doc: Record<string, unknown>): string {
  const findings = Array.isArray(doc.findings) ? doc.findings.map((f) => String(f ?? "")) : [];
  const scopedCorrections = Array.isArray(doc.edition_corrections) ? doc.edition_corrections : [];
  return JSON.stringify({
    title: String(doc.title ?? ""),
    summary: String(doc.summary ?? ""),
    lead_finding: findings[0] ?? "",
    edition_corrections: scopedCorrections,
  });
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
  const scopedCorrections = editionScopedCorrections(edition.corrections, slug);
  const isCorrected = scopedCorrections.length > 0;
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
    revision_kind: "initial" as EditionRevisionKind,
    is_corrected: isCorrected,
    revisions: [
      {
        version: "v1.0",
        at_utc: publishedAt,
        kind: "initial" as EditionRevisionKind,
        note: "Licensed edition built from archived aggregates by the ingest Worker.",
      },
    ],
    findings: findings.map((f) => String(f.headline ?? "")).filter(Boolean),
    findings_detail: findings,
    observation_windows: digest?.observation_windows ?? null,
    limitations: Array.isArray(panel.limitations) ? panel.limitations : [],
    corrections: edition.corrections ?? [],
    edition_corrections: scopedCorrections,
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
      // Read the already-published, sanitized independent aggregate bundle (read-only) so
      // automated daily digests can report independent-lane findings alongside (and strictly
      // separated from) licensed findings without ever touching the forecasting database.
      let independentBundle: Record<string, unknown> | null = null;
      try {
        const liveObj = await opts.publicBucket.get("publication/live-bundle.json");
        if (liveObj) {
          independentBundle = JSON.parse(await liveObj.text()) as Record<string, unknown>;
        }
      } catch {
        independentBundle = null;
      }

      const edition = buildPublicEdition(snapshot, env, now, independentBundle);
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
      // published edition (and recover history) instead of only the newest one.
      // Preserve original `published_at_utc` and prior revision/correction history.
      // Distinguish three editorial states explicitly:
      //   - `initial`: first dated publication
      //   - `intraday_refresh`: routine data update when substantive headline/lead finding changes
      //   - `correction`: explicit edition-scoped editorial correction / erratum
      // Identical or non-substantive refreshes write nothing to the per-date document.
      const editionDoc = buildEditionDocument(edition);
      const docKey = `${PUBLIC_EDITIONS_PREFIX}${edition.edition_date_utc}.json`;
      const existingDoc = await opts.publicBucket.get(docKey);
      if (!existingDoc) {
        await opts.publicBucket.put(docKey, `${JSON.stringify(editionDoc, null, 2)}\n`, {
          httpMetadata: { contentType: "application/json; charset=utf-8" },
        });
      } else {
        try {
          const prior = JSON.parse(await existingDoc.text()) as Record<string, unknown>;
          const priorEditionCorrections = Array.isArray(prior.edition_corrections)
            ? prior.edition_corrections
            : [];
          const nextEditionCorrections = Array.isArray(editionDoc.edition_corrections)
            ? editionDoc.edition_corrections
            : [];
          const hasNewExplicitCorrection =
            nextEditionCorrections.length > priorEditionCorrections.length;

          if (substantiveEditionSignature(prior) !== substantiveEditionSignature(editionDoc)) {
            const priorRevs = Array.isArray(prior.revisions)
              ? (prior.revisions as EditionRevisionEntry[])
              : [
                  {
                    version: String(prior.revision ?? "v1.0"),
                    at_utc: String(prior.published_at_utc ?? editionDoc.published_at_utc),
                    kind: "initial" as EditionRevisionKind,
                    note: "Initial edition publication.",
                  },
                ];
            const nextVer = `v1.${priorRevs.length}`;
            const revKind: EditionRevisionKind = hasNewExplicitCorrection
              ? "correction"
              : "intraday_refresh";
            const priorWasCorrected =
              prior.is_corrected === true ||
              priorRevs.some((entry) => entry.kind === "correction");
            const revised = {
              ...editionDoc,
              published_at_utc: String(prior.published_at_utc ?? editionDoc.published_at_utc),
              revision: nextVer,
              revision_kind: revKind,
              is_corrected: priorWasCorrected || hasNewExplicitCorrection,
              revisions: [
                ...priorRevs,
                {
                  version: nextVer,
                  at_utc: utcIso(now),
                  kind: revKind,
                  note: hasNewExplicitCorrection
                    ? "Explicit editorial correction recorded for this edition."
                    : RESEARCH_DIGESTS[String(edition.edition_date_utc)] !== undefined
                      ? "Revised edition with verified research findings."
                      : "Routine intraday research digest refresh.",
                },
              ],
            };
            const revisedBody = `${JSON.stringify(revised, null, 2)}\n`;
            if (BASE58_ENTITY_RE.test(revisedBody)) {
              throw new Error("public_edition_contains_entity_identifier");
            }
            await opts.publicBucket.put(docKey, revisedBody, {
              httpMetadata: { contentType: "application/json; charset=utf-8" },
            });
          }
        } catch (err) {
          if (err instanceof Error && err.message === "public_edition_contains_entity_identifier") {
            throw err;
          }
          // Preserve existing immutable document if unparseable rather than silently clobbering.
        }
      }
      const indexPath = `${PUBLIC_EDITIONS_PREFIX}index.json`;
      const existingIndex = await opts.publicBucket.get(indexPath);
      let indexEntries: { slug: string; generated_at_utc: string; sha256: string }[] = [];
      if (existingIndex) {
        try {
          const parsed = JSON.parse(await existingIndex.text()) as unknown;
          const rawList = Array.isArray(parsed)
            ? parsed
            : parsed &&
                typeof parsed === "object" &&
                Array.isArray((parsed as Record<string, unknown>).editions)
              ? ((parsed as Record<string, unknown>).editions as unknown[])
              : [];
          indexEntries = rawList.filter(
            (e): e is { slug: string; generated_at_utc: string; sha256: string } =>
              typeof (e as Record<string, unknown>)?.slug === "string",
          );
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
