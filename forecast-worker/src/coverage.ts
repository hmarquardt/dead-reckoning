/**
 * Bounded transaction coverage for swap-activity outcomes (Phase 5.2, txcov/v1).
 *
 * The prospective question for `swap_activity_persists` is "did this pool execute at
 * least one qualified swap inside [origin, origin+horizon]?". A swap witness answers
 * it positively. A *negative* answer requires that no qualifying swap exists, which
 * only a complete transaction sweep can establish. A successful empty page proves
 * nothing on its own: `getSignaturesForAddress` returns newest-first with a limit, so
 * a short page says only that nothing was returned *above the cursor*.
 *
 * Coverage is a state machine over an explicit finalized interval:
 *
 *   partial  - sweeping; `cursor_before` is the durable pagination cursor
 *   complete - the cursor crossed the window start and every in-window signature was
 *              fetched and classified with no gaps
 *   failed / unsupported_version - the sweep cannot be trusted; resolution stays censored
 *
 * Every signature is classified once and persisted in `indep_coverage_signatures`, so
 * overlapping forecast windows reuse the same paid evidence. The lane spends only
 * credits the collection lane did not use: it shares the tick's RpcClient, so
 * per-tick call/credit caps and the daily/monthly ceilings apply unchanged.
 */

import type { D1Database } from "@cloudflare/workers-types";
import { classifyPumpSwapTx } from "./pumpswap.ts";
import type { RpcClient } from "./rpc.ts";
import { RpcBudgetError } from "./rpc.ts";
import { sha256Hex } from "./forecast_engine.ts";

export const COVERAGE_PROTOCOL = "txcov/v1";
export const COVERAGE_METHOD = "getSignaturesForAddress+getTransaction";
/** Provider maximum page size for getSignaturesForAddress. */
export const COVERAGE_PAGE_LIMIT = 1000;
export const COVERAGE_MAX_PAGES_PER_WINDOW = 3;
/** A window is only final once the provider can no longer add finalized entries. */
export const COVERAGE_FINALITY_MARGIN = 300;
/** How long an in-progress sweep may hold a challenge open before it is censored. */
export const COVERAGE_DEFER_SECONDS = 7_200;

export interface CoverageTarget {
  pool: string;
  window_start: number;
  window_end: number;
  challenges: number;
  due_at: number;
}

export interface CoverageOptions {
  db: D1Database;
  /** Shared with the collection lane: leftover tick capacity only. */
  client: RpcClient;
  now: number;
  receiptClock?: () => number;
  maxWindows: number;
  maxTxs: number;
  /** Credits held back so forecasting/attestation cannot be starved. */
  reserveCredits?: number;
}

export interface CoverageResult {
  windows_planned: number;
  windows_touched: number;
  pages: number;
  signatures_seen: number;
  txs_fetched: number;
  swaps_found: number;
  windows_completed: number;
  windows_unsupported: number;
  gaps: number;
  credits_spent: number;
  stopped: string | null;
}

/**
 * Windows needed to resolve challenges that have matured but are still unresolved.
 * Ordered by the earliest maturity time, so the cheapest-to-close evidence first.
 */
export async function planCoverageWindows(
  db: D1Database,
  now: number,
  limit: number,
  featureVersion: string,
): Promise<CoverageTarget[]> {
  const res = await db
    .prepare(
      `SELECT c.subject_id AS pool, c.origin_utc AS window_start,
              c.origin_utc + c.horizon_hours * 3600 AS window_end,
              count(*) AS challenges,
              min(c.origin_utc + c.horizon_hours * 3600 + 1200) AS due_at
         FROM forecast_challenges c
         JOIN forecast_rounds f ON f.round_id = c.round_id
         LEFT JOIN forecast_resolutions r ON r.challenge_id = c.challenge_id
         LEFT JOIN indep_coverage_windows w
                ON w.pool = c.subject_id AND w.window_start = c.origin_utc
               AND w.window_end = c.origin_utc + c.horizon_hours * 3600
               AND w.protocol = ?1
        WHERE r.challenge_id IS NULL
          AND c.target = 'swap_activity_persists'
          AND f.feature_version = ?2
          -- Sweeping starts a short finality margin after the window closes, which
          -- gives the lane several ticks of lead time before the challenge matures.
          AND c.origin_utc + c.horizon_hours * 3600 + ?5 <= ?3
          AND (w.status IS NULL OR w.status IN ('partial', 'failed'))
        GROUP BY c.subject_id, c.origin_utc, c.horizon_hours
        ORDER BY due_at ASC, c.subject_id ASC
        LIMIT ?4`,
    )
    .bind(COVERAGE_PROTOCOL, featureVersion, now, limit, COVERAGE_FINALITY_MARGIN)
    .all<CoverageTarget>();
  return res.results ?? [];
}

