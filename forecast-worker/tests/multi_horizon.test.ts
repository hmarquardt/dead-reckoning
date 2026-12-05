/**
 * Priority 1 — Genuine longer-horizon (6h, 24h, 72h) forecasting tests.
 *
 * Verifies:
 *   - Predeclared staggered schedule (:15, :30, :45 UTC) never contends with :00 1h lanes
 *   - Archive-depth gating before issuance (8h / 26h / 74h post-epoch history)
 *   - Horizon-appropriate point-in-time features (no lookahead, no cross-epoch math)
 *   - Horizon- and target-appropriate model probabilities (not relabeled 1h probabilities)
 *   - Explicit resolution semantics: sampled threshold crossing, terminal reserve decline,
 *     and persistent distress; no premature settlement before horizon maturity
 *   - Longer-horizon AI rounds with identical evidence, matched baselines, and zero swap targets
 *   - Protocol-version separation in `independent_evaluation`
 */

import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  AI_MULTI_HORIZON_PROMPT_VERSION,
  buildMultiHorizonAiPacket,
  runMultiHorizonAiCompetitionRound,
  type AiEnv,
} from "../src/ai_competition.ts";
import {
  HORIZON_SCHEDULES,
  MULTI_HORIZON_FEATURE_VERSION,
  MULTI_HORIZON_MODELS,
  QUOTE_UNIT_EPOCH_START_UTC,
  TARGET_DEFINITIONS,
  extractMultiHorizonPoolFeatures,
  resolveMaturedIndependentChallenges,
  runLongerHorizonForecastRound,
  scheduledLongerHorizonForSlot,
  type MultiHorizonFeatures,
} from "../src/forecast_engine.ts";
import { SLOT } from "../src/pumpswap.ts";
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
].map((f) => join(HERE, "..", "migrations", f));

const POOL_MOVING = "MhPoolMoving".padEnd(32, "a");
const POOL_FROZEN = "MhPoolFrozen".padEnd(32, "b");

function seedHistory(
  adapter: ReturnType<typeof createTestD1>["adapter"],
  endSlot: number,
  hoursBack: number,
  opts: { movingDropAtEnd?: boolean } = {},
) {
  const exec = (sql: string) => adapter.raw.exec(sql);
  for (const pool of [POOL_MOVING, POOL_FROZEN]) {
    exec(
      `INSERT OR REPLACE INTO indep_pools
         (pool, protocol, base_mint, quote_mint, quote_asset_class, lp_mint, base_vault,
          quote_vault, creator, first_discovered_at, discovery_slot, provenance_tier)
       VALUES ('${pool}','pumpswap','BaseMint11111111111111111111111111111111',
               'So11111111111111111111111111111111111111112','native_wrapped_sol',
               'LpMint111111111111111111111111111111111111','BaseVault111111111111111111111111111111',
               'QuoteVault111111111111111111111111111111','Creator111111111111111111111111111111',
               ${endSlot - hoursBack * 3600}, 100000, 'independently_sourced_evidence');`,
    );
  }
  const steps = hoursBack * 4;
  for (let i = 0; i <= steps; i++) {
    const s = endSlot - (steps - i) * SLOT;
    // Frozen pool: completely unchanged at 20 SOL across entire span.
    const frozenRaw = "20000000000";
    // Moving pool: starts at 100 SOL, trends gently down with volatility, optionally stressed at end.
    const factor =
      opts.movingDropAtEnd && i >= steps - 8
        ? 0.65 - (i - (steps - 8)) * 0.01
        : 1.0 - (i / Math.max(1, steps)) * 0.2 + Math.sin(i * 0.5) * 0.04;
    const movingSol = Math.max(1, Math.round(100 * factor * 1000) / 1000);
    const movingRaw = String(Math.round(movingSol * 1e9));
    exec(
      `INSERT OR REPLACE INTO indep_snapshots
         (slot, pool, received, finalized_slot, base_vault_amount, quote_vault_amount,
          lp_supply, swap_count, deposit_count, withdraw_count, unique_signers,
          provenance_tier, quote_raw, quote_decimals, chain_time)
       VALUES
         (${s}, '${POOL_FROZEN}', ${s + 10}, ${400000000 + i}, 100, 20.0, 1000000, 0, 0, 0, 0,
          'independently_sourced_evidence', '${frozenRaw}', 9, ${s + 5}),
         (${s}, '${POOL_MOVING}', ${s + 10}, ${400000000 + i}, 100, ${movingSol}, 1000000, 0, 0, 0, 0,
          'independently_sourced_evidence', '${movingRaw}', 9, ${s + 5});`,
    );
  }
}

