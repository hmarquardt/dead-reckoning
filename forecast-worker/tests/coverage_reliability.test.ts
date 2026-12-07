/**
 * Phase 2 Stabilization Tests — Transaction Coverage Execution Reliability.
 *
 * Reproduces the December 5-6 high-signature burst failure modes (796 and 2,566
 * signatures) deterministically offline, verifies Cloudflare D1 parameter/batch
 * bounds, tests interruption/retry/duplication/partial-batch-failure/fairness,
 * and confirms txcov/v1 completeness and censoring invariants are strictly preserved.
 */

import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  COVERAGE_D1_IN_CHUNK,
  COVERAGE_DEFER_SECONDS,
  COVERAGE_MAX_DEFERRED_PERSIST_PER_WINDOW_PER_TICK,
  COVERAGE_PROTOCOL,
  lookupSignatureClassifications,
  runTransactionCoverage,
} from "../src/coverage.ts";
import { FEATURE_VERSION, resolveMaturedIndependentChallenges } from "../src/forecast_engine.ts";
import type { RpcClient } from "../src/rpc.ts";
import { createTestD1 } from "./sqlite_d1.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCHEMA = [
  "0001_forecast_init.sql",
  "0002_coverage_and_fairness.sql",
  "0003_rpc_governance_and_publication.sql",
  "0004_independent_evidence.sql",
  "0005_alert_delivery.sql",
  "0006_ai_competition.sql",
  "0007_ai_integrity.sql",
  "0008_transaction_coverage.sql",
  "0009_coverage_probe_detail.sql",
  "0010_attestation_scheduler.sql",
  "0011_multi_horizon_evaluation.sql",
  "0012_coverage_queue.sql",
  "0013_activity_counter_integrity.sql",
].map((name) => join(HERE, "..", "migrations", name));

const ORIGIN = 1796515200;
const END = ORIGIN + 3600;
const NOW = END + 600;

interface D1Metrics {
  singleQueries: number;
  batchCalls: number;
  batchStatements: number;
  maxParamsPerQuery: number;
  totalRoundTrips(): number;
}

/** Instrument a D1Database to count exact SQL round-trips, batch calls, and bind counts. */
function instrumentD1(
  db: D1Database,
  opts: { failBatchOnCall?: number } = {},
): { db: D1Database; metrics: D1Metrics } {
  const metrics: D1Metrics = {
    singleQueries: 0,
    batchCalls: 0,
    batchStatements: 0,
    maxParamsPerQuery: 0,
    totalRoundTrips() {
      return this.singleQueries + this.batchCalls;
    },
  };

  function wrapStmt(stmt: D1PreparedStatement, paramCount = 0): D1PreparedStatement {
    return {
      bind(...values: unknown[]) {
        metrics.maxParamsPerQuery = Math.max(metrics.maxParamsPerQuery, values.length);
        return wrapStmt(stmt.bind(...values), values.length);
      },
      async first<T = unknown>(colName?: string) {
        metrics.singleQueries += 1;
        return colName !== undefined ? stmt.first<T>(colName) : stmt.first<T>();
      },
      async all<T = unknown>() {
        metrics.singleQueries += 1;
        return stmt.all<T>();
      },
      async run() {
        metrics.singleQueries += 1;
        return stmt.run();
      },
      async raw<T = unknown[]>() {
        metrics.singleQueries += 1;
        return stmt.raw<T>();
      },
      // Expose underlying statement so db.batch() executes the real SQLite adapter statement.
      _inner: stmt,
      _paramCount: paramCount,
    } as unknown as D1PreparedStatement;
  }

  const wrapped = {
    prepare(sql: string) {
      return wrapStmt(db.prepare(sql));
    },
    async batch(statements: D1PreparedStatement[]) {
      metrics.batchCalls += 1;
      metrics.batchStatements += statements.length;
      if (opts.failBatchOnCall !== undefined && metrics.batchCalls === opts.failBatchOnCall) {
        throw new Error("simulated_d1_batch_transient_failure");
      }
      const rawStmts = statements.map((s) => (s as unknown as { _inner?: D1PreparedStatement })._inner ?? s);
      return db.batch(rawStmts);
    },
  } as unknown as D1Database;

  return { db: wrapped, metrics };
}

