import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  INDEPENDENT_MODELS,
  commitmentDigest,
  merkleRootHex,
  resolveMaturedIndependentChallenges,
} from "../src/forecast_engine.ts";
import {
  type ForecastEnv,
  handleForecastFetch,
  runForecastTick,
} from "../src/index.ts";
import {
  PUMPSWAP_PROGRAM_ID,
  base58Encode,
  classifyPumpSwapTx,
  decodePumpSwapPool,
  runIndependentPumpSwapTick,
} from "../src/pumpswap.ts";
import { createTestD1 } from "./sqlite_d1.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCHEMA = [
  join(HERE, "..", "migrations", "0001_forecast_init.sql"),
  join(HERE, "..", "migrations", "0002_coverage_and_fairness.sql"),
  join(HERE, "..", "migrations", "0003_rpc_governance_and_publication.sql"),
  join(HERE, "..", "migrations", "0004_independent_evidence.sql"),
  join(HERE, "..", "migrations", "0005_alert_delivery.sql"),
  join(HERE, "..", "migrations", "0006_ai_competition.sql"),
  join(HERE, "..", "migrations", "0007_ai_integrity.sql"),
  join(HERE, "..", "migrations", "0008_transaction_coverage.sql"),
  join(HERE, "..", "migrations", "0009_coverage_probe_detail.sql"),
  join(HERE, "..", "migrations", "0010_attestation_scheduler.sql"),
  join(HERE, "..", "migrations", "0011_multi_horizon_evaluation.sql"),
  join(HERE, "..", "migrations", "0012_coverage_queue.sql"),
  join(HERE, "..", "migrations", "0013_activity_counter_integrity.sql"),
];

function makePoolAccountBase64(opts: {
  lpSupply?: bigint;
  quoteIsSol?: boolean;
}): string {
  const buf = new Uint8Array(301);
  // Discriminator f19a6d0411b16dbc
  const disc = [0xf1, 0x9a, 0x6d, 0x04, 0x11, 0xb1, 0x6d, 0xbc];
  buf.set(disc, 0);
  buf[8] = 254;
  const view = new DataView(buf.buffer);
  view.setUint16(9, 1, true);
  // Distinct 32-byte pubkeys for creator, baseMint, quoteMint, lpMint, baseVault, quoteVault
  buf.fill(0x11, 11, 43);
  buf.fill(0x22, 43, 75);
  if (opts.quoteIsSol) {
    // So11111111111111111111111111111111111111112
    const wsol = Buffer.from(
      "069b8857feab8184fb687f634618c035dac439dc1aeb3b5598a0f00000000001",
      "hex",
    );
    buf.set(wsol, 75);
  } else {
    buf.fill(0x33, 75, 107);
  }
  buf.fill(0x44, 107, 139);
  buf.fill(0x55, 139, 171);
  buf.fill(0x66, 171, 203);
  view.setBigUint64(203, opts.lpSupply ?? 987654321n, true);
  return Buffer.from(buf).toString("base64");
}

