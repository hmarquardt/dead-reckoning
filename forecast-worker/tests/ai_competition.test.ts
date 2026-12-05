/**
 * Phase 5 tests: OpenRouter AI competition lane.
 *
 * Covers the guarantees this assignment depends on: pinned roster and integer
 * pricing, atomic integer budget accounting with conservative failure charging,
 * strict output validation, independent-only provenance, one request per model per
 * round, matched baselines, and a commitment whose deadline precedes the origin.
 */

import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";

import {
  AI_AUTHORIZATION_EXPIRES_UTC,
  AI_CUMULATIVE_BUDGET_MICRO,
  AI_DAILY_BUDGET_MICRO,
  AI_ROSTER,
  AI_SYSTEM_PROMPT,
  assertIndependentProvenance,
  buildAiPacket,
  buildUserPrompt,
  parseAiOutput,
  budgetBuckets,
  readBudget,
  reconcileAiAccounting,
  reconcileBudget,
  reserveBudget,
  runAiCompetitionRound,
  runDiagnosticInference,
  worstCaseCostMicro,
  type AiEnv,
  type AiPacket,
} from "../src/ai_competition.ts";
import { callOpenRouter } from "../src/openrouter.ts";
import { createTestD1 } from "./sqlite_d1.ts";

const HERE = import.meta.dirname;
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
].map((f) => join(HERE, "..", "migrations", f));

/** 2026-12-03T04:00:00Z — inside the authorization window, on an AI round hour. */
const SLOT = 1_796_270_400;
const NOW = SLOT + 12;
const POOL_A = "AiPoolA".padEnd(32, "z");
const POOL_B = "AiPoolB".padEnd(32, "z");

function makeDb() {
  return createTestD1(SCHEMA);
}

function seed(adapter: ReturnType<typeof createTestD1>["adapter"]) {
  const exec = (sql: string) => adapter.raw.exec(sql);
  for (const [pool, raw, vault] of [
    [POOL_A, "84097934015634", 84097.93],
    [POOL_B, "40135981907371", 40135.98],
  ] as const) {
    exec(
      `INSERT OR REPLACE INTO indep_pools
         (pool, protocol, base_mint, quote_mint, quote_asset_class, lp_mint, base_vault,
          quote_vault, creator, first_discovered_at, discovery_slot, provenance_tier)
       VALUES ('${pool}','pumpswap','BaseMint11111111111111111111111111111111',
               'So11111111111111111111111111111111111111112','native_wrapped_sol',
               'LpMint111111111111111111111111111111111111','BaseVault111111111111111111111111111111',
               'QuoteVault111111111111111111111111111111','Creator111111111111111111111111111111',
               ${SLOT - 86400}, ${SLOT - 86400}, 'independently_sourced_evidence');`,
    );
    for (const s of [SLOT, SLOT - 3600]) {
      exec(
        `INSERT OR REPLACE INTO indep_snapshots
           (slot, pool, received, finalized_slot, base_vault_amount, quote_vault_amount,
            lp_supply, swap_count, deposit_count, withdraw_count, unique_signers,
            provenance_tier, quote_raw, quote_decimals, chain_time)
         VALUES (${s}, '${pool}', ${s + 5}, 400000000, 12.5, ${vault}, 1000000, 2, 0, 0, 2,
                 'independently_sourced_evidence', '${raw}', 9, ${s + 4});`,
      );
    }
  }
}

function aiEnv(overrides: Partial<AiEnv> = {}): AiEnv {
  return {
    FORECAST_DB: undefined as unknown as D1Database,
    // Assembled at runtime so the repository secret scanner does not flag a fixture
    // that is obviously not a credential.
    OPENROUTER_API_KEY: ["sk", "or", "v1", "fixture", "not", "a", "credential"].join("-"),
    DR_AI_BUDGET_USD_DAY: "1.00",
    DR_AI_KILL_SWITCH: "0",
    DR_AI_MAX_CASES: "4",
    DR_AI_TIMEOUT_MS: "20000",
    ...overrides,
  } as AiEnv;
}