async function seedSwapChallenge(
  db: D1Database,
  pool: string,
  challengeId: string,
  roundId = "indep-burst",
) {
  await db
    .prepare(
      `INSERT OR IGNORE INTO forecast_rounds
         (round_id, created_at, origin_utc, horizon_hours, target, provenance_tier,
          feature_version, prompt_version, status)
       VALUES (?1, ?2, ?2, 1, 'swap_activity_persists', 'independently_sourced_evidence',
               ?3, '', 'open')`,
    )
    .bind(roundId, ORIGIN, FEATURE_VERSION)
    .run();
  await db
    .prepare(
      `INSERT INTO forecast_challenges
         (challenge_id, round_id, subject_id, cluster_id, stratum, lifecycle_state,
          origin_utc, cutoff_utc, deadline_utc, horizon_hours, target,
          provenance_tier, evidence_hash, evidence_json, eligible)
       VALUES (?1, ?2, ?3, 'c1', 'low_liq', 'independent_chain_native',
               ?4, ?4, ?4, 1, 'swap_activity_persists',
               'independently_sourced_evidence', 'h', '{}', 1)`,
    )
    .bind(challengeId, roundId, pool, ORIGIN)
    .run();
}

function makeStubRpc(
  pagesFor: (pool: string, before: string | undefined) => Record<string, unknown>[],
  opts: { txError?: string; credits?: number } = {},
): RpcClient {
  let credits = opts.credits ?? 100;
  let spent = 0;
  return {
    remainingCredits: () => credits,
    stats: () => ({ calls: spent, credits: spent, host: "stub" }),
    async call(method: string, params: unknown[]) {
      credits -= 1;
      spent += 1;
      if (method === "getSignaturesForAddress") {
        const pool = String(params[0]);
        const before = (params[1] as { before?: string } | undefined)?.before;
        return { result: pagesFor(pool, before), host: "stub", latencyMs: 1, credits: 1 };
      }
      if (method === "getTransaction") {
        if (opts.txError) throw new Error(opts.txError);
        return {
          result: { slot: 100, blockTime: ORIGIN + 1000, meta: { err: null }, transaction: { message: { instructions: [] } } },
          host: "stub",
          latencyMs: 1,
          credits: 1,
        };
      }
      throw new Error(`unexpected_method:${method}`);
    },
  } as unknown as RpcClient;
}

test("lookupSignatureClassifications chunks IN clauses well below D1 100-parameter limit", async () => {
  const { db: rawDb } = createTestD1(SCHEMA);
  const { db, metrics } = instrumentD1(rawDb);
  // Seed 250 rows in batches.
  const sigs: string[] = [];
  for (let i = 0; i < 250; i++) {
    const s = `sig-chunk-${String(i).padStart(4, "0")}`;
    sigs.push(s);
  }
  for (let i = 0; i < sigs.length; i += 50) {
    await rawDb.batch(
      sigs.slice(i, i + 50).map((s, idx) =>
        rawDb
          .prepare(
            `INSERT INTO indep_coverage_signatures
               (pool, signature, block_time, finalized_slot, classification, detail,
                first_window_start, first_window_end, observed_at)
             VALUES ('pool-x', ?1, ?2, 100, 'non_swap', '', ?3, ?4, ?4)`,
          )
          .bind(s, ORIGIN + 100 + i + idx, ORIGIN, END),
      ),
    );
  }

  // Include duplicates to verify deduplication.
  const found = await lookupSignatureClassifications(db, "pool-x", [...sigs, ...sigs.slice(0, 40)]);
  assert.equal(found.size, 250);
  assert.equal(metrics.singleQueries, Math.ceil(250 / COVERAGE_D1_IN_CHUNK));
  assert.ok(
    metrics.maxParamsPerQuery <= COVERAGE_D1_IN_CHUNK + 1,
    `bound params ${metrics.maxParamsPerQuery} must stay under D1 limit`,
  );
  assert.ok(metrics.maxParamsPerQuery <= 100);
});

