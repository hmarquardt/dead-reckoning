/**
 * Phase 1 Stabilization Tests — Public AI Competition Counter Integrity.
 *
 * Verifies that `panels.ai_competition.models` reports authoritative, reconciled
 * per-model predictions, abstentions, invalid outputs, pending counts, and request
 * totals mapped explicitly via `AI_ROSTER` (never hardcoded to zero, never inflating
 * retries/duplicates, never leaking private evidence or licensed data).
 */

import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { AI_ROSTER } from "../src/ai_competition.ts";
import {
  buildAiModelSummaries,
  publishIndependentSnapshot,
  readAiCompetitionPublicationStats,
  type ForecastEnv,
} from "../src/index.ts";
import { collectOperationalMetrics } from "../src/monitor.ts";
import { validatePublicArtifact } from "../src/publication.ts";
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

function memoryR2(): {
  bucket: R2Bucket;
  objects: Map<string, string>;
} {
  const objects = new Map<string, string>();
  const bucket = {
    async put(key: string, value: string | ArrayBuffer | ArrayBufferView | ReadableStream | null) {
      const text = typeof value === "string" ? value : "";
      objects.set(key, text);
      return null;
    },
    async get(key: string) {
      const text = objects.get(key);
      if (text === undefined) return null;
      return {
        async text() {
          return text;
        },
      };
    },
  } as unknown as R2Bucket;
  return { bucket, objects };
}

async function seedAiRound(
  db: D1Database,
  roundId: string,
  caseIds: string[],
  originUtc: number,
) {
  await db
    .prepare(
      `INSERT INTO forecast_rounds
         (round_id, created_at, origin_utc, horizon_hours, target, provenance_tier,
          feature_version, prompt_version, status)
       VALUES (?1, ?2, ?3, 1, 'quote_reserve_drop_50', 'independently_sourced_evidence',
               'independent/v2.0', 'ai-comp/v1', 'open')`,
    )
    .bind(roundId, originUtc - 600, originUtc)
    .run();

  await db
    .prepare(
      `INSERT INTO ai_rounds
         (round_id, created_at, cutoff_utc, origin_utc, deadline_utc, horizon_hours,
          evidence_digest, prompt_version, model_roster, merkle_root, leaf_count, status)
       VALUES (?1, ?2, ?3, ?4, ?5, 1, 'evdigest', 'ai-comp/v1', '[]',
               '0000000000000000000000000000000000000000000000000000000000000000', ?6, 'committed')`,
    )
    .bind(roundId, originUtc - 600, originUtc - 600, originUtc, originUtc - 300, caseIds.length * 5)
    .run();

  for (const cid of caseIds) {
    await db
      .prepare(
        `INSERT INTO forecast_challenges
           (challenge_id, round_id, subject_id, cluster_id, stratum, lifecycle_state,
            origin_utc, cutoff_utc, deadline_utc, horizon_hours, target,
            provenance_tier, evidence_hash, evidence_json, eligible)
         VALUES (?1, ?2, '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', 'c1', 'ai_competition',
                 'independent_chain_native', ?3, ?4, ?5, 1, 'quote_reserve_drop_50',
                 'independently_sourced_evidence',
                 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
                 '{"private_pool":"7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU"}', 1)`,
      )
      .bind(cid, roundId, originUtc, originUtc - 600, originUtc - 300)
      .run();
  }
}

async function seedInference(
  db: D1Database,
  roundId: string,
  modelId: string,
  status: string,
  latencyMs: number | null,
) {
  await db
    .prepare(
      `INSERT INTO ai_inference
         (round_id, model_id, provider, returned_model, dispatched_at, responded_at,
          latency_ms, http_status, prompt_tokens, completion_tokens, cost_micro,
          reserved_micro, status, detail, provider_meta)
       VALUES (?1, ?2, 'openrouter', ?2, 1796600000, 1796600003, ?3, 200, 100, 50, 1000, 1000, ?4, '', '{}')`,
    )
    .bind(roundId, modelId, latencyMs, status)
    .run();
}

async function seedForecastRecord(
  db: D1Database,
  challengeId: string,
  slot: string,
  probPpm: number | null,
  seq: number,
  abstainReason: string | null = null,
) {
  const entry = AI_ROSTER.find((r) => r.slot === slot)!;
  await db
    .prepare(
      `INSERT INTO forecast_records
         (challenge_id, model_id, model_revision, tier, is_trained, prompt_version,
          feature_version, inference_settings_json, evidence_hash, probability_ppm,
          abstain_reason, decision_utc, latency_ms, cost_usd, commitment_digest,
          nonce_hex, sequence, created_at)
       VALUES (?1, ?2, ?3, 'ai_competitor', 0, 'ai-comp/v1', 'independent/v2.0', '{}',
               'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
               ?4, ?5, 1796600003, 2500, 0.001,
               'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
               '0011223344556677', ?6, 1796600003)`,
    )
    .bind(
      challengeId,
      `ai:${slot}`,
      `${entry.model_id}@ai-roster/v1.0`,
      probPpm,
      abstainReason,
      seq,
    )
    .run();
}

