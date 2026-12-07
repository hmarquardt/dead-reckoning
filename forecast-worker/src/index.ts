/**
 * Dead Reckoning Dedicated Forecasting & Independent Solana Evidence Worker.
 *
 * Strictly isolated from dead-reckoning-ingest:
 *   - Dedicated D1 database (dead-reckoning-forecast) with ZERO CoinGecko bindings or secrets.
 *   - Kill switch (DR_KILL_SWITCH), licensed-data gate (DR_ALLOW_LICENSED_FORECASTING=0),
 *     atomic concurrency lease, bounded RPC & challenge budgets, and protected /health + /diagnostics.
 */

import { type RpcClient, createRpcClient } from "./rpc.ts";
import {
  readCombinedCoverageDemand,
  runCoverageProbe,
  runTransactionCoverage,
} from "./coverage.ts";
import {
  DEVNET_RPC_URL,
  attestDevnetCommitment,
  attestDueCommitments,
  deriveDevnetEndpoint,
  parseDevnetSignerSecret,
} from "./attestation.ts";
import {
  HORIZON_SCHEDULES,
  TARGET_DEFINITIONS,
  collectIndependentEcologySummary,
  isLongerHorizon,
  resolveMaturedIndependentChallenges,
  runIndependentForecastRound,
  runLongerHorizonForecastRound,
  scheduledLongerHorizonForSlot,
  sha256,
} from "./forecast_engine.ts";
import {
  type OperationalAlert,
  type OperationalMetrics,
  collectOperationalMetrics,
  deliverOperationalAlerts,
  evaluateOperationalAlerts,
  persistOperationalAlerts,
} from "./monitor.ts";
import {
  type FetchLike,
  PROVENANCE_INDEPENDENT,
  SLOT,
  runIndependentPumpSwapTick,
} from "./pumpswap.ts";
import {
  AI_MULTI_HORIZON_PROMPT_VERSION,
  AI_PROMPT_VERSION,
  AI_ROSTER,
  AI_ROUND_HOURS,
  AI_ROSTER_VERSION,
  type BudgetState,
  readBudget,
  reconcileAiAccounting,
  runAiCompetitionRound,
  runDiagnosticInference,
  runMultiHorizonAiCompetitionRound,
} from "./ai_competition.ts";
import {
  buildIndependentPublicArtifact,
  publishPublicArtifact,
  type PublicationSnapshot,
} from "./publication.ts";

export interface ForecastEnv {
  FORECAST_DB: D1Database;
  PUBLICATION_R2?: R2Bucket;
  /** Encrypted Worker secret ONLY. Never a plaintext Wrangler variable. */
  SOLANA_RPC_URL?: string;
  SOLANA_RPC_FALLBACK_URL?: string;
  DR_KILL_SWITCH?: string;
  DR_ALLOW_LICENSED_FORECASTING?: string;
  DR_MAX_RPC_CALLS_PER_TICK?: string;
  DR_MIN_RPC_CALLS_PER_TICK?: string;
  DR_RPC_CREDITS_PER_TICK?: string;
  DR_RPC_DAILY_CREDITS?: string;
  DR_RPC_MONTHLY_CREDITS?: string;
  DR_RPC_MAX_CALLS_PER_SECOND?: string;
  DR_RPC_ENDPOINT_COOLDOWN_S?: string;
  DR_ALLOW_PUBLIC_RPC_FALLBACK?: string;
  DR_MAX_POOLS_TRACKED?: string;
  DR_MAX_CHALLENGES_PER_ROUND?: string;
  DR_COVERAGE_MAX_WINDOWS?: string;
  DR_COVERAGE_MAX_TXS?: string;
  DR_COVERAGE_RESERVE_CREDITS?: string;
  DR_COVERAGE_RESERVED_CALLS?: string;
  DR_COVERAGE_PROBE_CALLS?: string;
  DR_COVERAGE_PROBE_CREDITS?: string;
  DR_DEVNET_ATTEST_CALLS_PER_TICK?: string;
  DR_DEVNET_ATTEST_MAX_PER_TICK?: string;
  DR_DEVNET_ATTEST_MAX_ATTEMPTS?: string;
  DR_DEVNET_ATTEST_BACKOFF_S?: string;
  DR_DEVNET_ATTEST_CLAIM_S?: string;
  DR_DEVNET_ATTEST_POLLS?: string;
  DR_AI_BUDGET_USD_DAY?: string;
  DR_ATTEST_DEVNET?: string;
  /** Encrypted Worker secret: `pubkeyBase58:seedBase58` for the Devnet-only signer. */
  DR_DEVNET_SIGNER?: string;
  DR_DEVNET_RPC_URL?: string;
  DR_DEVNET_ATTEST_COOLDOWN_S?: string;
  DR_PUBLICATION_ENABLED?: string;
  DR_PUBLICATION_MIN_INTERVAL_S?: string;
  DR_FORECAST_TOKEN?: string;
  /** Encrypted Worker secret: operator webhook for durable alert delivery. */
  DR_ALERT_WEBHOOK_URL?: string;
  /** Encrypted Worker secret: OpenRouter key. Never logged or persisted. */
  OPENROUTER_API_KEY?: string;
  DR_AI_KILL_SWITCH?: string;
  DR_AI_MAX_CASES?: string;
  DR_AI_TIMEOUT_MS?: string;
}

function flag(env: string | undefined, fallback = false): boolean {
  const v = (env ?? "").trim();
  if (v === "") return fallback;
  return v === "1" || v.toLowerCase() === "true";
}

function budgetView(b: BudgetState): Record<string, unknown> {
  return {
    daily_budget_micro: b.daily_budget_micro,
    cumulative_budget_micro: b.cumulative_budget_micro,
    day_reserved_micro: b.day.reserved,
    day_spent_micro: b.day.spent,
    day_requests: b.day.requests,
    total_reserved_micro: b.total.reserved,
    total_spent_micro: b.total.spent,
    total_requests: b.total.requests,
    remaining_today_micro: b.remaining_today_micro,
    remaining_total_micro: b.remaining_total_micro,
    authorized: b.authorized,
    expires_utc: b.expires_utc,
  };
}

function utcIso(epochSec: number): string {
  return new Date(epochSec * 1000).toISOString();
}

function intEnv(val: string | undefined, fallback: number, min: number, max: number): number {
  const n = val === undefined || val.trim() === "" ? fallback : Number(val);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new RangeError(`Invalid integer env: ${val}`);
  }
  return n;
}

async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  const ha = await sha256(a);
  const hb = await sha256(b);
  let diff = 0;
  for (let i = 0; i < ha.length; i++) diff |= ha[i] ^ hb[i];
  return diff === 0;
}

async function acquireForecastLease(
  db: D1Database,
  owner: string,
  now: number,
  ttlSeconds = 120,
): Promise<boolean> {
  await db
    .prepare(
      `INSERT OR IGNORE INTO forecast_lease (id, owner, leased_at, expires_at, updated_at)
       VALUES (1, ?1, 0, 0, ?2)`,
    )
    .bind(owner, now)
    .run();
  const res = await db
    .prepare(
      `UPDATE forecast_lease SET owner = ?1, leased_at = ?2, expires_at = ?3, updated_at = ?2
       WHERE id = 1 AND expires_at <= ?2`,
    )
    .bind(owner, now, now + ttlSeconds)
    .run();
  return res.meta?.changes === 1;
}

async function releaseForecastLease(db: D1Database, now: number, owner: string): Promise<void> {
  await db
    .prepare("UPDATE forecast_lease SET expires_at = ?1, updated_at = ?1 WHERE id = 1 AND owner = ?2")
    .bind(now, owner)
    .run();
}

export interface AiInferenceModelRow {
  model_id: string;
  requests: number;
  ok: number;
  failed: number;
  invalid_outputs: number;
  mean_latency_ms: number | null;
}

export interface AiRecordModelRow {
  model_id: string;
  predictions: number;
  abstentions: number;
  recorded_cases: number;
}

export interface AiPublishedModelSummary {
  slot?: string;
  model_id: string;
  requests: number;
  ok: number;
  failed: number;
  invalid_outputs: number;
  predictions: number | null;
  abstentions: number | null;
  pending: number | null;
  mean_latency_ms: number | null;
}