test("reproduces 796 and 2,566 failed-signature bursts with bounded D1 queries and intact completeness", async () => {
  for (const burstSize of [796, 2566]) {
    const { db: rawDb } = createTestD1(SCHEMA);
    await seedSwapChallenge(rawDb, "pool-spam", `ch-spam-${burstSize}`);

    // Scenario A: Persisted error/deferred backlog of burstSize rows (as accumulated in Dec 5-6 D1).
    const rows = Array.from({ length: burstSize }, (_, i) => ({
      sig: `err-sig-${burstSize}-${String(i).padStart(5, "0")}`,
      bt: END - 10 - (i % 3500),
    }));
    for (let i = 0; i < rows.length; i += 100) {
      await rawDb.batch(
        rows.slice(i, i + 100).map((r, j) =>
          rawDb
            .prepare(
              `INSERT INTO indep_coverage_signatures
                 (pool, signature, block_time, finalized_slot, classification, detail,
                  first_window_start, first_window_end, observed_at)
               VALUES ('pool-spam', ?1, ?2, ?3, 'error', 'rpc_error', ?4, ?5, ?5)`,
            )
            .bind(r.sig, r.bt, 1000 + i + j, ORIGIN, END),
        ),
      );
    }

    // RPC page returns 1,000 failed Solana txs (err != null) then crosses window_start.
    const rpcPage = [
      ...Array.from({ length: Math.min(999, burstSize) }, (_, i) => ({
        signature: `rpc-fail-${burstSize}-${i}`,
        blockTime: END - 5 - i,
        slot: 5000 - i,
        err: { InstructionError: [0, "Custom"] },
      })),
      { signature: `before-start-${burstSize}`, blockTime: ORIGIN - 30, slot: 100, err: null },
    ];

    const { db, metrics } = instrumentD1(rawDb);
    const t0 = performance.now();
    const res = await runTransactionCoverage({
      db,
      client: makeStubRpc(() => rpcPage),
      now: NOW,
      maxWindows: 3,
      maxTxs: 6,
      maxTxsPerWindow: 3,
    });
    const elapsedMs = performance.now() - t0;

    // Previously, Phase A ran ~2 * burstSize sequential D1 queries (1,592 for 796; 5,132 for 2,566).
    // Now total D1 round-trips across the entire tick must stay tiny (<= 15)!
    assert.ok(
      metrics.totalRoundTrips() <= 15,
      `burst=${burstSize}: expected <=15 D1 round-trips, got ${metrics.totalRoundTrips()}`,
    );
    assert.ok(metrics.maxParamsPerQuery <= 100);
    assert.equal(res.txs_fetched, 3, "only per-window tx cap fetched from backlog");
    assert.equal(res.windows_completed, 0, "must NEVER mark window complete with remaining error rows");

    const win = await rawDb
      .prepare("SELECT status, signatures_in_window, attempts FROM indep_coverage_windows WHERE pool = 'pool-spam'")
      .first<{ status: string; signatures_in_window: number; attempts: number }>();
    assert.equal(win?.status, "partial", `burst=${burstSize}: unresolved backlog stays partial`);
    assert.ok((win?.signatures_in_window ?? 0) >= burstSize);
    assert.equal(win?.attempts, 1);

    // Log deterministic measurement for stabilization audit visibility.
    const oldSequentialEst = burstSize * 2 + 8;
    const reductionPct = ((1 - metrics.totalRoundTrips() / oldSequentialEst) * 100).toFixed(2);
    assert.ok(Number(reductionPct) > 98, `expected >98% query reduction, got ${reductionPct}% (${elapsedMs.toFixed(1)}ms)`);
  }
});