test("longer-horizon schedule is staggered to :15/:30/:45 UTC and never collides with :00 1h ticks", () => {
  const baseDay = Date.UTC(2026, 11, 5, 0, 0, 0) / 1000;
  for (let h = 0; h < 24; h++) {
    // :00 never runs a longer-horizon round (reserved for 1h conventional + 1h AI).
    assert.equal(scheduledLongerHorizonForSlot(baseDay + h * 3600), null);
  }
  assert.equal(scheduledLongerHorizonForSlot(baseDay + 0 * 3600 + 900), 6);
  assert.equal(scheduledLongerHorizonForSlot(baseDay + 6 * 3600 + 900), 6);
  assert.equal(scheduledLongerHorizonForSlot(baseDay + 12 * 3600 + 900), 6);
  assert.equal(scheduledLongerHorizonForSlot(baseDay + 18 * 3600 + 900), 6);
  assert.equal(scheduledLongerHorizonForSlot(baseDay + 4 * 3600 + 900), null);

  assert.equal(scheduledLongerHorizonForSlot(baseDay + 0 * 3600 + 1800), 24);
  assert.equal(scheduledLongerHorizonForSlot(baseDay + 6 * 3600 + 1800), 24);
  assert.equal(scheduledLongerHorizonForSlot(baseDay + 12 * 3600 + 1800), 24);
  assert.equal(scheduledLongerHorizonForSlot(baseDay + 18 * 3600 + 1800), 24);

  assert.equal(scheduledLongerHorizonForSlot(baseDay + 0 * 3600 + 2700), 72);
  assert.equal(scheduledLongerHorizonForSlot(baseDay + 6 * 3600 + 2700), null);
  assert.equal(scheduledLongerHorizonForSlot(baseDay + 12 * 3600 + 2700), null);

  // Swap targets are strictly disabled on all longer horizons.
  for (const h of [6, 24, 72] as const) {
    assert.ok(!HORIZON_SCHEDULES[h].targets.includes("swap_activity_persists"));
    for (const target of HORIZON_SCHEDULES[h].targets) {
      assert.ok(TARGET_DEFINITIONS[target], `explicit definition required for ${target}`);
    }
  }
});