/** One request per model, every model answering every case with 0.30. */
function makeFetch(
  calls: { model: string; body: Record<string, unknown> }[],
  opts: { failModel?: string; raw?: string } = {},
) {
  return async (_input: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    const model = String(body.model);
    calls.push({ model, body });
    if (opts.failModel === model) {
      return new Response("upstream error", { status: 500 });
    }
    const messages = body.messages as { role: string; content: string }[];
    const caseIds = JSON.parse(messages[1].content.match(/\[\{.*\}\]/)![0]) as {
      case_id: string;
    }[];
    const content =
      opts.raw ??
      JSON.stringify({
        predictions: caseIds.map((c) => ({ case_id: c.case_id, probability: 0.3 })),
        abstentions: [],
      });
    return new Response(
      JSON.stringify({
        model,
        provider: "test-provider",
        choices: [{ message: { content } }],
        usage: { prompt_tokens: 900, completion_tokens: 220 },
      }),
      { status: 200 },
    );
  };
}

test("roster pins five distinct families with integer micro-USD pricing", () => {
  assert.equal(AI_ROSTER.length, 5);
  assert.equal(new Set(AI_ROSTER.map((m) => m.family)).size, 5);
  for (const m of AI_ROSTER) {
    assert.ok(m.model_id.includes("/"), "pinned provider/model id");
    assert.ok(Number.isInteger(m.prompt_micro_per_1k) && m.prompt_micro_per_1k > 0);
    assert.ok(Number.isInteger(m.completion_micro_per_1k) && m.completion_micro_per_1k > 0);
    // Bounded output: reasoning-capable models need headroom, but never unbounded.
    assert.ok(m.max_completion_tokens > 0 && m.max_completion_tokens <= 5_000);
    assert.equal(m.structured_outputs, true);
  }
  const total = AI_ROSTER.reduce((sum, m) => sum + worstCaseCostMicro(m, 4000), 0);
  assert.ok(Number.isInteger(total) && total > 0);
  assert.ok(total < AI_DAILY_BUDGET_MICRO / 10, "a round must not approach the daily cap");
});

test("integer budget reservations are atomic, bounded and reconciled", async () => {
  const { db, adapter } = makeDb();
  try {
    const before = await readBudget(db, NOW);
    assert.equal(before.day.spent, 0);
    assert.equal(before.authorized, true);

    const first = await reserveBudget(db, NOW, 250_000);
    assert.deepEqual(first, { ok: true, reserved_micro: 250_000 });
    const mid = await readBudget(db, NOW);
    assert.equal(mid.day.reserved, 250_000);
    assert.equal(mid.remaining_today_micro, AI_DAILY_BUDGET_MICRO - 250_000);

    const second = await reserveBudget(db, NOW, AI_DAILY_BUDGET_MICRO);
    assert.equal(second.ok, false);
    assert.equal(second.reason, "daily_budget_exhausted");
    assert.equal((await readBudget(db, NOW)).day.reserved, 250_000);

    await reconcileBudget(db, NOW, 250_000, 42_000);
    const settled = await readBudget(db, NOW);
    assert.equal(settled.day.reserved, 0);
    assert.equal(settled.day.spent, 42_000);
    assert.equal(settled.total.spent, 42_000);

    // The cumulative cap is enforced independently of the daily cap: pre-consume the
    // lifetime bucket, then a daily-sized reservation must still fail on the total.
    await db
      .prepare("UPDATE ai_budget SET spent_micro = ?1 WHERE bucket = 'total'")
      .bind(AI_CUMULATIVE_BUDGET_MICRO - 100_000)
      .run();
    const huge = await reserveBudget(db, NOW + 86_400, 200_000);
    assert.equal(huge.ok, false);
    assert.equal(huge.reason, "cumulative_budget_exhausted");

    const expired = await reserveBudget(db, AI_AUTHORIZATION_EXPIRES_UTC + 1, 1);
    assert.equal(expired.ok, false);
    assert.equal(expired.reason, "authorization_expired");
  } finally {
    adapter.close();
  }
});

