/**
 * Phase 5.2 — bounded transaction coverage (txcov/v1).
 *
 * The protocol exists to answer one question honestly: when may a *negative* swap
 * outcome be published? Only when a complete sweep can be demonstrated. These tests
 * pin the ways that can fail (empty page with no history, incomplete sweep,
 * unsupported transaction version, exhausted budget) and the way it succeeds.
 */

import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  COVERAGE_PROTOCOL,
  planCoverageWindows,
  runTransactionCoverage,
} from "../src/coverage.ts";
import { resolveMaturedIndependentChallenges } from "../src/forecast_engine.ts";
import { reserveBudget } from "../src/ai_competition.ts";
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
].map((f) => join(HERE, "..", "migrations", f));

const FEATURE_VERSION = "independent/v2.0";
/** Origin of every seeded challenge: a fixed, already-elapsed hour. */
const ORIGIN = 1_796_265_600;
const HORIZON = 1;
const END = ORIGIN + HORIZON * 3600;
/** Resolution requires maturity: window end + 20 minutes. */
const NOW = END + 1_500;

interface StubCall {
  method: string;
  params: unknown[];
}

/** Minimal RpcClient stub: deterministic pages, exact credit accounting. */
function stubClient(pages: (params: Record<string, unknown>) => Record<string, unknown>[]) {
  const calls: StubCall[] = [];
  const txBySignature = new Map<string, unknown>();
  let credits = 0;
  let creditLimit = 1_000;
  const client = {
    async call(method: string, params: unknown[]) {
      if (credits >= creditLimit) throw new Error("tick_credit_budget_exhausted");
      credits += 1;
      calls.push({ method, params });
      if (method === "getSignaturesForAddress") {
        return { result: pages(params[1] as Record<string, unknown>) };
      }
      const signature = String(params[0]);
      if (!txBySignature.has(signature)) throw new Error(`no_transaction_${signature}`);
      return { result: txBySignature.get(signature) };
    },
    stats: () => ({ calls: calls.length, credits, creditsLimit: creditLimit }),
    remainingCredits: () => Math.max(0, creditLimit - credits),
  };
  return {
    client: client as never,
    calls,
    txBySignature,
    setLimit(n: number) {
      creditLimit = n;
    },
  };
}

type TestDb = ReturnType<typeof createTestD1>["db"];

async function seed(db: TestDb, pool: string, challengeId: string) {
  await db
    .prepare(
      `INSERT OR IGNORE INTO forecast_rounds
         (round_id, created_at, origin_utc, horizon_hours, target, provenance_tier,
          feature_version, prompt_version, status)
       VALUES ('r-cov', ?1, ?2, 1, 'swap_activity_persists', 'independently_sourced_evidence',
               ?3, 'p', 'written')`,
    )
    .bind(ORIGIN + 60, ORIGIN, FEATURE_VERSION)
    .run();
  await db
    .prepare(
      `INSERT OR IGNORE INTO forecast_challenges
         (challenge_id, round_id, subject_id, cluster_id, stratum, lifecycle_state,
          origin_utc, cutoff_utc, deadline_utc, horizon_hours, target,
          provenance_tier, evidence_hash, evidence_json, eligible)
       VALUES (?1, 'r-cov', ?2, 'c', 's', 'independent_chain_native',
               ?3, ?3, ?3, 1, 'swap_activity_persists',
               'independently_sourced_evidence', 'h', '{}', 1)`,
    )
    .bind(challengeId, pool, ORIGIN)
    .run();
}

/** A finalized PumpSwap swap transaction for `pool` at `blockTime`. */
function swapTx(pool: string, blockTime: number, slot: number) {
  return {
    slot,
    blockTime,
    meta: { err: null, innerInstructions: [] },
    transaction: {
      message: {
        accountKeys: [{ pubkey: "signer-1", signer: true }],
        instructions: [
          {
            programId: "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA",
            accounts: [pool, "vault"],
            data: "3Bxs4h24hBtQy9rw",
          },
        ],
      },
    },
  };
}