/**
 * Reconcile authoritative `ai_inference` request logs and `forecast_records` per-case
 * outcomes into per-model public summaries mapped explicitly through `AI_ROSTER`.
 *
 * Semantics:
 *   - `requests`: competition inference attempts (`ai_inference` rows in `ai-%` rounds).
 *   - `ok` / `failed` / `invalid_outputs`: request-level outcomes (`failed` includes
 *     `invalid_outputs` as well as HTTP/timeout/budget failures).
 *   - `predictions`: distinct `ai-%` challenges with a valid numeric `probability_ppm`.
 *   - `abstentions`: distinct `ai-%` challenges with `probability_ppm IS NULL` (explicit
 *     abstentions or fallback abstentions after invalid/failed inference).
 *   - `pending`: `max(0, totalCases - recorded_cases)` for partially completed rounds.
 *   - Unavailable records (`recordRows === null`) emit `null` rather than measured `0`,
 *     and `mean_latency_ms` is `null` whenever no latency sample exists.
 */
export function buildAiModelSummaries(opts: {
  inferenceRows: AiInferenceModelRow[];
  recordRows: AiRecordModelRow[] | null;
  totalCases: number;
}): {
  models: AiPublishedModelSummary[];
  totalPredictions: number;
  totalAbstentions: number;
} {
  const byModelInf = new Map<string, AiInferenceModelRow>();
  for (const row of opts.inferenceRows) {
    byModelInf.set(row.model_id, row);
  }

  // Explicit `ai:<slot>` -> canonical `AI_ROSTER` model_id map (never substring matching).
  const slotToModel = new Map<string, { slot: string; model_id: string }>();
  const modelToSlot = new Map<string, string>();
  for (const entry of AI_ROSTER) {
    slotToModel.set(`ai:${entry.slot}`, { slot: entry.slot, model_id: entry.model_id });
    modelToSlot.set(entry.model_id, entry.slot);
  }

  const byModelRec = new Map<
    string,
    { predictions: number; abstentions: number; recorded_cases: number }
  >();
  if (opts.recordRows !== null) {
    for (const row of opts.recordRows) {
      const mapped = slotToModel.get(row.model_id)?.model_id ?? row.model_id;
      const prev = byModelRec.get(mapped) ?? {
        predictions: 0,
        abstentions: 0,
        recorded_cases: 0,
      };
      byModelRec.set(mapped, {
        predictions: prev.predictions + Number(row.predictions ?? 0),
        abstentions: prev.abstentions + Number(row.abstentions ?? 0),
        recorded_cases: prev.recorded_cases + Number(row.recorded_cases ?? 0),
      });
    }
  }

  // Always include every pinned roster model plus any historical extra model_id present in D1.
  const allModelIds = new Set<string>([
    ...AI_ROSTER.map((r) => r.model_id),
    ...byModelInf.keys(),
    ...byModelRec.keys(),
  ]);
  const sortedIds = [...allModelIds].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const models: AiPublishedModelSummary[] = [];
  let totalPredictions = 0;
  let totalAbstentions = 0;
  const totalCases = Math.max(0, Number(opts.totalCases ?? 0));

  for (const modelId of sortedIds) {
    const inf = byModelInf.get(modelId);
    const slot = modelToSlot.get(modelId);
    const requests = Number(inf?.requests ?? 0);
    const ok = Number(inf?.ok ?? 0);
    const failed = Number(inf?.failed ?? 0);
    const invalidOutputs = Number(inf?.invalid_outputs ?? 0);
    const meanLatency =
      requests > 0 && inf?.mean_latency_ms !== null && inf?.mean_latency_ms !== undefined
        ? Number(inf.mean_latency_ms)
        : null;

    let predictions: number | null = null;
    let abstentions: number | null = null;
    let pending: number | null = null;
    if (opts.recordRows !== null) {
      const rec = byModelRec.get(modelId);
      predictions = Number(rec?.predictions ?? 0);
      abstentions = Number(rec?.abstentions ?? 0);
      const recorded = Number(rec?.recorded_cases ?? predictions + abstentions);
      pending = Math.max(0, totalCases - recorded);
      totalPredictions += predictions;
      totalAbstentions += abstentions;
    }

    models.push({
      ...(slot ? { slot } : {}),
      model_id: modelId,
      requests,
      ok,
      failed,
      invalid_outputs: invalidOutputs,
      predictions,
      abstentions,
      pending,
      mean_latency_ms: meanLatency,
    });
  }

  return { models, totalPredictions, totalAbstentions };
}

/** Query authoritative AI competition model & aggregate counts from D1. */
export async function readAiCompetitionPublicationStats(
  db: D1Database,
  totalCases: number,
): Promise<{
  models: AiPublishedModelSummary[];
  totalPredictions: number;
  totalAbstentions: number;
}> {
  const [aiPerModel, aiPerModelRecords] = await Promise.all([
    db
      .prepare(
        `SELECT model_id,
                count(*) AS requests,
                sum(CASE WHEN status = 'ok' THEN 1 ELSE 0 END) AS ok,
                sum(CASE WHEN status != 'ok' THEN 1 ELSE 0 END) AS failed,
                sum(CASE WHEN status = 'invalid_output' THEN 1 ELSE 0 END) AS invalid_outputs,
                CASE WHEN count(latency_ms) > 0 THEN round(avg(latency_ms), 0) ELSE NULL END AS mean_latency_ms
           FROM ai_inference
          WHERE round_id LIKE 'ai-%'
          GROUP BY model_id
          ORDER BY model_id`,
      )
      .all<AiInferenceModelRow>(),
    db
      .prepare(
        `SELECT fr.model_id AS model_id,
                count(DISTINCT CASE WHEN fr.probability_ppm IS NOT NULL THEN fr.challenge_id END) AS predictions,
                count(DISTINCT CASE WHEN fr.probability_ppm IS NULL THEN fr.challenge_id END) AS abstentions,
                count(DISTINCT fr.challenge_id) AS recorded_cases
           FROM forecast_records fr
           JOIN forecast_challenges c USING(challenge_id)
           JOIN forecast_rounds r ON r.round_id = c.round_id
          WHERE r.round_id LIKE 'ai-%' AND fr.tier = 'ai_competitor'
          GROUP BY fr.model_id
          ORDER BY fr.model_id`,
      )
      .all<AiRecordModelRow>(),
  ]);

  return buildAiModelSummaries({
    inferenceRows: aiPerModel.results ?? [],
    recordRows: aiPerModelRecords.results ?? [],
    totalCases,
  });
}