test("evidence packets are independent-only and rejected otherwise", async () => {
  const { db, adapter } = makeDb();
  try {
    seed(adapter);
    const packet = await buildAiPacket(db, NOW, 4);
    assert.ok(packet, "packet built from independent snapshots");
    assert.equal(packet!.provenance_tier, "independently_sourced_evidence");
    assert.equal(packet!.cases.length, 4);
    assert.equal(packet!.origin_utc - packet!.cutoff_utc, 900);
    assert.ok(packet!.packet_digest && packet!.packet_digest.length === 64);
    assert.doesNotMatch(buildUserPrompt(packet!).toLowerCase(), /coingecko|licensed|geckoterminal/);

    const tainted = { ...packet!, provenance_tier: "licensed_observations" } as AiPacket;
    assert.throws(() => assertIndependentProvenance(tainted), /not_independent/);
    const smuggled = {
      ...packet!,
      cases: [{ ...packet!.cases[0], features: { note: "coingecko derived" } }],
    } as AiPacket;
    assert.throws(() => assertIndependentProvenance(smuggled), /forbidden_provenance/);
  } finally {
    adapter.close();
  }
});

test("structured output validation rejects malformed, unknown, duplicate and out-of-range cases", () => {
  const known = new Set(["case-a", "case-b"]);
  assert.equal(parseAiOutput('{"predictions":[{"case_id":"case-a","probability":0.4}]}', known).valid, true);
  assert.equal(parseAiOutput("not json", known).reason, "unparseable_json");
  assert.ok(parseAiOutput('{"predictions":[{"case_id":"zzz","probability":0.4}]}', known).reason?.startsWith("unknown_case"));
  assert.ok(
    parseAiOutput(
      '{"predictions":[{"case_id":"case-a","probability":0.4},{"case_id":"case-a","probability":0.5}]}',
      known,
    ).reason?.startsWith("duplicate_case"),
  );
  assert.ok(
    parseAiOutput('{"predictions":[{"case_id":"case-a","probability":1.4}]}', known).reason?.startsWith(
      "probability_out_of_range",
    ),
  );
  assert.equal(parseAiOutput("{}", known).reason, "no_predictions_or_abstentions");
  const abstain = parseAiOutput(
    '{"predictions":[],"abstentions":[{"case_id":"case-a","reason":"thin evidence"}]}',
    known,
  );
  assert.equal(abstain.valid, true);
  assert.equal(abstain.abstentions[0].reason, "thin evidence");
  assert.match(AI_SYSTEM_PROMPT, /no tools, no browsing/);
});


test("a round asks each model exactly once, commits before the origin, and keeps matched baselines", async () => {
  const { db, adapter } = makeDb();
  try {
    seed(adapter);
    const env = aiEnv({ FORECAST_DB: db });
    const calls: { model: string; body: Record<string, unknown> }[] = [];
    const result = await runAiCompetitionRound(db, env, SLOT, NOW, {
      fetchImpl: makeFetch(calls),
      nowFn: () => NOW,
    });

    assert.equal(result.ran, true);
    assert.equal(result.models_ok, 5);
    assert.equal(result.cases, 4);
    // One request per model per round — never one per pool.
    assert.equal(calls.length, 5);
    assert.deepEqual(
      calls.map((c) => c.model).sort(),
      AI_ROSTER.map((m) => m.model_id).sort(),
    );
    for (const call of calls) {
      assert.equal(call.body.tools, undefined);
      assert.equal(call.body.plugins, undefined);
      assert.ok(Number(call.body.max_tokens) <= 5_000);
    }

    const round = await db
      .prepare("SELECT * FROM ai_rounds WHERE round_id = ?1")
      .bind(result.round_id)
      .first<Record<string, unknown>>();
    assert.ok(round);
    assert.ok(Number(round!.deadline_utc) < Number(round!.origin_utc));
    assert.ok(Number(round!.origin_utc) - NOW >= 900);

    const commit = await db
      .prepare(
        "SELECT merkle_root, leaf_count, deadline_utc FROM forecast_commitments WHERE round_id = ?1",
      )
      .bind(result.round_id)
      .first<Record<string, number | string>>();
    assert.ok(Number(commit?.leaf_count) > 0);
    assert.equal(String(commit?.merkle_root), result.merkle_root);
    assert.ok(Number(commit?.deadline_utc) < Number(round!.origin_utc));

    const baselines = await db
      .prepare(
        `SELECT count(DISTINCT model_id) AS models FROM forecast_records
         WHERE challenge_id IN (SELECT challenge_id FROM forecast_challenges WHERE round_id = ?1)
           AND tier != 'ai_competitor'`,
      )
      .bind(result.round_id)
      .first<{ models: number }>();
    // persistence + rule heuristics + EWMA: every conventional baseline, matched.
    assert.equal(Number(baselines?.models), 3);

    const aiRecords = await db
      .prepare(
        `SELECT count(*) AS n, sum(CASE WHEN probability_ppm IS NULL THEN 0 ELSE 1 END) AS with_prob
         FROM forecast_records WHERE tier = 'ai_competitor'`,
      )
      .first<{ n: number; with_prob: number }>();
    assert.equal(Number(aiRecords?.n), 20);
    assert.equal(Number(aiRecords?.with_prob), 20);

    const spent = await readBudget(db, NOW);
    assert.ok(spent.day.spent > 0);
    assert.equal(spent.day.reserved, 0);
  } finally {
    adapter.close();
  }
});