function makeMockRpcFetch(state: { quoteAmount: number; lpSupply: bigint; swaps: boolean }) {
  const poolAddr = base58Encode(new Uint8Array(32).fill(0x77));
  const signerAddr = base58Encode(new Uint8Array(32).fill(0x88));

  let tick = -1;
  const fetchImpl = async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      id: number;
      method: string;
      params: unknown[];
    };
    const { method, params, id } = body;
    let result: unknown = null;

    if (method === "getSignaturesForAddress") {
      tick++;
      result = state.swaps ? [{ signature: "sig" + tick, err: null, slot: 1000 }] : [];
    } else if (method === "getTransaction") {
      result = {
        slot: 1000,
        blockTime: 1800000000 + tick * 900,
        meta: {
          err: null,
          logMessages: ["Program log: Instruction: Buy"],
          innerInstructions: [
            {
              index: 0,
              instructions: [{ programId: PUMPSWAP_PROGRAM_ID, data: base58Encode(Uint8Array.from([102,6,61,18,1,218,235,234])), accounts: [poolAddr] }],
            },
          ],
        },
        transaction: {
          message: {
            accountKeys: [{ pubkey: signerAddr, signer: true }],
            instructions: [],
          },
        },
      };
    } else if (method === "getBlockTime") {
      result = 1800000000 + tick * 900;
    } else if (method === "getMultipleAccounts") {
      const addrs = params[0] as string[];
      const opts = params[1] as { encoding?: string };
      if (opts.encoding === "base64") {
        const b64 = makePoolAccountBase64({ lpSupply: state.lpSupply, quoteIsSol: true });
        result = {
          context: { slot: 1001 },
          value: addrs.map(() => ({
            owner: PUMPSWAP_PROGRAM_ID,
            data: [b64, "base64"],
          })),
        };
      } else {
        // jsonParsed: either mints (1 addr per pool) or vaults (2 addrs per pool)
        result = {
          context: { slot: 1002 + tick },
          value: addrs.map((_, idx) => ({
            data: {
              parsed: {
                type: "account",
                info:
                  addrs.length === 1
                    ? {
                        decimals: 6,
                        supply: "1000000000000",
                        mintAuthority: null,
                        freezeAuthority: null,
                      }
                    : {
                        mint: idx % 2 === 0 ? base58Encode(new Uint8Array(32).fill(0x22)) : "So11111111111111111111111111111111111111112",
                        tokenAmount: {
                          decimals: 6, amount: String((idx % 2 === 0 ? 500000 : state.quoteAmount) * 1e6),
                          uiAmount: idx % 2 === 0 ? 500000 : state.quoteAmount,
                        },
                      },
              },
            },
          })),
        };
      }
    }

    return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  return { fetchImpl, poolAddr };
}

test("decodePumpSwapPool decodes Anchor layout and rejects bad discriminator", () => {
  const b64 = makePoolAccountBase64({ lpSupply: 424242n, quoteIsSol: true });
  const decoded = decodePumpSwapPool("PoolTest11111111111111111111111111111111111", b64);
  assert.equal(decoded.poolBump, 254);
  assert.equal(decoded.index, 1);
  assert.equal(decoded.quoteMint, "So11111111111111111111111111111111111111112");
  assert.equal(decoded.quoteAssetClass, "native_wrapped_sol");
  assert.equal(decoded.lpSupply, 424242);

  const bad = Buffer.alloc(301, 0).toString("base64");
  assert.throws(() => decodePumpSwapPool("PoolTest", bad), /Unexpected PumpSwap discriminator/);
});

test("classifyPumpSwapTx handles inner aggregator CPI instructions and skips failed txs", () => {
  const ok = classifyPumpSwapTx({
    slot: 55,
    blockTime: 1700000000,
    meta: {
      err: null,
      logMessages: ["Program log: Instruction: Sell"],
      innerInstructions: [
        { index: 0, instructions: [{ programId: PUMPSWAP_PROGRAM_ID, data: base58Encode(Uint8Array.from([51,230,133,164,1,127,131,173])), accounts: ["PoolInner1"] }] },
      ],
    },
    transaction: {
      message: {
        accountKeys: [{ pubkey: "Signer1", signer: true }],
        instructions: [{ programId: "JupiterAgg", accounts: ["Other"] }],
      },
    },
  });
  assert.deepEqual(ok, [{
    pool: "PoolInner1",
    kind: "sell",
    slot: 55,
    blockTime: 1700000000,
    signer: "Signer1",
  }]);

  const failed = classifyPumpSwapTx({
    slot: 55,
    meta: { err: { InstructionError: [0, "Custom"] } },
  });
  assert.deepEqual(failed, []);
});