test("empty database reports zero counts, null latency, and all pinned roster models", async () => {
  const { db } = createTestD1(SCHEMA);
  const stats = await readAiCompetitionPublicationStats(db, 0);
  assert.equal(stats.models.length, AI_ROSTER.length);
  assert.equal(stats.totalPredictions, 0);
  assert.equal(stats.totalAbstentions, 0);
  for (const m of stats.models) {
    assert.ok(m.slot);
    assert.equal(m.requests, 0);
    assert.equal(m.ok, 0);
    assert.equal(m.failed, 0);
    assert.equal(m.invalid_outputs, 0);
    assert.equal(m.predictions, 0);
    assert.equal(m.abstentions, 0);
    assert.equal(m.pending, 0);
    assert.equal(m.mean_latency_ms, null, "unavailable latency must be null, never 0");
  }
});

test("distinguishes unavailable record store (null) from measured zero", () => {
  const summary = buildAiModelSummaries({
    inferenceRows: [
      {
        model_id: "openai/gpt-5.4-mini",
        requests: 2,
        ok: 2,
        failed: 0,
        invalid_outputs: 0,
        mean_latency_ms: 2950,
      },
    ],
    recordRows: null,
    totalCases: 20,
  });
  const openai = summary.models.find((m) => m.model_id === "openai/gpt-5.4-mini")!;
  assert.equal(openai.requests, 2);
  assert.equal(openai.mean_latency_ms, 2950);
  assert.equal(openai.predictions, null);
  assert.equal(openai.abstentions, null);
  assert.equal(openai.pending, null);
});