/** A finalized non-PumpSwap transaction (a plain transfer, for example). */
function nonSwapTx(blockTime: number, slot: number) {
  return {
    slot,
    blockTime,
    meta: { err: null, innerInstructions: [] },
    transaction: {
      message: {
        accountKeys: [{ pubkey: "signer-1", signer: true }],
        instructions: [{ programId: "system", accounts: [], data: "" }],
      },
    },
  };
}

function signature(page: string, blockTime: number, slot: number) {
  return { signature: page, blockTime, slot, err: null };
}

test("coverage is planned for final windows of unresolved swap challenges", async () => {
  const { db } = createTestD1(SCHEMA);
  await seed(db, "pool-a", "ch-a");
  // Not scheduled while the window is still open, nor during the finality margin.
  const open = await planCoverageWindows(db, END - 500, 10, FEATURE_VERSION);
  assert.equal(open.length, 0);
  const margin = await planCoverageWindows(db, END + 120, 10, FEATURE_VERSION);
  assert.equal(margin.length, 0);
  // Scheduled once final, which is ~15 minutes before the challenge matures.
  const planned = await planCoverageWindows(db, NOW, 10, FEATURE_VERSION);
  assert.equal(planned.length, 1);
  assert.equal(planned[0].pool, "pool-a");
  assert.equal(planned[0].window_start, ORIGIN);
  assert.equal(planned[0].window_end, END);
});

test("a complete sweep resolves a negative outcome with a protocol stamp", async () => {
  const { db } = createTestD1(SCHEMA);
  await seed(db, "pool-a", "ch-a");
  const stub = stubClient(() => [
    signature("sig-new", END + 60, 90),
    signature("sig-in-1", ORIGIN + 600, 61),
    signature("sig-in-2", ORIGIN + 1_200, 62),
    signature("sig-old", ORIGIN - 60, 58),
  ]);
  stub.txBySignature.set("sig-in-1", nonSwapTx(ORIGIN + 600, 61));
  stub.txBySignature.set("sig-in-2", nonSwapTx(ORIGIN + 1_200, 62));

  const res = await runTransactionCoverage({
    db, client: stub.client, now: NOW, maxWindows: 3, maxTxs: 6,
  });
  assert.equal(res.windows_completed, 1);
  assert.equal(res.gaps, 0);
  const row = await db
    .prepare(
      "SELECT status, signatures_in_window, txs_fetched, evidence_digest FROM indep_coverage_windows",
    )
    .first<{ status: string; signatures_in_window: number; txs_fetched: number; evidence_digest: string }>();
  assert.equal(row?.status, "complete");
  assert.equal(row?.signatures_in_window, 2);
  assert.equal(row?.txs_fetched, 2);
  assert.match(String(row?.evidence_digest), /^[0-9a-f]{64}$/);
  // Out-of-window signatures are never paid for.
  assert.equal(stub.calls.filter((c) => c.method === "getTransaction").length, 2);

  await resolveMaturedIndependentChallenges(db, NOW);
  const res2 = await db
    .prepare(
      "SELECT status, outcome, coverage_protocol, explanation FROM forecast_resolutions WHERE challenge_id = 'ch-a'",
    )
    .first<{ status: string; outcome: number; coverage_protocol: string; explanation: string }>();
  assert.equal(res2?.status, "resolved_negative");
  assert.equal(res2?.outcome, 0);
  assert.equal(res2?.coverage_protocol, COVERAGE_PROTOCOL);
  assert.match(String(res2?.explanation), /Complete finalized signature coverage/);
});