test("multi-horizon models scale probabilities by horizon and target semantics rather than relabeling 1h", () => {
  const activePool: MultiHorizonFeatures = {
    quote_vault_amount: 12,
    quote_raw: "12000000000",
    quote_decimals: 9,
    finalized_slot: 400000100,
    received: 1796480000,
    quote_asset_class: "native_wrapped_sol",
    liquidity_ratio_1h: 0.94,
    liquidity_ratio_6h: 0.82,
    liquidity_ratio_24h: 0.72,
    liquidity_drawdown_6h: -0.18,
    liquidity_drawdown_24h: -0.28,
    reserve_changes_6h: 12,
    reserve_changes_24h: 48,
    unchanged_run_hours: 0,
    log_return_vol_24h: 0.08,
    observed_slots_24h: 96,
    pool_age_hours: 72,
    witnessed_swaps_1h: 2,
    witnessed_swaps_6h: 8,
    witnessed_swaps_24h: 25,
    activity_counters_status: "unavailable_not_sampled",
    swap_count: null,
    deposit_count: null,
    withdraw_count: null,
  };
  const frozenPool: MultiHorizonFeatures = {
    ...activePool,
    liquidity_ratio_1h: 1.0,
    liquidity_ratio_6h: 1.0,
    liquidity_ratio_24h: 1.0,
    liquidity_drawdown_6h: 0,
    liquidity_drawdown_24h: 0,
    reserve_changes_6h: 0,
    reserve_changes_24h: 0,
    unchanged_run_hours: 68,
    log_return_vol_24h: 0,
    witnessed_swaps_1h: 0,
    witnessed_swaps_6h: 0,
    witnessed_swaps_24h: 0,
  };

  for (const model of MULTI_HORIZON_MODELS) {
    const p6 = model.predict("quote_reserve_drop_50", 6, activePool);
    const p24 = model.predict("quote_reserve_drop_50", 24, activePool);
    const p72 = model.predict("quote_reserve_drop_50", 72, activePool);
    assert.ok(p6 < p24 && p24 < p72, `${model.model_id}: crossing prob must grow across 6h < 24h < 72h`);

    const pTerm24 = model.predict("quote_reserve_terminal_drop_50", 24, activePool);
    const pPersist24 = model.predict("quote_reserve_persistent_distress", 24, activePool);
    assert.ok(
      p24 > pTerm24 && pTerm24 > pPersist24,
      `${model.model_id}: crossing (${p24}) > terminal (${pTerm24}) > persistent (${pPersist24})`,
    );

    const pFrozen24 = model.predict("quote_reserve_drop_50", 24, frozenPool);
    assert.ok(
      pFrozen24 < p24,
      `${model.model_id}: immobile frozen pool (${pFrozen24}) must have lower risk than stressed moving pool (${p24})`,
    );
  }
});

test("archive-depth gate blocks 72h until 48h of post-epoch history exists, then issues all horizons cleanly", async () => {
  const { db, adapter } = createTestD1(SCHEMA);
  try {
    // 2026-12-06T00:45:00Z is >96h after QUOTE_UNIT_EPOCH_START_UTC (2026-12-02T03:15:00Z).
    const endSlot = Date.UTC(2026, 11, 6, 0, 45, 0) / 1000;
    assert.ok(endSlot - 76 * 3600 > QUOTE_UNIT_EPOCH_START_UTC);
    // Only 30h of history: enough for 6h (8h) and 24h (26h), NOT enough for 72h (48h).
    seedHistory(adapter, endSlot, 30);

    const blocked72 = await runLongerHorizonForecastRound(db, endSlot, endSlot + 20, 72, 10);
    assert.equal(blocked72.forecasts, 0);
    assert.match(String(blocked72.skippedReason), /insufficient_archive_span/);

    const ok24 = await runLongerHorizonForecastRound(db, endSlot, endSlot + 20, 24, 10, {
      force: true,
    });
    assert.equal(ok24.horizonHours, 24);
    assert.equal(ok24.challenges, 4); // 2 pools x 2 reserve targets
    assert.equal(ok24.forecasts, 12); // 4 challenges x 3 models
    assert.ok(ok24.merkleRoot && ok24.merkleRoot.length === 64);
    assert.ok(ok24.deadlineUtc! < ok24.originUtc!);
    assert.equal(ok24.expectedSettlementUtc, ok24.originUtc! + 24 * 3600 + 1200);

    // Extend history to 76h (>=48h): 72h is now unlocked.
    seedHistory(adapter, endSlot, 76, { movingDropAtEnd: true });
    const ok72 = await runLongerHorizonForecastRound(db, endSlot, endSlot + 25, 72, 10);
    assert.equal(ok72.horizonHours, 72);
    assert.equal(ok72.challenges, 4);
    assert.equal(ok72.forecasts, 12);

    // Check extracted multi-horizon features reflect immobile vs moving pools and unavailable counters.
    const snap = await db
      .prepare(
        `SELECT s.slot, s.pool, p.base_mint, p.quote_asset_class, s.quote_vault_amount,
                s.quote_raw, s.quote_decimals, s.received, s.finalized_slot, p.first_discovered_at
           FROM indep_snapshots s JOIN indep_pools p ON p.pool = s.pool
          WHERE s.pool = ?1 AND s.slot = ?2`,
      )
      .bind(POOL_FROZEN, endSlot)
      .first<any>();
    const featFrozen = await extractMultiHorizonPoolFeatures(db, snap, endSlot, endSlot + 20);
    assert.equal(featFrozen.reserve_changes_24h, 0);
    assert.ok(featFrozen.unchanged_run_hours >= 70);
    assert.equal(featFrozen.activity_counters_status, "unavailable_not_sampled");
    assert.equal(featFrozen.swap_count, null);
  } finally {
    adapter.close();
  }
});