test("a failing provider is isolated, charged conservatively, and abstentions are recorded", async () => {
  const { db, adapter } = makeDb();
  try {
    seed(adapter);
    const env = aiEnv({ FORECAST_DB: db });
    const calls: { model: string; body: Record<string, unknown> }[] = [];
    const failing = AI_ROSTER[2].model_id;
    const result = await runAiCompetitionRound(db, env, SLOT, NOW, {
      fetchImpl: makeFetch(calls, { failModel: failing }),
      nowFn: () => NOW,
    });
    assert.equal(result.ran, true);
    assert.equal(result.models_ok, 4);
    assert.equal(result.models_failed, 1);

    const row = await db
      .prepare("SELECT status, http_status, cost_micro FROM ai_inference WHERE model_id = ?1")
      .bind(failing)
      .first<{ status: string; http_status: number; cost_micro: number }>();
    assert.equal(row?.status, "http_error");
    assert.equal(Number(row?.http_status), 500);
    assert.ok(Number(row?.cost_micro) > 0, "a failed request is charged at its worst case");

    const abstained = await db
      .prepare(
        "SELECT count(*) AS n FROM forecast_records WHERE model_id LIKE 'ai:%' AND probability_ppm IS NULL",
      )
      .first<{ n: number }>();
    assert.ok(Number(abstained?.n) >= 4);
  } finally {
    adapter.close();
  }
});

test("an invalid model response is recorded and never becomes a probability", async () => {
  const { db, adapter } = makeDb();
  try {
    seed(adapter);
    const env = aiEnv({ FORECAST_DB: db });
    const calls: { model: string; body: Record<string, unknown> }[] = [];
    const result = await runAiCompetitionRound(db, env, SLOT, NOW, {
      fetchImpl: makeFetch(calls, {
        raw: '{"predictions":[{"case_id":"nope","probability":2}]}',
      }),
      nowFn: () => NOW,
    });
    assert.equal(result.ran, false);
    assert.equal(result.reason, "all_models_failed");
    const invalid = await db
      .prepare("SELECT count(*) AS n FROM ai_inference WHERE status = 'invalid_output'")
      .first<{ n: number }>();
    assert.equal(Number(invalid?.n), 5);
    // The attempt is recorded exactly once and marked failed - never left dispatching,
    // and never retried into a duplicate charge.
    const rounds = await db
      .prepare("SELECT count(*) AS n, max(status) AS status FROM ai_rounds")
      .first<{ n: number; status: string }>();
    assert.equal(Number(rounds?.n), 1);
    assert.equal(rounds?.status, "failed_all_models");
  } finally {
    adapter.close();
  }
});


