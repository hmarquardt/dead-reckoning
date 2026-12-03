/**
 * Provider-governed Solana JSON-RPC client for independent PumpSwap evidence collection.
 *
 * Phase 3.5 governance invariants:
 *   - The authenticated provider endpoint is supplied ONLY through an encrypted Worker secret
 *     (`SOLANA_RPC_URL`). No plaintext Wrangler variable, template default, log line, or
 *     publication artifact ever carries it.
 *   - Every request is charged a *weighted* provider credit (Helius-compatible weights) against a
 *     per-tick, per-UTC-day and per-UTC-month budget that is persisted in D1.
 *   - Requests are paced to respect the provider's per-second rate limit.
 *   - Known-blocked public/keyless endpoints are refused by policy, and any endpoint that answers
 *     `403`/`429` earns a persisted circuit-breaker cooldown so a later tick does not retry it.
 */

export const PUBLIC_RPC_HOSTS: ReadonlySet<string> = new Set([
  "solana-rpc.publicnode.com",
  "api.mainnet-beta.solana.com",
  "api.devnet.solana.com",
  "rpc.ankr.com",
  "solana.llamarpc.com",
]);

/**
 * Weighted credit cost per JSON-RPC method, aligned with the conservative end of Helius' published
 * credit schedule. Unknown methods are charged the default weight so a new call site can never
 * silently exceed the budget.
 */
export const CREDIT_WEIGHTS: Readonly<Record<string, number>> = {
  getGenesisHash: 1,
  getBalance: 1,
  getBlockTime: 1,
  getEpochInfo: 1,
  getLatestBlockhash: 1,
  getMultipleAccounts: 1,
  getSignatureStatuses: 1,
  getSignaturesForAddress: 1,
  getSlot: 1,
  getTransaction: 1,
  sendTransaction: 1,
  simulateTransaction: 1,
  getAccountInfo: 1,
  getProgramAccounts: 10,
  getProgramAccountsV2: 1,
  // Provider extensions. Helius publishes getTransactionsForAddress at 10+ credits,
  // metered by returned results, and getTransfersByAddress at 10; charging the floor
  // keeps the budget conservative for the calls we actually make.
  getTransactionsForAddress: 10,
  getTransfersByAddress: 10,
};
export const DEFAULT_CREDIT_WEIGHT = 5;
export const ENDPOINT_FAILURE_BLOCK_THRESHOLD = 3;

export function methodCreditWeight(method: string): number {
  return CREDIT_WEIGHTS[method] ?? DEFAULT_CREDIT_WEIGHT;
}

export function endpointHost(url: string): string {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:") {
    throw new Error("rpc_endpoint_must_be_https");
  }
  return parsed.host.toLowerCase();
}

/** Marker used by callers to stop issuing work cleanly instead of retrying a governed limit. */
export class RpcBudgetError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.name = "RpcBudgetError";
    this.reason = reason;
  }
}

export class RpcUnavailableError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.name = "RpcUnavailableError";
    this.reason = reason;
  }
}

export type FetchLike = typeof fetch;

export interface RpcClientOptions {
  db: D1Database;
  urls: string[];
  now: number;
  maxCallsPerTick: number;
  creditsPerTick: number;
  dailyCredits: number;
  monthlyCredits: number;
  maxCallsPerSecond: number;
  allowPublicHosts: boolean;
  cooldownSeconds: number;
  fetchImpl: FetchLike;
}

export interface RpcClientStats {
  calls: number;
  credits: number;
  creditsLimit: number;
  throttled: number;
  failures: number;
  blockedSkipped: number;
  endpointHost: string | null;
  permittedHosts: string[];
  budgetExhausted: string | null;
  lastStatus: string;
}

export interface RpcClient {
  call(method: string, params: unknown[]): Promise<Record<string, unknown>>;
  stats(): RpcClientStats;
  remainingCredits(): number;
}

interface EndpointState {
  blockedUntil: number;
  consecutiveFailures: number;
}

function utcDayBucket(now: number): string {
  return `day:${new Date(now * 1000).toISOString().slice(0, 10)}`;
}

function utcMonthBucket(now: number): string {
  return `month:${new Date(now * 1000).toISOString().slice(0, 7)}`;
}

async function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, Math.min(ms, 1_000)));
}