test("an empty response with no observed history never proves a swap-free window", async () => {
  const { db } = createTestD1(SCHEMA);
  await seed(db, "pool-quiet", "ch-quiet");
  const stub = stubClient(() => []);
  const res = await runTransactionCoverage({
    db, client: stub.client, now: NOW, maxWindows: 3, maxTxs: 6,
  });
  assert.equal(res.windows_completed, 0);
  const row = await db
    .prepare("SELECT status, last_error FROM indep_coverage_windows WHERE pool = 'pool-quiet'")
    .first<{ status: string; last_error: string }>();
  assert.notEqual(row?.status, "complete");
  assert.equal(row?.last_error, "no_signature_history_observed");

  // A sweep is still notionally in progress, so the challenge is held open rather than
  // censored on the spot.
  await resolveMaturedIndependentChallenges(db, NOW);
  const held = await db
    .prepare("SELECT status FROM forecast_resolutions WHERE challenge_id = 'ch-quiet'")
    .first<{ status: string }>();
  assert.equal(held, null);

  // Once the deferral deadline passes, censoring is recorded explicitly.
  await resolveMaturedIndependentChallenges(db, END + 9_000);
  const res2 = await db
    .prepare(
      "SELECT status, outcome, coverage_protocol FROM forecast_resolutions WHERE challenge_id = 'ch-quiet'",
    )
    .first<{ status: string; outcome: number | null; coverage_protocol: string | null }>();
  assert.equal(res2?.status, "censored_incomplete_coverage");
  assert.equal(res2?.outcome, null);
  assert.equal(res2?.coverage_protocol, null);
});

test("an exhausted budget defers the sweep and a later tick completes it", async () => {
  const { db } = createTestD1(SCHEMA);
  await seed(db, "pool-b", "ch-b");
  const page = () => [
    signature("sig-1", ORIGIN + 600, 61),
    signature("sig-2", ORIGIN + 900, 62),
    signature("sig-old", ORIGIN - 60, 58),
  ];
  const stub = stubClient(page);
  stub.txBySignature.set("sig-1", nonSwapTx(ORIGIN + 600, 61));
  stub.txBySignature.set("sig-2", nonSwapTx(ORIGIN + 900, 62));
  // One credit: the page is readable, the transactions are not.
  stub.setLimit(1);

  const first = await runTransactionCoverage({
    db, client: stub.client, now: NOW, maxWindows: 3, maxTxs: 6,
  });
  assert.equal(first.windows_completed, 0);
  const partial = await db
    .prepare("SELECT status FROM indep_coverage_windows WHERE pool = 'pool-b'")
    .first<{ status: string }>();
  assert.equal(partial?.status, "partial");

  // A later tick with capacity resumes from the stored cursor and closes the window
  // before the challenge matures, so nothing is censored on the first attempt.
  const stub2 = stubClient(page);
  stub2.txBySignature.set("sig-1", nonSwapTx(ORIGIN + 600, 61));
  stub2.txBySignature.set("sig-2", nonSwapTx(ORIGIN + 900, 62));
  const second = await runTransactionCoverage({
    db, client: stub2.client, now: NOW - 10, maxWindows: 3, maxTxs: 6,
  });
  assert.equal(second.windows_completed, 1);
  assert.equal(second.txs_fetched, 2);

  await resolveMaturedIndependentChallenges(db, NOW);
  const resolved = await db
    .prepare("SELECT status, coverage_protocol FROM forecast_resolutions WHERE challenge_id = 'ch-b'")
    .first<{ status: string; coverage_protocol: string }>();
  assert.equal(resolved?.status, "resolved_negative");
  assert.equal(resolved?.coverage_protocol, COVERAGE_PROTOCOL);
});