test("the lane stays closed off-schedule, without a key, with the kill switch, or unapproved", async () => {
  const { db, adapter } = makeDb();
  try {
    seed(adapter);
    const calls: { model: string; body: Record<string, unknown> }[] = [];
    const fetchImpl = makeFetch(calls);

    const offSchedule = await runAiCompetitionRound(
      db,
      aiEnv({ FORECAST_DB: db }),
      SLOT + 3600,
      NOW + 3600,
      { fetchImpl },
    );
    assert.equal(offSchedule.reason, "outside_ai_schedule");

    const noKey = await runAiCompetitionRound(
      db,
      aiEnv({ FORECAST_DB: db, OPENROUTER_API_KEY: "" }),
      SLOT,
      NOW,
      { fetchImpl },
    );
    assert.equal(noKey.reason, "openrouter_key_missing");

    const killed = await runAiCompetitionRound(
      db,
      aiEnv({ FORECAST_DB: db, DR_AI_KILL_SWITCH: "1" }),
      SLOT,
      NOW,
      { fetchImpl },
    );
    assert.equal(killed.reason, "ai_kill_switch");

    const noBudget = await runAiCompetitionRound(
      db,
      aiEnv({ FORECAST_DB: db, DR_AI_BUDGET_USD_DAY: "0" }),
      SLOT,
      NOW,
      { fetchImpl },
    );
    assert.equal(noBudget.reason, "ai_budget_not_authorized");

    assert.equal(calls.length, 0, "no inference is attempted when the lane is closed");
  } finally {
    adapter.close();
  }
});

test("the 9-second receipt delay that silenced scheduled rounds no longer blocks evidence", async () => {
  // Production failure: the tick started at S, its own snapshots were persisted at
  // S+9, and the lane used the tick-start clock as the evidence cutoff, so it saw no
  // eligible evidence and returned before any dispatch (4 scheduled rounds lost).
  const { db, adapter } = makeDb();
  try {
    const tickStart = 1_796_270_400; // 2026-12-03T04:00:00Z, an AI round hour
    const received = tickStart + 9;  // exactly the observed 9 s delay
    for (const pool of [POOL_A, POOL_B]) {
      adapter.raw.exec(
        `INSERT OR REPLACE INTO indep_pools
           (pool, protocol, base_mint, quote_mint, quote_asset_class, lp_mint, base_vault,
            quote_vault, creator, first_discovered_at, discovery_slot, provenance_tier)
         VALUES ('${pool}','pumpswap','BaseMint11111111111111111111111111111111',
                 'So11111111111111111111111111111111111111112','native_wrapped_sol',
                 'LpMint111111111111111111111111111111111111','BaseVault111111111111111111111111111111',
                 'QuoteVault111111111111111111111111111111','Creator111111111111111111111111111111',
                 ${tickStart - 86400}, ${tickStart - 86400}, 'independently_sourced_evidence');`,
      );
      adapter.raw.exec(
        `INSERT OR REPLACE INTO indep_snapshots
           (slot, pool, received, finalized_slot, base_vault_amount, quote_vault_amount,
            lp_supply, swap_count, deposit_count, withdraw_count, unique_signers,
            provenance_tier, quote_raw, quote_decimals, chain_time)
         VALUES (${tickStart}, '${pool}', ${received}, 400000000, 12.5, 84000.0, 1000000, 2, 0, 0, 2,
                 'independently_sourced_evidence', '84097934015634', 9, ${received - 1});`,
      );
    }
    const env = aiEnv({ FORECAST_DB: db });
    const calls: { model: string; body: Record<string, unknown> }[] = [];

    // The old behaviour, reproduced: a stale clock sees nothing.
    const stale = await runAiCompetitionRound(db, env, tickStart, tickStart, {
      fetchImpl: makeFetch(calls),
      nowFn: () => tickStart,
    });
    assert.equal(stale.ran, false);
    assert.equal(stale.reason, "no_eligible_evidence");
    assert.equal(calls.length, 0, "no inference may be attempted without frozen evidence");

    // The fix: a fresh clock after persistence finds the same evidence and dispatches.
    const fresh = await runAiCompetitionRound(db, env, tickStart, tickStart, {
      fetchImpl: makeFetch(calls),
      nowFn: () => tickStart + 9.7,
      pilot: true,
    });
    assert.equal(fresh.ran, true);
    assert.equal(fresh.cases, 4);
    assert.equal(calls.length, 5);

    const round = await db
      .prepare("SELECT cutoff_utc, evidence_frozen_at, origin_utc, deadline_utc, pilot FROM ai_rounds WHERE round_id = ?1")
      .bind(fresh.round_id)
      .first<Record<string, number>>();
    // The cutoff is the post-collection clock, not the tick start.
    assert.equal(Number(round?.cutoff_utc), tickStart + 10);
    assert.equal(Number(round?.evidence_frozen_at), tickStart + 10);
    // Prospective guarantees unchanged: origin 900 s later, deadline 300 s before it.
    assert.equal(Number(round?.origin_utc) - Number(round?.cutoff_utc), 900);
    assert.equal(Number(round?.origin_utc) - Number(round?.deadline_utc), 300);
    assert.ok(Number(round?.deadline_utc) > Number(round?.cutoff_utc));
    assert.equal(Number(round?.pilot), 1);
  } finally {
    adapter.close();
  }
});