test("commitmentDigest and merkleRootHex are deterministic 64-hex digests", async () => {
  const d1 = await commitmentDigest({
    challenge_id: "c1",
    decision_utc: 1800000000,
    horizon_hours: 1,
    model: "persistence/v1.0",
    nonce: "aa".repeat(32),
    origin_utc: 1800000060,
    probability_ppm: 500000,
    sequence: 1,
    target: "quote_reserve_drop_50",
  });
  const d2 = await commitmentDigest({
    challenge_id: "c2",
    decision_utc: 1800000000,
    horizon_hours: 1,
    model: "rules/v1.0",
    nonce: "bb".repeat(32),
    origin_utc: 1800000060,
    probability_ppm: 250000,
    sequence: 2,
    target: "quote_reserve_drop_50",
  });
  assert.equal(d1.length, 64);
  const rootA = await merkleRootHex([d1, d2]);
  const rootB = await merkleRootHex([d2, d1, d1]);
  assert.equal(rootA, rootB);
  assert.equal(rootA.length, 64);
});

test("kill switch halts tick cleanly and atomic lease blocks concurrent writer", async () => {
  const { db, adapter } = createTestD1(SCHEMA);
  try {
    let rpcCalls = 0;
    const countingFetch = async () => {
      rpcCalls += 1;
      return new Response("{}");
    };
    const env: ForecastEnv = {
      FORECAST_DB: db,
      DR_KILL_SWITCH: "1",
    };
    const halted = await runForecastTick(env, { nowFn: () => 1800000005, fetchImpl: countingFetch });
    assert.equal(halted.ran, false);
    assert.equal(halted.reason, "kill_switch_active");
    assert.equal(rpcCalls, 0);

    // Pre-hold lease and ensure second writer gets writer_busy
    await db
      .prepare(
        "INSERT INTO forecast_lease (id, owner, leased_at, expires_at, updated_at) VALUES (1, 'other', 1800000000, 1800000500, 1800000000)",
      )
      .run();
    const busy = await runForecastTick(
      { FORECAST_DB: db, DR_KILL_SWITCH: "0" },
      { nowFn: () => 1800000010, fetchImpl: countingFetch },
    );
    assert.equal(busy.ran, false);
    assert.equal(busy.reason, "writer_busy");
    assert.equal(rpcCalls, 0);
  } finally {
    adapter.close();
  }
});

test("full PumpSwap tick -> forecast round -> Merkle batch -> idempotent resolution", async () => {
  const { db, adapter } = createTestD1(SCHEMA);
  try {
    const rpcState = { quoteAmount: 100, lpSupply: 1000n, swaps: true };
    const { fetchImpl } = makeMockRpcFetch(rpcState);
    const env: ForecastEnv = {
      FORECAST_DB: db,
      SOLANA_RPC_URL: "https://mock-rpc.example",
      DR_RPC_MAX_CALLS_PER_SECOND: "50",
      DR_KILL_SWITCH: "0",
      DR_MAX_RPC_CALLS_PER_TICK: "12",
      DR_MAX_POOLS_TRACKED: "20",
      DR_MAX_CHALLENGES_PER_ROUND: "10",
    };

    const t0 = 1800000000; // divisible by 3600
    const tick0 = await runForecastTick(env, { nowFn: () => t0 + 10, fetchImpl });
    assert.equal(tick0.ran, true);
    const round0 = tick0.forecast_round as { challenges: number; forecasts: number; merkleRoot: string };
    assert.equal(round0.challenges, 2);
    assert.equal(round0.forecasts, 6); // 2 targets x 3 independent models
    assert.equal(round0.merkleRoot.length, 64);

    // Next 4 15-minute slots: quote drops below 50% (to 40) on slot 2, swaps continue
    rpcState.quoteAmount = 90;
    await runForecastTick(env, { nowFn: () => t0 + 900 + 10, fetchImpl });
    rpcState.quoteAmount = 40;
    await runForecastTick(env, { nowFn: () => t0 + 1800 + 10, fetchImpl });
    rpcState.quoteAmount = 35;
    await runForecastTick(env, { nowFn: () => t0 + 2700 + 10, fetchImpl });
    rpcState.quoteAmount = 30;
    await runForecastTick(env, { nowFn: () => t0 + 3600 + 10, fetchImpl });

    // Matured past origin_utc + 3600 + 1200 -> resolve!
    const res1 = await resolveMaturedIndependentChallenges(db, t0 + 5400);
    assert.equal(res1.settled, 2);

    // Idempotent re-run produces 0 duplicate settlements
    const res2 = await resolveMaturedIndependentChallenges(db, t0 + 5405);
    assert.equal(res2.settled, 0);

    const rows = await db
      .prepare(
        `SELECT c.target, r.status, r.outcome
         FROM forecast_resolutions r
         JOIN forecast_challenges c ON c.challenge_id = r.challenge_id
         ORDER BY c.target`,
      )
      .all<{ target: string; status: string; outcome: number }>();
    assert.deepEqual(rows.results, [
      { target: "quote_reserve_drop_50", status: "resolved_positive", outcome: 1 },
      { target: "swap_activity_persists", status: "resolved_positive", outcome: 1 },
    ]);
  } finally {
    adapter.close();
  }
});

