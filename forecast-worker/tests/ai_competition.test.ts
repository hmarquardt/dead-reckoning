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
  readBudget,
  reconcileBudget,
  reserveBudget,
  runAiCompetitionRound,
  worstCaseCostMicro,
  type AiEnv,
  type AiPacket,
} from "../src/ai_competition.ts";
import { createTestD1 } from "./sqlite_d1.ts";

const HERE = import.meta.dirname;
const SCHEMA = [
  "0001_forecast_init.sql",
  "0002_coverage_and_fairness.sql",
  "0003_rpc_governance_and_publication.sql",
  "0004_independent_evidence.sql",
  "0005_alert_delivery.sql",
  "0006_ai_competition.sql",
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
    const packet = await buildAiPacket(db, SLOT, NOW, 4);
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
    const rounds = await db.prepare("SELECT count(*) AS n FROM ai_rounds").first<{ n: number }>();
    assert.equal(Number(rounds?.n), 0);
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