test("fresh 2,566-signature non-error burst truncates persistence cleanly, preserves cursor, and never marks complete", async () => {
  const { db: rawDb } = createTestD1(SCHEMA);
  await seedSwapChallenge(rawDb, "pool-hot", "ch-hot");

  // Build 2,566 distinct non-error in-window signatures (newest-first) + 1 anchor before ORIGIN.
  const allEntries = [
    ...Array.from({ length: 2566 }, (_, i) => ({
      signature: `hot-sig-${String(i).padStart(4, "0")}`,
      blockTime: END - 1 - i,
      slot: 90000 - i,
      err: null,
    })),
    { signature: "hot-before-start", blockTime: ORIGIN - 10, slot: 1000, err: null },
  ];
  // Inject a duplicate signature on page 1 to verify deduplication.
  const pageWithDup = [allEntries[0], ...allEntries];

  const requestedBefores: (string | undefined)[] = [];
  const client = makeStubRpc((_pool, before) => {
    requestedBefores.push(before);
    if (!before) return pageWithDup.slice(0, 1000);
    const idx = allEntries.findIndex((e) => e.signature === before);
    if (idx < 0) return [];
    return allEntries.slice(idx + 1, idx + 1001);
  });

  const { db, metrics } = instrumentD1(rawDb);

  // Tick 1: fetches 3 txs, persists exactly COVERAGE_MAX_DEFERRED_PERSIST_PER_WINDOW_PER_TICK (100)
  // deferred rows via batched writes, stops cursor at hot-sig-0102, and keeps reached_start=0!
  const r1 = await runTransactionCoverage({
    db,
    client,
    now: NOW,
    maxWindows: 3,
    maxTxs: 6,
    maxTxsPerWindow: 3,
  });
  assert.equal(r1.txs_fetched, 3);
  assert.equal(r1.windows_completed, 0);
  assert.ok(metrics.totalRoundTrips() <= 20, `tick 1 D1 round-trips=${metrics.totalRoundTrips()} must stay <=20`);
  assert.ok(metrics.batchCalls >= 2, "must use db.batch() for deferred signature writes");

  const w1 = await rawDb
    .prepare(
      `SELECT status, cursor_before, reached_start, last_error
         FROM indep_coverage_windows WHERE pool = 'pool-hot'`,
    )
    .first<{ status: string; cursor_before: string; reached_start: number; last_error: string }>();
  assert.equal(w1?.status, "partial");
  assert.equal(w1?.reached_start, 0, "truncated sweep must NEVER claim reached_start=1");
  assert.equal(
    w1?.cursor_before,
    `hot-sig-${String(3 + COVERAGE_MAX_DEFERRED_PERSIST_PER_WINDOW_PER_TICK - 1).padStart(4, "0")}`,
    "cursor must stop at the exact last persisted signature so zero signatures are discarded",
  );

  // Tick 2: resumes from exact cursor hot-sig-0102 (no skipped signatures!) and drains 3 deferred rows.
  const r2 = await runTransactionCoverage({
    db,
    client,
    now: NOW + 900,
    maxWindows: 3,
    maxTxs: 6,
    maxTxsPerWindow: 3,
  });
  assert.equal(requestedBefores[1], w1?.cursor_before);
  assert.equal(r2.txs_fetched, 3);
  assert.equal(r2.windows_completed, 0);

  // Verify total stored rows are strictly deduplicated and bounded (3 non_swap + 100 deferred + 100 deferred = 203).
  const sigCount = await rawDb
    .prepare("SELECT count(*) AS n FROM indep_coverage_signatures WHERE pool = 'pool-hot'")
    .first<{ n: number }>();
  assert.equal(sigCount?.n, 3 + COVERAGE_MAX_DEFERRED_PERSIST_PER_WINDOW_PER_TICK * 2);

  // At max settlement deadline, incomplete burst window is explicitly censored (never resolved negative).
  const settled = await resolveMaturedIndependentChallenges(rawDb, END + COVERAGE_DEFER_SECONDS + 10);
  assert.equal(settled.settled, 1);
  const resRow = await rawDb
    .prepare("SELECT status, outcome FROM forecast_resolutions WHERE challenge_id = 'ch-hot'")
    .first<{ status: string; outcome: number | null }>();
  assert.equal(resRow?.status, "censored_incomplete_coverage");
  assert.equal(resRow?.outcome, null);
});