test("an unsupported transaction version blocks negative resolution", async () => {
  const { db } = createTestD1(SCHEMA);
  await seed(db, "pool-c", "ch-c");
  const res = await runTransactionCoverage({
    db,
    client: {
      async call(method: string, params: unknown[]) {
        void params;
        if (method === "getSignaturesForAddress") {
          return {
            result: [
              signature("sig-v2", ORIGIN + 600, 61),
              signature("sig-old", ORIGIN - 60, 58),
            ],
          };
        }
        throw new Error("failed to deserialize: Transaction version (2) is not supported");
      },
      stats: () => ({ calls: 2, credits: 2, creditsLimit: 10 }),
      remainingCredits: () => 8,
    } as never,
    now: NOW,
    maxWindows: 3,
    maxTxs: 6,
  });
  assert.equal(res.windows_completed, 0);
  assert.equal(res.windows_unsupported, 1);
  const row = await db
    .prepare("SELECT status, last_error FROM indep_coverage_windows WHERE pool = 'pool-c'")
    .first<{ status: string; last_error: string }>();
  assert.equal(row?.status, "unsupported_version");
  assert.match(String(row?.last_error), /Transaction version/);

  await resolveMaturedIndependentChallenges(db, NOW);
  const r = await db
    .prepare("SELECT status, explanation FROM forecast_resolutions WHERE challenge_id = 'ch-c'")
    .first<{ status: string; explanation: string }>();
  assert.equal(r?.status, "censored_incomplete_coverage");
  assert.match(String(r?.explanation), /unsupported_version/);
});

test("a witnessed swap resolves positive without complete coverage", async () => {
  const { db } = createTestD1(SCHEMA);
  await seed(db, "pool-d", "ch-d");
  await db
    .prepare(
      `INSERT INTO indep_swap_witnesses (pool, signature, block_time, finalized_slot, received)
       VALUES ('pool-d', 'sig-swap', ?1, 63, ?2)`,
    )
    .bind(ORIGIN + 300, NOW - 10)
    .run();
  await resolveMaturedIndependentChallenges(db, NOW);
  const r = await db
    .prepare("SELECT status, outcome FROM forecast_resolutions WHERE challenge_id = 'ch-d'")
    .first<{ status: string; outcome: number }>();
  assert.equal(r?.status, "resolved_positive");
  assert.equal(r?.outcome, 1);
});

test("overlapping windows reuse an already-classified signature", async () => {
  const { db } = createTestD1(SCHEMA);
  await seed(db, "pool-e", "ch-e1");
  await db
    .prepare(
      `INSERT INTO forecast_challenges
         (challenge_id, round_id, subject_id, cluster_id, stratum, lifecycle_state,
          origin_utc, cutoff_utc, deadline_utc, horizon_hours, target,
          provenance_tier, evidence_hash, evidence_json, eligible)
       VALUES ('ch-e2','r-cov','pool-e','c','s','independent_chain_native',?1,?1,?1,1,
               'swap_activity_persists','independently_sourced_evidence','h','{}',1)`,
    )
    .bind(ORIGIN + 600)
    .run();
  const page = () => [
    signature("sig-shared", ORIGIN + 1_500, 65),
    signature("sig-old", ORIGIN - 60, 58),
  ];
  const stub = stubClient(page);
  stub.txBySignature.set("sig-shared", nonSwapTx(ORIGIN + 1_500, 65));

  const res = await runTransactionCoverage({
    db, client: stub.client, now: NOW + 900, maxWindows: 2, maxTxs: 6,
  });
  assert.equal(res.windows_completed, 2);
  // Classified once, reused by the second overlapping window.
  assert.equal(res.txs_fetched, 1);
});

test("the D1 guard alone prevents over-reservation across isolates", async () => {
  const { db } = createTestD1(SCHEMA);
  const now = Date.UTC(2026, 11, 3, 15, 0, 0) / 1000;
  // 12 concurrent reservations of $0.10 against a $1.00 daily budget, with the
  // in-isolate promise chain bypassed to model two separate Worker isolates.
  const results = await Promise.all(
    Array.from({ length: 12 }, () => reserveBudget(db, now, 100_000, { serialize: false })),
  );
  assert.equal(results.filter((r) => r.ok).length, 10);
  const row = await db
    .prepare("SELECT reserved_micro, requests FROM ai_budget WHERE bucket = 'total'")
    .first<{ reserved_micro: number; requests: number }>();
  assert.equal(Number(row?.reserved_micro), 1_000_000);
  assert.equal(Number(row?.requests), 10);
});