export async function publishIndependentSnapshot(
  env: ForecastEnv,
  now: number,
  metrics: OperationalMetrics,
  alerts: OperationalAlert[],
): Promise<{ ok: boolean; artifact_id: string; error?: string }> {
  const bucket = env.PUBLICATION_R2;
  if (!bucket) {
    return { ok: false, artifact_id: "", error: "publication_bucket_unbound" };
  }
  const minInterval = intEnv(env.DR_PUBLICATION_MIN_INTERVAL_S, 900, 60, 86_400);
  const last = await env.FORECAST_DB.prepare(
    "SELECT at, artifact_id FROM forecast_publication_log WHERE status = 'ok' ORDER BY at DESC LIMIT 1",
  ).first<{ at: number; artifact_id: string }>();
  if (last && now - Number(last.at) < minInterval) {
    return { ok: true, artifact_id: String(last.artifact_id) };
  }

  const counts = await env.FORECAST_DB.prepare(
    `SELECT
       (SELECT count(*) FROM indep_pools) AS independent_pools,
       (SELECT count(*) FROM indep_snapshots) AS independent_snapshots,
       (SELECT count(*) FROM forecast_rounds) AS rounds,
       (SELECT count(*) FROM forecast_challenges) AS challenges,
       (SELECT count(*) FROM forecast_records) AS forecasts,
       (SELECT count(*) FROM forecast_records WHERE probability_ppm IS NULL) AS abstentions,
       (SELECT count(*) FROM forecast_resolutions) AS resolutions,
       (SELECT count(*) FROM forecast_resolutions WHERE status = 'resolved_positive') AS resolved_positive,
       (SELECT count(*) FROM forecast_resolutions WHERE status = 'resolved_negative') AS resolved_negative,
       (SELECT count(*) FROM forecast_resolutions WHERE status = 'censored_incomplete_coverage') AS censored,
       (SELECT count(*) FROM forecast_resolutions WHERE status = 'ineligible_at_origin') AS ineligible,
       (SELECT count(*) FROM forecast_commitments) AS commitments,
       (SELECT count(*) FROM forecast_commitments WHERE verified = 1) AS verified_commitments`,
  ).first<Record<string, number | null>>();

  const models = await env.FORECAST_DB.prepare(
    `SELECT model_id, model_revision, tier, count(*) AS submitted,
            sum(CASE WHEN probability_ppm IS NULL THEN 1 ELSE 0 END) AS abstained
     FROM forecast_records GROUP BY model_id, model_revision, tier ORDER BY model_id`,
  ).all<{
    model_id: string;
    model_revision: string;
    tier: string;
    submitted: number;
    abstained: number | null;
  }>();

  const cohorts = await env.FORECAST_DB.prepare(`SELECT feature_version, target, horizon_hours,
    evaluation_status, count(*) AS challenges FROM independent_evaluation
    GROUP BY feature_version,target,horizon_hours,evaluation_status ORDER BY 1,2,3,4`).all();
  const receipts = await env.FORECAST_DB.prepare(
    // The lifecycle is explicit, so a reader can tell a locally committed root from a
    // broadcast, a finalized-but-late transaction and a verified prospective anchor.
    `SELECT c.round_id, c.merkle_root, c.leaf_count, c.memo_payload, c.cluster, c.tx_signature,
            c.finalized_slot, c.block_time, c.verified, c.deadline_utc, c.attempts,
            a.reason AS attestation_reason,
            CASE
              WHEN c.verified = 1 THEN 'verified'
              WHEN a.reason = 'commitment_window_elapsed' THEN 'expired'
              WHEN a.tx_signature IS NOT NULL AND a.finalized_slot IS NOT NULL
                THEN 'finalized_unverified'
              WHEN a.tx_signature IS NOT NULL THEN 'submitted'
              ELSE 'locally_committed'
            END AS commitment_status
       FROM forecast_commitments c
       LEFT JOIN forecast_attestations a
              ON a.round_id = c.round_id AND a.cluster = 'devnet'
      ORDER BY c.created_at DESC LIMIT 12`,
  ).all<{
    round_id: string;
    merkle_root: string;
    leaf_count: number;
    memo_payload: string;
    cluster: string;
    tx_signature: string | null;
    finalized_slot: number | null;
    block_time: number | null;
    verified: number;
    deadline_utc: number;
    attempts: number;
    attestation_reason: string | null;
    commitment_status: string;
  }>();

  const coverage = await env.FORECAST_DB.prepare(
    `SELECT tracked_pools, snapshotted_pools, coverage_ratio, discovery_skipped_backpressure
     FROM indep_coverage_log ORDER BY slot DESC LIMIT 1`,
  ).first<{
    tracked_pools: number;
    snapshotted_pools: number;
    coverage_ratio: number;
    discovery_skipped_backpressure: number;
  }>();

  const aiRounds = await env.FORECAST_DB.prepare(
    `SELECT count(*) AS rounds, coalesce(sum(leaf_count),0) AS leaves,
            coalesce(sum(CASE WHEN status = 'committed' THEN 1 ELSE 0 END),0) AS committed
     FROM ai_rounds`,
  ).first<{ rounds: number; leaves: number; committed: number }>();
  const aiCases = await env.FORECAST_DB.prepare(
    `SELECT count(*) AS challenges FROM forecast_challenges c
     JOIN forecast_rounds r ON r.round_id = c.round_id WHERE r.round_id LIKE 'ai-%'`,
  ).first<{ challenges: number }>();
  const aiCasesCount = Number(aiCases?.challenges ?? 0);
  const aiStats = await readAiCompetitionPublicationStats(env.FORECAST_DB, aiCasesCount);
  const aiResolved = await env.FORECAST_DB.prepare(
    `SELECT sum(CASE WHEN r.status IN ('resolved_positive','resolved_negative') THEN 1 ELSE 0 END) AS eligible,
            sum(CASE WHEN r.status = 'censored_incomplete_coverage' THEN 1 ELSE 0 END) AS censored
     FROM forecast_challenges c
     JOIN forecast_rounds f ON f.round_id = c.round_id
     LEFT JOIN forecast_resolutions r USING(challenge_id)
     WHERE f.round_id LIKE 'ai-%'`,
  ).first<{ eligible: number | null; censored: number | null }>();
  const aiCommit = await env.FORECAST_DB.prepare(
    `SELECT sum(CASE WHEN verified = 1 THEN 1 ELSE 0 END) AS verified, count(*) AS total
     FROM forecast_commitments WHERE round_id LIKE 'ai-%'`,
  ).first<{ verified: number | null; total: number | null }>();
  const aiBudget = await readBudget(env.FORECAST_DB, now);
  const independentEcology = await collectIndependentEcologySummary(env.FORECAST_DB, now);

  const n = (key: string): number => Number(counts?.[key] ?? 0);
  const snapshot: PublicationSnapshot = {
    generatedAtUtc: new Date(now * 1000).toISOString(),
    counts: {
      independentPools: n("independent_pools"),
      independentSnapshots: n("independent_snapshots"),
      rounds: n("rounds"),
      challenges: n("challenges"),
      forecasts: n("forecasts"),
      abstentions: n("abstentions"),
      resolutions: n("resolutions"),
      resolvedPositive: n("resolved_positive"),
      resolvedNegative: n("resolved_negative"),
      censoredIncompleteCoverage: n("censored"),
      ineligibleAtOrigin: n("ineligible"),
      commitments: n("commitments"),
      verifiedCommitments: n("verified_commitments"),
    },
    coverage: {
      trackedPools: Number(coverage?.tracked_pools ?? 0),
      snapshottedPools: Number(coverage?.snapshotted_pools ?? 0),
      coverageRatio: Number(coverage?.coverage_ratio ?? 0),
      discoverySkippedBackpressure: Number(coverage?.discovery_skipped_backpressure ?? 0) === 1,
      windowsObserved24h: metrics.windowsObserved24h,
      windowsExpected24h: metrics.windowsExpected24h,
      missingWindows24h: metrics.missingWindows24h,
      lastSnapshotUtc:
        metrics.lastSnapshot === null
          ? null
          : new Date(Number(metrics.lastSnapshot) * 1000).toISOString(),
      stale: metrics.stale,
    },
    rpc: {
      creditsUsedDay: metrics.creditsUsedDay,
      dailyBudget: metrics.dailyBudget,
      creditsUsedMonth: metrics.creditsUsedMonth,
      monthlyBudget: metrics.monthlyBudget,
      calls24h: metrics.rpcCalls24h,
      throttled24h: metrics.rpcThrottled24h,
      blockedEndpoints: metrics.blockedEndpoints,
      provider: "authenticated_keyed_solana_rpc",
    },
    models: models.results.map((m) => ({
      model_id: m.model_id,
      model_revision: m.model_revision,
      tier: m.tier,
      submitted: Number(m.submitted),
      abstained: Number(m.abstained ?? 0),
    })),
    cohorts: cohorts.results,
    receipts: receipts.results.map((r) => ({
      round_id: r.round_id,
      merkle_root: r.merkle_root,
      leaf_count: Number(r.leaf_count),
      memo_payload: r.memo_payload,
      cluster: r.cluster,
      signature: r.tx_signature,
      slot: r.finalized_slot,
      block_time: r.block_time,
      verified: Number(r.verified) === 1,
      status: r.commitment_status,
      deadline_utc: Number(r.deadline_utc),
      attempts: Number(r.attempts ?? 0),
      attestation_reason: r.attestation_reason,
    })),
    attestation: {
      verified: metrics.attestationVerified24h,
      failed: metrics.attestationFailed24h,
      lastSignature: metrics.lastAttestationSignature,
      lastVerifiedAtUtc:
        metrics.lastAttestationAt === null
          ? null
          : new Date(Number(metrics.lastAttestationAt) * 1000).toISOString(),
      cluster: "devnet",
    },
    publication: {
      lastStatus: metrics.publicationStatus,
      lastAtUtc:
        metrics.publicationAt === null
          ? null
          : new Date(Number(metrics.publicationAt) * 1000).toISOString(),
      artifactId: metrics.publicationArtifactId,
      failures24h: metrics.publicationFailures24h,
    },
    alerts: alerts.map((a) => ({ kind: a.kind, severity: a.severity, detail: a.detail })),
    independentEcology,
    ai: {
      protocol_version: AI_PROMPT_VERSION,
      roster_version: AI_ROSTER_VERSION,
      schedule_hours: [...AI_ROUND_HOURS],
      roster: AI_ROSTER.map((m) => ({
        slot: m.slot,
        model_id: m.model_id,
        family: m.family,
      })),
      rounds: Number(aiRounds?.rounds ?? 0),
      cases: aiCasesCount,
      predictions: aiStats.totalPredictions,
      abstentions: aiStats.totalAbstentions,
      commitments: Number(aiCommit?.total ?? 0),
      verified: Number(aiCommit?.verified ?? 0),
      models: aiStats.models,
      evaluation: {
        eligible_resolved: Number(aiResolved?.eligible ?? 0),
        censored: Number(aiResolved?.censored ?? 0),
        status: "insufficient_evidence",
      },
      budget: {
        daily_usd: aiBudget.daily_budget_micro / 1e6,
        cumulative_usd: aiBudget.cumulative_budget_micro / 1e6,
        spent_total_usd: aiBudget.total.spent / 1e6,
        spent_today_usd: aiBudget.day.spent / 1e6,
        remaining_total_usd: aiBudget.remaining_total_micro / 1e6,
        requests: aiBudget.total.requests,
      },
    },
  };

  const artifact = buildIndependentPublicArtifact(snapshot);
  return publishPublicArtifact({ bucket, db: env.FORECAST_DB, artifact, now });
}