test("resolution distinguishes resolved_negative and censored_incomplete_coverage", async () => {
  const { db, adapter } = createTestD1(SCHEMA);
  try {
    const rpcState = { quoteAmount: 100, lpSupply: 1000n, swaps: true };
    const { fetchImpl } = makeMockRpcFetch(rpcState);
    const env: ForecastEnv = {
      FORECAST_DB: db,
      SOLANA_RPC_URL: "https://mock-rpc.example",
      DR_RPC_MAX_CALLS_PER_SECOND: "50",
      DR_KILL_SWITCH: "0",
    };

    // Round 1: full 4-slot coverage with stable quoteAmount=100 and zero swaps after origin
    const t0 = 1800000000;
    await runForecastTick(env, { nowFn: () => t0 + 10, fetchImpl });
    rpcState.swaps = false;
    for (const dt of [900, 1800, 2700, 3600]) {
      await runForecastTick(env, { nowFn: () => t0 + dt + 10, fetchImpl });
    }
    const rNeg = await resolveMaturedIndependentChallenges(db, t0 + 5400);
    assert.equal(rNeg.settled, 2);
    const negRows = await db
      .prepare(
        `SELECT c.target, r.status, r.outcome
         FROM forecast_resolutions r
         JOIN forecast_challenges c ON c.challenge_id = r.challenge_id
         WHERE c.round_id = ?1
         ORDER BY c.target`,
      )
      .bind(`indep-${t0}-1h`)
      .all<{ target: string; status: string; outcome: number | null }>();
    assert.deepEqual(negRows.results, [
      { target: "quote_reserve_drop_50", status: "resolved_negative", outcome: 0 },
      { target: "swap_activity_persists", status: "censored_incomplete_coverage", outcome: null },
    ]);

    // Round 2 at t0+3600 already exists (created on the 5th tick above) with ZERO subsequent slots -> censored!
    const rCens = await resolveMaturedIndependentChallenges(db, t0 + 3600 + 5400);
    assert.equal(rCens.settled, 2);
    const censRows = await db
      .prepare(
        `SELECT c.target, r.status, r.outcome
         FROM forecast_resolutions r
         JOIN forecast_challenges c ON c.challenge_id = r.challenge_id
         WHERE c.round_id = ?1
         ORDER BY c.target`,
      )
      .bind(`indep-${t0 + 3600}-1h`)
      .all<{ target: string; status: string; outcome: number | null }>();
    assert.deepEqual(censRows.results, [
      { target: "quote_reserve_drop_50", status: "censored_incomplete_coverage", outcome: null },
      { target: "swap_activity_persists", status: "censored_incomplete_coverage", outcome: null },
    ]);
  } finally {
    adapter.close();
  }
});