test("resolution distinguishes threshold crossing, terminal decline, and persistent distress without premature settlement", async () => {
  const { db, adapter } = createTestD1(SCHEMA);
  try {
    const startSlot = Date.UTC(2026, 11, 5, 6, 15, 0) / 1000;
    seedHistory(adapter, startSlot, 30);

    // Issue a 6h round (crossing + terminal) and a 24h round (crossing + persistent).
    const r6 = await runLongerHorizonForecastRound(db, startSlot, startSlot + 20, 6, 10);
    assert.equal(r6.challenges, 4);
    const r24 = await runLongerHorizonForecastRound(db, startSlot, startSlot + 20, 24, 10, {
      force: true,
    });
    assert.equal(r24.challenges, 4);

    // Simulate future 24h of snapshots:
    // - POOL_MOVING dips to 30% of origin at hour 2, then RECOVERS to 90% by hour 4 and stays at 90%.
    // - POOL_FROZEN collapses to 10% at hour 1 and STAYS at 10% for the entire 24h.
    const origMoving = await db
      .prepare("SELECT quote_raw, finalized_slot FROM indep_snapshots WHERE pool = ?1 AND slot = ?2")
      .bind(POOL_MOVING, startSlot)
      .first<{ quote_raw: string; finalized_slot: number }>();
    const origFrozen = await db
      .prepare("SELECT quote_raw, finalized_slot FROM indep_snapshots WHERE pool = ?1 AND slot = ?2")
      .bind(POOL_FROZEN, startSlot)
      .first<{ quote_raw: string; finalized_slot: number }>();
    const baseMoving = BigInt(origMoving!.quote_raw);
    const baseFrozen = BigInt(origFrozen!.quote_raw);

    const origin = r6.originUtc!;
    for (let k = 1; k <= 98; k++) {
      const chainTime = origin + k * SLOT - 60;
      const slot = startSlot + k * SLOT;
      // Moving pool dips in slots 4..10 (hours 1..2.5), recovers to 90% from slot 11 onward.
      const mRaw = k >= 4 && k <= 10 ? (baseMoving * 3n) / 10n : (baseMoving * 9n) / 10n;
      // Frozen pool collapses from slot 2 onward and never recovers.
      const fRaw = k >= 2 ? (baseFrozen * 1n) / 10n : baseFrozen;
      adapter.raw.exec(
        `INSERT OR REPLACE INTO indep_snapshots
           (slot, pool, received, finalized_slot, base_vault_amount, quote_vault_amount,
            lp_supply, swap_count, deposit_count, withdraw_count, unique_signers,
            provenance_tier, quote_raw, quote_decimals, chain_time)
         VALUES
           (${slot}, '${POOL_MOVING}', ${chainTime + 5}, ${origMoving!.finalized_slot + k},
            100, ${Number(mRaw) / 1e9}, 1000000, 0, 0, 0, 0,
            'independently_sourced_evidence', '${mRaw.toString()}', 9, ${chainTime}),
           (${slot}, '${POOL_FROZEN}', ${chainTime + 5}, ${origFrozen!.finalized_slot + k},
            100, ${Number(fRaw) / 1e9}, 1000000, 0, 0, 0, 0,
            'independently_sourced_evidence', '${fRaw.toString()}', 9, ${chainTime});`,
      );
    }

    // Before 6h maturity (+1200s): NOTHING settles!
    const premature = await resolveMaturedIndependentChallenges(db, origin + 6 * 3600 + 600);
    assert.equal(premature.settled, 0);

    // After 6h maturity (but before 24h maturity): only the 4 6h challenges settle!
    const at6h = await resolveMaturedIndependentChallenges(db, origin + 6 * 3600 + 1300);
    assert.equal(at6h.settled, 4);

    const rows6 = await db
      .prepare(
        `SELECT c.subject_id, c.target, r.status, r.outcome
           FROM forecast_challenges c JOIN forecast_resolutions r USING(challenge_id)
          WHERE c.round_id = ?1`,
      )
      .bind(r6.roundId)
      .all<{ subject_id: string; target: string; status: string; outcome: number }>();
    const map6 = new Map(rows6.results.map((r) => [`${r.subject_id}|${r.target}`, r]));
    // POOL_MOVING dipped then recovered: crossing = 1, terminal = 0!
    assert.equal(map6.get(`${POOL_MOVING}|quote_reserve_drop_50`)?.outcome, 1);
    assert.equal(map6.get(`${POOL_MOVING}|quote_reserve_terminal_drop_50`)?.outcome, 0);
    // POOL_FROZEN collapsed and stayed down: crossing = 1, terminal = 1!
    assert.equal(map6.get(`${POOL_FROZEN}|quote_reserve_drop_50`)?.outcome, 1);
    assert.equal(map6.get(`${POOL_FROZEN}|quote_reserve_terminal_drop_50`)?.outcome, 1);

    // After 24h maturity: the 4 24h challenges settle!
    const at24h = await resolveMaturedIndependentChallenges(db, origin + 24 * 3600 + 1300);
    assert.equal(at24h.settled, 4);

    const rows24 = await db
      .prepare(
        `SELECT c.subject_id, c.target, r.status, r.outcome
           FROM forecast_challenges c JOIN forecast_resolutions r USING(challenge_id)
          WHERE c.round_id = ?1`,
      )
      .bind(r24.roundId)
      .all<{ subject_id: string; target: string; status: string; outcome: number }>();
    const map24 = new Map(rows24.results.map((r) => [`${r.subject_id}|${r.target}`, r]));
    // POOL_MOVING dipped and recovered: crossing = 1, persistent distress = 0!
    assert.equal(map24.get(`${POOL_MOVING}|quote_reserve_drop_50`)?.outcome, 1);
    assert.equal(map24.get(`${POOL_MOVING}|quote_reserve_persistent_distress`)?.outcome, 0);
    // POOL_FROZEN stayed collapsed through closing 6h window: crossing = 1, persistent distress = 1!
    assert.equal(map24.get(`${POOL_FROZEN}|quote_reserve_drop_50`)?.outcome, 1);
    assert.equal(map24.get(`${POOL_FROZEN}|quote_reserve_persistent_distress`)?.outcome, 1);

    // Mark 24h round verified on Devnet before deadline and verify `independent_evaluation` classifies it scorable.
    await db
      .prepare(
        `INSERT INTO forecast_attestations
           (round_id, cluster, signer, memo_payload, tx_signature, finalized_slot, block_time, verified, reason, origin_utc, horizon_hours, created_at)
         VALUES (?1, 'devnet', 'signer', 'memo', 'sig', 500, ?2, 1, 'verified', ?3, 24, ?2)`,
      )
      .bind(r24.roundId, r24.deadlineUtc! - 10, r24.originUtc!)
      .run();
    const evalRows = await db
      .prepare(
        `SELECT feature_version, horizon_hours, evaluation_status, count(*) AS n
           FROM independent_evaluation WHERE round_id = ?1 GROUP BY 1,2,3`,
      )
      .bind(r24.roundId)
      .all<{ feature_version: string; horizon_hours: number; evaluation_status: string; n: number }>();
    assert.equal(evalRows.results.length, 1);
    assert.equal(evalRows.results[0].feature_version, MULTI_HORIZON_FEATURE_VERSION);
    assert.equal(evalRows.results[0].horizon_hours, 24);
    assert.equal(evalRows.results[0].evaluation_status, "scorable");
    assert.equal(evalRows.results[0].n, 4);
  } finally {
    adapter.close();
  }
});