export async function runForecastTick(
  env: ForecastEnv,
  deps?: { nowFn?: () => number; fetchImpl?: FetchLike },
): Promise<Record<string, unknown>> {
  const nowFn = deps?.nowFn ?? (() => Date.now() / 1000);
  const now = nowFn();
  const slot = Math.floor(Math.trunc(now) / SLOT) * SLOT;

  if ((env.DR_KILL_SWITCH ?? "0").trim() === "1") {
    return { ran: false, reason: "kill_switch_active", slot };
  }

  const leaseOwner = crypto.randomUUID();
  const locked = await acquireForecastLease(env.FORECAST_DB, leaseOwner, now, 960);
  if (!locked) {
    return { ran: false, reason: "writer_busy", slot };
  }

  try {
    // The authenticated endpoint is supplied ONLY via the encrypted SOLANA_RPC_URL secret.
    // No plaintext variable, hardcoded public host, or template default can be used as a stand-in.
    const rpcUrls = [env.SOLANA_RPC_URL ?? "", env.SOLANA_RPC_FALLBACK_URL ?? ""]
      .map((u) => u.trim())
      .filter((u) => u.length > 0);
    const maxRpc = intEnv(env.DR_MAX_RPC_CALLS_PER_TICK, 12, 1, 30);
    const rpcCreditsPerTick = intEnv(env.DR_RPC_CREDITS_PER_TICK, 24, 1, 60);
    const dailyCredits = intEnv(env.DR_RPC_DAILY_CREDITS, 5_000, 1, 1_000_000);
    const monthlyCredits = intEnv(env.DR_RPC_MONTHLY_CREDITS, 100_000, 1, 10_000_000);
    const maxCallsPerSecond = intEnv(env.DR_RPC_MAX_CALLS_PER_SECOND, 5, 1, 50);
    const cooldownSeconds = intEnv(env.DR_RPC_ENDPOINT_COOLDOWN_S, 900, 60, 86_400);
    const maxPools = intEnv(env.DR_MAX_POOLS_TRACKED, 20, 1, 50);
    const maxChallenges = intEnv(env.DR_MAX_CHALLENGES_PER_ROUND, 10, 1, 25);
    // Coverage slice of the per-tick allowance. The upper bound must stay below
    // maxRpc (20 today) so collection always keeps at least one call; it was 4 when
    // the ceiling was 12, and the 2026-12-04 capacity decision raised both together.
    // A value outside the bound throws, so this pair must be reviewed as one change.
    const coverageReserve = intEnv(env.DR_COVERAGE_RESERVED_CALLS, 2, 0, 8);
    if (coverageReserve >= maxRpc) {
      throw new RangeError("DR_COVERAGE_RESERVED_CALLS must be less than DR_MAX_RPC_CALLS_PER_TICK");
    }

    let observationError: string | null = null;
    const fetchImpl = deps?.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
    // A single RPC client per tick, shared by collection and transaction coverage, so
    // the published per-tick call and credit ceilings cover both lanes. Coverage can
    // only spend what collection left behind; it can never widen the ceiling.
    let tickClient: RpcClient | null = null;
    let coverageClient: RpcClient | null = null;
    try {
      // Two clients with non-overlapping caps instead of one shared client: the
      // collection lane can stop mid-phase (its final snapshot steps issue more than one
      // call), so a shared cap cannot guarantee the coverage slice. Caps sum to the
      // published per-tick limit, which is therefore unchanged.
      tickClient = await createRpcClient({
        db: env.FORECAST_DB,
        urls: rpcUrls,
        now,
        maxCallsPerTick: Math.max(1, maxRpc - coverageReserve),
        creditsPerTick: Math.max(1, rpcCreditsPerTick - coverageReserve * 2),
        dailyCredits,
        monthlyCredits,
        maxCallsPerSecond,
        allowPublicHosts: flag(env.DR_ALLOW_PUBLIC_RPC_FALLBACK, false),
        cooldownSeconds,
        fetchImpl,
      });
      coverageClient =
        coverageReserve > 0
          ? await createRpcClient({
              db: env.FORECAST_DB,
              urls: rpcUrls,
              now,
              maxCallsPerTick: coverageReserve,
              creditsPerTick: coverageReserve * 2,
              dailyCredits,
              monthlyCredits,
              maxCallsPerSecond,
              allowPublicHosts: flag(env.DR_ALLOW_PUBLIC_RPC_FALLBACK, false),
              cooldownSeconds,
              fetchImpl,
            })
          : null;
    } catch (err) {
      tickClient = null;
      coverageClient = null;
      observationError = err instanceof Error ? err.message : String(err);
    }

    let obs: Awaited<ReturnType<typeof runIndependentPumpSwapTick>> | null = null;
    let coverage: Awaited<ReturnType<typeof runTransactionCoverage>> | null = null;
    let coverageError: string | null = null;
    try {
      obs = await runIndependentPumpSwapTick({
        db: env.FORECAST_DB,
        rpcUrls,
        client: tickClient ?? undefined,
        slot,
        now,
        receiptClock: nowFn,
        // Collection self-limits below the shared caps so a slice of the same tick
        // budget is always left for transaction coverage. The totals are unchanged.
        maxRpcCalls: Math.max(1, maxRpc - coverageReserve),
        creditsPerTick: Math.max(1, rpcCreditsPerTick - coverageReserve),
        dailyCredits,
        monthlyCredits,
        maxCallsPerSecond,
        allowPublicHosts: flag(env.DR_ALLOW_PUBLIC_RPC_FALLBACK, false),
        endpointCooldownSeconds: cooldownSeconds,
        maxPoolsTracked: maxPools,
        fetchImpl: deps?.fetchImpl ?? ((...args) => fetch(...args)),
      });
    } catch (err) {
      observationError = err instanceof Error ? err.message : String(err);
    }

    // Transaction coverage runs after collection and before resolution, so a window
    // that closes this tick can settle in the same tick. Credits spent here come out
    // of the tick budget collection did not use.
    if (coverageClient) {
      try {
        coverage = await runTransactionCoverage({
          db: env.FORECAST_DB,
          client: coverageClient,
          now: nowFn(),
          receiptClock: nowFn,
          maxWindows: intEnv(env.DR_COVERAGE_MAX_WINDOWS, 3, 0, 10),
          maxTxs: intEnv(env.DR_COVERAGE_MAX_TXS, 6, 0, 20),
          reserveCredits: intEnv(env.DR_COVERAGE_RESERVE_CREDITS, 2, 0, 20),
        });
      } catch (err) {
        coverageError = err instanceof Error ? err.message : String(err);
      }
    }

    const resolved = await resolveMaturedIndependentChallenges(env.FORECAST_DB, now);
    const round = await runIndependentForecastRound(
      env.FORECAST_DB,
      slot,
      nowFn(),
      maxChallenges,
      nowFn,
    );

    // AI competition lane (1h). Fully isolated: a failure here can never interrupt
    // collection, baseline forecasting, resolution, attestation or publication.
    let aiCompetition: Awaited<ReturnType<typeof runAiCompetitionRound>> | null = null;
    try {
      aiCompetition = await runAiCompetitionRound(env.FORECAST_DB, env, slot, now, {
        fetchImpl: deps?.fetchImpl,
        nowFn: nowFn,
      });
    } catch (err) {
      aiCompetition = {
        ran: false,
        round_id: "",
        cases: 0,
        models_ok: 0,
        models_failed: 0,
        predictions: 0,
        abstentions: 0,
        reserved_micro: 0,
        spent_micro: 0,
        merkle_root: null,
        reason: `ai_lane_error:${err instanceof Error ? err.message : String(err)}`.slice(0, 160),
      };
    }

    // Staggered longer-horizon lane (6h at :15, 24h at :30, 72h at :45 UTC).
    // Never runs on :00 ticks, so longer-horizon commitments can never starve
    // either 1h attestation lane. Swap targets stay disabled for 6h/24h/72h.
    const scheduledMh = scheduledLongerHorizonForSlot(slot);
    let multiHorizonRound: Awaited<ReturnType<typeof runLongerHorizonForecastRound>> | null = null;
    let multiHorizonAi: Awaited<ReturnType<typeof runMultiHorizonAiCompetitionRound>> | null = null;
    if (scheduledMh !== null) {
      try {
        multiHorizonRound = await runLongerHorizonForecastRound(
          env.FORECAST_DB,
          slot,
          nowFn(),
          scheduledMh,
          maxChallenges,
          { clock: nowFn },
        );
      } catch (err) {
        multiHorizonRound = {
          roundId: "",
          horizonHours: scheduledMh,
          targets: [...HORIZON_SCHEDULES[scheduledMh].targets],
          originUtc: null,
          deadlineUtc: null,
          expectedSettlementUtc: null,
          challenges: 0,
          forecasts: 0,
          merkleRoot: null,
          skippedReason: `mh_round_error:${err instanceof Error ? err.message : String(err)}`.slice(0, 160),
        };
      }
      try {
        multiHorizonAi = await runMultiHorizonAiCompetitionRound(
          env.FORECAST_DB,
          env,
          slot,
          now,
          scheduledMh,
          {
            fetchImpl: deps?.fetchImpl,
            nowFn: nowFn,
          },
        );
      } catch (err) {
        multiHorizonAi = {
          ran: false,
          round_id: "",
          horizon_hours: scheduledMh,
          origin_utc: null,
          deadline_utc: null,
          expected_settlement_utc: null,
          cases: 0,
          models_ok: 0,
          models_failed: 0,
          predictions: 0,
          abstentions: 0,
          reserved_micro: 0,
          spent_micro: 0,
          merkle_root: null,
          reason: `ai_mh_lane_error:${err instanceof Error ? err.message : String(err)}`.slice(0, 160),
        };
      }
    }

    let attestation: Awaited<ReturnType<typeof attestDueCommitments>> | null = null;
    let attestationEndpointFamily = "disabled";
    if (flag(env.DR_ATTEST_DEVNET, true)) {
      try {
        const devnetEndpoint = deriveDevnetEndpoint({
          configured: env.DR_DEVNET_RPC_URL ?? "",
          mainnetSecret: env.SOLANA_RPC_URL ?? "",
        });
        attestationEndpointFamily = devnetEndpoint.family;
        // Devnet-only capacity. The mainnet client keeps its own, unchanged caps, so two
        // attestation lanes can never borrow collection capacity: one commitment needs
        // genesis + blockhash + send + polls, so 16 covers both lanes in a single tick.
        // Two lanes need genesis + blockhash + send + polls each; 20 leaves headroom so the
        // second lane is never truncated by the first lane's polling.
        const attestationCalls = intEnv(env.DR_DEVNET_ATTEST_CALLS_PER_TICK, 20, 4, 24);
        const devnetClient = await createRpcClient({
          db: env.FORECAST_DB, urls: [devnetEndpoint.url], now: nowFn(),
          maxCallsPerTick: attestationCalls, creditsPerTick: attestationCalls,
          dailyCredits, monthlyCredits,
          maxCallsPerSecond, allowPublicHosts: true, cooldownSeconds,
          fetchImpl: deps?.fetchImpl ?? ((...args) => fetch(...args)),
        });
        attestation = await attestDueCommitments({
          db: env.FORECAST_DB,
          signer: parseDevnetSignerSecret(env.DR_DEVNET_SIGNER),
          rpcUrl: devnetEndpoint.url,
          now: nowFn(),
          clock: nowFn,
          fetchImpl: async (_url, init) => {
            const {method, params} = JSON.parse(String(init?.body));
            const reply = await devnetClient.call(method, params);
            return Response.json(reply);
          },
          // Both lanes in one tick, earliest deadline first. The 900 s cooldown that used
          // to serialise this lane is gone: idempotency is per round (atomic claim +
          // attempts counter), which is what actually prevents duplicate broadcasts.
          maxSubmissions: intEnv(env.DR_DEVNET_ATTEST_MAX_PER_TICK, 2, 1, 3),
          maxAttemptsPerRound: intEnv(env.DR_DEVNET_ATTEST_MAX_ATTEMPTS, 3, 1, 5),
          retryBackoffSeconds: intEnv(env.DR_DEVNET_ATTEST_BACKOFF_S, 120, 0, 900),
          claimSeconds: intEnv(env.DR_DEVNET_ATTEST_CLAIM_S, 240, 30, 600),
          maxPolls: intEnv(env.DR_DEVNET_ATTEST_POLLS, 5, 1, 8),
          pollIntervalMs: 1_500,
        });
      } catch (err) {
        attestation = {
          attempted: false,
          skipped_reason: err instanceof Error ? err.message : String(err),
          considered: 0,
          submitted: 0,
          reverified: 0,
          verified: 0,
          expired: 0,
          deferred: 0,
          outcomes: [],
        };
      }
    }

    const metrics = await collectOperationalMetrics(env.FORECAST_DB, now, {
      dailyCredits,
      monthlyCredits,
    });
    const alerts = evaluateOperationalAlerts(metrics);
    const alertsWritten = await persistOperationalAlerts(env.FORECAST_DB, now, alerts);
    const alertDelivery = await deliverOperationalAlerts({
      db: env.FORECAST_DB,
      now,
      alerts,
      webhookUrl: env.DR_ALERT_WEBHOOK_URL,
      fetchImpl: deps?.fetchImpl,
    });

    let publication: { ok: boolean; artifact_id: string; error?: string } | null = null;
    if (flag(env.DR_PUBLICATION_ENABLED, true) && env.PUBLICATION_R2) {
      publication = await publishIndependentSnapshot(env, now, metrics, alerts);
    }

    return {
      ran: true,
      slot,
      provenance_tier: PROVENANCE_INDEPENDENT,
      observation: obs,
      observation_error: observationError,
      transaction_coverage: coverage,
      coverage_error: coverageError,
      resolution: resolved,
      forecast_round: round,
      multi_horizon_round: multiHorizonRound,
      multi_horizon_ai: multiHorizonAi,
      attestation: { ...(attestation ?? {}), endpoint_family: attestationEndpointFamily },
      ai_competition: aiCompetition,
      alerts: {
        evaluated: alerts.length,
        written: alertsWritten,
        delivery: alertDelivery,
      },
      publication,
    };
  } finally {
    await releaseForecastLease(env.FORECAST_DB, nowFn(), leaseOwner);
  }
}