test("the reconciler repairs stranded reservations and counters idempotently", async () => {
  const { db, adapter } = makeDb();
  try {
    const now = NOW;
    // Reproduce the production divergence: 10 receipts, ledgers at 11/16 requests with
    // a 3,311 micro stranded reservation and 14,053 micro above the receipt total.
    await db
      .prepare("INSERT OR REPLACE INTO ai_budget (bucket, reserved_micro, spent_micro, requests, updated_at) VALUES (?1,?2,?3,?4,?5)")
      .bind("day:2026-12-02", 3311, 44063, 16, now)
      .run();
    await db
      .prepare("INSERT OR REPLACE INTO ai_budget (bucket, reserved_micro, spent_micro, requests, updated_at) VALUES (?1,?2,?3,?4,?5)")
      .bind("total", 3311, 44063, 11, now)
      .run();
    for (let i = 0; i < 10; i++) {
      await db
        .prepare(
          `INSERT OR REPLACE INTO ai_inference
             (round_id, model_id, provider, returned_model, dispatched_at, responded_at,
              latency_ms, http_status, prompt_tokens, completion_tokens, cost_micro,
              reserved_micro, status, detail, provider_request_id)
           VALUES ('ai-r1', ?1, 'p', 'm', ?2, ?2, 3000, 200, 900, 200, 3001, 3302, 'ok', '', ?3)`,
        )
        .bind(`model-${i}`, now - 100, `req-${i}`)
        .run();
    }

    const dry = await reconcileAiAccounting(db, now, { apply: false, dayKey: "day:2026-12-02" });
    assert.equal(dry.ledger.total_reserved, 3311, "dry run must not change the ledger");
    assert.ok(dry.applied.length === 0);
    assert.ok(dry.corrections.some((c) => c.scope === "unattributed_charges"));

    const first = await reconcileAiAccounting(db, now, { apply: true, dayKey: "day:2026-12-02" });
    assert.equal(first.ledger.total_reserved, 0, "stranded reservation released");
    // Conservative: the stranded 3,311 is charged, never refunded.
    assert.equal(first.ledger.total_spent, 44063 + 3311);
    assert.equal(first.ledger.total_requests, 10);
    assert.equal(first.ledger.day_requests, 10);
    assert.equal(first.unattributed_micro, 44063 - 30010);
    assert.equal(first.ok, true);

    // Idempotent: a second apply changes nothing and applies no new adjustment.
    const second = await reconcileAiAccounting(db, now, { apply: true, dayKey: "day:2026-12-02" });
    assert.equal(second.ledger.total_reserved, 0);
    assert.equal(second.ledger.total_spent, first.ledger.total_spent);
    assert.equal(second.applied.length, 0);
    const adj = await db
      .prepare("SELECT count(*) AS n FROM ai_budget_adjustments")
      .first<{ n: number }>();
    assert.equal(Number(adj?.n), 4, "two stranded + two counter adjustments, applied once");
  } finally {
    adapter.close();
  }
});

