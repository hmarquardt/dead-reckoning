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
/** Bounded work per window per tick so one busy pool cannot starve unstarted windows. */
export const COVERAGE_MAX_PAGES_PER_TICK = 1;
export const COVERAGE_MAX_TXS_PER_WINDOW_PER_TICK = 3;
/** Maximum sweep attempts per window before leaving it to expire at deadline. */
export const COVERAGE_MAX_ATTEMPTS_PER_WINDOW = 4;
/** Cooldown before retrying a failed sweep so unstarted/partial windows go first. */
export const COVERAGE_FAILED_RETRY_BACKOFF_S = 900;
/** A window is only final once the provider can no longer add finalized entries. */
export const COVERAGE_FINALITY_MARGIN = 300;
/** Explicit maximum settlement deadline past window end (2h = 8 ticks). */
export const COVERAGE_DEFER_SECONDS = 7_200;
/**
 * Bounded D1 query/batch chunk sizes (well under Cloudflare D1's 100-parameter SQL limit
 * and batch statement ceilings) and per-window deferred-signature persistence cap so a
 * single burst pool can never monopolize a cron tick.
 */
export const COVERAGE_D1_IN_CHUNK = 80;
export const COVERAGE_D1_BATCH_CHUNK = 50;
export const COVERAGE_MAX_DEFERRED_PERSIST_PER_WINDOW_PER_TICK = 100;

export interface CoverageTarget {
  pool: string;
  window_start: number;
  window_end: number;
  challenges: number;
  due_at: number;
  status: string;
  attempts: number;
}

export interface CoverageOptions {
  db: D1Database;
  /** Shared with the collection lane: leftover tick capacity only. */
  client: RpcClient;
  now: number;
  receiptClock?: () => number;
  maxWindows: number;
  maxTxs: number;
  /** Optional per-window tx cap per tick (defaults to COVERAGE_MAX_TXS_PER_WINDOW_PER_TICK). */
  maxTxsPerWindow?: number;
  /** Optional per-window cap on newly persisted deferred signatures per tick. */
  maxDeferredPersistPerWindow?: number;
  /** Credits held back so forecasting/attestation cannot be starved. */
  reserveCredits?: number;
}

export interface CoverageResult {
  windows_enqueued: number;
  windows_short_circuited: number;
  windows_planned: number;
  windows_touched: number;
  pages: number;
  signatures_seen: number;
  txs_fetched: number;
  txs_reused: number;
  swaps_found: number;
  windows_completed: number;
  windows_unsupported: number;
  gaps: number;
  credits_spent: number;
  stopped: string | null;
}

/**
 * Persist durable `planned` rows in `indep_coverage_windows` as soon as any
 * unresolved swap challenge crosses its finality margin (both conventional and
 * AI lanes), before any RPC work begins. This prevents premature censoring
 * solely because a window sat behind others in the tick queue.
 */
export async function enqueueEligibleCoverageWindows(
  db: D1Database,
  now: number,
  featureVersion: string,
): Promise<number> {
  const res = await db
    .prepare(
      `SELECT c.subject_id AS pool,
              c.origin_utc AS window_start,
              c.origin_utc + c.horizon_hours * 3600 AS window_end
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
          AND c.origin_utc + c.horizon_hours * 3600 + ?3 <= ?4
          AND ?4 <= c.origin_utc + c.horizon_hours * 3600 + ?5
          AND w.status IS NULL
        GROUP BY c.subject_id, c.origin_utc, c.horizon_hours`,
    )
    .bind(
      COVERAGE_PROTOCOL,
      featureVersion,
      COVERAGE_FINALITY_MARGIN,
      now,
      COVERAGE_DEFER_SECONDS,
    )
    .all<{ pool: string; window_start: number; window_end: number }>();

  const rows = res.results ?? [];
  if (rows.length === 0) return 0;

  let enqueued = 0;
  for (let i = 0; i < rows.length; i += COVERAGE_D1_BATCH_CHUNK) {
    const chunk = rows.slice(i, i + COVERAGE_D1_BATCH_CHUNK);
    const stmts = chunk.map((row) =>
      db
        .prepare(
          `INSERT OR IGNORE INTO indep_coverage_windows
             (pool, window_start, window_end, protocol, method, status, cursor_before,
              cursor_block_time, pages, signatures_seen, signatures_in_window, txs_fetched,
              swaps_found, gaps, last_error, evidence_digest, opened_at, closed_at,
              attempts, last_touched_at, reached_start, max_settlement_utc)
           VALUES (?1,?2,?3,?4,?5,'planned',NULL,NULL,0,0,0,0,0,0,'',NULL,?6,NULL,0,NULL,0,?7)`,
        )
        .bind(
          row.pool,
          row.window_start,
          row.window_end,
          COVERAGE_PROTOCOL,
          COVERAGE_METHOD,
          now,
          row.window_end + COVERAGE_DEFER_SECONDS,
        ),
    );
    const results = await db.batch(stmts);
    for (const r of results) {
      if (r.meta?.changes === 1) enqueued += 1;
    }
  }
  return enqueued;
}