/**
 * Attestation state, split by lane, using the same lifecycle vocabulary the public artifact
 * publishes. This is the surface that would have shown the AI lane sitting at 0/4 verified.
 */
async function readAttestationDiagnostics(db: D1Database): Promise<Record<string, unknown>> {
  const statusExpr = `CASE
      WHEN c.verified = 1 THEN 'verified'
      WHEN a.reason = 'commitment_window_elapsed' THEN 'expired'
      WHEN a.tx_signature IS NOT NULL AND a.finalized_slot IS NOT NULL THEN 'finalized_unverified'
      WHEN a.tx_signature IS NOT NULL THEN 'submitted'
      ELSE 'locally_committed' END`;
  const byLane = await db
    .prepare(
      `SELECT CASE WHEN c.round_id LIKE 'ai-%' THEN 'ai' ELSE 'conventional' END AS lane,
              ${statusExpr} AS status, count(*) AS n
         FROM forecast_commitments c
         LEFT JOIN forecast_attestations a
                ON a.round_id = c.round_id AND a.cluster = 'devnet'
        GROUP BY 1, 2 ORDER BY 1, 2`,
    )
    .all();
  const recent = await db
    .prepare(
      `SELECT c.round_id, c.deadline_utc, c.attempts, a.reason, a.created_at,
              ${statusExpr} AS status
         FROM forecast_commitments c
         LEFT JOIN forecast_attestations a
                ON a.round_id = c.round_id AND a.cluster = 'devnet'
        WHERE c.created_at > ?1 ORDER BY c.created_at DESC LIMIT 10`,
    )
    .bind(Date.now() / 1000 - 7 * 86_400)
    .all();
  return { by_lane_and_status: byLane.results, recent: recent.results };
}