test("burst pool cannot monopolize cron tick or starve quiet pools under backlog pressure", async () => {
  const { db: rawDb } = createTestD1(SCHEMA);
  await seedSwapChallenge(rawDb, "pool-a-burst", "ch-a");
  await seedSwapChallenge(rawDb, "pool-b-quiet", "ch-b");
  await seedSwapChallenge(rawDb, "pool-c-quiet", "ch-c");
  await seedSwapChallenge(rawDb, "pool-d-quiet", "ch-d");

  const burstPage = Array.from({ length: 1000 }, (_, i) => ({
    signature: `burst-${i}`,
    blockTime: END - 1 - i,
    slot: 50000 - i,
    err: null,
  }));
  const quietPage = [{ signature: "quiet-old", blockTime: ORIGIN - 10, slot: 100, err: null }];

  const client = makeStubRpc((pool) => (pool === "pool-a-burst" ? burstPage : quietPage));
  const { db, metrics } = instrumentD1(rawDb);

  // Single tick servicing all 4 pools: pool-a-burst is capped cleanly, all 3 quiet pools complete!
  const res = await runTransactionCoverage({
    db,
    client,
    now: NOW,
    maxWindows: 4,
    maxTxs: 12,
    maxTxsPerWindow: 3,
  });
  assert.equal(res.windows_touched, 4);
  assert.equal(res.windows_completed, 3, "all 3 quiet pools must complete in the same tick");
  assert.ok(metrics.totalRoundTrips() <= 45, `all 4 pools took ${metrics.totalRoundTrips()} D1 round-trips`);

  const statuses = await rawDb
    .prepare("SELECT pool, status FROM indep_coverage_windows ORDER BY pool")
    .all<{ pool: string; status: string }>();
  assert.deepEqual(statuses.results, [
    { pool: "pool-a-burst", status: "partial" },
    { pool: "pool-b-quiet", status: "complete" },
    { pool: "pool-c-quiet", status: "complete" },
    { pool: "pool-d-quiet", status: "complete" },
  ]);
});

test("partial db.batch() failure marks window failed, preserves cursor, and recovers cleanly on retry", async () => {
  const { db: rawDb } = createTestD1(SCHEMA);
  await seedSwapChallenge(rawDb, "pool-flaky", "ch-flaky");

  const page = [
    { signature: "flaky-1", blockTime: END - 100, slot: 500, err: null },
    { signature: "flaky-2", blockTime: END - 200, slot: 499, err: null },
    { signature: "flaky-old", blockTime: ORIGIN - 10, slot: 100, err: null },
  ];

  // Fail on batch call #2 (call #1 is enqueueEligibleCoverageWindows; call #2 is Phase B signature flush).
  const flaky = instrumentD1(rawDb, { failBatchOnCall: 2 });
  const r1 = await runTransactionCoverage({
    db: flaky.db,
    client: makeStubRpc(() => page),
    now: NOW,
    maxWindows: 3,
    maxTxs: 6,
    maxTxsPerWindow: 3,
  });
  assert.equal(r1.windows_completed, 0, "batch write failure must NEVER mark window complete");

  const wFail = await rawDb
    .prepare(
      `SELECT status, cursor_before, reached_start, last_error
         FROM indep_coverage_windows WHERE pool = 'pool-flaky' AND protocol = ?1`,
    )
    .bind(COVERAGE_PROTOCOL)
    .first<{ status: string; cursor_before: string | null; reached_start: number; last_error: string }>();
  assert.equal(wFail?.status, "failed");
  assert.equal(wFail?.cursor_before, null, "cursor must NOT advance past a failed batch write");
  assert.equal(wFail?.reached_start, 0);
  assert.match(wFail?.last_error ?? "", /signature_batch_write_failed/);

  // Retry after failed-retry backoff (900s) with healthy D1: succeeds and resolves cleanly!
  const healthy = instrumentD1(rawDb);
  const r2 = await runTransactionCoverage({
    db: healthy.db,
    client: makeStubRpc(() => page),
    now: NOW + 900,
    maxWindows: 3,
    maxTxs: 6,
    maxTxsPerWindow: 3,
  });
  assert.equal(r2.windows_completed, 1);

  const settled = await resolveMaturedIndependentChallenges(rawDb, NOW + 900);
  assert.equal(settled.settled, 1);
  const resRow = await rawDb
    .prepare("SELECT status, outcome FROM forecast_resolutions WHERE challenge_id = 'ch-flaky'")
    .first<{ status: string; outcome: number | null }>();
  assert.equal(resRow?.status, "resolved_negative");
  assert.equal(resRow?.outcome, 0);
});