test("the reconciler apportions replicated per-record costs once and only once", async () => {
  const { db, adapter } = makeDb();
  try {
    seed(adapter);
    const env = aiEnv({ FORECAST_DB: db });
    const calls: { model: string; body: Record<string, unknown> }[] = [];
    const round = await runAiCompetitionRound(db, env, SLOT, NOW, {
      fetchImpl: makeFetch(calls),
      nowFn: () => NOW,
    });
    assert.equal(round.ran, true);

    const before = await db
      .prepare(
        `SELECT coalesce(sum(cost_usd),0) AS s FROM forecast_records WHERE tier = 'ai_competitor'`,
      )
      .first<{ s: number }>();
    const receipts = await db
      .prepare("SELECT coalesce(sum(cost_micro),0) AS m FROM ai_inference")
      .first<{ m: number }>();
    // Summing per-record cost must equal the summed request charges, not 40x them.
    assert.ok(
      Math.abs(Number(before?.s) - Number(receipts?.m) / 1_000_000) < 1e-6,
      "new rounds apportion the request charge across records",
    );

    // Historical replication: reproduce the old shape and repair it.
    await db
      .prepare(
        `UPDATE forecast_records SET cost_usd = ?1 WHERE tier = 'ai_competitor'`,
      )
      .bind(Number(receipts?.m) / 1_000_000)
      .run();
    const repaired = await reconcileAiAccounting(db, NOW, { apply: true, dayKey: budgetBuckets(NOW).day });
    assert.ok(repaired.corrections.some((c) => c.scope === "cost_apportion"));
    const after = await db
      .prepare(
        `SELECT coalesce(sum(cost_usd),0) AS s FROM forecast_records WHERE tier = 'ai_competitor'`,
      )
      .first<{ s: number }>();
    assert.ok(Math.abs(Number(after?.s) - Number(receipts?.m) / 1_000_000) < 1e-6);

    const again = await reconcileAiAccounting(db, NOW, { apply: true, dayKey: budgetBuckets(NOW).day });
    assert.equal(again.corrections.filter((c) => c.scope === "cost_apportion").length, 0);
  } finally {
    adapter.close();
  }
});


test("concurrent reservations cannot exceed the cap; timeouts are charged conservatively", async () => {
  const { db, adapter } = makeDb();
  try {
    // 12 concurrent 100,000-micro reservations against a 1,000,000 daily cap.
    const results = await Promise.all(
      Array.from({ length: 12 }, () => reserveBudget(db, NOW, 100_000)),
    );
    const granted = results.filter((r) => r.ok).length;
    assert.equal(granted, 10, "exactly the cap is granted, never more");
    const state = await readBudget(db, NOW);
    assert.equal(state.day.reserved, 1_000_000);
    assert.equal(state.day.requests, 10);
    assert.equal(state.remaining_today_micro, 0);

    // A refused reservation leaves both buckets untouched (exact rollback).
    const refused = await reserveBudget(db, NOW, 1);
    assert.equal(refused.ok, false);
    const afterRefusal = await readBudget(db, NOW);
    assert.equal(afterRefusal.day.reserved, 1_000_000);
    assert.equal(afterRefusal.total.reserved, 1_000_000);

    // Release everything, then prove a timeout is charged at its reservation.
    for (let i = 0; i < 10; i++) await reconcileBudget(db, NOW, 100_000, 100_000);
    const settled = await readBudget(db, NOW);
    assert.equal(settled.day.reserved, 0);
    assert.equal(settled.day.spent, 1_000_000);

    const reply = await callOpenRouter({
      apiKey: ["sk", "or", "v1", "fixture", "timeout"].join("-"),
      model: AI_ROSTER[0].model_id,
      system: "s",
      user: "u",
      maxTokens: 16,
      timeoutMs: 20,
      fetchImpl: ((_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          });
        })) as unknown as typeof fetch,
    });
    assert.equal(reply.ok, false);
    assert.equal(reply.error, "timeout");
    assert.equal(reply.requestId, null);
  } finally {
    adapter.close();
  }
});