/** Aggregate transaction-coverage state for /diagnostics. Counts only. */
async function readCoverageDiagnostics(db: D1Database, now: number): Promise<Record<string, unknown>> {
  const [byStatus, resolved, probes, signatures, demand] = await Promise.all([
    db
      .prepare(
        `SELECT status, count(*) AS n, sum(signatures_in_window) AS sigs,
                sum(txs_fetched) AS txs, sum(swaps_found) AS swaps
           FROM indep_coverage_windows WHERE protocol = 'txcov/v1' GROUP BY status`,
      )
      .all(),
    db
      .prepare(
        `SELECT r.coverage_protocol, r.status, count(*) AS n
           FROM forecast_resolutions r JOIN forecast_challenges c USING(challenge_id)
          WHERE c.target = 'swap_activity_persists'
          GROUP BY r.coverage_protocol, r.status`,
      )
      .all(),
    db
      .prepare(
        `SELECT run_id, method, count(*) AS pools, sum(requests) AS requests,
                sum(credits) AS credits, avg(latency_ms) AS latency_ms,
                sum(signatures) AS signatures, sum(swaps) AS swaps,
                sum(CASE WHEN error != '' THEN 1 ELSE 0 END) AS errors
           FROM indep_coverage_probes WHERE observed_at > ?1
          GROUP BY run_id, method ORDER BY run_id DESC LIMIT 6`,
      )
      .bind(now - 7 * 86_400)
      .all(),
    db
      .prepare(
        `SELECT classification, count(*) AS n FROM indep_coverage_signatures
          GROUP BY classification`,
      )
      .all(),
    readCombinedCoverageDemand(db, now),
  ]);
  return {
    protocol: "txcov/v1",
    windows: byStatus.results,
    resolutions: resolved.results,
    signatures: signatures.results,
    demand,
    recent_probes: probes.results,
  };
}