test("longer-horizon AI competition round freezes multi-horizon evidence, matches baselines, and excludes swap targets", async () => {
  const { db, adapter } = createTestD1(SCHEMA);
  try {
    const slot = Date.UTC(2026, 11, 5, 6, 30, 0) / 1000;
    seedHistory(adapter, slot, 30);

    const packet = await buildMultiHorizonAiPacket(db, slot + 20, 24, 20);
    assert.ok(packet);
    assert.equal(packet!.horizon_hours, 24);
    assert.deepEqual(packet!.targets, ["quote_reserve_drop_50", "quote_reserve_persistent_distress"]);
    assert.equal(packet!.cases.length, 4);
    assert.equal(packet!.cases[0].features.activity_counters_status, "unavailable_not_sampled");

    const env: AiEnv = {
      FORECAST_DB: db,
      OPENROUTER_API_KEY: ["sk", "or", "v1", "fixture", "not", "a", "credential"].join("-"),
      DR_AI_BUDGET_USD_DAY: "1.00",
      DR_AI_KILL_SWITCH: "0",
      DR_AI_MAX_CASES: "20",
      DR_AI_TIMEOUT_MS: "20000",
    };
    const fetchImpl = async (_input: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      const messages = body.messages as { role: string; content: string }[];
      const caseIds = JSON.parse(messages[1].content.match(/\[\{.*\}\]/)![0]) as {
        case_id: string;
      }[];
      return new Response(
        JSON.stringify({
          model: body.model,
          provider: "test-provider",
          choices: [
            {
              message: {
                content: JSON.stringify({
                  predictions: caseIds.map((c) => ({ case_id: c.case_id, probability: 0.22 })),
                  abstentions: [],
                }),
              },
            },
          ],
          usage: { prompt_tokens: 1100, completion_tokens: 240 },
        }),
        { status: 200 },
      );
    };

    const res = await runMultiHorizonAiCompetitionRound(db, env, slot, slot + 20, 24, {
      fetchImpl,
      nowFn: () => slot + 20,
    });
    assert.equal(res.ran, true);
    assert.equal(res.round_id, `ai-${slot}-24h`);
    assert.equal(res.horizon_hours, 24);
    assert.equal(res.cases, 4);
    assert.equal(res.models_ok, 5);
    assert.ok(res.merkle_root && res.merkle_root.length === 64);

    // Verify 3 matched multi-horizon baselines + 5 AI models = 8 records per case = 32 records.
    const counts = await db
      .prepare(
        `SELECT tier, feature_version, prompt_version, count(*) AS n
           FROM forecast_records fr JOIN forecast_challenges c USING(challenge_id)
          WHERE c.round_id = ?1 GROUP BY 1,2,3 ORDER BY 1`,
      )
      .bind(res.round_id)
      .all<{ tier: string; feature_version: string; prompt_version: string; n: number }>();
    const byTier = new Map(counts.results.map((r) => [r.tier, r]));
    assert.equal(byTier.get("ai_competitor")?.n, 20);
    assert.equal(byTier.get("tier1_baseline")?.n, 8);
    assert.equal(byTier.get("tier2_statistical")?.n, 4);
    assert.equal(byTier.get("ai_competitor")?.feature_version, MULTI_HORIZON_FEATURE_VERSION);
    assert.equal(byTier.get("ai_competitor")?.prompt_version, AI_MULTI_HORIZON_PROMPT_VERSION);
  } finally {
    adapter.close();
  }
});