function isUnsupportedVersion(message: string): boolean {
  return /transaction version|unsupported version|failed to deserialize/i.test(message);
}

interface WindowRow {
  status: string;
  cursor_before: string | null;
  pages: number;
  signatures_seen: number;
  signatures_in_window: number;
  txs_fetched: number;
  swaps_found: number;
  gaps: number;
  opened_at: number | null;
}

export async function runTransactionCoverage(opts: CoverageOptions): Promise<CoverageResult> {
  const { db, client, now } = opts;
  const receiptClock = opts.receiptClock ?? (() => now);
  const reserve = Math.max(0, opts.reserveCredits ?? 0);
  const stats: CoverageResult = {
    windows_planned: 0, windows_touched: 0, pages: 0, signatures_seen: 0,
    txs_fetched: 0, swaps_found: 0, windows_completed: 0, windows_unsupported: 0,
    gaps: 0, credits_spent: 0, stopped: null,
  };
  const creditsAtStart = client.stats().credits;
  let txsBudget = Math.max(0, opts.maxTxs);

  let targets: CoverageTarget[] = [];
  try {
    targets = await planCoverageWindows(db, now, opts.maxWindows, "independent/v2.0");
  } catch {
    stats.stopped = "plan_failed";
    return stats;
  }
  stats.windows_planned = targets.length;

  for (const target of targets) {
    if (client.remainingCredits() <= reserve) {
      stats.stopped = "coverage_credit_reserve_reached";
      break;
    }
    const existing = await db
      .prepare(
        `SELECT status, cursor_before, pages, signatures_seen, signatures_in_window,
                txs_fetched, swaps_found, gaps, opened_at
           FROM indep_coverage_windows
          WHERE pool = ?1 AND window_start = ?2 AND window_end = ?3 AND protocol = ?4`,
      )
      .bind(target.pool, target.window_start, target.window_end, COVERAGE_PROTOCOL)
      .first<WindowRow>();

    const state = {
      status: existing?.status ?? "partial",
      cursor_before: existing?.cursor_before ?? null,
      pages: Number(existing?.pages ?? 0),
      signatures_seen: 0,
      signatures_in_window: Number(existing?.signatures_in_window ?? 0),
      txs_fetched: Number(existing?.txs_fetched ?? 0),
      swaps_found: Number(existing?.swaps_found ?? 0),
      gaps: 0,
    };
    if (state.status === "complete" || state.status === "unsupported_version") continue;
    stats.windows_touched += 1;

    let lastError = "";
    let unsupported = false;
    let deferred = 0;
    let reachedStart = false;
    let seenThisWindow = 0;
    const inWindow = new Set<string>();
    let pagesThisTick = 0;

    while (pagesThisTick < COVERAGE_MAX_PAGES_PER_WINDOW && !reachedStart) {
      if (client.remainingCredits() <= reserve) {
        stats.stopped = "coverage_credit_reserve_reached";
        break;
      }
      const params: Record<string, unknown> = {
        limit: COVERAGE_PAGE_LIMIT,
        commitment: "finalized",
      };
      if (state.cursor_before) params.before = state.cursor_before;
      let page: Record<string, unknown>[];
      try {
        const resp = await client.call("getSignaturesForAddress", [target.pool, params]);
        page = Array.isArray(resp.result) ? (resp.result as Record<string, unknown>[]) : [];
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        if (err instanceof RpcBudgetError) stats.stopped = err.reason;
        state.gaps += 1;
        stats.gaps += 1;
        break;
      }
      pagesThisTick += 1;
      stats.pages += 1;
      state.pages += 1;
      let lastBlockTime: number | null = null;
      // A short page means the provider holds nothing older for this address. That is
      // only evidence of a swap-free window when the address demonstrably *has* history:
      // an empty response from a misconfigured or wrong address is indistinguishable
      // from a genuine absence of swaps, so it never completes a window on its own.
      if (page.length === 0) {
        if (seenThisWindow > 0) reachedStart = true;
        else lastError = lastError || "no_signature_history_observed";
      }

      for (const entry of page) {
        const signature = typeof entry.signature === "string" ? entry.signature : null;
        if (!signature) continue;
        const blockTime = typeof entry.blockTime === "number" ? entry.blockTime : null;
        const slot = Number(entry.slot);
        stats.signatures_seen += 1;
        seenThisWindow += 1;
        state.signatures_seen += 1;
        if (blockTime !== null) lastBlockTime = blockTime;
        // Without a block time a signature cannot be placed inside a finalized interval,
        // so the window can never be declared complete on this evidence.
        if (blockTime === null) {
          state.gaps += 1;
          stats.gaps += 1;
          lastError = lastError || "signature_without_block_time";
          continue;
        }
        if (blockTime <= target.window_start) {
          reachedStart = true;
          break;
        }
        if (blockTime > target.window_end) continue;
        inWindow.add(signature);
        // A failed transaction cannot carry a qualifying swap instruction.
        if (entry.err !== null && entry.err !== undefined) continue;

        const seen = await db
          .prepare(
            "SELECT classification FROM indep_coverage_signatures WHERE pool = ?1 AND signature = ?2",
          )
          .bind(target.pool, signature)
          .first<{ classification: string }>();
        if (seen) {
          if (seen.classification === "unsupported_version") {
            unsupported = true;
            state.gaps += 1;
            stats.gaps += 1;
            continue;
          }
          // Settled classifications are reused (this is what makes overlapping windows
          // cheap). `deferred` and `error` are retried on a later tick.
          if (seen.classification === "swap" || seen.classification === "non_swap") continue;
        }
        if (txsBudget <= 0 || client.remainingCredits() <= reserve) {
          // Defer: the signature stays unclassified, so the window stays partial and the
          // outcome stays censored until the sweep can finish.
          deferred += 1;
          lastError = lastError || "transaction_budget_deferred";
          await db
            .prepare(
              `INSERT OR IGNORE INTO indep_coverage_signatures
                 (pool, signature, block_time, finalized_slot, classification, detail,
                  first_window_start, first_window_end, observed_at)
               VALUES (?1,?2,?3,?4,'deferred',?5,?6,?7,?8)`,
            )
            .bind(target.pool, signature, blockTime, Number.isSafeInteger(slot) ? slot : null,
              "transaction_budget_deferred", target.window_start, target.window_end, now)
            .run();
          continue;
        }
        let classification = "error";
        let detail = "";
        try {
          const txResp = await client.call("getTransaction", [
            signature,
            { encoding: "jsonParsed", maxSupportedTransactionVersion: 1, commitment: "finalized" },
          ]);
          txsBudget -= 1;
          state.txs_fetched += 1;
          stats.txs_fetched += 1;
          const swap = classifyPumpSwapTx(txResp.result).find(
            (e) => e.pool === target.pool && (e.kind === "buy" || e.kind === "sell"),
          );
          if (swap) {
            classification = "swap";
            state.swaps_found += 1;
            stats.swaps_found += 1;
            await db
              .prepare(
                `INSERT OR IGNORE INTO indep_swap_witnesses
                   (pool, signature, block_time, finalized_slot, received)
                 VALUES (?1,?2,?3,?4,?5)`,
              )
              .bind(target.pool, signature, swap.blockTime ?? blockTime, swap.slot, receiptClock())
              .run();
          } else {
            classification = "non_swap";
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          detail = message.slice(0, 200);
          if (isUnsupportedVersion(message)) {
            classification = "unsupported_version";
            unsupported = true;
            stats.windows_unsupported += 1;
          }
          state.gaps += 1;
          stats.gaps += 1;
          lastError = detail;
          if (err instanceof RpcBudgetError) stats.stopped = err.reason;
        }
        await db
          .prepare(
            `INSERT INTO indep_coverage_signatures
               (pool, signature, block_time, finalized_slot, classification, detail,
                first_window_start, first_window_end, observed_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)
             ON CONFLICT(pool, signature) DO UPDATE SET
               classification = excluded.classification, detail = excluded.detail,
               block_time = excluded.block_time, finalized_slot = excluded.finalized_slot`,
          )
          .bind(
            target.pool, signature, blockTime,
            Number.isSafeInteger(slot) ? slot : null,
            classification, detail, target.window_start, target.window_end, now,
          )
          .run();
      }

      if (lastBlockTime !== null && lastBlockTime <= target.window_start) {
        reachedStart = true;
      }
      const oldest = page[page.length - 1];
      const oldestSig = typeof oldest?.signature === "string" ? oldest.signature : null;
      // An empty page changes nothing about the cursor and never completes the window
      // by itself; only an established history plus an exhausted page does (above).
      if (oldestSig) state.cursor_before = oldestSig;
      else if (seenThisWindow > 0) reachedStart = true;
    }

    state.signatures_in_window = Math.max(state.signatures_in_window, inWindow.size);
    const complete = reachedStart && state.gaps === 0 && deferred === 0 && !unsupported;
    if (complete) {
      state.status = "complete";
      stats.windows_completed += 1;
    } else if (unsupported) {
      state.status = "unsupported_version";
    } else if (state.gaps > 0) {
      state.status = "failed";
    } else {
      state.status = "partial";
    }
    const digest = await sha256Hex(
      [COVERAGE_PROTOCOL, target.pool, String(target.window_start), String(target.window_end),
        String(state.signatures_in_window), String(state.swaps_found), state.status].join("|"),
    );
    await db
      .prepare(
        `INSERT INTO indep_coverage_windows
           (pool, window_start, window_end, protocol, method, status, cursor_before,
            cursor_block_time, pages, signatures_seen, signatures_in_window, txs_fetched,
            swaps_found, gaps, last_error, evidence_digest, opened_at, closed_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,NULL,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17)
         ON CONFLICT(pool, window_start, window_end, protocol) DO UPDATE SET
           status = excluded.status,
           cursor_before = excluded.cursor_before,
           pages = excluded.pages,
           signatures_seen = excluded.signatures_seen,
           signatures_in_window = excluded.signatures_in_window,
           txs_fetched = excluded.txs_fetched,
           swaps_found = excluded.swaps_found,
           gaps = excluded.gaps,
           last_error = excluded.last_error,
           evidence_digest = excluded.evidence_digest,
           closed_at = excluded.closed_at`,
      )
      .bind(
        target.pool, target.window_start, target.window_end, COVERAGE_PROTOCOL, COVERAGE_METHOD,
        state.status, state.cursor_before, state.pages,
        state.signatures_seen, state.signatures_in_window, state.txs_fetched, state.swaps_found,
        state.gaps, lastError.slice(0, 200), digest, existing?.opened_at ?? now,
        state.status === "complete" ? now : null,
      )
      .run();

    if (stats.stopped !== null) break;
  }

  stats.credits_spent = client.stats().credits - creditsAtStart;
  return stats;
}

/** Keys-only description of a provider response, so a wrong shape is visible. */
function describeShape(value: unknown): string {
  if (Array.isArray(value)) {
    const first = value[0];
    return JSON.stringify({
      kind: "array",
      length: value.length,
      item_keys: first && typeof first === "object" ? Object.keys(first).slice(0, 12) : [],
    });
  }
  if (value && typeof value === "object") {
    const keys = Object.keys(value).slice(0, 12);
    const firstArray = keys.find((k) => Array.isArray((value as Record<string, unknown>)[k]));
    return JSON.stringify({
      kind: "object",
      keys,
      first_array: firstArray ?? null,
      first_array_length: firstArray
        ? ((value as Record<string, unknown[]>)[firstArray] as unknown[]).length
        : null,
    });
  }
  return JSON.stringify({ kind: value === null ? "null" : typeof value });
}

/**
 * Feasibility probe: compare the two candidate collection strategies on a small,
 * deterministically selected sample of monitored pools over the last complete hour.
 *
 * Everything is recorded verbatim, including a provider rejection: an unsupported
 * method is a *finding*, not an error to be hidden. Credits come from the same client
 * and therefore from the same daily ceiling.
 */
export interface ProbeRow {
  method: string;
  pool: string;
  requests: number;
  credits: number;
  latency_ms: number;
  signatures: number;
  in_window: number;
  txs: number;
  swaps: number;
  complete: number;
  error: string;
  pages: number;
  scanned: number;
  shape: string;
}

export async function runCoverageProbe(opts: {
  db: D1Database;
  client: RpcClient;
  now: number;
  pools: number;
  txPerPool: number;
  pages?: number;
}): Promise<{ run_id: string; window: { start: number; end: number }; rows: ProbeRow[] }> {
  const { db, client, now } = opts;
  const end = Math.floor(now / 3600) * 3600;
  const start = end - 3600;
  const sample = await db
    .prepare("SELECT pool FROM indep_pools ORDER BY pool ASC LIMIT ?1")
    .bind(Math.max(1, Math.min(5, opts.pools)))
    .all<{ pool: string }>();
  const pools = (sample.results ?? []).map((r) => r.pool);
  const runId = `probe-${Math.trunc(now)}`;
  const rows: ProbeRow[] = [];

  for (const pool of pools) {
    // --- Method A: standard JSON-RPC, paginated signatures + per-transaction fetch.
    const beforeA = client.stats();
    const t0 = Date.now();
    let signatures = 0;
    let inWindow = 0;
    let txs = 0;
    let swaps = 0;
    let error = "";
    let complete = 0;
    let pagesA = 0;
    try {
      let before: string | null = null;
      for (let p = 0; p < Math.max(1, opts.pages ?? 2); p++) {
        const params: Record<string, unknown> = {
          limit: COVERAGE_PAGE_LIMIT,
          commitment: "finalized",
        };
        if (before) params.before = before;
        const resp = await client.call("getSignaturesForAddress", [pool, params]);
        const page = Array.isArray(resp.result)
          ? (resp.result as Record<string, unknown>[])
          : [];
        pagesA += 1;
        signatures += page.length;
        let oldestBlockTime: number | null = null;
        for (const entry of page) {
          const blockTime = typeof entry.blockTime === "number" ? entry.blockTime : null;
          if (blockTime !== null) oldestBlockTime = blockTime;
          if (blockTime === null || blockTime <= start) continue;
          if (blockTime > end) continue;
          inWindow += 1;
          if (txs >= opts.txPerPool) continue;
          try {
            const txResp = await client.call("getTransaction", [
              String(entry.signature),
              {
                encoding: "jsonParsed",
                maxSupportedTransactionVersion: 1,
                commitment: "finalized",
              },
            ]);
            txs += 1;
            if (classifyPumpSwapTx(txResp.result).some((e) => e.pool === pool)) swaps += 1;
          } catch (err) {
            error = err instanceof Error ? err.message : String(err);
          }
        }
        const oldest = page[page.length - 1];
        before = typeof oldest?.signature === "string" ? oldest.signature : null;
        if (!before) break;
        if (oldestBlockTime !== null && oldestBlockTime <= start) {
          complete = 1;
          break;
        }
      }
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
    const afterA = client.stats();
    rows.push({
      method: "getSignaturesForAddress+getTransaction",
      pool,
      requests: afterA.calls - beforeA.calls,
      credits: afterA.credits - beforeA.credits,
      latency_ms: Date.now() - t0,
      signatures,
      in_window: inWindow,
      txs,
      swaps,
      complete,
      error: error.slice(0, 200),
      pages: pagesA,
      scanned: signatures,
      shape: "",
    });

    // --- Method B: provider-side filtered transaction history (Helius extension).
    const beforeB = client.stats();
    const t1 = Date.now();
    let errorB = "";
    let countB = 0;
    let shapeB = "";
    let swapsB = 0;
    try {
      const resp = await client.call("getTransactionsForAddress", [
        pool,
        {
          limit: Math.max(1, Math.min(100, opts.txPerPool * 10)),
          sortOrder: "desc",
          transactionDetails: "full",
          commitment: "finalized",
          filters: { blockTime: { gte: start, lte: end } },
        },
      ]);
      shapeB = describeShape(resp.result);
      const list = Array.isArray(resp.result)
        ? (resp.result as Record<string, unknown>[])
        : Array.isArray((resp.result as Record<string, unknown>)?.data)
          ? ((resp.result as Record<string, unknown>).data as Record<string, unknown>[])
          : [];
      countB = list.length;
      for (const item of list) {
        const tx = (item.transaction as unknown) ?? item;
        if (classifyPumpSwapTx(tx).some((e) => e.pool === pool)) swapsB += 1;
      }
    } catch (err) {
      errorB = err instanceof Error ? err.message : String(err);
    }
    const afterB = client.stats();
    rows.push({
      method: "getTransactionsForAddress",
      pool,
      requests: afterB.calls - beforeB.calls,
      credits: afterB.credits - beforeB.credits,
      latency_ms: Date.now() - t1,
      signatures: countB,
      in_window: countB,
      txs: countB,
      swaps: swapsB,
      complete: 0,
      error: errorB.slice(0, 200),
      pages: 1,
      scanned: countB,
      shape: shapeB.slice(0, 400),
    });
  }

  for (const row of rows) {
    await db
      .prepare(
        `INSERT OR REPLACE INTO indep_coverage_probes
           (run_id, method, pool, window_start, window_end, requests, credits, latency_ms,
            signatures, in_window, txs, swaps, complete, error, observed_at,
            pages, scanned, shape)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18)`,
      )
      .bind(
        runId, row.method, row.pool, start, end, row.requests, row.credits,
        row.latency_ms, row.signatures, row.in_window, row.txs, row.swaps,
        row.complete, row.error, now, row.pages, row.scanned, row.shape,
      )
      .run();
  }

  return { run_id: runId, window: { start, end }, rows };
}