export async function handleForecastFetch(
  request: Request,
  env: ForecastEnv,
  nowFn: () => number = () => Date.now() / 1000,
): Promise<Response> {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex, nofollow",
    "X-Content-Type-Options": "nosniff",
  };

  const url = new URL(request.url);
  const isAiRoundPost = url.pathname === "/ai/round" && request.method === "POST";
  const isForecastRoundPost = url.pathname === "/forecast/round" && request.method === "POST";
  const isReconcilePost = url.pathname === "/ai/reconcile" && request.method === "POST";
  const isProbePost = url.pathname === "/coverage/probe" && request.method === "POST";
  const isDiagnosePost = url.pathname === "/ai/diagnose" && request.method === "POST";
  if (
    request.method !== "GET" &&
    !isAiRoundPost &&
    !isForecastRoundPost &&
    !isReconcilePost &&
    !isProbePost &&
    !isDiagnosePost
  ) {
    return new Response(JSON.stringify({ error: "method_not_allowed" }), {
      status: 405,
      headers,
    });
  }

  const expected = (env.DR_FORECAST_TOKEN ?? "").trim();
  const auth = request.headers.get("Authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (expected.length < 16 || token.length === 0 || !(await timingSafeEqual(token, expected))) {
    return new Response(JSON.stringify({ error: "unauthorized" }), {
      status: 401,
      headers,
    });
  }

  if (
    url.pathname !== "/health" &&
    url.pathname !== "/diagnostics" &&
    url.pathname !== "/ai/round" &&
    url.pathname !== "/forecast/round" &&
    url.pathname !== "/ai/reconcile" &&
    url.pathname !== "/coverage/probe" &&
    url.pathname !== "/ai/diagnose"
  ) {
    return new Response(JSON.stringify({ error: "not_found" }), {
      status: 404,
      headers,
    });
  }

  const now = nowFn();

  if (url.pathname === "/ai/reconcile") {
    // Dry run on GET, apply on POST. Idempotent: re-running changes nothing.
    const report = await reconcileAiAccounting(env.FORECAST_DB, now, {
      apply: request.method === "POST",
      // Explicit bucket selection for a historical repair (default: the bucket holding money).
      dayKey: url.searchParams.get("day_key") ?? undefined,
    });
    return new Response(
      JSON.stringify({ at: utcIso(now), event: "ai_reconcile", report }, null, 2),
      { status: 200, headers },
    );
  }

  if (url.pathname === "/ai/diagnose") {
    // One bounded diagnostic inference per configuration, ever. The database refuses the
    // second attempt; this route cannot be used as a paid retry loop.
    const result = await runDiagnosticInference(env.FORECAST_DB, env, {
      diagnosticId: url.searchParams.get("id") ?? "deepseek-nonreasoning-v1",
      slot: url.searchParams.get("slot") ?? "deepseek-flash",
      now,
      fetchImpl: (...args: Parameters<typeof fetch>) => fetch(args[0], args[1]),
    });
    return new Response(
      JSON.stringify({ at: utcIso(now), event: "ai_diagnose", ...result }, null, 2),
      { status: result.ran ? 200 : 409, headers },
    );
  }

  if (url.pathname === "/coverage/probe") {
    // Operator-triggered feasibility comparison. Bounded by the same credit ceiling and
    // by an explicit cap well below a normal tick, so it cannot disturb collection.
    if (request.method !== "POST") {
      return new Response(JSON.stringify({ error: "method_not_allowed" }), { status: 405, headers });
    }
    const urls = [env.SOLANA_RPC_URL ?? ""].map((u) => u.trim()).filter((u) => u.length > 0);
    const probeClient = await createRpcClient({
      db: env.FORECAST_DB,
      urls,
      now,
      maxCallsPerTick: intEnv(env.DR_COVERAGE_PROBE_CALLS, 20, 1, 30),
      creditsPerTick: intEnv(env.DR_COVERAGE_PROBE_CREDITS, 40, 1, 60),
      dailyCredits: intEnv(env.DR_RPC_DAILY_CREDITS, 5_000, 1, 1_000_000),
      monthlyCredits: intEnv(env.DR_RPC_MONTHLY_CREDITS, 100_000, 1, 10_000_000),
      maxCallsPerSecond: intEnv(env.DR_RPC_MAX_CALLS_PER_SECOND, 5, 1, 50),
      // Same governance as collection: production blocks public hosts, so the probe can
      // only ever measure the authenticated endpoint.
      allowPublicHosts: flag(env.DR_ALLOW_PUBLIC_RPC_FALLBACK, false),
      cooldownSeconds: intEnv(env.DR_RPC_ENDPOINT_COOLDOWN_S, 900, 60, 86_400),
      fetchImpl: (...args: Parameters<typeof fetch>) => fetch(...args),
    });
    const probe = await runCoverageProbe({
      db: env.FORECAST_DB,
      client: probeClient,
      now,
      pools: intEnv(url.searchParams.get("pools") ?? "", 3, 1, 5),
      txPerPool: intEnv(url.searchParams.get("tx") ?? "", 3, 0, 10),
      pages: intEnv(url.searchParams.get("pages") ?? "", 2, 1, 4),
    });
    return new Response(
      JSON.stringify(
        { at: utcIso(now), event: "coverage_probe", ...probe, rpc: probeClient.stats() },
        null,
        2,
      ),
      { status: 200, headers },
    );
  }

  if (url.pathname === "/forecast/round") {
    // Operator-triggered prospective longer-horizon round (6h, 24h, or 72h).
    // Strictly prospective: evidence is frozen at nowFn(), origin is ahead, and
    // Devnet commitments are verified before their deadlines. Never backdates.
    const horizonParam = Number(url.searchParams.get("horizon") ?? "24");
    if (!isLongerHorizon(horizonParam)) {
      return new Response(
        JSON.stringify({ error: "invalid_horizon", allowed: [6, 24, 72] }),
        { status: 400, headers },
      );
    }
    const includeAi = (url.searchParams.get("ai") ?? "1").trim() !== "0";
    const aiPilot = (url.searchParams.get("pilot") ?? "1").trim() !== "0";
    const slotNow = Math.floor(Math.trunc(now) / SLOT) * SLOT;
    const maxChallenges = intEnv(env.DR_MAX_CHALLENGES_PER_ROUND, 10, 1, 25);

    const conv = await runLongerHorizonForecastRound(
      env.FORECAST_DB,
      slotNow,
      now,
      horizonParam,
      maxChallenges,
      { clock: nowFn, force: true },
    );
    const ai = includeAi
      ? await runMultiHorizonAiCompetitionRound(
          env.FORECAST_DB,
          env,
          slotNow,
          now,
          horizonParam,
          { nowFn, force: true, pilot: aiPilot },
        )
      : null;

    let attestation: Record<string, unknown> | null = null;
    if ((conv.forecasts > 0 || ai?.ran) && flag(env.DR_ATTEST_DEVNET, true)) {
      try {
        const devnetEndpoint = deriveDevnetEndpoint({
          configured: env.DR_DEVNET_RPC_URL ?? "",
          mainnetSecret: env.SOLANA_RPC_URL ?? "",
        });
        const attestationCalls = intEnv(env.DR_DEVNET_ATTEST_CALLS_PER_TICK, 20, 4, 24);
        const devnetClient = await createRpcClient({
          db: env.FORECAST_DB,
          urls: [devnetEndpoint.url],
          now: nowFn(),
          maxCallsPerTick: attestationCalls,
          creditsPerTick: attestationCalls,
          dailyCredits: intEnv(env.DR_RPC_DAILY_CREDITS, 5_000, 1, 1_000_000),
          monthlyCredits: intEnv(env.DR_RPC_MONTHLY_CREDITS, 100_000, 1, 10_000_000),
          maxCallsPerSecond: intEnv(env.DR_RPC_MAX_CALLS_PER_SECOND, 5, 1, 50),
          allowPublicHosts: true,
          cooldownSeconds: intEnv(env.DR_RPC_ENDPOINT_COOLDOWN_S, 900, 60, 86_400),
          fetchImpl: (...args: Parameters<typeof fetch>) => fetch(...args),
        });
        const att = await attestDueCommitments({
          db: env.FORECAST_DB,
          signer: parseDevnetSignerSecret(env.DR_DEVNET_SIGNER),
          rpcUrl: devnetEndpoint.url,
          now: nowFn(),
          clock: nowFn,
          fetchImpl: async (_url, init) => {
            const { method, params } = JSON.parse(String(init?.body));
            return Response.json(await devnetClient.call(method, params));
          },
          maxSubmissions: 2,
          maxAttemptsPerRound: intEnv(env.DR_DEVNET_ATTEST_MAX_ATTEMPTS, 3, 1, 5),
          retryBackoffSeconds: intEnv(env.DR_DEVNET_ATTEST_BACKOFF_S, 120, 0, 900),
          claimSeconds: intEnv(env.DR_DEVNET_ATTEST_CLAIM_S, 240, 30, 600),
          maxPolls: intEnv(env.DR_DEVNET_ATTEST_POLLS, 5, 1, 8),
          pollIntervalMs: 1_500,
        });
        attestation = {
          endpoint_family: devnetEndpoint.family,
          verified: att.verified,
          submitted: att.submitted,
          outcomes: att.outcomes,
          skipped_reason: att.skipped_reason ?? null,
        };
      } catch (err) {
        attestation = { error: err instanceof Error ? err.message : String(err) };
      }
    }

    const ok = conv.forecasts > 0 || Boolean(ai?.ran);
    return new Response(
      JSON.stringify(
        {
          at: utcIso(now),
          event: "forecast_round",
          horizon_hours: horizonParam,
          conventional: conv,
          ai,
          attestation,
        },
        null,
        2,
      ),
      { status: ok ? 200 : 409, headers },
    );
  }

  if (url.pathname === "/ai/round") {
    // Operator-triggered round for verification and recovery. It still obeys the
    // kill switch, the budget, the authorization window and the roster; it only
    // bypasses the clock gate. Every round is prospective: evidence is frozen now
    // and the origin is 15 minutes ahead.
    // Use the latest collected snapshot slot: the clock slot may not be collected yet.
    const latest = await env.FORECAST_DB.prepare(
      "SELECT max(slot) AS slot FROM indep_snapshots",
    ).first<{ slot: number | null }>();
    const slotNow = Number(latest?.slot ?? Math.floor(Math.trunc(now) / SLOT) * SLOT);
    let attestation: Record<string, unknown> | null = null;
    const result = await runAiCompetitionRound(env.FORECAST_DB, env, slotNow, now, {
      nowFn,
      force: true,
      // Operator-triggered rounds are operational pilots, never scheduled cohort members.
      pilot: true,
    });
    if (result.ran && flag(env.DR_ATTEST_DEVNET, true)) {
      // Commit -> attest immediately, so the receipt exists before the origin and
      // the operator never has to wait for the next scheduled tick.
      try {
        const devnetEndpoint = deriveDevnetEndpoint({
          configured: env.DR_DEVNET_RPC_URL ?? "",
          mainnetSecret: env.SOLANA_RPC_URL ?? "",
        });
        const devnetClient = await createRpcClient({
          db: env.FORECAST_DB,
          urls: [devnetEndpoint.url],
          now,
          maxCallsPerTick: 9,
          creditsPerTick: 9,
          dailyCredits: intEnv(env.DR_RPC_DAILY_CREDITS, 5_000, 1, 1_000_000),
          monthlyCredits: intEnv(env.DR_RPC_MONTHLY_CREDITS, 100_000, 1, 10_000_000),
          maxCallsPerSecond: intEnv(env.DR_RPC_MAX_CALLS_PER_SECOND, 5, 1, 50),
          allowPublicHosts: true,
          cooldownSeconds: intEnv(env.DR_RPC_ENDPOINT_COOLDOWN_S, 900, 60, 86_400),
          fetchImpl: (...args: Parameters<typeof fetch>) => fetch(...args),
        });
        const att = await attestDevnetCommitment({
          db: env.FORECAST_DB,
          signer: parseDevnetSignerSecret(env.DR_DEVNET_SIGNER),
          rpcUrl: devnetEndpoint.url,
          now,
          clock: nowFn,
          fetchImpl: async (_url, init) => {
            const { method, params } = JSON.parse(String(init?.body));
            return Response.json(await devnetClient.call(method, params));
          },
          cooldownSeconds: intEnv(env.DR_DEVNET_ATTEST_COOLDOWN_S, 900, 60, 86_400),
        });
        attestation = { outcomes: att.outcomes, skipped_reason: att.skipped_reason ?? null };
      } catch (err) {
        attestation = { error: err instanceof Error ? err.message : String(err) };
      }
    }
    return new Response(
      JSON.stringify({ at: utcIso(now), event: "ai_round", result, attestation }, null, 2),
      { status: result.ran ? 200 : 409, headers },
    );
  }

  const [counts, rpcRes, resStatus, latestCommit, byModel, latestCov] = await Promise.all([
    env.FORECAST_DB.prepare(
      `SELECT
         (SELECT count(*) FROM indep_pools) AS independent_pools,
         (SELECT count(*) FROM indep_snapshots) AS independent_snapshots,
         (SELECT max(received) FROM indep_snapshots) AS last_snapshot,
         (SELECT count(*) FROM forecast_rounds) AS rounds,
         (SELECT count(*) FROM forecast_challenges) AS challenges,
         (SELECT count(*) FROM forecast_records) AS forecasts,
         (SELECT count(*) FROM forecast_records WHERE probability_ppm IS NULL) AS abstentions,
         (SELECT count(*) FROM forecast_resolutions) AS resolutions,
         (SELECT count(*) FROM forecast_commitments) AS commitments,
         (SELECT count(*) FROM forecast_commitments WHERE verified = 1) AS verified_commitments`,
    ).first<Record<string, number | null>>(),
    env.FORECAST_DB.prepare(
      `SELECT method, status, count(*) AS calls, round(avg(latency_ms), 1) AS avg_ms
       FROM indep_rpc_ledger WHERE at > ?1
       GROUP BY method, status ORDER BY calls DESC`,
    )
      .bind(now - 86400)
      .all(),
    env.FORECAST_DB.prepare(
      "SELECT status, count(*) AS count FROM forecast_resolutions GROUP BY status",
    ).all(),
    env.FORECAST_DB.prepare(
      "SELECT round_id, merkle_root, leaf_count, memo_payload, cluster, verified, deadline_utc, created_at FROM forecast_commitments ORDER BY created_at DESC LIMIT 1",
    ).first<Record<string, unknown>>(),
    env.FORECAST_DB.prepare(
      `SELECT model_id, model_revision, tier, is_trained,
              count(*) AS submitted,
              sum(CASE WHEN probability_ppm IS NULL THEN 1 ELSE 0 END) AS abstained
       FROM forecast_records GROUP BY model_id, model_revision, tier, is_trained ORDER BY model_id`,
    ).all(),
    env.FORECAST_DB.prepare(
      "SELECT * FROM indep_coverage_log ORDER BY slot DESC LIMIT 1",
    ).first<Record<string, unknown>>(),
  ]);

  const lastSnap = counts?.last_snapshot ?? null;
  const [metrics, alerts, attestations, publication, endpoints, rpcUsage] = await Promise.all([
    collectOperationalMetrics(env.FORECAST_DB, now, {
      dailyCredits: intEnv(env.DR_RPC_DAILY_CREDITS, 5_000, 1, 1_000_000),
      monthlyCredits: intEnv(env.DR_RPC_MONTHLY_CREDITS, 100_000, 1, 10_000_000),
    }),
    env.FORECAST_DB.prepare(
      "SELECT at, kind, severity, detail FROM ops_alerts WHERE at > ?1 ORDER BY at DESC LIMIT 20",
    )
      .bind(now - 86_400)
      .all(),
    env.FORECAST_DB.prepare(
      `SELECT round_id, cluster, signer, tx_signature, finalized_slot, block_time, verified, reason, created_at
       FROM forecast_attestations ORDER BY created_at DESC LIMIT 5`,
    ).all(),
    env.FORECAST_DB.prepare(
      "SELECT at, artifact_id, target, sha256, bytes, status, detail FROM forecast_publication_log ORDER BY at DESC LIMIT 5",
    ).all(),
    env.FORECAST_DB.prepare(
      `SELECT host, last_status, consecutive_failures, blocked_until, last_error, updated_at
       FROM indep_rpc_endpoint_state ORDER BY updated_at DESC LIMIT 10`,
    ).all(),
    env.FORECAST_DB.prepare("SELECT bucket, credits, calls, updated_at FROM indep_rpc_usage ORDER BY bucket DESC LIMIT 4").all(),
  ]);

  const [aiBudget, aiRounds, aiModels, aiLast] = await Promise.all([
    readBudget(env.FORECAST_DB, now),
    env.FORECAST_DB.prepare(
      `SELECT count(*) AS rounds,
              (SELECT count(*) FROM forecast_challenges c JOIN forecast_rounds r USING(round_id)
                WHERE r.round_id LIKE 'ai-%') AS challenges,
              (SELECT count(*) FROM forecast_records fr
                 JOIN forecast_challenges c USING(challenge_id)
                 JOIN forecast_rounds r ON r.round_id = c.round_id
                WHERE r.round_id LIKE 'ai-%' AND fr.probability_ppm IS NOT NULL) AS predictions,
              (SELECT count(*) FROM forecast_records fr
                 JOIN forecast_challenges c USING(challenge_id)
                 JOIN forecast_rounds r ON r.round_id = c.round_id
                WHERE r.round_id LIKE 'ai-%' AND fr.probability_ppm IS NULL) AS abstentions
       FROM ai_rounds`,
    ).first<Record<string, number | null>>(),
    env.FORECAST_DB.prepare(
      `SELECT model_id, status, latency_ms, cost_micro, dispatched_at, returned_model
       FROM ai_inference ORDER BY dispatched_at DESC LIMIT 10`,
    ).all(),
    env.FORECAST_DB.prepare(
      `SELECT round_id, cutoff_utc, origin_utc, deadline_utc, merkle_root, leaf_count, status,
              evidence_digest
       FROM ai_rounds ORDER BY created_at DESC LIMIT 1`,
    ).first<Record<string, unknown>>(),
  ]);

  return new Response(
    JSON.stringify(
      {
        at: utcIso(now),
        event: url.pathname.slice(1),
        service: "dead-reckoning-forecast",
        provenance_tier: PROVENANCE_INDEPENDENT,
        ai_competition: {
          roster_version: AI_ROSTER_VERSION,
          roster: AI_ROSTER.map((m) => ({
            slot: m.slot,
            model_id: m.model_id,
            family: m.family,
            prompt_micro_per_1k: m.prompt_micro_per_1k,
            completion_micro_per_1k: m.completion_micro_per_1k,
            max_completion_tokens: m.max_completion_tokens,
          })),
          openrouter_configured: (env.OPENROUTER_API_KEY ?? "").trim().length > 16,
          kill_switch: (env.DR_AI_KILL_SWITCH ?? "0").trim() === "1",
          daily_budget_usd: Number(env.DR_AI_BUDGET_USD_DAY ?? "0"),
          budget: budgetView(aiBudget),
          rounds: aiRounds ?? {},
          last_round: aiLast ?? null,
          model_health: aiModels.results ?? [],
        },
        controls: {
          kill_switch: (env.DR_KILL_SWITCH ?? "0").trim() === "1",
          allow_licensed_forecasting:
            (env.DR_ALLOW_LICENSED_FORECASTING ?? "0").trim() === "1",
          ai_budget_usd_day: Number(env.DR_AI_BUDGET_USD_DAY ?? "0"),
          max_rpc_calls_per_tick: intEnv(env.DR_MAX_RPC_CALLS_PER_TICK, 12, 1, 30),
          max_pools_tracked: intEnv(env.DR_MAX_POOLS_TRACKED, 20, 1, 50),
          rpc_credits_per_tick: intEnv(env.DR_RPC_CREDITS_PER_TICK, 24, 1, 60),
          rpc_daily_credits: intEnv(env.DR_RPC_DAILY_CREDITS, 5_000, 1, 1_000_000),
          rpc_monthly_credits: intEnv(env.DR_RPC_MONTHLY_CREDITS, 100_000, 1, 10_000_000),
          allow_public_rpc_fallback: flag(env.DR_ALLOW_PUBLIC_RPC_FALLBACK, false),
          attest_devnet_enabled: flag(env.DR_ATTEST_DEVNET, true),
          devnet_signer_configured: (env.DR_DEVNET_SIGNER ?? "").trim().length > 0,
          devnet_endpoint_family: deriveDevnetEndpoint({
            configured: env.DR_DEVNET_RPC_URL ?? "",
            mainnetSecret: env.SOLANA_RPC_URL ?? "",
          }).family,
          alert_webhook_configured:
            (env.DR_ALERT_WEBHOOK_URL ?? "").trim().length > 0,
          publication_enabled: flag(env.DR_PUBLICATION_ENABLED, true),
          publication_bucket_bound: Boolean(env.PUBLICATION_R2),
          rpc_endpoint_configured: (env.SOLANA_RPC_URL ?? "").trim().length > 0,
        },
        last_independent_snapshot: lastSnap ? utcIso(lastSnap) : null,
        stale: !lastSnap || now - lastSnap > 1800,
        volumes: counts ?? {},
        models_active: byModel.results,
        resolution_statuses: resStatus.results,
        latest_coverage: latestCov ?? null,
        independent_ecology: await collectIndependentEcologySummary(env.FORECAST_DB, now),
        horizons: {
          multi_horizon_prompt_version: AI_MULTI_HORIZON_PROMPT_VERSION,
          schedules: HORIZON_SCHEDULES,
          target_definitions: TARGET_DEFINITIONS,
          cohorts: (
            await env.FORECAST_DB.prepare(
              `SELECT f.feature_version, c.horizon_hours, c.target,
                      count(DISTINCT c.round_id) AS rounds,
                      count(*) AS challenges,
                      sum(CASE WHEN r.challenge_id IS NOT NULL THEN 1 ELSE 0 END) AS resolved
                 FROM forecast_challenges c
                 JOIN forecast_rounds f ON f.round_id = c.round_id
                 LEFT JOIN forecast_resolutions r ON r.challenge_id = c.challenge_id
                GROUP BY 1, 2, 3 ORDER BY 2, 1, 3`,
            ).all()
          ).results,
        },
        transaction_coverage: await readCoverageDiagnostics(env.FORECAST_DB, now),
        attestation_lifecycle: await readAttestationDiagnostics(env.FORECAST_DB),
        latest_commitment: latestCommit ?? null,
        rpc_24h: rpcRes.results,
        rpc_budget: {
          credits_used_day: metrics.creditsUsedDay,
          daily_budget: metrics.dailyBudget,
          credits_used_month: metrics.creditsUsedMonth,
          monthly_budget: metrics.monthlyBudget,
          buckets: rpcUsage.results,
          endpoints: endpoints.results,
        },
        missingness: {
          windows_observed_24h: metrics.windowsObserved24h,
          windows_expected_24h: metrics.windowsExpected24h,
          missing_windows_24h: metrics.missingWindows24h,
          failed_windows_6h: metrics.failedWindows6h,
          overdue_challenges: metrics.overdueChallenges,
        },
        attestations: attestations.results,
        publication: publication.results,
        alerts: alerts.results,
        alert_status: metrics,
      },
      null,
      2,
    ),
    { status: 200, headers },
  );
}

export default {
  async scheduled(
    _controller: ScheduledController,
    env: ForecastEnv,
    _ctx: ExecutionContext,
  ): Promise<void> {
    const out = await runForecastTick(env);
    console.log(JSON.stringify({ at: utcIso(Date.now() / 1000), event: "forecast_tick", ...out }));
  },
  async fetch(request: Request, env: ForecastEnv): Promise<Response> {
    return handleForecastFetch(request, env);
  },
};
