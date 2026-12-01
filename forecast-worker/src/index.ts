/**
 * Dead Reckoning Dedicated Forecasting & Independent Solana Evidence Worker.
 *
 * Strictly isolated from dead-reckoning-ingest:
 *   - Dedicated D1 database (dead-reckoning-forecast) with ZERO CoinGecko bindings or secrets.
 *   - Kill switch (DR_KILL_SWITCH), licensed-data gate (DR_ALLOW_LICENSED_FORECASTING=0),
 *     atomic concurrency lease, bounded RPC & challenge budgets, and protected /health + /diagnostics.
 */

import {
  resolveMaturedIndependentChallenges,
  runIndependentForecastRound,
  sha256,
} from "./forecast_engine.ts";
import {
  type FetchLike,
  PROVENANCE_INDEPENDENT,
  SLOT,
  runIndependentPumpSwapTick,
} from "./pumpswap.ts";

export interface ForecastEnv {
  FORECAST_DB: D1Database;
  SOLANA_RPC_URL?: string;
  SOLANA_RPC_FALLBACK_URL?: string;
  DR_KILL_SWITCH?: string;
  DR_ALLOW_LICENSED_FORECASTING?: string;
  DR_MAX_RPC_CALLS_PER_TICK?: string;
  DR_MAX_POOLS_TRACKED?: string;
  DR_MAX_CHALLENGES_PER_ROUND?: string;
  DR_AI_BUDGET_USD_DAY?: string;
  DR_FORECAST_TOKEN?: string;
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

async function releaseForecastLease(db: D1Database, now: number): Promise<void> {
  await db
    .prepare("UPDATE forecast_lease SET expires_at = ?1, updated_at = ?1 WHERE id = 1")
    .bind(now)
    .run();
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

  const locked = await acquireForecastLease(env.FORECAST_DB, "dead-reckoning-forecast", now, 120);
  if (!locked) {
    return { ran: false, reason: "writer_busy", slot };
  }

  try {
    const rpcUrls = [
      (env.SOLANA_RPC_URL ?? "https://solana-rpc.publicnode.com").trim(),
      (env.SOLANA_RPC_FALLBACK_URL ?? "https://api.mainnet-beta.solana.com").trim(),
    ].filter((u) => u.length > 0);
    const maxRpc = intEnv(env.DR_MAX_RPC_CALLS_PER_TICK, 12, 1, 30);
    const maxPools = intEnv(env.DR_MAX_POOLS_TRACKED, 20, 1, 50);
    const maxChallenges = intEnv(env.DR_MAX_CHALLENGES_PER_ROUND, 10, 1, 25);

    const obs = await runIndependentPumpSwapTick(
      env.FORECAST_DB,
      rpcUrls,
      slot,
      now,
      maxRpc,
      maxPools,
      deps?.fetchImpl,
    );
    const resolved = await resolveMaturedIndependentChallenges(env.FORECAST_DB, now);
    const round = await runIndependentForecastRound(
      env.FORECAST_DB,
      slot,
      now,
      maxChallenges,
    );
    return {
      ran: true,
      slot,
      provenance_tier: PROVENANCE_INDEPENDENT,
      observation: obs,
      resolution: resolved,
      forecast_round: round,
    };
  } finally {
    await releaseForecastLease(env.FORECAST_DB, nowFn());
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
         (SELECT count(*) FROM forecast_commitments) AS commitments`,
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
        },
        last_independent_snapshot: lastSnap ? utcIso(lastSnap) : null,
        stale: !lastSnap || now - lastSnap > 1800,
        volumes: counts ?? {},
        models_active: byModel.results,
        resolution_statuses: resStatus.results,
        latest_coverage: latestCov ?? null,
        latest_commitment: latestCommit ?? null,
        rpc_24h: rpcRes.results,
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