/**
 * Short-circuit any queued coverage window that already has a qualifying finalized
 * swap witness (from discovery, a prior tick, or an overlapping window) at zero RPC cost.
 */
export async function shortCircuitWitnessedWindows(
  db: D1Database,
  now: number,
  receiptClock: () => number = () => now,
): Promise<number> {
  const pending = await db
    .prepare(
      `SELECT pool, window_start, window_end, signatures_in_window, swaps_found
         FROM indep_coverage_windows
        WHERE protocol = ?1
          AND status IN ('planned', 'partial', 'failed')
          AND (max_settlement_utc IS NULL OR max_settlement_utc >= ?2)`,
    )
    .bind(COVERAGE_PROTOCOL, now)
    .all<{
      pool: string;
      window_start: number;
      window_end: number;
      signatures_in_window: number;
      swaps_found: number;
    }>();

  let shortCircuited = 0;
  for (const w of pending.results ?? []) {
    const witness = await db
      .prepare(
        `SELECT signature, block_time, finalized_slot
           FROM indep_swap_witnesses
          WHERE pool = ?1 AND block_time > ?2 AND block_time <= ?3 AND received <= ?4
          LIMIT 1`,
      )
      .bind(w.pool, w.window_start, w.window_end, now)
      .first<{ signature: string; block_time: number; finalized_slot: number }>();

    let hitSig = witness?.signature ?? null;
    if (!hitSig) {
      // Reuse swap classification persisted by an overlapping coverage window.
      const sigHit = await db
        .prepare(
          `SELECT signature, block_time, finalized_slot
             FROM indep_coverage_signatures
            WHERE pool = ?1 AND classification = 'swap'
              AND block_time > ?2 AND block_time <= ?3
            LIMIT 1`,
        )
        .bind(w.pool, w.window_start, w.window_end)
        .first<{ signature: string; block_time: number; finalized_slot: number | null }>();
      if (sigHit) {
        hitSig = sigHit.signature;
        await db
          .prepare(
            `INSERT OR IGNORE INTO indep_swap_witnesses
               (pool, signature, block_time, finalized_slot, received)
             VALUES (?1,?2,?3,?4,?5)`,
          )
          .bind(
            w.pool,
            sigHit.signature,
            sigHit.block_time,
            sigHit.finalized_slot ?? 0,
            receiptClock(),
          )
          .run();
      }
    }

    if (!hitSig) continue;

    const swapsFound = Math.max(1, Number(w.swaps_found ?? 0));
    const digest = await sha256Hex(
      [
        COVERAGE_PROTOCOL,
        w.pool,
        String(w.window_start),
        String(w.window_end),
        String(Math.max(1, Number(w.signatures_in_window ?? 0))),
        String(swapsFound),
        "witnessed_positive",
      ].join("|"),
    );
    await db
      .prepare(
        `UPDATE indep_coverage_windows
            SET status = 'witnessed_positive',
                swaps_found = ?5,
                last_error = '',
                evidence_digest = ?6,
                last_touched_at = ?7,
                closed_at = ?7
          WHERE pool = ?1 AND window_start = ?2 AND window_end = ?3 AND protocol = ?4`,
      )
      .bind(w.pool, w.window_start, w.window_end, COVERAGE_PROTOCOL, swapsFound, digest, now)
      .run();
    shortCircuited += 1;
  }
  return shortCircuited;
}

