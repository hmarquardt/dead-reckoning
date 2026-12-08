import assert from "node:assert/strict";
import test from "node:test";

import {
  mapAiCompetitionRows,
  resolveCompetitorSummary,
} from "../public/js/ai_competition.js";

const PRODUCTION_ROSTER = [
  { family: "DeepSeek", model_id: "deepseek/deepseek-v4.1-flash", slot: "deepseek-flash" },
  { family: "Google Gemini", model_id: "google/gemini-3.5-flash-lite", slot: "gemini-flash" },
  { family: "OpenAI", model_id: "openai/gpt-5.4-mini", slot: "openai-mini" },
  { family: "Anthropic", model_id: "anthropic/claude-haiku-5.5", slot: "claude-haiku" },
  { family: "Z.ai GLM", model_id: "z-ai/glm-5.3-flash", slot: "glm-flash" },
];

const PRODUCTION_MODELS = [
  {
    slot: "claude-haiku",
    model_id: "anthropic/claude-haiku-5.5",
    requests: 60,
    ok: 59,
    failed: 1,
    invalid_outputs: 1,
    predictions: 2321,
    abstentions: 79,
    pending: 0,
    mean_latency_ms: 3027,
  },
  {
    slot: "deepseek-flash",
    model_id: "deepseek/deepseek-v4.1-flash",
    requests: 60,
    ok: 53,
    failed: 7,
    invalid_outputs: 6,
    predictions: 2120,
    abstentions: 280,
    pending: 0,
    mean_latency_ms: 2998,
  },
  {
    slot: "gemini-flash",
    model_id: "google/gemini-3.5-flash-lite",
    requests: 60,
    ok: 60,
    failed: 0,
    invalid_outputs: 0,
    predictions: 2400,
    abstentions: 0,
    pending: 0,
    mean_latency_ms: 2856,
  },
  {
    slot: "openai-mini",
    model_id: "openai/gpt-5.4-mini",
    requests: 60,
    ok: 60,
    failed: 0,
    invalid_outputs: 0,
    predictions: 2400,
    abstentions: 0,
    pending: 0,
    mean_latency_ms: 3049,
  },
  {
    slot: "glm-flash",
    model_id: "z-ai/glm-5.3-flash",
    requests: 60,
    ok: 56,
    failed: 4,
    invalid_outputs: 4,
    predictions: 2239,
    abstentions: 161,
    pending: 0,
    mean_latency_ms: 2985,
  },
];

test("mapAiCompetitionRows resolves all five competitors authoritatively without missing rows", () => {
  const rows = mapAiCompetitionRows(PRODUCTION_ROSTER, PRODUCTION_MODELS);
  assert.equal(rows.length, 5);

  const byModel = new Map(rows.map((r) => [r.model_id, r]));

  assert.deepEqual(byModel.get("deepseek/deepseek-v4.1-flash"), {
    family: "DeepSeek",
    model_id: "deepseek/deepseek-v4.1-flash",
    slot: "deepseek-flash",
    requests: 60,
    ok: 53,
    failed: 7,
    predictions: 2120,
    abstentions: 280,
    invalid_outputs: 6,
    pending: 0,
    mean_latency_ms: 2998,
  });

  assert.deepEqual(byModel.get("google/gemini-3.5-flash-lite"), {
    family: "Google Gemini",
    model_id: "google/gemini-3.5-flash-lite",
    slot: "gemini-flash",
    requests: 60,
    ok: 60,
    failed: 0,
    predictions: 2400,
    abstentions: 0,
    invalid_outputs: 0,
    pending: 0,
    mean_latency_ms: 2856,
  });

  assert.deepEqual(byModel.get("openai/gpt-5.4-mini"), {
    family: "OpenAI",
    model_id: "openai/gpt-5.4-mini",
    slot: "openai-mini",
    requests: 60,
    ok: 60,
    failed: 0,
    predictions: 2400,
    abstentions: 0,
    invalid_outputs: 0,
    pending: 0,
    mean_latency_ms: 3049,
  });

  assert.deepEqual(byModel.get("anthropic/claude-haiku-5.5"), {
    family: "Anthropic",
    model_id: "anthropic/claude-haiku-5.5",
    slot: "claude-haiku",
    requests: 60,
    ok: 59,
    failed: 1,
    predictions: 2321,
    abstentions: 79,
    invalid_outputs: 1,
    pending: 0,
    mean_latency_ms: 3027,
  });

  assert.deepEqual(byModel.get("z-ai/glm-5.3-flash"), {
    family: "Z.ai GLM",
    model_id: "z-ai/glm-5.3-flash",
    slot: "glm-flash",
    requests: 60,
    ok: 56,
    failed: 4,
    predictions: 2239,
    abstentions: 161,
    invalid_outputs: 4,
    pending: 0,
    mean_latency_ms: 2985,
  });

  // Aggregate reconciliation across all five rows
  assert.equal(
    rows.reduce((acc, r) => acc + Number(r.predictions), 0),
    11480,
  );
  assert.equal(
    rows.reduce((acc, r) => acc + Number(r.abstentions), 0),
    520,
  );
});

test("resolveCompetitorSummary matches exact slot or legacy ai:<slot> and rejects substring collisions", () => {
  const legacyModels = [
    { model_id: "ai:deepseek-flash", requests: 12, ok: 10, failed: 2, mean_latency_ms: 2500 },
    { slot: "openai-mini", model_id: "openai/gpt-5.4-mini-2026-12", requests: 12, ok: 12, failed: 0, mean_latency_ms: 2100 },
    // Adversarial near-match whose model_id contains another slot as a substring
    { model_id: "vendor/fake-claude-haiku-clone", requests: 999, ok: 999, failed: 0, mean_latency_ms: 1 },
  ];

  const deepseek = resolveCompetitorSummary(legacyModels, PRODUCTION_ROSTER[0]);
  assert.equal(deepseek?.requests, 12);
  assert.equal(deepseek?.model_id, "ai:deepseek-flash");

  const openai = resolveCompetitorSummary(legacyModels, PRODUCTION_ROSTER[2]);
  assert.equal(openai?.requests, 12);
  assert.equal(openai?.slot, "openai-mini");

  // Substring collision MUST NOT match anthropic/claude-haiku-5.5
  const claude = resolveCompetitorSummary(legacyModels, PRODUCTION_ROSTER[3]);
  assert.equal(claude, null);
});

test("mapAiCompetitionRows preserves nulls when model summary store is unavailable", () => {
  const rows = mapAiCompetitionRows(PRODUCTION_ROSTER, [
    {
      slot: "gemini-flash",
      model_id: "google/gemini-3.5-flash-lite",
      requests: 0,
      ok: 0,
      failed: 0,
      predictions: null,
      abstentions: null,
      mean_latency_ms: null,
    },
  ]);

  const gemini = rows.find((r) => r.slot === "gemini-flash");
  assert.equal(gemini?.requests, 0);
  assert.equal(gemini?.predictions, null);
  assert.equal(gemini?.mean_latency_ms, null);

  const missing = rows.find((r) => r.slot === "glm-flash");
  assert.equal(missing?.requests, null);
  assert.equal(missing?.mean_latency_ms, null);
});
