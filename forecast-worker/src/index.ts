/**
 * Dead Reckoning Dedicated Forecasting & Independent Solana Evidence Worker.
 *
 * Strictly isolated from dead-reckoning-ingest:
 *   - Dedicated D1 database (dead-reckoning-forecast) with ZERO CoinGecko bindings or secrets.
 *   - Kill switch (DR_KILL_SWITCH), licensed-data gate (DR_ALLOW_LICENSED_FORECASTING=0),
 *     atomic concurrency lease, bounded RPC & challenge budgets, and protected /health + /diagnostics.
 */

import { createRpcClient } from "./rpc.ts";
import {
  DEVNET_RPC_URL,
  attestDevnetCommitment,
  deriveDevnetEndpoint,
  parseDevnetSignerSecret,
} from "./attestation.ts";
import {
  resolveMaturedIndependentChallenges,
  runIndependentForecastRound,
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
}

function flag(env: string | undefined, fallback = false): boolean {
  const v = (env ?? "").trim();
  if (v === "") return fallback;
  return v === "1" || v.toLowerCase() === "true";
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

async function publishIndependentSnapshot(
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
    `SELECT round_id, merkle_root, leaf_count, memo_payload, cluster, tx_signature,
            finalized_slot, block_time, verified
     FROM forecast_commitments ORDER BY created_at DESC LIMIT 12`,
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

    let obs: Awaited<ReturnType<typeof runIndependentPumpSwapTick>> | null = null;
    let observationError: string | null = null;
    try {
      obs = await runIndependentPumpSwapTick({
        db: env.FORECAST_DB,
        rpcUrls,
        slot,
        now,
        receiptClock: nowFn,
        maxRpcCalls: maxRpc,
        creditsPerTick: rpcCreditsPerTick,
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

    const resolved = await resolveMaturedIndependentChallenges(env.FORECAST_DB, now);
    const round = await runIndependentForecastRound(
      env.FORECAST_DB,
      slot,
      nowFn(),
      maxChallenges,
      nowFn,
    );

    let attestation: Awaited<ReturnType<typeof attestDevnetCommitment>> | null = null;
    let attestationEndpointFamily = "disabled";
    if (flag(env.DR_ATTEST_DEVNET, true)) {
      try {
        const devnetEndpoint = deriveDevnetEndpoint({
          configured: env.DR_DEVNET_RPC_URL ?? "",
          mainnetSecret: env.SOLANA_RPC_URL ?? "",
        });
        attestationEndpointFamily = devnetEndpoint.family;
        const devnetClient = await createRpcClient({
          db: env.FORECAST_DB, urls: [devnetEndpoint.url], now: nowFn(),
          maxCallsPerTick: 9, creditsPerTick: 9, dailyCredits, monthlyCredits,
          maxCallsPerSecond, allowPublicHosts: true, cooldownSeconds,
          fetchImpl: deps?.fetchImpl ?? ((...args) => fetch(...args)),
        });
        attestation = await attestDevnetCommitment({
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
          cooldownSeconds: intEnv(env.DR_DEVNET_ATTEST_COOLDOWN_S, 900, 60, 86_400),
        });
      } catch (err) {
        attestation = {
          attempted: false,
          skipped_reason: err instanceof Error ? err.message : String(err),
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
      resolution: resolved,
      forecast_round: round,
      attestation: { ...(attestation ?? {}), endpoint_family: attestationEndpointFamily },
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

  if (request.method !== "GET") {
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

  const url = new URL(request.url);
  if (url.pathname !== "/health" && url.pathname !== "/diagnostics") {
    return new Response(JSON.stringify({ error: "not_found" }), {
      status: 404,
      headers,
    });
  }

  const now = nowFn();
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

  return new Response(
    JSON.stringify(
      {
        at: utcIso(now),
        event: url.pathname.slice(1),
        service: "dead-reckoning-forecast",
        provenance_tier: PROVENANCE_INDEPENDENT,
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