test("HTTP /health and /diagnostics enforce Bearer auth and method guards", async () => {
  const { db, adapter } = createTestD1(SCHEMA);
  try {
    const token = "a".repeat(32);
    const env: ForecastEnv = {
      FORECAST_DB: db,
      DR_FORECAST_TOKEN: token,
      DR_ALLOW_LICENSED_FORECASTING: "0",
      DR_AI_BUDGET_USD_DAY: "0",
    };

    const rPost = await handleForecastFetch(
      new Request("https://example.workers.dev/health", { method: "POST" }),
      env,
    );
    assert.equal(rPost.status, 405);

    const rUnauth = await handleForecastFetch(
      new Request("https://example.workers.dev/health"),
      env,
    );
    assert.equal(rUnauth.status, 401);

    const rNotFound = await handleForecastFetch(
      new Request("https://example.workers.dev/other", {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
    );
    assert.equal(rNotFound.status, 404);

    const rOk = await handleForecastFetch(
      new Request("https://example.workers.dev/diagnostics", {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
      () => 1800000000,
    );
    assert.equal(rOk.status, 200);
    const body = (await rOk.json()) as Record<string, unknown>;
    assert.equal(body.service, "dead-reckoning-forecast");
    assert.equal(body.provenance_tier, "independently_sourced_evidence");
    assert.equal((body.controls as Record<string, unknown>).allow_licensed_forecasting, false);
  } finally {
    adapter.close();
  }
});

test("RPC failover on HTTP 403 and snapshot-first backpressure coverage log", async () => {
  const { db, adapter } = createTestD1(SCHEMA);
  try {
    const rpcState = { quoteAmount: 80, lpSupply: 500n, swaps: true };
    const { fetchImpl } = makeMockRpcFetch(rpcState);
    const urlsHit: string[] = [];
    const failoverFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const u = String(input);
      urlsHit.push(u);
      if (u.includes("blocked.example")) {
        return new Response("Forbidden", { status: 403 });
      }
      return fetchImpl(input, init);
    };

    const r1 = await runIndependentPumpSwapTick({
      db,
      rpcUrls: ["https://blocked.example", "https://fallback.example"],
      slot: 1_800_000_000,
      now: 1_800_000_010,
      maxRpcCalls: 12,
      creditsPerTick: 24,
      dailyCredits: 5_000,
      monthlyCredits: 100_000,
      maxCallsPerSecond: 50,
      allowPublicHosts: false,
      endpointCooldownSeconds: 900,
      maxPoolsTracked: 20,
      fetchImpl: failoverFetch,
    });
    assert.equal(r1.discovered, 1);
    assert.equal(r1.snapshotted, 1);
    assert.equal(r1.endpointHost, "fallback.example");
    assert.equal(r1.coverageRatio, 1);
    assert.ok(urlsHit.some((u) => u.includes("blocked.example")));

    // Persisted circuit breaker: a 403 endpoint is not retried inside its cooldown window.
    const blockedState = await db
      .prepare("SELECT blocked_until, consecutive_failures FROM indep_rpc_endpoint_state WHERE host = ?1")
      .bind("blocked.example")
      .first<{ blocked_until: number; consecutive_failures: number }>();
    assert.ok(Number(blockedState?.blocked_until ?? 0) > 1_800_000_010);
    urlsHit.length = 0;
    const rBlocked = await runIndependentPumpSwapTick({
      db,
      rpcUrls: ["https://blocked.example", "https://fallback.example"],
      slot: 1_800_000_900,
      now: 1_800_000_910,
      maxRpcCalls: 12,
      creditsPerTick: 24,
      dailyCredits: 5_000,
      monthlyCredits: 100_000,
      maxCallsPerSecond: 50,
      allowPublicHosts: false,
      endpointCooldownSeconds: 900,
      maxPoolsTracked: 20,
      fetchImpl: failoverFetch,
    });
    assert.ok(!urlsHit.some((u) => u.includes("blocked.example")));
    assert.equal(rBlocked.endpointHost, "fallback.example");

    // Tight provider credit budget (4 credits -> 2 reserved for snapshots -> discovery skipped)
    const r2 = await runIndependentPumpSwapTick({
      db,
      rpcUrls: ["https://fallback.example"],
      slot: 1_800_009_000,
      now: 1_800_009_010,
      maxRpcCalls: 4,
      creditsPerTick: 4,
      dailyCredits: 5_000,
      monthlyCredits: 100_000,
      maxCallsPerSecond: 50,
      allowPublicHosts: false,
      endpointCooldownSeconds: 900,
      maxPoolsTracked: 20,
      fetchImpl: failoverFetch,
    });
    assert.equal(r2.discoverySkippedBackpressure, true);
    assert.equal(r2.snapshotted, 1);
    assert.equal(r2.coverageRatio, 1);
    assert.equal(r2.rpcCalls, 3);
    assert.equal(r2.rpcCredits, 3);

    const covRow = await db
      .prepare("SELECT * FROM indep_coverage_log WHERE slot = 1800009000")
      .first<Record<string, unknown>>();
    assert.equal(covRow?.discovery_skipped_backpressure, 1);
    assert.equal(covRow?.coverage_ratio, 1);
    assert.equal(covRow?.rpc_credits_used, 3);

    // Weighted credit spend is persisted for both the UTC day and UTC month buckets.
    const usage = await db
      .prepare("SELECT bucket, credits, calls FROM indep_rpc_usage ORDER BY bucket")
      .all<{ bucket: string; credits: number; calls: number }>();
    assert.ok(usage.results.length >= 2);
    assert.ok(usage.results.every((u) => Number(u.credits) >= 2));
  } finally {
    adapter.close();
  }
});

test("INDEPENDENT_MODELS match Python observatory/models.py reference outputs exactly", () => {
  // Reference vector computed directly by Python PersistenceBaseline, RuleBasedLiquidityActivityBaseline, EwmaTrendModel:
  // target=quote_reserve_drop_50, horizon=1, quote_vault_amount=4.0, swaps=0, ratio1h=0.6 (drawdown=-0.4)
  const [pers, rules, ewma] = INDEPENDENT_MODELS;
  assert.equal(pers.predict("quote_reserve_drop_50", 1, 4.0, 0, 0.6), 700_000);
  assert.equal(pers.predict("quote_reserve_drop_50", 1, 50.0, 2, 0.95), 350_000);
  assert.equal(pers.predict("swap_activity_persists", 1, 50.0, 2, 0.95), 800_000);
  assert.equal(pers.predict("swap_activity_persists", 1, 50.0, 0, 0.95), 150_000);

  // Rules: risk = +1.0 (q<5) + 1.1 (draw<=-0.25) = 2.1; hadj = 0.25*ln(2) = 0.1732868; sigmoid(2.1 + 0.1732868 - 0.6) = sigmoid(1.6732868)
  const expectedRules = Math.round((1 / (1 + Math.exp(-(2.1 + 0.25 * Math.log(2) - 0.6)))) * 1_000_000);
  assert.equal(rules.predict("quote_reserve_drop_50", 1, 4.0, 0, 0.6), expectedRules);

  // EWMA: lr = ln(0.6); combined = 0.7 * lr; sigmoid(-1.5 * combined - 0.3)
  const expectedEwma = Math.round((1 / (1 + Math.exp(-(-1.5 * 0.7 * Math.log(0.6) - 0.3)))) * 1_000_000);
  assert.equal(ewma.predict("quote_reserve_drop_50", 1, 4.0, 0, 0.6), expectedEwma);
});

test("sampled reserve uses frozen u64 units and chain time; replayed out-of-window swaps cannot settle", async () => {
  const {db, adapter} = createTestD1(SCHEMA);
  try {
    const t = 1800000000;
    const {fetchImpl, poolAddr} = makeMockRpcFetch({quoteAmount:100, lpSupply:100n, swaps:true});
    await runForecastTick({FORECAST_DB:db, SOLANA_RPC_URL:"https://mock-rpc.example",
      DR_RPC_MAX_CALLS_PER_SECOND:"50"}, {nowFn:()=>t+10, fetchImpl});
    // Inject exact raw-unit origin values into the test fixture only. Both sides of
    // this threshold are indistinguishable if converted to JavaScript Number.
    const row = await db.prepare("SELECT challenge_id,evidence_json FROM forecast_challenges WHERE target='quote_reserve_drop_50'").first<{challenge_id:string; evidence_json:string}>();
    const packet = JSON.parse(row!.evidence_json);
    packet.features.quote_raw = "18014398509481985";
    await db.prepare("UPDATE forecast_challenges SET evidence_json=? WHERE challenge_id=?").bind(JSON.stringify(packet),row!.challenge_id).run();
    await db.prepare(`INSERT INTO indep_snapshots (slot,pool,received,finalized_slot,quote_raw,quote_decimals,chain_time,provenance_tier)
      VALUES (?,?,?,?,?,?,?,'independently_sourced_evidence')`).bind(t+900,poolAddr,t+920,1100,"9007199254740992",6,t+910).run();
    // The collector's fixture swap occurred before forecast origin.
    await resolveMaturedIndependentChallenges(db,t+5500);
    const results = await db.prepare("SELECT c.target,r.status FROM forecast_challenges c JOIN forecast_resolutions r USING(challenge_id) ORDER BY c.target").all();
    assert.deepEqual(results.results, [
      {target:"quote_reserve_drop_50",status:"resolved_positive"},
      {target:"swap_activity_persists",status:"censored_incomplete_coverage"}
    ]);
  } finally { adapter.close(); }
});

/**
 * 2026-12-04 coverage-capacity decision, pinned as a regression guard.
 *
 * The per-tick allowance rises 12 -> 20 calls and 24 -> 40 weighted credits, with an
 * explicit 8-call / 16-credit slice reserved for txcov/v1 sweeping. The daily and
 * monthly credit ceilings are the binding guards and must not move.
 */
test("published coverage-capacity configuration stays inside the approved ceilings", async () => {
  const { readFileSync } = await import("node:fs");
  const raw = readFileSync(join(HERE, "..", "wrangler.jsonc"), "utf-8");
  const config = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, "")) as {
    vars: Record<string, string>;
  };
  const vars = config.vars;

  assert.equal(vars.DR_MAX_RPC_CALLS_PER_TICK, "20");
  assert.equal(vars.DR_RPC_CREDITS_PER_TICK, "40");
  assert.equal(vars.DR_COVERAGE_RESERVED_CALLS, "8");
  assert.equal(vars.DR_COVERAGE_MAX_WINDOWS, "6");
  assert.equal(vars.DR_COVERAGE_MAX_TXS, "12");

  // Ceilings, population, schedule and budgets are untouched by this decision.
  assert.equal(vars.DR_RPC_DAILY_CREDITS, "5000");
  assert.equal(vars.DR_RPC_MONTHLY_CREDITS, "100000");
  assert.equal(vars.DR_MAX_POOLS_TRACKED, "20");
  assert.equal(vars.DR_AI_BUDGET_USD_DAY, "1.00");
  assert.equal(vars.DR_ALLOW_LICENSED_FORECASTING, "0");
  assert.equal(vars.DR_ALLOW_PUBLIC_RPC_FALLBACK, "0");

  // The coverage slice must be a strict subset of the tick allowance on both axes.
  const calls = Number(vars.DR_MAX_RPC_CALLS_PER_TICK);
  const credits = Number(vars.DR_RPC_CREDITS_PER_TICK);
  const reserveCalls = Number(vars.DR_COVERAGE_RESERVED_CALLS);
  assert.ok(reserveCalls > 0 && reserveCalls < calls);
  assert.ok(calls - reserveCalls >= 10, "collection must keep at least 10 calls per tick");
  assert.ok(credits >= calls, "weighted credits must be at least the call allowance");
  assert.ok(Number(vars.DR_COVERAGE_RESERVE_CREDITS) < reserveCalls * 2);
});

/**
 * Measurement-epoch guard: a reserve challenge whose origin predates the native-unit
 * epoch must never be scored, because the stored scale changed at that boundary.
 */
test("reserve challenges that predate the unit epoch are censored, never scored", async () => {
  const { db, adapter } = createTestD1(SCHEMA);
  try {
    const { QUOTE_UNIT_EPOCH_START_UTC } = await import("../src/forecast_engine.ts");
    const origin = QUOTE_UNIT_EPOCH_START_UTC - 5400; // 90 minutes before the epoch
    const roundId = `indep-${origin}-1h`;
    await db.prepare(
      `INSERT INTO forecast_rounds (round_id, created_at, origin_utc, horizon_hours, target,
         provenance_tier, feature_version, prompt_version, status)
       VALUES (?,?,?,1,'quote_reserve_drop_50','independently_sourced_evidence','independent/v2.0','p', 'open')`,
    ).bind(roundId, origin, origin).run();
    await db.prepare(
      `INSERT INTO forecast_challenges (challenge_id, round_id, subject_id, cluster_id, stratum,
         lifecycle_state, origin_utc, cutoff_utc, deadline_utc, horizon_hours, target,
         provenance_tier, evidence_hash, evidence_json, eligible)
       VALUES ('c1',?, 'pool1','cluster1','low_native','independent_chain_native',?,?,?,1,
         'quote_reserve_drop_50','independently_sourced_evidence','h',?,'1')`,
    ).bind(
      roundId,
      origin,
      origin - 120,
      origin - 1,
      JSON.stringify({ features: { quote_raw: "1000", quote_decimals: 9, finalized_slot: 10 } }),
    ).run();

    await resolveMaturedIndependentChallenges(db, origin + 7200);
    const row = await db
      .prepare("SELECT status, outcome, explanation FROM forecast_resolutions WHERE challenge_id='c1'")
      .first<{ status: string; outcome: number | null; explanation: string }>();
    assert.equal(row?.status, "censored_incomplete_coverage");
    assert.equal(row?.outcome, null);
    assert.match(String(row?.explanation), /predates the native-unit measurement epoch/);
  } finally {
    adapter.close();
  }
});

/**
 * The published coverage slice must be accepted by the code's own validation bounds.
 *
 * 2026-12-04: raising DR_COVERAGE_RESERVED_CALLS above the old 0..4 bound made every
 * scheduled tick throw before any RPC call. This asserts the deployed pair is valid and
 * that an over-large slice is rejected rather than silently starving collection.
 */
test("accepts the deployed coverage slice and rejects one that would starve collection", async () => {
  const { readFileSync } = await import("node:fs");
  const raw = readFileSync(join(HERE, "..", "wrangler.jsonc"), "utf-8");
  const vars = (JSON.parse(raw.replace(/^\s*\/\/.*$/gm, "")) as { vars: Record<string, string> }).vars;
  const reserve = Number(vars.DR_COVERAGE_RESERVED_CALLS);
  assert.ok(Number.isInteger(reserve) && reserve >= 0 && reserve <= 8, "slice must fit the code bound");
  assert.ok(reserve < Number(vars.DR_MAX_RPC_CALLS_PER_TICK));

  const { db, adapter } = createTestD1(SCHEMA);
  try {
    const { fetchImpl } = makeMockRpcFetch({ quoteAmount: 100, lpSupply: 1000n, swaps: false });
    const base: ForecastEnv = {
      FORECAST_DB: db,
      SOLANA_RPC_URL: "https://mock-rpc.example",
      DR_RPC_MAX_CALLS_PER_SECOND: "50",
      DR_MAX_RPC_CALLS_PER_TICK: "20",
      DR_RPC_CREDITS_PER_TICK: "40",
    };
    // Deployed value: runs, and the tick is not aborted.
    const ok = await runForecastTick({ ...base, DR_COVERAGE_RESERVED_CALLS: "8" }, {
      nowFn: () => 1800000000 + 10,
      fetchImpl,
    });
    assert.equal(ok.ran, true);
    assert.equal(ok.reason ?? null, null);

    // A slice outside the code bound is refused outright...
    await assert.rejects(
      () => runForecastTick({ ...base, DR_COVERAGE_RESERVED_CALLS: "9" }, {
        nowFn: () => 1800000000 + 10,
        fetchImpl,
      }),
      /Invalid integer env/,
    );
    // ...and a slice equal to the whole allowance can never starve collection silently.
    await assert.rejects(
      () =>
        runForecastTick(
          { ...base, DR_MAX_RPC_CALLS_PER_TICK: "8", DR_COVERAGE_RESERVED_CALLS: "8" },
          { nowFn: () => 1800000000 + 10, fetchImpl },
        ),
      /DR_COVERAGE_RESERVED_CALLS must be less than/,
    );
  } finally {
    adapter.close();
  }
});