/**
 * Build a bounded, provider-governed RPC client.
 *
 * `opts.urls` must already be filtered to permitted endpoints. A client with no permitted endpoint
 * raises `RpcUnavailableError` on first use rather than silently falling back to a blocked host.
 */
export async function createRpcClient(opts: RpcClientOptions): Promise<RpcClient> {
  const urls: { url: string; host: string }[] = [];
  for (const raw of opts.urls) {
    const url = (raw ?? "").trim();
    if (url.length === 0) continue;
    let host: string;
    try {
      host = endpointHost(url);
    } catch {
      continue;
    }
    if (!opts.allowPublicHosts && PUBLIC_RPC_HOSTS.has(host)) continue;
    if (!urls.some((u) => u.host === host)) urls.push({ url, host });
  }

  const stats: RpcClientStats = {
    calls: 0,
    credits: 0,
    creditsLimit: 0,
    throttled: 0,
    failures: 0,
    blockedSkipped: 0,
    endpointHost: null,
    permittedHosts: urls.map((u) => u.host),
    budgetExhausted: urls.length === 0 ? "no_permitted_endpoint" : null,
    lastStatus: "idle",
  };

  const endpointState = new Map<string, EndpointState>();
  if (urls.length > 0) {
    const rows = await opts.db
      .prepare("SELECT host, blocked_until, consecutive_failures FROM indep_rpc_endpoint_state")
      .all<{ host: string; blocked_until: number; consecutive_failures: number }>();
    for (const row of rows.results) {
      endpointState.set(String(row.host).toLowerCase(), {
        blockedUntil: Number(row.blocked_until ?? 0),
        consecutiveFailures: Number(row.consecutive_failures ?? 0),
      });
    }
  }

  const dayBucket = utcDayBucket(opts.now);
  const monthBucket = utcMonthBucket(opts.now);
  const usageRows = await opts.db
    .prepare("SELECT bucket, credits FROM indep_rpc_usage WHERE bucket IN (?1, ?2)")
    .bind(dayBucket, monthBucket)
    .all<{ bucket: string; credits: number }>();
  let usedDay = 0;
  let usedMonth = 0;
  for (const row of usageRows.results) {
    if (row.bucket === dayBucket) usedDay = Number(row.credits ?? 0);
    if (row.bucket === monthBucket) usedMonth = Number(row.credits ?? 0);
  }

  if (stats.budgetExhausted === null) {
    if (usedDay >= opts.dailyCredits) stats.budgetExhausted = "daily_credit_budget_exhausted";
    else if (usedMonth >= opts.monthlyCredits) {
      stats.budgetExhausted = "monthly_credit_budget_exhausted";
    }
  }

  const creditsLimit = Math.max(
    0,
    Math.min(
      opts.creditsPerTick,
      Math.max(0, opts.dailyCredits - usedDay),
      Math.max(0, opts.monthlyCredits - usedMonth),
    ),
  );
  stats.creditsLimit = creditsLimit;

  let activeIdx = 0;
  const callTimestamps: number[] = [];

  async function recordEndpoint(
    host: string,
    ok: boolean,
    status: string,
    error: string | null,
  ): Promise<void> {
    const prev = endpointState.get(host) ?? { blockedUntil: 0, consecutiveFailures: 0 };
    const failures = ok ? 0 : prev.consecutiveFailures + 1;
    const immediate = status === "403" || status === "429";
    const shouldBlock = !ok && (immediate || failures >= ENDPOINT_FAILURE_BLOCK_THRESHOLD);
    const blockedUntil = ok
      ? 0
      : shouldBlock
        ? opts.now + opts.cooldownSeconds
        : prev.blockedUntil;
    endpointState.set(host, { blockedUntil, consecutiveFailures: failures });
    await opts.db
      .prepare(
        `INSERT INTO indep_rpc_endpoint_state
           (host, last_status, consecutive_failures, blocked_until, last_error, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(host) DO UPDATE SET
           last_status = excluded.last_status,
           consecutive_failures = excluded.consecutive_failures,
           blocked_until = excluded.blocked_until,
           last_error = excluded.last_error,
           updated_at = excluded.updated_at`,
      )
      .bind(host, status, failures, blockedUntil, error, opts.now)
      .run();
  }

  async function persistCredits(weight: number): Promise<void> {
    await opts.db.batch([dayBucket, monthBucket].map(bucket => opts.db
        .prepare(
          `INSERT INTO indep_rpc_usage (bucket, credits, calls, updated_at)
           VALUES (?1, ?2, 1, ?3)
           ON CONFLICT(bucket) DO UPDATE SET
             credits = credits + excluded.credits,
             calls = calls + 1,
             updated_at = excluded.updated_at`,
        )
        .bind(bucket, weight, opts.now)));
  }

  async function call(method: string, params: unknown[]): Promise<Record<string, unknown>> {
    if (stats.budgetExhausted !== null) {
      throw new RpcBudgetError(stats.budgetExhausted);
    }
    const weight = methodCreditWeight(method);
    if (stats.credits + weight > creditsLimit) {
      stats.budgetExhausted = "tick_credit_budget_exhausted";
      throw new RpcBudgetError(stats.budgetExhausted);
    }
    if (stats.calls >= opts.maxCallsPerTick) {
      stats.budgetExhausted = "tick_call_budget_exhausted";
      throw new RpcBudgetError(stats.budgetExhausted);
    }

    // Pace requests to the provider's published per-second allowance.
    let nowMs = Date.now();
    while (callTimestamps.length > 0 && nowMs - callTimestamps[0] > 1_000) {
      callTimestamps.shift();
    }
    if (callTimestamps.length >= opts.maxCallsPerSecond) {
      stats.throttled += 1;
      await sleepMs(1_000 - (nowMs - callTimestamps[0]) + 5);
      callTimestamps.shift();
      nowMs = Date.now();
    }
    callTimestamps.push(nowMs);

    let lastErr: Error | null = null;
    let attempted = 0;
    for (let offset = 0; offset < urls.length; offset++) {
      const idx = (activeIdx + offset) % urls.length;
      const { url, host } = urls[idx];
      const state = endpointState.get(host);
      if (state && state.blockedUntil >= opts.now) {
        stats.blockedSkipped += 1;
        continue;
      }
      if (stats.calls >= opts.maxCallsPerTick || stats.credits + weight > creditsLimit) {
        stats.budgetExhausted = "tick_budget_exhausted_mid_call";
        break;
      }
      attempted += 1;
      stats.calls += 1;
      const t0 = Date.now();
      let status = "transport";
      await persistCredits(weight);
      stats.credits += weight;
      try {
        const res = await opts.fetchImpl(url, {
          method: "POST",
          redirect: "manual",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": "DeadReckoningObservatory/1.0",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: stats.calls, method, params }),
        });
        status = String(res.status);
        if (!res.ok) {
          lastErr = new Error(`rpc_http_${res.status}`);
          if (res.status === 403 || res.status === 429) stats.throttled += 1;
          stats.failures += 1;
          await recordEndpoint(host, false, status, lastErr.message);
          continue;
        }
        const body = (await res.json()) as Record<string, unknown>;
        if (body.error) {
          status = "rpc_error";
          lastErr = new Error("rpc_error");
          stats.failures += 1;
          await recordEndpoint(host, false, status, lastErr.message);
          continue;
        }
        await recordEndpoint(host, true, status, null);
        activeIdx = idx;
        stats.endpointHost = host;
        stats.lastStatus = status;

        return body;
      } catch {
        lastErr = new Error("rpc_transport_failure");
        stats.failures += 1;
        await recordEndpoint(host, false, status, lastErr.message);
      } finally {
        await opts.db
          .prepare(
            `INSERT INTO indep_rpc_ledger
               (at, method, status, latency_ms, credits, endpoint_host)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
          )
          .bind(
            opts.now,
            method,
            status,
            Date.now() - t0,
            weight,
            host,
          )
          .run();
      }
    }

    if (attempted === 0) {
      stats.budgetExhausted = "all_endpoints_blocked";
      throw new RpcUnavailableError("all_endpoints_blocked");
    }
    throw new RpcUnavailableError(lastErr?.message ?? "rpc_unavailable");
  }

  return {
    call,
    stats: () => ({ ...stats, permittedHosts: [...stats.permittedHosts] }),
    remainingCredits: () => Math.max(0, creditsLimit - stats.credits),
  };
}