test("reconciles populated, invalid-output, abstention, and partially completed rounds accurately", async () => {
  const { db } = createTestD1(SCHEMA);
  const NOW = 1796605000;

  // Round 1 (completed): 4 cases.
  await seedAiRound(db, "ai-1796600000-1h", ["c1", "c2", "c3", "c4"], 1796600600);
  // Round 2 (partially completed): 2 cases, only gemini-flash and openai-mini have returned so far.
  await seedAiRound(db, "ai-1796603600-1h", ["c5", "c6"], 1796604200);

  // Also seed a non-AI baseline record and a non-competition conventional round to ensure isolation.
  await db
    .prepare(
      `INSERT INTO forecast_records
         (challenge_id, model_id, model_revision, tier, is_trained, prompt_version,
          feature_version, inference_settings_json, evidence_hash, probability_ppm,
          abstain_reason, decision_utc, latency_ms, cost_usd, commitment_digest,
          nonce_hex, sequence, created_at)
       VALUES ('c1', 'tier1_persistence', 'persistence/v1.0', 'tier1_baseline', 0, NULL,
               'independent/v2.0', '{}', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
               350000, NULL, 1796600003, 1, 0,
               'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
               '0011223344556677', 99, 1796600003)`,
    )
    .run();

  // Round 1 inference + records:
  // - gemini-flash: ok, 4 numeric predictions
  await seedInference(db, "ai-1796600000-1h", "google/gemini-3.5-flash-lite", "ok", 2800);
  for (const [i, cid] of ["c1", "c2", "c3", "c4"].entries()) {
    await seedForecastRecord(db, cid, "gemini-flash", 50000, i + 1);
  }
  // - openai-mini: ok, 3 predictions + 1 explicit abstention
  await seedInference(db, "ai-1796600000-1h", "openai/gpt-5.4-mini", "ok", 3100);
  await seedForecastRecord(db, "c1", "openai-mini", 40000, 10);
  await seedForecastRecord(db, "c2", "openai-mini", 45000, 11);
  await seedForecastRecord(db, "c3", "openai-mini", 55000, 12);
  await seedForecastRecord(db, "c4", "openai-mini", null, 13, "model_abstain");
  // - glm-flash: invalid_output -> 0 predictions, 4 fallback abstentions
  await seedInference(db, "ai-1796600000-1h", "z-ai/glm-5.3-flash", "invalid_output", 3000);
  for (const [i, cid] of ["c1", "c2", "c3", "c4"].entries()) {
    await seedForecastRecord(db, cid, "glm-flash", null, 20 + i, "invalid_output");
  }
  // - deepseek-flash: http_error -> failed=1, invalid_outputs=0, 4 fallback abstentions
  await seedInference(db, "ai-1796600000-1h", "deepseek/deepseek-v4.1-flash", "http_error", 190);
  for (const [i, cid] of ["c1", "c2", "c3", "c4"].entries()) {
    await seedForecastRecord(db, cid, "deepseek-flash", null, 30 + i, "http_error");
  }
  // - claude-haiku: ok, 4 numeric predictions
  await seedInference(db, "ai-1796600000-1h", "anthropic/claude-haiku-5.5", "ok", 3020);
  for (const [i, cid] of ["c1", "c2", "c3", "c4"].entries()) {
    await seedForecastRecord(db, cid, "claude-haiku", 20000, 40 + i);
  }

  // Round 2 (partial): only gemini-flash & openai-mini wrote records for c5, c6.
  await seedInference(db, "ai-1796603600-1h", "google/gemini-3.5-flash-lite", "ok", 3000);
  await seedForecastRecord(db, "c5", "gemini-flash", 60000, 50);
  await seedForecastRecord(db, "c6", "gemini-flash", 70000, 51);
  await seedInference(db, "ai-1796603600-1h", "openai/gpt-5.4-mini", "ok", 2900);
  await seedForecastRecord(db, "c5", "openai-mini", 30000, 52);
  await seedForecastRecord(db, "c6", "openai-mini", 35000, 53);

  const { bucket, objects } = memoryR2();
  const env = {
    FORECAST_DB: db,
    PUBLICATION_R2: bucket,
    DR_PUBLICATION_ENABLED: "1",
    DR_PUBLICATION_MIN_INTERVAL_S: "60",
    DR_AI_BUDGET_USD_DAY: "1.00",
  } as unknown as ForecastEnv;

  const metrics = await collectOperationalMetrics(db, NOW, {
    dailyCredits: 5000,
    monthlyCredits: 100000,
  });
  const pub = await publishIndependentSnapshot(env, NOW, metrics, []);
  assert.equal(pub.ok, true, `publication failed: ${pub.error}`);

  const rawBody = objects.get("publication/live-bundle.json")!;
  assert.ok(rawBody);
  // Privacy & provenance boundary: no private pool address or licensed observation leaks.
  assert.ok(!rawBody.includes("7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU"));
  assert.ok(!rawBody.includes("private_pool"));

  const artifact = validatePublicArtifact(JSON.parse(rawBody));
  const ai = artifact.panels.ai_competition as {
    cases: number;
    forecasts_issued: number;
    abstentions: number;
    models: {
      slot: string;
      model_id: string;
      requests: number;
      ok: number;
      failed: number;
      invalid_outputs: number;
      predictions: number;
      abstentions: number;
      pending: number;
      mean_latency_ms: number | null;
    }[];
  };

  assert.equal(ai.cases, 6);
  const bySlot = new Map(ai.models.map((m) => [m.slot, m]));
  assert.equal(bySlot.size, AI_ROSTER.length);

  // Gemini: 2 reqs (2 ok), 6 predictions, 0 abstentions, 0 pending, avg(2800,3000)=2900
  assert.deepEqual(bySlot.get("gemini-flash"), {
    slot: "gemini-flash",
    model_id: "google/gemini-3.5-flash-lite",
    requests: 2,
    ok: 2,
    failed: 0,
    invalid_outputs: 0,
    predictions: 6,
    abstentions: 0,
    pending: 0,
    mean_latency_ms: 2900,
  });

  // OpenAI: 2 reqs (2 ok), 5 predictions, 1 abstention, 0 pending, avg(3100,2900)=3000
  assert.deepEqual(bySlot.get("openai-mini"), {
    slot: "openai-mini",
    model_id: "openai/gpt-5.4-mini",
    requests: 2,
    ok: 2,
    failed: 0,
    invalid_outputs: 0,
    predictions: 5,
    abstentions: 1,
    pending: 0,
    mean_latency_ms: 3000,
  });

  // GLM: 1 req (0 ok, 1 failed, 1 invalid_output), 0 predictions, 4 abstentions, 2 pending
  assert.deepEqual(bySlot.get("glm-flash"), {
    slot: "glm-flash",
    model_id: "z-ai/glm-5.3-flash",
    requests: 1,
    ok: 0,
    failed: 1,
    invalid_outputs: 1,
    predictions: 0,
    abstentions: 4,
    pending: 2,
    mean_latency_ms: 3000,
  });

  // DeepSeek: 1 req (0 ok, 1 failed, 0 invalid_outputs — http_error), 0 predictions, 4 abstentions, 2 pending
  assert.deepEqual(bySlot.get("deepseek-flash"), {
    slot: "deepseek-flash",
    model_id: "deepseek/deepseek-v4.1-flash",
    requests: 1,
    ok: 0,
    failed: 1,
    invalid_outputs: 0,
    predictions: 0,
    abstentions: 4,
    pending: 2,
    mean_latency_ms: 190,
  });

  // Claude Haiku: 1 req (1 ok), 4 predictions, 0 abstentions, 2 pending
  assert.deepEqual(bySlot.get("claude-haiku"), {
    slot: "claude-haiku",
    model_id: "anthropic/claude-haiku-5.5",
    requests: 1,
    ok: 1,
    failed: 0,
    invalid_outputs: 0,
    predictions: 4,
    abstentions: 0,
    pending: 2,
    mean_latency_ms: 3020,
  });

  // Strict aggregate reconciliation: sum of per-model counts equals aggregate totals.
  const sumPred = ai.models.reduce((acc, m) => acc + m.predictions, 0);
  const sumAbst = ai.models.reduce((acc, m) => acc + m.abstentions, 0);
  assert.equal(sumPred, 15);
  assert.equal(sumAbst, 9);
  assert.equal(ai.forecasts_issued, sumPred);
  assert.equal(ai.abstentions, sumAbst);
});