test("a starved answer is recorded with its finish reason and reasoning spend", async () => {
  const { db, adapter } = makeDb();
  seed(adapter);
  const calls: { model: string; body: Record<string, unknown> }[] = [];
  const starved = async (_input: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    calls.push({ model: String(body.model), body });
    return new Response(
      JSON.stringify({
        id: `req-${String(body.model)}`,
        model: body.model,
        provider: "test-provider",
        choices: [{ message: { content: "" }, finish_reason: "length" }],
        usage: {
          prompt_tokens: 900,
          completion_tokens: 4000,
          completion_tokens_details: { reasoning_tokens: 3_995 },
        },
      }),
      { status: 200 },
    );
  };
  const env = aiEnv({ DR_AI_MAX_CASES: "2" });
  env.FORECAST_DB = adapter as unknown as D1Database;
  const res = await runAiCompetitionRound(db as unknown as D1Database, env, SLOT, NOW, {
    fetchImpl: starved as never,
    nowFn: () => NOW,
  });
  // Every model was dispatched and every answer was starved: the round is recorded as
  // failed, which is exactly what must not be hidden.
  assert.equal(res.reason, "all_models_failed");
  assert.equal(res.models_failed, AI_ROSTER.length);
  const rows = await db
    .prepare(
      "SELECT model_id, status, finish_reason, reasoning_tokens, provider_meta FROM ai_inference ORDER BY model_id",
    )
    .all<{ model_id: string; status: string; finish_reason: string; reasoning_tokens: number;
      provider_meta: string }>();
  assert.equal(rows.results.length, AI_ROSTER.length);
  for (const row of rows.results) {
    assert.equal(row.status, "invalid_output");
    assert.equal(row.finish_reason, "length");
    assert.equal(Number(row.reasoning_tokens), 3_995);
    const meta = JSON.parse(row.provider_meta) as Record<string, unknown>;
    assert.equal(meta.finish_reason, "length");
  }
  // The reasoning cap is *lowered* rather than the completion allowance raised.
  const deepseek = calls.find((c) => c.model === "deepseek/deepseek-v4.1-flash");
  const reasoning = (deepseek?.body.reasoning ?? {}) as Record<string, unknown>;
  // Non-reasoning operation: the cap was accepted but ignored by the routed providers.
  assert.equal(reasoning.enabled, false);
  assert.equal(reasoning.max_tokens, undefined);
  assert.equal(reasoning.effort, undefined);
  const routing = (deepseek?.body.provider ?? {}) as Record<string, unknown>;
  assert.equal(routing.require_parameters, true);
  assert.equal(routing.allow_fallbacks, false);
  assert.deepEqual(routing.order, ["DeepInfra", "InferenceNet"]);
  assert.equal(deepseek?.body.max_tokens, 4000);
});

test("a diagnostic inference is a one-shot: the database refuses a second attempt", async () => {
  const { db, adapter } = makeDb();
  seed(adapter);
  const env = aiEnv({ FORECAST_DB: db });
  const calls: { model: string; body: Record<string, unknown> }[] = [];
  const okFetch = async (_input: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    calls.push({ model: String(body.model), body });
    return new Response(
      JSON.stringify({
        id: "diag-request",
        model: body.model,
        provider: "DeepInfra",
        choices: [
          {
            message: { content: '{"predictions":[{"case_id":"diag-1","probability":0.5}],"abstentions":[]}' },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 500, completion_tokens: 40 },
      }),
      { status: 200 },
    );
  };

  const first = await runDiagnosticInference(db as never, env, {
    diagnosticId: "diag-test-1",
    slot: "deepseek-flash",
    now: NOW,
    fetchImpl: okFetch as never,
  });
  assert.equal(first.ran, true);
  assert.equal(first.result?.status, "ok");
  assert.equal(first.result?.provider, "DeepInfra");
  assert.equal(calls.length, 1);
  // Non-reasoning operation + pinned routing travel with the production config.
  const reasoning = (calls[0].body.reasoning ?? {}) as Record<string, unknown>;
  assert.equal(reasoning.enabled, false);
  const routing = (calls[0].body.provider ?? {}) as Record<string, unknown>;
  assert.equal(routing.require_parameters, true);

  const second = await runDiagnosticInference(db as never, env, {
    diagnosticId: "diag-test-1",
    slot: "deepseek-flash",
    now: NOW + 60,
    fetchImpl: okFetch as never,
  });
  assert.equal(second.ran, false);
  assert.equal(second.reason, "diagnostic_already_used");
  assert.equal(calls.length, 1, "no second inference is dispatched");
});