/**
 * Windows needed to resolve challenges whose windows are final and unresolved.
 *
 * Priority order prevents starvation:
 *   1. `planned` (unstarted) windows ALWAYS get their initial bounded opportunity first
 *   2. `partial` sweeps next, lowest attempt count first
 *   3. `failed` sweeps last, only after backoff, lowest attempt count first
 * Within each tier, earliest settlement deadline (`due_at`) wins.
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
              min(c.origin_utc + c.horizon_hours * 3600 + 1200) AS due_at,
              coalesce(w.status, 'planned') AS status,
              coalesce(w.attempts, 0) AS attempts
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
          AND c.origin_utc + c.horizon_hours * 3600 + ?5 <= ?3
          AND ?3 <= c.origin_utc + c.horizon_hours * 3600 + ?6
          AND (w.status IS NULL OR w.status IN ('planned', 'partial', 'failed'))
          AND coalesce(w.attempts, 0) < ?7
          AND (
            w.status IS NULL
            OR w.status != 'failed'
            OR w.last_touched_at IS NULL
            OR w.last_touched_at <= ?3 - ?8
          )
        GROUP BY c.subject_id, c.origin_utc, c.horizon_hours
        ORDER BY
          CASE coalesce(w.status, 'planned')
            WHEN 'planned' THEN 0
            WHEN 'partial' THEN 1
            ELSE 2
          END ASC,
          coalesce(w.attempts, 0) ASC,
          due_at ASC,
          c.subject_id ASC
        LIMIT ?4`,
    )
    .bind(
      COVERAGE_PROTOCOL,
      featureVersion,
      now,
      limit,
      COVERAGE_FINALITY_MARGIN,
      COVERAGE_DEFER_SECONDS,
      COVERAGE_MAX_ATTEMPTS_PER_WINDOW,
      COVERAGE_FAILED_RETRY_BACKOFF_S,
    )
    .all<CoverageTarget>();
  return res.results ?? [];
}

function isUnsupportedVersion(message: string): boolean {
  return /transaction version|unsupported version|failed to deserialize/i.test(message);
}

/**
 * Look up persisted classifications for a deduplicated list of signatures using
 * bounded `IN (...)` chunks that stay safely below Cloudflare D1's 100-parameter limit.
 */
export async function lookupSignatureClassifications(
  db: D1Database,
  pool: string,
  signatures: string[],
  chunkSize = COVERAGE_D1_IN_CHUNK,
): Promise<Map<string, string>> {
  const unique = [...new Set(signatures.filter((s) => s.length > 0))];
  const out = new Map<string, string>();
  if (unique.length === 0) return out;
  const boundedChunk = Math.max(1, Math.min(chunkSize, 95));
  for (let i = 0; i < unique.length; i += boundedChunk) {
    const slice = unique.slice(i, i + boundedChunk);
    const placeholders = slice.map((_, idx) => `?${idx + 2}`).join(",");
    const res = await db
      .prepare(
        `SELECT signature, classification
           FROM indep_coverage_signatures
          WHERE pool = ?1 AND signature IN (${placeholders})`,
      )
      .bind(pool, ...slice)
      .all<{ signature: string; classification: string }>();
    for (const row of res.results ?? []) {
      out.set(row.signature, row.classification);
    }
  }
  return out;
}

/**
 * Flush queued D1 statements in bounded `db.batch()` chunks. If any chunk fails,
 * returns `{ ok: false, error }` so callers mark the window failed/incomplete rather
 * than advancing cursors past unpersisted evidence.
 */
async function flushD1Batches(
  db: D1Database,
  statements: D1PreparedStatement[],
  chunkSize = COVERAGE_D1_BATCH_CHUNK,
): Promise<{ ok: boolean; error: string }> {
  if (statements.length === 0) return { ok: true, error: "" };
  const boundedChunk = Math.max(1, Math.min(chunkSize, 100));
  try {
    for (let i = 0; i < statements.length; i += boundedChunk) {
      await db.batch(statements.slice(i, i + boundedChunk));
    }
    return { ok: true, error: "" };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `signature_batch_write_failed:${message.slice(0, 160)}` };
  }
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
  attempts: number | null;
  reached_start: number | null;
  max_settlement_utc: number | null;
}

export async function runTransactionCoverage(opts: CoverageOptions): Promise<CoverageResult> {
  const { db, client, now } = opts;
  const receiptClock = opts.receiptClock ?? (() => now);
  const reserve = Math.max(0, opts.reserveCredits ?? 0);
  const perWindowTxCap = Math.max(
    1,
    opts.maxTxsPerWindow ?? COVERAGE_MAX_TXS_PER_WINDOW_PER_TICK,
  );
  const stats: CoverageResult = {
    windows_enqueued: 0,
    windows_short_circuited: 0,
    windows_planned: 0,
    windows_touched: 0,
    pages: 0,
    signatures_seen: 0,
    txs_fetched: 0,
    txs_reused: 0,
    swaps_found: 0,
    windows_completed: 0,
    windows_unsupported: 0,
    gaps: 0,
    credits_spent: 0,
    stopped: null,
  };
  const creditsAtStart = client.stats().credits;
  let txsBudget = Math.max(0, opts.maxTxs);

  let targets: CoverageTarget[] = [];
  try {
    // 1. Persist all newly eligible windows immediately as `planned`.
    stats.windows_enqueued = await enqueueEligibleCoverageWindows(db, now, "independent/v2.0");
    // 2. Short-circuit any queued window that already has a finalized swap witness (0 RPC cost).
    stats.windows_short_circuited = await shortCircuitWitnessedWindows(db, now, receiptClock);
    // 3. Plan bounded work for this tick: unstarted (`planned`) windows first.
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
                txs_fetched, swaps_found, gaps, opened_at, attempts, reached_start,
                max_settlement_utc
           FROM indep_coverage_windows
          WHERE pool = ?1 AND window_start = ?2 AND window_end = ?3 AND protocol = ?4`,
      )
      .bind(target.pool, target.window_start, target.window_end, COVERAGE_PROTOCOL)
      .first<WindowRow>();

    const state = {
      status: existing?.status ?? "planned",
      cursor_before: existing?.cursor_before ?? null,
      pages: Number(existing?.pages ?? 0),
      signatures_seen: Number(existing?.signatures_seen ?? 0),
      signatures_in_window: Number(existing?.signatures_in_window ?? 0),
      txs_fetched: Number(existing?.txs_fetched ?? 0),
      swaps_found: Number(existing?.swaps_found ?? 0),
      gaps: 0,
      attempts: Number(existing?.attempts ?? 0),
      reached_start: Number(existing?.reached_start ?? 0) === 1,
    };
    if (
      state.status === "complete" ||
      state.status === "witnessed_positive" ||
      state.status === "unsupported_version"
    ) {
      continue;
    }

    // Re-check for a qualifying finalized swap witness right before spending RPC calls
    // (an earlier overlapping window in this same tick may have just persisted one).
    const preHit = await db
      .prepare(
        `SELECT signature FROM indep_swap_witnesses
          WHERE pool = ?1 AND block_time > ?2 AND block_time <= ?3 AND received <= ?4 LIMIT 1`,
      )
      .bind(target.pool, target.window_start, target.window_end, receiptClock())
      .first<{ signature: string }>();
    if (preHit) {
      const swapsFound = Math.max(1, state.swaps_found);
      const digest = await sha256Hex(
        [
          COVERAGE_PROTOCOL,
          target.pool,
          String(target.window_start),
          String(target.window_end),
          String(Math.max(1, state.signatures_in_window)),
          String(swapsFound),
          "witnessed_positive",
        ].join("|"),
      );
      await db
        .prepare(
          `UPDATE indep_coverage_windows
              SET status = 'witnessed_positive', swaps_found = ?5, last_error = '',
                  evidence_digest = ?6, last_touched_at = ?7, closed_at = ?7
            WHERE pool = ?1 AND window_start = ?2 AND window_end = ?3 AND protocol = ?4`,
        )
        .bind(target.pool, target.window_start, target.window_end, COVERAGE_PROTOCOL, swapsFound, digest, now)
        .run();
      stats.windows_short_circuited += 1;
      continue;
    }

    stats.windows_touched += 1;
    state.attempts += 1;

    let lastError = "";
    let unsupported = false;
    let deferred = 0;
    let truncated = false;
    let batchFailed = false;
    let witnessedPositive = false;
    let windowTxBudget = Math.min(txsBudget, perWindowTxCap);
    const maxDeferredPersist = Math.max(
      1,
      opts.maxDeferredPersistPerWindow ?? COVERAGE_MAX_DEFERRED_PERSIST_PER_WINDOW_PER_TICK,
    );
    let newDeferredPersisted = 0;
    let seenThisWindow = state.signatures_seen;
    const inWindow = new Set<string>();
    const knownClassifications = new Map<string, string>();

    const buildSigUpsert = (
      signature: string,
      blockTime: number,
      slot: number | null,
      classification: string,
      detail: string,
    ): D1PreparedStatement =>
      db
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
          target.pool,
          signature,
          blockTime,
          slot !== null && Number.isSafeInteger(slot) ? slot : null,
          classification,
          detail,
          target.window_start,
          target.window_end,
          now,
        );

    const buildDeferredInsert = (
      signature: string,
      blockTime: number,
      slot: number | null,
    ): D1PreparedStatement =>
      db
        .prepare(
          `INSERT OR IGNORE INTO indep_coverage_signatures
             (pool, signature, block_time, finalized_slot, classification, detail,
              first_window_start, first_window_end, observed_at)
           VALUES (?1,?2,?3,?4,'deferred',?5,?6,?7,?8)`,
        )
        .bind(
          target.pool,
          signature,
          blockTime,
          slot !== null && Number.isSafeInteger(slot) ? slot : null,
          "transaction_budget_deferred",
          target.window_start,
          target.window_end,
          now,
        );

    const buildWitnessInsert = (
      signature: string,
      blockTime: number,
      slot: number,
    ): D1PreparedStatement =>
      db
        .prepare(
          `INSERT OR IGNORE INTO indep_swap_witnesses
             (pool, signature, block_time, finalized_slot, received)
           VALUES (?1,?2,?3,?4,?5)`,
        )
        .bind(target.pool, signature, blockTime, slot, receiptClock());

    const fetchAndClassify = async (
      signature: string,
      blockTime: number,
      slot: number | null,
      pendingWrites: D1PreparedStatement[],
    ): Promise<"swap" | "non_swap" | "unsupported_version" | "error"> => {
      let classification: "swap" | "non_swap" | "unsupported_version" | "error" = "error";
      let detail = "";
      try {
        const txResp = await client.call("getTransaction", [
          signature,
          { encoding: "jsonParsed", maxSupportedTransactionVersion: 1, commitment: "finalized" },
        ]);
        txsBudget -= 1;
        windowTxBudget -= 1;
        state.txs_fetched += 1;
        stats.txs_fetched += 1;
        const swap = classifyPumpSwapTx(txResp.result).find(
          (e) => e.pool === target.pool && (e.kind === "buy" || e.kind === "sell"),
        );
        if (swap) {
          classification = "swap";
          state.swaps_found += 1;
          stats.swaps_found += 1;
          witnessedPositive = true;
          pendingWrites.push(
            buildWitnessInsert(signature, swap.blockTime ?? blockTime, swap.slot),
          );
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
      knownClassifications.set(signature, classification);
      pendingWrites.push(buildSigUpsert(signature, blockTime, slot, classification, detail));
      return classification;
    };

    // Phase A: Drain only as many previously deferred/errored in-window signatures as this
    // tick's per-window transaction budget can actually fetch (bounded LIMIT, zero useless
    // re-reads/re-inserts over deep backlogs). Any remaining persisted rows are still counted
    // by the end-of-window unresolved check so completeness semantics are unchanged.
    if (windowTxBudget > 0 && txsBudget > 0 && client.remainingCredits() > reserve) {
      const retryLimit = Math.min(windowTxBudget, txsBudget);
      const deferredRows = await db
        .prepare(
          `SELECT signature, block_time, finalized_slot
             FROM indep_coverage_signatures
            WHERE pool = ?1
              AND block_time > ?2 AND block_time <= ?3
              AND classification IN ('deferred', 'error')
            ORDER BY block_time DESC
            LIMIT ?4`,
        )
        .bind(target.pool, target.window_start, target.window_end, retryLimit)
        .all<{ signature: string; block_time: number; finalized_slot: number | null }>();

      const phaseAWrites: D1PreparedStatement[] = [];
      for (const row of deferredRows.results ?? []) {
        if (windowTxBudget <= 0 || txsBudget <= 0 || client.remainingCredits() <= reserve) {
          deferred += 1;
          lastError = lastError || "transaction_budget_deferred";
          break;
        }
        inWindow.add(row.signature);
        const outcome = await fetchAndClassify(
          row.signature,
          Number(row.block_time),
          row.finalized_slot === null ? null : Number(row.finalized_slot),
          phaseAWrites,
        );
        if (outcome === "swap") break;
      }
      const flushA = await flushD1Batches(db, phaseAWrites);
      if (!flushA.ok) {
        batchFailed = true;
        witnessedPositive = false;
        state.gaps += 1;
        stats.gaps += 1;
        lastError = flushA.error;
      }
    }

    // Phase B: Paginate finalized signatures until `window_start` is crossed (bounded per tick).
    let pagesThisTick = 0;
    const maxPagesAllowed = Math.min(
      COVERAGE_MAX_PAGES_PER_TICK,
      Math.max(0, COVERAGE_MAX_PAGES_PER_WINDOW - state.pages),
    );
    while (
      !witnessedPositive &&
      !batchFailed &&
      !state.reached_start &&
      pagesThisTick < maxPagesAllowed
    ) {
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
      let pageReachedStart = false;

      // Empty page never proves a swap-free window unless prior signature history was observed.
      if (page.length === 0) {
        if (seenThisWindow > 0) pageReachedStart = true;
        else lastError = lastError || "no_signature_history_observed";
      }

      // First pass in memory (zero D1 calls): collect deduplicated in-window candidates.
      const candidates: { signature: string; blockTime: number; slot: number | null }[] = [];
      const seenOnPage = new Set<string>();
      for (const entry of page) {
        const signature = typeof entry.signature === "string" ? entry.signature : null;
        if (!signature) continue;
        const blockTime = typeof entry.blockTime === "number" ? entry.blockTime : null;
        const slot = Number(entry.slot);
        stats.signatures_seen += 1;
        seenThisWindow += 1;
        state.signatures_seen += 1;
        if (blockTime !== null) lastBlockTime = blockTime;
        if (blockTime === null) {
          state.gaps += 1;
          stats.gaps += 1;
          lastError = lastError || "signature_without_block_time";
          continue;
        }
        if (blockTime <= target.window_start) {
          pageReachedStart = true;
          break;
        }
        if (blockTime > target.window_end) continue;
        inWindow.add(signature);
        // A failed transaction cannot carry a qualifying swap instruction.
        if (entry.err !== null && entry.err !== undefined) continue;
        if (seenOnPage.has(signature)) continue;
        seenOnPage.add(signature);
        candidates.push({
          signature,
          blockTime,
          slot: Number.isSafeInteger(slot) ? slot : null,
        });
      }

      // Second pass: evaluate candidates in bounded `IN (...)` lookup chunks and queue
      // batched D1 writes. Stops early on swap witness or per-tick deferred persistence cap,
      // preserving exact cursor position so no signature needed for completeness is skipped.
      const phaseBWrites: D1PreparedStatement[] = [];
      let truncatedAtSig: string | null = null;
      let lastEvaluatedSig: string | null = null;

      for (let i = 0; i < candidates.length && !witnessedPositive && !truncated; i += COVERAGE_D1_IN_CHUNK) {
        const chunk = candidates.slice(i, i + COVERAGE_D1_IN_CHUNK);
        const uncached = chunk
          .map((c) => c.signature)
          .filter((s) => !knownClassifications.has(s));
        if (uncached.length > 0) {
          const fetched = await lookupSignatureClassifications(db, target.pool, uncached);
          for (const [sig, cls] of fetched.entries()) {
            knownClassifications.set(sig, cls);
          }
        }

        for (const cand of chunk) {
          const existingCls = knownClassifications.get(cand.signature);
          if (existingCls === "unsupported_version") {
            unsupported = true;
            state.gaps += 1;
            stats.gaps += 1;
            lastEvaluatedSig = cand.signature;
            continue;
          }
          if (existingCls === "swap") {
            stats.txs_reused += 1;
            state.swaps_found = Math.max(1, state.swaps_found);
            witnessedPositive = true;
            phaseBWrites.push(buildWitnessInsert(cand.signature, cand.blockTime, cand.slot ?? 0));
            lastEvaluatedSig = cand.signature;
            break;
          }
          if (existingCls === "non_swap") {
            stats.txs_reused += 1;
            lastEvaluatedSig = cand.signature;
            continue;
          }

          if (windowTxBudget > 0 && txsBudget > 0 && client.remainingCredits() > reserve) {
            const outcome = await fetchAndClassify(
              cand.signature,
              cand.blockTime,
              cand.slot,
              phaseBWrites,
            );
            lastEvaluatedSig = cand.signature;
            if (outcome === "swap") break;
            continue;
          }

          // Budget exhausted for this tick: mark deferred without unbounded D1 writes.
          deferred += 1;
          lastError = lastError || "transaction_budget_deferred";
          if (existingCls === "deferred" || existingCls === "error") {
            // Already persisted durably in D1 — no duplicate write required.
            lastEvaluatedSig = cand.signature;
            continue;
          }
          if (newDeferredPersisted >= maxDeferredPersist) {
            truncated = true;
            truncatedAtSig = lastEvaluatedSig;
            lastError = lastError || "signature_burst_deferred";
            break;
          }
          newDeferredPersisted += 1;
          knownClassifications.set(cand.signature, "deferred");
          phaseBWrites.push(buildDeferredInsert(cand.signature, cand.blockTime, cand.slot));
          lastEvaluatedSig = cand.signature;
        }
      }

      const flushB = await flushD1Batches(db, phaseBWrites);
      if (!flushB.ok) {
        batchFailed = true;
        witnessedPositive = false;
        state.gaps += 1;
        stats.gaps += 1;
        lastError = flushB.error;
        break;
      }

      if (!witnessedPositive) {
        if (truncated) {
          // Never advance past unpersisted signatures and never mark `reached_start`.
          if (truncatedAtSig) state.cursor_before = truncatedAtSig;
        } else {
          if (pageReachedStart || (lastBlockTime !== null && lastBlockTime <= target.window_start)) {
            state.reached_start = true;
          }
          const oldest = page[page.length - 1];
          const oldestSig = typeof oldest?.signature === "string" ? oldest.signature : null;
          if (oldestSig) state.cursor_before = oldestSig;
          else if (seenThisWindow > 0) state.reached_start = true;
        }
      }
    }

    // Re-check persisted unclassified signatures in this window before declaring complete.
    const unresolvedSigs = await db
      .prepare(
        `SELECT
           sum(CASE WHEN classification IN ('deferred', 'error') THEN 1 ELSE 0 END) AS pending_n,
           sum(CASE WHEN classification = 'unsupported_version' THEN 1 ELSE 0 END) AS unsup_n,
           count(*) AS total_n
         FROM indep_coverage_signatures
         WHERE pool = ?1 AND block_time > ?2 AND block_time <= ?3`,
      )
      .bind(target.pool, target.window_start, target.window_end)
      .first<{ pending_n: number | null; unsup_n: number | null; total_n: number | null }>();

    const remainingDeferred = Number(unresolvedSigs?.pending_n ?? 0);
    const hasUnsupported = unsupported || Number(unresolvedSigs?.unsup_n ?? 0) > 0;
    state.signatures_in_window = Math.max(
      state.signatures_in_window,
      inWindow.size,
      Number(unresolvedSigs?.total_n ?? 0),
    );

    const complete =
      !witnessedPositive &&
      !truncated &&
      !batchFailed &&
      state.reached_start &&
      state.gaps === 0 &&
      deferred === 0 &&
      remainingDeferred === 0 &&
      !hasUnsupported &&
      seenThisWindow > 0;

    if (witnessedPositive) {
      state.status = "witnessed_positive";
      stats.windows_short_circuited += 1;
      lastError = "";
    } else if (complete) {
      state.status = "complete";
      stats.windows_completed += 1;
    } else if (hasUnsupported) {
      state.status = "unsupported_version";
    } else if (state.gaps > 0) {
      state.status = "failed";
    } else {
      state.status = "partial";
    }

    const digest = await sha256Hex(
      [
        COVERAGE_PROTOCOL,
        target.pool,
        String(target.window_start),
        String(target.window_end),
        String(state.signatures_in_window),
        String(state.swaps_found),
        state.status,
      ].join("|"),
    );
    const closedAt =
      state.status === "complete" || state.status === "witnessed_positive" ? now : null;
    await db
      .prepare(
        `INSERT INTO indep_coverage_windows
           (pool, window_start, window_end, protocol, method, status, cursor_before,
            cursor_block_time, pages, signatures_seen, signatures_in_window, txs_fetched,
            swaps_found, gaps, last_error, evidence_digest, opened_at, closed_at,
            attempts, last_touched_at, reached_start, max_settlement_utc)
         VALUES (?1,?2,?3,?4,?5,?6,?7,NULL,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21)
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
           closed_at = excluded.closed_at,
           attempts = excluded.attempts,
           last_touched_at = excluded.last_touched_at,
           reached_start = excluded.reached_start,
           max_settlement_utc = coalesce(indep_coverage_windows.max_settlement_utc, excluded.max_settlement_utc)`,
      )
      .bind(
        target.pool,
        target.window_start,
        target.window_end,
        COVERAGE_PROTOCOL,
        COVERAGE_METHOD,
        state.status,
        state.cursor_before,
        state.pages,
        state.signatures_seen,
        state.signatures_in_window,
        state.txs_fetched,
        state.swaps_found,
        state.gaps,
        lastError.slice(0, 200),
        digest,
        existing?.opened_at ?? now,
        closedAt,
        state.attempts,
        now,
        state.reached_start ? 1 : 0,
        existing?.max_settlement_utc ?? target.window_end + COVERAGE_DEFER_SECONDS,
      )
      .run();

    if (stats.stopped !== null) break;
  }

  stats.credits_spent = client.stats().credits - creditsAtStart;
  return stats;
}

/**
 * Measure combined conventional + AI transaction-coverage demand over trailing 24h
 * and current active queue backlog.
 */
export async function readCombinedCoverageDemand(
  db: D1Database,
  now: number,
): Promise<Record<string, unknown>> {
  const since24h = now - 86_400;
  const [challenges24h, queueBacklog, overlap24h] = await Promise.all([
    db
      .prepare(
        `SELECT
           count(*) AS total_swap_challenges,
           sum(CASE WHEN c.round_id LIKE 'ai-%' THEN 1 ELSE 0 END) AS ai_swap_challenges,
           sum(CASE WHEN c.round_id NOT LIKE 'ai-%' THEN 1 ELSE 0 END) AS conventional_swap_challenges,
           count(DISTINCT c.subject_id || '|' || c.origin_utc || '|' || c.horizon_hours) AS distinct_windows
         FROM forecast_challenges c
         WHERE c.target = 'swap_activity_persists' AND c.origin_utc > ?1`,
      )
      .bind(since24h)
      .first<{
        total_swap_challenges: number;
        ai_swap_challenges: number | null;
        conventional_swap_challenges: number | null;
        distinct_windows: number;
      }>(),
    db
      .prepare(
        `SELECT
           sum(CASE WHEN status = 'planned' THEN 1 ELSE 0 END) AS planned,
           sum(CASE WHEN status = 'partial' THEN 1 ELSE 0 END) AS partial,
           sum(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
           sum(CASE WHEN status = 'witnessed_positive' THEN 1 ELSE 0 END) AS witnessed_positive,
           sum(CASE WHEN status = 'complete' THEN 1 ELSE 0 END) AS complete,
           sum(CASE WHEN status = 'unsupported_version' THEN 1 ELSE 0 END) AS unsupported_version,
           min(CASE WHEN status IN ('planned', 'partial') THEN window_end END) AS oldest_pending_window_end
         FROM indep_coverage_windows
         WHERE protocol = ?1 AND opened_at > ?2`,
      )
      .bind(COVERAGE_PROTOCOL, since24h)
      .first<{
        planned: number | null;
        partial: number | null;
        failed: number | null;
        witnessed_positive: number | null;
        complete: number | null;
        unsupported_version: number | null;
        oldest_pending_window_end: number | null;
      }>(),
    db
      .prepare(
        `SELECT count(*) AS overlapping_pairs
           FROM indep_coverage_windows a
           JOIN indep_coverage_windows b
             ON a.pool = b.pool
            AND a.protocol = b.protocol
            AND a.window_start < b.window_start
            AND a.window_end > b.window_start
          WHERE a.protocol = ?1 AND a.opened_at > ?2`,
      )
      .bind(COVERAGE_PROTOCOL, since24h)
      .first<{ overlapping_pairs: number }>(),
  ]);

  const oldestEnd = queueBacklog?.oldest_pending_window_end ?? null;
  return {
    window_hours: 24,
    max_settlement_deadline_s: COVERAGE_DEFER_SECONDS,
    per_window_tx_cap_per_tick: COVERAGE_MAX_TXS_PER_WINDOW_PER_TICK,
    max_attempts_per_window: COVERAGE_MAX_ATTEMPTS_PER_WINDOW,
    challenges_24h: {
      total: Number(challenges24h?.total_swap_challenges ?? 0),
      conventional: Number(challenges24h?.conventional_swap_challenges ?? 0),
      ai: Number(challenges24h?.ai_swap_challenges ?? 0),
      distinct_windows: Number(challenges24h?.distinct_windows ?? 0),
      overlapping_window_pairs: Number(overlap24h?.overlapping_pairs ?? 0),
    },
    queue_24h: {
      planned: Number(queueBacklog?.planned ?? 0),
      partial: Number(queueBacklog?.partial ?? 0),
      failed: Number(queueBacklog?.failed ?? 0),
      witnessed_positive: Number(queueBacklog?.witnessed_positive ?? 0),
      complete: Number(queueBacklog?.complete ?? 0),
      unsupported_version: Number(queueBacklog?.unsupported_version ?? 0),
      oldest_pending_age_s: oldestEnd === null ? null : Math.max(0, Math.round(now - oldestEnd)),
    },
  };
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
