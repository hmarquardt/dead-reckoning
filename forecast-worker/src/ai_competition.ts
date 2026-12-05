/**
 * Proof of Signal AI competition lane (Phase 5).
 *
 * Constraints that shape this module:
 *   - Inference runs autonomously in Cloudflare against OpenRouter; no laptop.
 *   - Only *independently sourced* Solana evidence is ever sent. The packet is
 *     built from `indep_snapshots` / `indep_swap_witnesses` only, and provenance is
 *     asserted at the dispatch boundary, so no CoinGecko observation or licensed
 *     derivative can reach a third-party model.
 *   - One request per model per round over the same frozen packet: no per-pool
 *     requests, no tools, no web search, no retrieval.
 *   - Every prediction is committed (Merkle root + Devnet memo) with a deadline
 *     strictly before the round's prospective origin.
 *   - Money is integer micro-USD. Reservations are atomic and worst-case;
 *     reconciliation uses reported usage; failures are charged conservatively.
 */

import {
  FEATURE_VERSION,
  HORIZON_SCHEDULES,
  INDEPENDENT_MODELS,
  MULTI_HORIZON_FEATURE_VERSION,
  MULTI_HORIZON_MODELS,
  QUOTE_UNIT_EPOCH_START_UTC,
  TARGET_DEFINITIONS,
  checkPostEpochArchiveSpanHours,
  commitmentDigest,
  extractMultiHorizonPoolFeatures,
  merkleRootHex,
  randomHex,
  scheduledLongerHorizonForSlot,
  sha256Hex,
  type LongerHorizonHours,
  type MultiHorizonFeatures,
  type MultiHorizonSubjectSnap,
} from "./forecast_engine.ts";
import { PROVENANCE_INDEPENDENT, SLOT } from "./pumpswap.ts";
import { callOpenRouter } from "./openrouter.ts";

/** Micro-USD per 1,000 tokens, as integers (prices read from the OpenRouter catalog). */
export interface AiModel {
  slot: string;
  model_id: string;
  family: string;
  prompt_micro_per_1k: number;
  completion_micro_per_1k: number;
  context_tokens: number;
  max_completion_tokens: number;
  structured_outputs: boolean;
  reasoning: boolean;
  reasoning_effort?: "low" | "medium" | "high";
  /**
   * Explicit cap on hidden reasoning tokens. Lowering this is the correct repair for a
   * model whose answer is starved by reasoning: raising the completion allowance spends
   * more money on the same failure. Undefined = provider default.
   */
  reasoning_max_tokens?: number;
  /** Non-reasoning operation, when the model exposes it. */
  reasoning_disabled?: boolean;
  /**
   * Pinned provider routing. Recorded in the cohort so a routing change is a cohort change.
   */
  provider_routing?: { order: string[]; require_parameters: boolean; allow_fallbacks: boolean };
}

/** Pinned roster. Changing an id, price or max-token bound starts a NEW cohort. */
export const AI_ROSTER_VERSION = "ai-roster/v1.0";
export const AI_ROSTER: readonly AiModel[] = [
  {
    slot: "deepseek-flash",
    model_id: "deepseek/deepseek-v4.1-flash",
    family: "DeepSeek",
    prompt_micro_per_1k: 51,
    completion_micro_per_1k: 480,
    context_tokens: 1_048_576,
    // Reasoning-capable: 1,200 was consumed by internal reasoning before any JSON, so
    // the first production round returned empty content. The bound is unchanged at
    // 4,000; the repair is an explicit reasoning cap, since 4,000 tokens of hidden
    // reasoning also ended at finish_reason=length with no visible answer.
    max_completion_tokens: 4000,
    // The 4,000-token completion bound was never the constraint: reasoning consumed it while
    // the visible answer stayed empty, and the 768-token cap was accepted but ignored by the
    // routed providers (3,049 and 4,000 reasoning tokens observed). Every endpoint of this
    // model advertises `reasoning`, so ask for non-reasoning operation explicitly and pin
    // providers that must honor every parameter we send.
    reasoning_disabled: true,
    provider_routing: {
      order: ["DeepInfra", "InferenceNet"],
      require_parameters: true,
      allow_fallbacks: false,
    },
    structured_outputs: true,
    reasoning: false,
  },
  {
    slot: "gemini-flash",
    model_id: "google/gemini-3.5-flash-lite",
    family: "Google Gemini",
    prompt_micro_per_1k: 300,
    completion_micro_per_1k: 2_500,
    context_tokens: 1_048_576,
    max_completion_tokens: 1_200,
    structured_outputs: true,
    reasoning: false,
  },
  {
    slot: "openai-mini",
    model_id: "openai/gpt-5.4-mini",
    family: "OpenAI",
    prompt_micro_per_1k: 750,
    completion_micro_per_1k: 4_500,
    context_tokens: 400_000,
    max_completion_tokens: 1_200,
    structured_outputs: true,
    reasoning: false,
  },
  {
    slot: "claude-haiku",
    model_id: "anthropic/claude-haiku-5.5",
    family: "Anthropic",
    prompt_micro_per_1k: 100,
    completion_micro_per_1k: 500,
    context_tokens: 1_000_000,
    max_completion_tokens: 4000,
    structured_outputs: true,
    reasoning_effort: "low",
    reasoning: true,
  },
  {
    slot: "glm-flash",
    model_id: "z-ai/glm-5.3-flash",
    family: "Z.ai GLM",
    prompt_micro_per_1k: 150,
    completion_micro_per_1k: 500,
    context_tokens: 1_048_576,
    // Same truncation as DeepSeek in the first live round.
    max_completion_tokens: 4000,
    structured_outputs: true,
    reasoning_effort: "low",
    reasoning: false,
  },
];

export const AI_DAILY_BUDGET_MICRO = 1_000_000; // $1.00
export const AI_CUMULATIVE_BUDGET_MICRO = 10_000_000; // $10.00
export const AI_AUTHORIZATION_EXPIRES_UTC = Date.UTC(2026, 11, 15, 23, 59, 0) / 1000;
/** Six predeclared 1h rounds per day: 00,04,08,12,16,20 UTC (unchanged). */
export const AI_ROUND_HOURS: readonly number[] = [0, 4, 8, 12, 16, 20];
export const AI_PROMPT_VERSION = "ai-comp/v1";
/** Separate protocol version for longer-horizon (6h, 24h, 72h) AI rounds. */
export const AI_MULTI_HORIZON_PROMPT_VERSION = "ai-comp/v2-mh";
export const AI_MULTI_HORIZON_PACKET_SCHEMA = "ai-evidence/v2.0";
/** Evidence frozen now; prospective origin 15 minutes later. */
export const AI_PREPARATION_SECONDS = 900;
/** Commitments must land this long before origin. */
export const AI_COMMIT_MARGIN_SECONDS = 300;

function utcDay(now: number): string {
  return new Date(now * 1000).toISOString().slice(0, 10);
}

export function budgetBuckets(now: number): { day: string; total: string } {
  return { day: `day:${utcDay(now)}`, total: "total" };
}

export interface BudgetState {
  day: { reserved: number; spent: number; requests: number };
  total: { reserved: number; spent: number; requests: number };
  daily_budget_micro: number;
  cumulative_budget_micro: number;
  remaining_today_micro: number;
  remaining_total_micro: number;
  authorized: boolean;
  expires_utc: string;
}

export async function readBudget(db: D1Database, now: number): Promise<BudgetState> {
  const { day, total } = budgetBuckets(now);
  const rows = await db
    .prepare(
      "SELECT bucket, reserved_micro, spent_micro, requests FROM ai_budget WHERE bucket IN (?1, ?2)",
    )
    .bind(day, total)
    .all<{ bucket: string; reserved_micro: number; spent_micro: number; requests: number }>();
  const pick = (bucket: string) => {
    const row = (rows.results ?? []).find((r) => r.bucket === bucket);
    return {
      reserved: Number(row?.reserved_micro ?? 0),
      spent: Number(row?.spent_micro ?? 0),
      requests: Number(row?.requests ?? 0),
    };
  };
  const d = pick(day);
  const t = pick(total);
  return {
    day: d,
    total: t,
    daily_budget_micro: AI_DAILY_BUDGET_MICRO,
    cumulative_budget_micro: AI_CUMULATIVE_BUDGET_MICRO,
    remaining_today_micro: Math.max(0, AI_DAILY_BUDGET_MICRO - d.spent - d.reserved),
    remaining_total_micro: Math.max(
      0,
      AI_CUMULATIVE_BUDGET_MICRO - t.spent - t.reserved,
    ),
    authorized: now < AI_AUTHORIZATION_EXPIRES_UTC,
    expires_utc: new Date(AI_AUTHORIZATION_EXPIRES_UTC * 1000).toISOString(),
  };
}

/**
 * In-isolate serialization for budget mutations.
 *
 * D1 has no cross-isolate transaction, so the ledger is protected in two layers:
 *   1. this lock, which makes each reservation and rollback atomic *within* an isolate
 *      (the realistic retry / duplicate-dispatch case), and
 *   2. `reconcileAiAccounting`, which repairs any cross-isolate skew idempotently.
 * Success is detected by re-reading the bucket inside the lock rather than trusting a
 * driver `changes` count, which is not a reliable success signal here.
 */
let budgetLock: Promise<unknown> = Promise.resolve();

function withBudgetLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = budgetLock.then(fn, fn);
  budgetLock = run.catch(() => undefined);
  return run;
}

async function bucketState(
  db: D1Database,
  bucket: string,
): Promise<{ reserved: number; requests: number }> {
  const row = await db
    .prepare("SELECT reserved_micro, requests FROM ai_budget WHERE bucket = ?1")
    .bind(bucket)
    .first<{ reserved_micro: number; requests: number }>();
  return {
    reserved: Number(row?.reserved_micro ?? 0),
    requests: Number(row?.requests ?? 0),
  };
}

/**
 * Atomically reserve worst-case cost in both buckets. If either bucket cannot
 * absorb it, nothing is charged and the caller records an explicit abstention.
 */
export async function reserveBudget(
  db: D1Database,
  now: number,
  costMicro: number,
  options: { serialize?: boolean } = {},
): Promise<{ ok: boolean; reason?: string; reserved_micro: number }> {
  // `serialize: false` is used by the cross-isolate regression test to prove that the
  // conditional UPDATE in D1 is sufficient on its own: two isolates do not share this
  // promise chain, so the database guard must hold without it.
  const gate = options.serialize === false ? <T>(fn: () => Promise<T>) => fn() : withBudgetLock;
  const { day, total } = budgetBuckets(now);
  for (const bucket of [day, total]) {
    await db
      .prepare(
        "INSERT OR IGNORE INTO ai_budget (bucket, reserved_micro, spent_micro, requests, updated_at) VALUES (?1, 0, 0, 0, ?2)",
      )
      .bind(bucket, now)
      .run();
  }
  if (now >= AI_AUTHORIZATION_EXPIRES_UTC) {
    return { ok: false, reason: "authorization_expired", reserved_micro: 0 };
  }
  return gate(async () => {
    // One atomic transaction over both buckets. `RETURNING` reports whether *this*
    // statement applied, which is the only reliable success signal: a read-after-write
    // check is wrong under concurrency (another isolate can move the bucket between the
    // two reads, so a granted reservation reports failure and is never released).
    const apply = (bucket: string, limit: number) =>
      db
        .prepare(
          `UPDATE ai_budget SET reserved_micro = reserved_micro + ?1,
                                requests = requests + 1, updated_at = ?2
             WHERE bucket = ?3 AND reserved_micro + spent_micro + ?1 <= ?4
             RETURNING reserved_micro`,
        )
        .bind(costMicro, now, bucket, limit);
    const [dayRes, totalRes] = (await db.batch([
      apply(day, AI_DAILY_BUDGET_MICRO),
      apply(total, AI_CUMULATIVE_BUDGET_MICRO),
    ])) as { results?: unknown[] }[];
    const dayOk = (dayRes?.results ?? []).length > 0;
    const totalOk = (totalRes?.results ?? []).length > 0;
    if (dayOk && totalOk) return { ok: true, reserved_micro: costMicro };
    // A partially applied pair must be rolled back on the side that did apply, and only
    // on that side: the increment is our own, so the decrement is exact.
    const undo = async (bucket: string) =>
      db
        .prepare(
          `UPDATE ai_budget SET reserved_micro = max(0, reserved_micro - ?1),
                                requests = max(0, requests - 1), updated_at = ?2
             WHERE bucket = ?3`,
        )
        .bind(costMicro, now, bucket)
        .run();
    if (dayOk) await undo(day);
    if (totalOk) await undo(total);
    return {
      ok: false,
      reason: dayOk ? "cumulative_budget_exhausted" : "daily_budget_exhausted",
      reserved_micro: 0,
    };
  });
}

/** Release a reservation and charge the reconciled (or worst-case) actual cost. */
export async function reconcileBudget(
  db: D1Database,
  now: number,
  reservedMicro: number,
  actualMicro: number,
): Promise<void> {
  const { day, total } = budgetBuckets(now);
  const charge = Math.max(actualMicro, 0);
  await withBudgetLock(() =>
    db.batch(
      [day, total].map((bucket) =>
        db
          .prepare(
            `UPDATE ai_budget SET reserved_micro = max(0, reserved_micro - ?1),
                                  spent_micro = spent_micro + ?2, updated_at = ?3
             WHERE bucket = ?4`,
          )
          .bind(reservedMicro, charge, now, bucket),
      ),
    ),
  );
}

/** Worst-case cost in micro-USD for one request (rounded up). */
export function worstCaseCostMicro(model: AiModel, promptTokens: number): number {
  const buffer = model.reasoning ? 1.2 : 1;
  const inCost = (Math.ceil(promptTokens * buffer) * model.prompt_micro_per_1k) / 1000;
  const outCost =
    (Math.ceil(model.max_completion_tokens * buffer) * model.completion_micro_per_1k) / 1000;
  return Math.ceil(inCost + outCost);
}

/** Reconciled cost from reported usage; null when the provider omitted usage. */
export function actualCostMicro(
  model: AiModel,
  promptTokens: number | null,
  completionTokens: number | null,
): number | null {
  if (promptTokens === null || completionTokens === null) return null;
  return Math.ceil(
    (promptTokens * model.prompt_micro_per_1k +
      completionTokens * model.completion_micro_per_1k) /
      1000,
  );
}

export const AI_PACKET_SCHEMA = "ai-evidence/v1.0";
export const AI_TARGETS = ["quote_reserve_drop_50", "swap_activity_persists"] as const;

export interface AiCase {
  case_id: string;
  subject_id: string;
  target: string;
  horizon_hours: number;
  features: Record<string, unknown>;
}

export interface AiPacket {
  schema_version: string;
  provenance_tier: string;
  evidence_source: string;
  cutoff_utc: number;
  origin_utc: number;
  horizon_hours: number;
  targets: readonly string[];
  resolution_rules: Record<string, string>;
  cases: AiCase[];
  packet_digest?: string;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Stable per-case identity, independent of the random challenge UUID. */
export async function caseId(subject: string, target: string, horizon: number): Promise<string> {
  return (await sha256Hex(`${subject}|${target}|${horizon}`)).slice(0, 16);
}

/** Content hash of the frozen packet (everything a model will see). */
export async function packetDigest(packet: AiPacket): Promise<string> {
  const { packet_digest: _ignored, ...body } = packet;
  return await sha256Hex(canonical(body));
}

/** Provenance guard: nothing licensed may ever be serialized into a prompt. */
export function assertIndependentProvenance(packet: AiPacket): void {
  if (packet.provenance_tier !== PROVENANCE_INDEPENDENT) {
    throw new Error("ai_evidence_provenance_not_independent");
  }
  const body = canonical(packet);
  for (const forbidden of [
    "coingecko",
    "licensed",
    "geckoterminal",
    "raw_payload",
    "quote_vault_amount_licensed",
  ]) {
    if (body.includes(forbidden)) {
      throw new Error(`ai_evidence_contains_forbidden_provenance:${forbidden}`);
    }
  }
}

export const AI_SYSTEM_PROMPT = `You are a forecasting competitor in a public, pre-registered research benchmark.
You will receive a JSON evidence packet describing Solana liquidity pools observed at a fixed cutoff.
For each case you must output a probability in [0,1] that the stated binary target occurs in the stated window.
Rules:
- Use ONLY the evidence packet. You have no tools, no browsing and no memory of outcomes.
- Answer every case exactly once, using the provided case_id verbatim.
- Probabilities are your honest belief, not rounded to 0.5. Avoid 0 and 1; use 0.01-0.99.
- If the evidence is genuinely insufficient for a case, abstain for that case instead of guessing.
Return ONLY minified JSON with this exact shape and no prose:
{"predictions":[{"case_id":string,"probability":number}],"abstentions":[{"case_id":string,"reason":string}]}`;

export function buildUserPrompt(packet: AiPacket): string {
  return `Evidence packet (${packet.schema_version}), cutoff ${new Date(packet.cutoff_utc * 1000).toISOString()}, origin ${new Date(packet.origin_utc * 1000).toISOString()}, horizon ${packet.horizon_hours}h.\n${canonical(packet.cases.map((c) => ({ case_id: c.case_id, target: c.target, features: c.features })))}\n\nTargets: ${packet.targets.join(", ")}. Rules: ${canonical(packet.resolution_rules)}.`;
}

export interface ParsedPrediction {
  case_id: string;
  probability: number;
}

export interface ParsedOutput {
  valid: boolean;
  reason?: string;
  predictions: ParsedPrediction[];
  abstentions: { case_id: string; reason: string }[];
}

/** Strict validation: unknown, duplicate, out-of-range and malformed entries are rejected. */
export function parseAiOutput(
  content: string | null,
  knownCaseIds: ReadonlySet<string>,
): ParsedOutput {
  const empty: ParsedOutput = { valid: false, predictions: [], abstentions: [] };
  if (!content) return { ...empty, reason: "empty_content" };
  const trimmed = content.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return { ...empty, reason: "unparseable_json" };
  }
  const rawPreds = Array.isArray(parsed.predictions) ? parsed.predictions : [];
  const rawAbs = Array.isArray(parsed.abstentions) ? parsed.abstentions : [];
  const seen = new Set<string>();
  const predictions: ParsedPrediction[] = [];
  const abstentions: { case_id: string; reason: string }[] = [];
  for (const item of rawPreds) {
    const row = item as Record<string, unknown>;
    const id = String(row.case_id ?? "");
    const p = Number(row.probability);
    if (!knownCaseIds.has(id)) return { ...empty, reason: `unknown_case:${id.slice(0, 12)}` };
    if (seen.has(id)) return { ...empty, reason: `duplicate_case:${id.slice(0, 12)}` };
    if (!Number.isFinite(p) || p < 0 || p > 1) {
      return { ...empty, reason: `probability_out_of_range:${id.slice(0, 12)}` };
    }
    seen.add(id);
    predictions.push({ case_id: id, probability: p });
  }
  for (const item of rawAbs) {
    const row = item as Record<string, unknown>;
    const id = String(row.case_id ?? "");
    if (!knownCaseIds.has(id) || seen.has(id)) continue;
    seen.add(id);
    abstentions.push({ case_id: id, reason: String(row.reason ?? "model_abstained").slice(0, 200) });
  }
  if (predictions.length === 0 && abstentions.length === 0) {
    return { ...empty, reason: "no_predictions_or_abstentions" };
  }
  return { valid: true, predictions, abstentions };
}

export interface AiEnv {
  FORECAST_DB: D1Database;
  OPENROUTER_API_KEY?: string;
  DR_AI_BUDGET_USD_DAY?: string;
  DR_AI_KILL_SWITCH?: string;
  DR_AI_MAX_CASES?: string;
  DR_AI_TIMEOUT_MS?: string;
}

export interface AiTickResult {
  ran: boolean;
  round_id: string;
  cases: number;
  models_ok: number;
  models_failed: number;
  predictions: number;
  abstentions: number;
  reserved_micro: number;
  spent_micro: number;
  merkle_root: string | null;
  reason?: string;
  per_model?: { model_id: string; status: string; latency_ms: number | null; cost_micro: number }[];
}

const RESOLUTION_RULES: Record<string, string> = {
  quote_reserve_drop_50:
    "Positive if a finalized quote-vault snapshot in (origin, origin+horizon] shows raw units strictly below half of the frozen origin raw balance for the same vault and decimals.",
  swap_activity_persists:
    "Positive if at least one finalized, deduplicated swap transaction for the pool has block_time in (origin, origin+horizon]. A missing witness always censors the case; absence of evidence is never scored as a negative.",
};

interface SubjectRow {
  slot: number;
  pool: string;
  base_mint: string;
  quote_asset_class: string;
  quote_vault_amount: number;
  quote_raw: string;
  quote_decimals: number;
  received: number;
  finalized_slot: number;
  witnessed_swaps: number;
  unique_signers: number;
}

/** Build the frozen packet from independently sourced evidence only. */
export async function buildAiPacket(
  db: D1Database,
  cutoff: number,
  maxCases: number,
): Promise<AiPacket | null> {
  // The packet is pinned to the newest snapshot that was *persisted* at or before the
  // cutoff, not to the slot that scheduled this tick. In production the tick begins
  // ~9 s before its own snapshots land, so selecting by scheduling slot excluded them
  // and produced no_eligible_evidence for four consecutive scheduled rounds.
  if (!Number.isFinite(cutoff) || cutoff <= 0) return null;
  const rows = await db
    .prepare(
      `SELECT s.slot, s.pool, p.base_mint, p.quote_asset_class, s.quote_vault_amount, s.quote_raw,
              s.quote_decimals, s.received, s.finalized_slot,
              (SELECT count(*) FROM indep_swap_witnesses w
                WHERE w.pool = s.pool AND w.block_time > ?2 - 900 AND w.block_time <= ?2
                  AND w.received <= ?2) AS witnessed_swaps,
              (SELECT count(DISTINCT w.signature) FROM indep_swap_witnesses w
                WHERE w.pool = s.pool AND w.block_time > ?2 - 900 AND w.block_time <= ?2) AS unique_signers
       FROM indep_snapshots s
       JOIN indep_pools p ON p.pool = s.pool
       WHERE s.slot = (SELECT max(i.slot) FROM indep_snapshots i WHERE i.received <= ?1)
         AND s.received <= ?1 AND s.chain_time BETWEEN ?1 - 1200 AND ?1
         AND s.quote_raw IS NOT NULL AND s.quote_vault_amount IS NOT NULL
         AND s.quote_vault_amount > 0
       ORDER BY s.pool LIMIT ?2`,
    )
    .bind(cutoff, maxCases)
    .all<SubjectRow>();
  const subjects = rows.results ?? [];
  if (subjects.length === 0) return null;

  const cases: AiCase[] = [];
  // The 1-hour reference slot is derived from the selected evidence slot, not from the
  // scheduling tick, so a late tick cannot shift the lookback.
  const evidenceSlot = Math.max(...subjects.map((r) => Number(r.slot ?? 0)));
  for (const s of subjects) {
    const prev = await db
      .prepare(
        "SELECT quote_vault_amount FROM indep_snapshots WHERE pool = ?1 AND slot = ?2 AND received <= ?3 AND quote_raw IS NOT NULL",
      )
      .bind(s.pool, evidenceSlot - 4 * SLOT, cutoff)
      .first<{ quote_vault_amount: number | null }>();
    const ratio =
      prev?.quote_vault_amount && prev.quote_vault_amount > 0
        ? s.quote_vault_amount / prev.quote_vault_amount
        : null;
    for (const target of AI_TARGETS) {
      cases.push({
        case_id: await caseId(s.pool, target, 1),
        subject_id: s.pool,
        target,
        horizon_hours: 1,
        features: {
          quote_vault_amount: s.quote_vault_amount,
          quote_raw: s.quote_raw,
          quote_decimals: s.quote_decimals,
          finalized_slot: s.finalized_slot,
          received: s.received,
          liquidity_ratio_1h: ratio === null ? null : Math.round(ratio * 1e6) / 1e6,
          recent_swaps: s.witnessed_swaps,
          unique_signers: s.unique_signers,
          quote_asset_class: s.quote_asset_class,
        },
      });
    }
  }
  const packet: AiPacket = {
    schema_version: AI_PACKET_SCHEMA,
    provenance_tier: PROVENANCE_INDEPENDENT,
    evidence_source: "Solana Mainnet RPC collected by dead-reckoning-forecast",
    cutoff_utc: cutoff,
    origin_utc: cutoff + AI_PREPARATION_SECONDS,
    horizon_hours: 1,
    targets: AI_TARGETS,
    resolution_rules: RESOLUTION_RULES,
    cases,
  };
  assertIndependentProvenance(packet);
  packet.packet_digest = await packetDigest(packet);
  return packet;
}

/**
 * Build a frozen multi-horizon (6h, 24h, 72h) AI evidence packet using independently
 * sourced native-unit reserve evidence only. Swap targets remain disabled until
 * transaction coverage is demonstrably sufficient.
 */
export async function buildMultiHorizonAiPacket(
  db: D1Database,
  cutoff: number,
  horizonHours: LongerHorizonHours,
  maxSubjects: number,
): Promise<AiPacket | null> {
  if (!Number.isFinite(cutoff) || cutoff <= 0) return null;
  const spec = HORIZON_SCHEDULES[horizonHours];
  const rows = await db
    .prepare(
      `SELECT s.slot, s.pool, p.base_mint, p.quote_asset_class,
              s.quote_vault_amount, s.quote_raw, s.quote_decimals,
              s.received, s.finalized_slot, p.first_discovered_at
         FROM indep_snapshots s
         JOIN indep_pools p ON p.pool = s.pool
        WHERE s.slot = (SELECT max(i.slot) FROM indep_snapshots i WHERE i.received <= ?1)
          AND s.received <= ?1
          AND s.chain_time BETWEEN ?1 - 1200 AND ?1
          AND s.chain_time >= ?3
          AND s.quote_raw IS NOT NULL
          AND s.quote_vault_amount IS NOT NULL
          AND s.quote_vault_amount > 0
        ORDER BY s.pool LIMIT ?2`,
    )
    .bind(cutoff, maxSubjects, QUOTE_UNIT_EPOCH_START_UTC)
    .all<MultiHorizonSubjectSnap>();
  const subjects = rows.results ?? [];
  if (subjects.length === 0) return null;

  const evidenceSlot = Math.max(...subjects.map((r) => Number(r.slot ?? 0)));
  const cases: AiCase[] = [];
  for (const s of subjects) {
    const features = await extractMultiHorizonPoolFeatures(db, s, evidenceSlot, cutoff);
    for (const target of spec.targets) {
      const targetDef = TARGET_DEFINITIONS[target];
      cases.push({
        case_id: await caseId(s.pool, target, horizonHours),
        subject_id: s.pool,
        target,
        horizon_hours: horizonHours,
        features: {
          ...features,
          target_semantics: targetDef?.semantics ?? "sampled_threshold_crossing",
        },
      });
    }
  }

  const rules: Record<string, string> = {};
  for (const target of spec.targets) {
    rules[target] =
      TARGET_DEFINITIONS[target]?.description ??
      "Native-unit quote reserve target evaluated strictly on finalized snapshots.";
  }

  const packet: AiPacket = {
    schema_version: AI_MULTI_HORIZON_PACKET_SCHEMA,
    provenance_tier: PROVENANCE_INDEPENDENT,
    evidence_source: "Solana Mainnet RPC collected by dead-reckoning-forecast",
    cutoff_utc: cutoff,
    origin_utc: cutoff + AI_PREPARATION_SECONDS,
    horizon_hours: horizonHours,
    targets: spec.targets,
    resolution_rules: rules,
    cases,
  };
  assertIndependentProvenance(packet);
  packet.packet_digest = await packetDigest(packet);
  return packet;
}

/**
 * Run one AI competition round.
 *
 * Order matters and is deliberate: freeze evidence -> reserve budget -> dispatch ->
 * validate -> persist -> build the Merkle root -> submit the commitment -> write the
 * round. Nothing can be recorded before its evidence is frozen, and the commitment
 * deadline is strictly earlier than the round's prospective origin.
 */
export async function runAiCompetitionRound(
  db: D1Database,
  env: AiEnv,
  slot: number,
  now: number,
  deps: {
    fetchImpl?: (input: string, init?: RequestInit & { cf?: Record<string, unknown> }) => Promise<Response>;
    nowFn?: () => number;
    /** Operator-triggered round: bypasses the clock gate only, never a safety guard. */
    force?: boolean;
    /** Marks the round as an operational pilot (excluded from scheduled cohorts). */
    pilot?: boolean;
    attest?: (roundId: string) => Promise<{ verified: boolean; reason?: string }>;
  } = {},
): Promise<AiTickResult> {
  const base: AiTickResult = {
    ran: false,
    round_id: "",
    cases: 0,
    models_ok: 0,
    models_failed: 0,
    predictions: 0,
    abstentions: 0,
    reserved_micro: 0,
    spent_micro: 0,
    merkle_root: null,
  };
  const hour = new Date(now * 1000).getUTCHours();
  if (!deps.force && (!AI_ROUND_HOURS.includes(hour) || slot % 3600 !== 0)) {
    return { ...base, reason: "outside_ai_schedule" };
  }
  if ((env.DR_AI_KILL_SWITCH ?? "0").trim() === "1") {
    return { ...base, reason: "ai_kill_switch" };
  }
  const dailyBudgetDollars = Number(env.DR_AI_BUDGET_USD_DAY ?? "0");
  if (!(dailyBudgetDollars > 0)) {
    return { ...base, reason: "ai_budget_not_authorized" };
  }
  const apiKey = (env.OPENROUTER_API_KEY ?? "").trim();
  if (apiKey.length < 16) {
    return { ...base, reason: "openrouter_key_missing" };
  }
  const budget = await readBudget(db, now);
  if (!budget.authorized) {
    return { ...base, reason: "authorization_expired" };
  }

  const roundId = `ai-${slot}-1h`;
  const existing = await db
    .prepare("SELECT 1 FROM ai_rounds WHERE round_id = ?1")
    .bind(roundId)
    .first();
  if (existing) return { ...base, round_id: roundId, reason: "round_exists" };

  const maxCases = Math.max(2, Math.min(40, Number(env.DR_AI_MAX_CASES ?? "20")));
  // Evidence cutoff on a FRESH clock, read after the collector has persisted this
  // tick's snapshots. `now` is the tick-start time and is retained only for the
  // hourly schedule decision below, never for evidence selection.
  const cutoff = Math.ceil((deps.nowFn ?? (() => now))());
  const packet = await buildAiPacket(db, cutoff, maxCases);
  if (!packet) return { ...base, round_id: roundId, reason: "no_eligible_evidence" };
  const originUtc = packet.origin_utc;
  const deadlineUtc = originUtc - AI_COMMIT_MARGIN_SECONDS;
  // Claim the round atomically BEFORE any inference. Two concurrent executions of the
  // same round (a retried operator call, a retried HTTP request) previously both
  // dispatched and both charged, while the per-request receipts were overwritten on the
  // (round_id, model_id) primary key - charges with no surviving receipt.
  const claim = await db
    .prepare(
      `INSERT OR IGNORE INTO ai_rounds
         (round_id, created_at, cutoff_utc, origin_utc, deadline_utc, horizon_hours,
          evidence_digest, prompt_version, model_roster, merkle_root, leaf_count, status,
          evidence_frozen_at, pilot)
       VALUES (?1,?2,?3,?4,?5,1,?6,?7,?8,NULL,0,'dispatching',?3,?9)`,
    )
    .bind(
      roundId,
      now,
      cutoff,
      originUtc,
      deadlineUtc,
      packet.packet_digest,
      AI_PROMPT_VERSION,
      JSON.stringify(
        AI_ROSTER.map((m) => ({
          slot: m.slot,
          model_id: m.model_id,
          max_completion_tokens: m.max_completion_tokens,
          reasoning_effort: m.reasoning_effort ?? null,
          reasoning_max_tokens: m.reasoning_max_tokens ?? null,
          reasoning_disabled: m.reasoning_disabled ?? false,
          provider_routing: m.provider_routing ?? null,
        })),
      ),
      deps.pilot ? 1 : 0,
    )
    .run();
  if (claim.meta?.changes !== 1) {
    return { ...base, round_id: roundId, cases: packet.cases.length, reason: "round_claimed_elsewhere" };
  }

  const known = new Set(packet.cases.map((c) => c.case_id));
  const userPrompt = buildUserPrompt(packet);
  const promptTokens = Math.ceil((AI_SYSTEM_PROMPT.length + userPrompt.length) / 3.2);
  const timeoutMs = Math.max(10_000, Math.min(90_000, Number(env.DR_AI_TIMEOUT_MS ?? "45000")));

  const outcomes: {
    model: AiModel;
    ok: boolean;
    status: string;
    latency: number | null;
    cost: number;
    returnedModel: string | null;
    provider: string | null;
    predictions: ParsedPrediction[];
    abstentions: { case_id: string; reason: string }[];
  }[] = [];
  let reservedTotal = 0;
  let spentTotal = 0;

  for (const model of AI_ROSTER) {
    const reservable = Math.min(
      worstCaseCostMicro(model, promptTokens),
      budget.remaining_today_micro,
    );
    if (reservable <= 0) {
      outcomes.push({ model, ok: false, status: "budget_refused", latency: null, cost: 0, returnedModel: null, provider: null, predictions: [], abstentions: [] });
      continue;
    }
    const reservation = await reserveBudget(db, now, reservable);
    if (!reservation.ok) {
      outcomes.push({ model, ok: false, status: "budget_refused", latency: null, cost: 0, returnedModel: null, provider: null, predictions: [], abstentions: [] });
      await db.prepare(
        `INSERT OR REPLACE INTO ai_inference
           (round_id, model_id, provider, returned_model, dispatched_at, responded_at, latency_ms,
            http_status, prompt_tokens, completion_tokens, cost_micro, reserved_micro, status, detail)
         VALUES (?1,?2,NULL,NULL,?3,NULL,NULL,NULL,NULL,NULL,0,0,'budget_refused',?4)`,
      ).bind(roundId, model.model_id, cutoff, reservation.reason ?? "budget_refused").run();
      continue;
    }
    reservedTotal += reservation.reserved_micro;
    const dispatched = Date.now();
    const reply = await callOpenRouter({
      apiKey,
      model: model.model_id,
      system: AI_SYSTEM_PROMPT,
      user: userPrompt,
      maxTokens: model.max_completion_tokens,
      reasoningEffort: model.reasoning_effort,
      reasoningMaxTokens: model.reasoning_max_tokens,
      reasoningDisabled: model.reasoning_disabled,
      providerRouting: model.provider_routing
        ? {
            order: model.provider_routing.order,
            requireParameters: model.provider_routing.require_parameters,
            allowFallbacks: model.provider_routing.allow_fallbacks,
          }
        : undefined,
      timeoutMs,
      fetchImpl: deps.fetchImpl,
    });
    const parsed = reply.ok
      ? parseAiOutput(reply.content, known)
      : { valid: false, reason: reply.error ?? `http_${reply.status}`, predictions: [], abstentions: [] };
    const reconciled = reply.ok
      ? actualCostMicro(model, reply.usage.prompt_tokens, reply.usage.completion_tokens)
      : null;
    // Conservative: an ambiguous or failed request is charged at its worst case.
    const charge = reconciled ?? reservation.reserved_micro;
    await reconcileBudget(db, now, reservation.reserved_micro, charge);
    spentTotal += charge;
    const status = reply.ok ? (parsed.valid ? "ok" : "invalid_output") : reply.error === "timeout" ? "timeout" : "http_error";
    await db
      .prepare(
        `INSERT OR REPLACE INTO ai_inference
           (round_id, model_id, provider, returned_model, dispatched_at, responded_at, latency_ms,
            http_status, prompt_tokens, completion_tokens, cost_micro, reserved_micro, status, detail,
            provider_request_id, finish_reason, reasoning_tokens, provider_meta)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18)`,
      )
      .bind(
        roundId,
        model.model_id,
        reply.provider,
        reply.returnedModel,
        dispatched / 1000,
        (dispatched + reply.latencyMs) / 1000,
        reply.latencyMs,
        reply.status,
        reply.usage.prompt_tokens,
        reply.usage.completion_tokens,
        charge,
        reservation.reserved_micro,
        status,
        parsed.valid ? "" : String(parsed.reason ?? "").slice(0, 200),
        reply.requestId,
        reply.finishReason,
        reply.usage.reasoning_tokens,
        JSON.stringify({
          finish_reason: reply.finishReason,
          reasoning_tokens: reply.usage.reasoning_tokens,
          provider: reply.provider,
          returned_model: reply.returnedModel,
          max_completion_tokens: model.max_completion_tokens,
          reasoning_max_tokens: model.reasoning_max_tokens ?? null,
          reasoning_effort: model.reasoning_effort ?? null,
          reasoning_disabled: model.reasoning_disabled ?? false,
          provider_routing: model.provider_routing ?? null,
        }),
      )
      .run();
    outcomes.push({
      model,
      ok: reply.ok && parsed.valid,
      status,
      latency: reply.latencyMs,
      cost: charge,
      returnedModel: reply.returnedModel,
      provider: reply.provider,
      predictions: parsed.predictions,
      abstentions: parsed.abstentions,
    });
  }

  const okModels = outcomes.filter((o) => o.ok);
  if (okModels.length === 0) {
    await db
      .prepare("UPDATE ai_rounds SET status = 'failed_all_models' WHERE round_id = ?1 AND status = 'dispatching'")
      .bind(roundId)
      .run();
    return {
      ...base,
      round_id: roundId,
      cases: packet.cases.length,
      models_failed: outcomes.length,
      reserved_micro: reservedTotal,
      spent_micro: spentTotal,
      reason: "all_models_failed",
      per_model: outcomes.map((o) => ({ model_id: o.model.model_id, status: o.status, latency_ms: o.latency, cost_micro: o.cost })),
    };
  }
  // ---- persist the round, matched baselines and the AI predictions -------------
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT OR IGNORE INTO forecast_rounds
           (round_id, created_at, origin_utc, horizon_hours, target, provenance_tier,
            feature_version, prompt_version, status)
         VALUES (?1,?2,?3,1,'quote_reserve_drop_50',?4,?5,?6,'open')`,
      )
      .bind(roundId, now, originUtc, PROVENANCE_INDEPENDENT, FEATURE_VERSION, AI_PROMPT_VERSION),
  ];
  const leaves: string[] = [];
  let predictions = 0;
  let abstentions = 0;
  let seq = 0;

  for (const c of packet.cases) {
    const challengeId = randomHex(16);
    const evidenceObj = {
      challenge_id: challengeId,
      cutoff_utc: cutoff,
      feature_version: FEATURE_VERSION,
      features: c.features,
      horizon_hours: c.horizon_hours,
      lifecycle_state: "independent_chain_native",
      origin_utc: originUtc,
      provenance_tier: PROVENANCE_INDEPENDENT,
      schema_version: "evidence/v1.0",
      stratum: "ai_competition",
      target: c.target,
      case_id: c.case_id,
      evidence_packet_digest: packet.packet_digest,
    };
    const evidenceJson = JSON.stringify(evidenceObj);
    const evidenceHash = await sha256Hex(evidenceJson);
    stmts.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO forecast_challenges
             (challenge_id, round_id, subject_id, cluster_id, stratum, lifecycle_state,
              origin_utc, cutoff_utc, deadline_utc, horizon_hours, target,
              provenance_tier, evidence_hash, evidence_json, eligible)
           VALUES (?1,?2,?3,?4,'ai_competition','independent_chain_native',?5,?6,?7,?8,?9,?10,?11,?12,1)`,
        )
        .bind(
          challengeId,
          roundId,
          c.subject_id,
          c.subject_id,
          originUtc,
          cutoff,
          deadlineUtc,
          c.horizon_hours,
          c.target,
          PROVENANCE_INDEPENDENT,
          evidenceHash,
          evidenceJson,
        ),
    );

    const insertRecord = async (
      modelId: string,
      revision: string,
      tier: string,
      trained: number,
      probabilityPpm: number | null,
      abstainReason: string | null,
      settings: Record<string, unknown>,
      requestCostMicro: number,
    ) => {
      seq += 1;
      const nonce = randomHex(16);
      const digest = await commitmentDigest({
        challenge_id: challengeId,
        decision_utc: cutoff,
        horizon_hours: c.horizon_hours,
        model: modelId,
        nonce,
        origin_utc: originUtc,
        probability_ppm: probabilityPpm,
        sequence: seq,
        target: c.target,
      });
      leaves.push(digest);
      if (probabilityPpm === null) abstentions += 1;
      else predictions += 1;
      stmts.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO forecast_records
               (challenge_id, model_id, model_revision, tier, is_trained, prompt_version,
                feature_version, inference_settings_json, evidence_hash, probability_ppm,
                abstain_reason, decision_utc, latency_ms, cost_usd, commitment_digest,
                nonce_hex, sequence, created_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18)`,
          )
          .bind(
            challengeId,
            modelId,
            revision,
            tier,
            trained,
            AI_PROMPT_VERSION,
            FEATURE_VERSION,
            JSON.stringify(settings),
            evidenceHash,
            probabilityPpm,
            abstainReason,
            cutoff,
            Number(settings.latency_ms ?? 0),
            // Share of the request charge attributable to this one forecast, not the
            // whole-request charge repeated on every record.
            requestCostMicro / Math.max(1, packet.cases.length) / 1_000_000,
            digest,
            nonce,
            seq,
            now,
          ),
      );
    };

    // Matched baselines: identical cases, identical evidence, identical origin.
    for (const model of INDEPENDENT_MODELS) {
      const ppm = model.predict(
        c.target,
        c.horizon_hours,
        Number(c.features.quote_vault_amount ?? 0),
        Number(c.features.recent_swaps ?? 0),
        (c.features.liquidity_ratio_1h as number | null) ?? null,
      );
      await insertRecord(
        model.model_id,
        model.model_revision,
        model.tier,
        model.is_trained,
        Number.isFinite(ppm) ? Math.round(ppm) : null,
        Number.isFinite(ppm) ? null : "baseline_unavailable",
        { packet_digest: packet.packet_digest, lane: "ai_competition_matched_baseline" },
        0,
      );
    }

    // AI competitors.
    for (const outcome of outcomes) {
      const pred = outcome.predictions.find((p) => p.case_id === c.case_id);
      const abstain = outcome.abstentions.find((a) => a.case_id === c.case_id);
      const ppm = pred ? Math.round(pred.probability * 1_000_000) : null;
      await insertRecord(
        `ai:${outcome.model.slot}`,
        `${outcome.model.model_id}@${AI_ROSTER_VERSION}`,
        "ai_competitor",
        0,
        ppm,
        ppm === null
          ? abstain?.reason ?? (outcome.ok ? "not_answered" : outcome.status)
          : null,
        {
          lane: "ai_competition",
          provider: outcome.provider,
          returned_model: outcome.returnedModel,
          pinned_model: outcome.model.model_id,
          roster_version: AI_ROSTER_VERSION,
          packet_digest: packet.packet_digest,
          latency_ms: outcome.latency,
          request_cost_micro: outcome.cost,
          cost_share_micro: Math.round(outcome.cost / Math.max(1, packet.cases.length)),
          status: outcome.status,
        },
        outcome.cost,
      );
    }
  }

  const merkleRoot = await merkleRootHex(leaves);
  const memo = `DR1|${roundId}|${leaves.length}|${merkleRoot}|${deadlineUtc}`;
  stmts.push(
    db
      .prepare(
        `INSERT OR IGNORE INTO forecast_commitments
           (round_id, merkle_root, leaf_count, memo_payload, cluster,
            tx_signature, finalized_slot, block_time, deadline_utc, verified, created_at)
         VALUES (?1,?2,?3,?4,'local_merkle_staged',NULL,NULL,NULL,?5,0,?6)`,
      )
      .bind(roundId, merkleRoot, leaves.length, memo, deadlineUtc, now),
  );
  stmts.push(
    db
      .prepare(
        `UPDATE ai_rounds SET merkle_root = ?1, leaf_count = ?2, status = 'committed'
         WHERE round_id = ?3 AND status = 'dispatching'`,
      )
      .bind(merkleRoot, leaves.length, roundId),
  );
  await db.batch(stmts);

  if (deps.attest) {
    try {
      await deps.attest(roundId);
    } catch {
      // Attestation is retried by the normal tick; the commitment already exists.
    }
  }

  return {
    ran: true,
    round_id: roundId,
    cases: packet.cases.length,
    models_ok: okModels.length,
    models_failed: outcomes.length - okModels.length,
    predictions,
    abstentions,
    reserved_micro: reservedTotal,
    spent_micro: spentTotal,
    merkle_root: merkleRoot,
    per_model: outcomes.map((o) => ({
      model_id: o.model.model_id,
      status: o.status,
      latency_ms: o.latency,
      cost_micro: o.cost,
    })),
  };
}

/**
 * Run one longer-horizon (6h, 24h, or 72h) AI competition round with matched
 * multi-horizon baselines on the identical frozen evidence packet.
 *
 * Uses the exact same atomic budget guard (`ai_budget`), daily/cumulative ceilings,
 * and pinned roster. Staggered onto :15, :30, :45 UTC ticks so :00 1h lanes are
 * never contended.
 */
export async function runMultiHorizonAiCompetitionRound(
  db: D1Database,
  env: AiEnv,
  slot: number,
  now: number,
  horizonHours: LongerHorizonHours,
  deps: {
    fetchImpl?: (
      input: string,
      init?: RequestInit & { cf?: Record<string, unknown> },
    ) => Promise<Response>;
    nowFn?: () => number;
    force?: boolean;
    pilot?: boolean;
    attest?: (roundId: string) => Promise<{ verified: boolean; reason?: string }>;
  } = {},
): Promise<AiTickResult & { horizon_hours: LongerHorizonHours; origin_utc: number | null; deadline_utc: number | null; expected_settlement_utc: number | null }> {
  const spec = HORIZON_SCHEDULES[horizonHours];
  const base = {
    ran: false,
    round_id: "",
    horizon_hours: horizonHours,
    origin_utc: null as number | null,
    deadline_utc: null as number | null,
    expected_settlement_utc: null as number | null,
    cases: 0,
    models_ok: 0,
    models_failed: 0,
    predictions: 0,
    abstentions: 0,
    reserved_micro: 0,
    spent_micro: 0,
    merkle_root: null as string | null,
  };

  if (!deps.force && scheduledLongerHorizonForSlot(slot) !== horizonHours) {
    return { ...base, reason: "outside_ai_mh_schedule" };
  }
  if ((env.DR_AI_KILL_SWITCH ?? "0").trim() === "1") {
    return { ...base, reason: "ai_kill_switch" };
  }
  const dailyBudgetDollars = Number(env.DR_AI_BUDGET_USD_DAY ?? "0");
  if (!(dailyBudgetDollars > 0)) {
    return { ...base, reason: "ai_budget_not_authorized" };
  }
  const apiKey = (env.OPENROUTER_API_KEY ?? "").trim();
  if (apiKey.length < 16) {
    return { ...base, reason: "openrouter_key_missing" };
  }
  const budget = await readBudget(db, now);
  if (!budget.authorized) {
    return { ...base, reason: "authorization_expired" };
  }

  const cutoff = Math.ceil((deps.nowFn ?? (() => now))());
  const archiveSpan = await checkPostEpochArchiveSpanHours(db, cutoff);
  if (archiveSpan < spec.minArchiveHours) {
    return { ...base, reason: `insufficient_archive_span:${archiveSpan.toFixed(1)}h<${spec.minArchiveHours}h` };
  }

  const roundId = `ai-${slot}-${horizonHours}h`;
  const existing = await db
    .prepare("SELECT 1 FROM ai_rounds WHERE round_id = ?1")
    .bind(roundId)
    .first();
  if (existing) return { ...base, round_id: roundId, reason: "round_exists" };

  const maxSubjects = Math.max(2, Math.min(20, Number(env.DR_AI_MAX_CASES ?? "20")));
  const packet = await buildMultiHorizonAiPacket(db, cutoff, horizonHours, maxSubjects);
  if (!packet) return { ...base, round_id: roundId, reason: "no_eligible_evidence" };

  const originUtc = packet.origin_utc;
  const deadlineUtc = originUtc - AI_COMMIT_MARGIN_SECONDS;
  const expectedSettlementUtc = originUtc + horizonHours * 3600 + spec.settlementMarginSeconds;

  const claim = await db
    .prepare(
      `INSERT OR IGNORE INTO ai_rounds
         (round_id, created_at, cutoff_utc, origin_utc, deadline_utc, horizon_hours,
          evidence_digest, prompt_version, model_roster, merkle_root, leaf_count, status,
          evidence_frozen_at, pilot)
       VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,NULL,0,'dispatching',?3,?10)`,
    )
    .bind(
      roundId,
      now,
      cutoff,
      originUtc,
      deadlineUtc,
      horizonHours,
      packet.packet_digest,
      AI_MULTI_HORIZON_PROMPT_VERSION,
      JSON.stringify(
        AI_ROSTER.map((m) => ({
          slot: m.slot,
          model_id: m.model_id,
          max_completion_tokens: m.max_completion_tokens,
          reasoning_effort: m.reasoning_effort ?? null,
          reasoning_max_tokens: m.reasoning_max_tokens ?? null,
          reasoning_disabled: m.reasoning_disabled ?? false,
          provider_routing: m.provider_routing ?? null,
        })),
      ),
      deps.pilot ? 1 : 0,
    )
    .run();
  if (claim.meta?.changes !== 1) {
    return {
      ...base,
      round_id: roundId,
      cases: packet.cases.length,
      reason: "round_claimed_elsewhere",
    };
  }

  const known = new Set(packet.cases.map((c) => c.case_id));
  const userPrompt = buildUserPrompt(packet);
  const promptTokens = Math.ceil((AI_SYSTEM_PROMPT.length + userPrompt.length) / 3.2);
  const timeoutMs = Math.max(10_000, Math.min(90_000, Number(env.DR_AI_TIMEOUT_MS ?? "45000")));

  const outcomes: {
    model: AiModel;
    ok: boolean;
    status: string;
    latency: number | null;
    cost: number;
    returnedModel: string | null;
    provider: string | null;
    predictions: ParsedPrediction[];
    abstentions: { case_id: string; reason: string }[];
  }[] = [];
  let reservedTotal = 0;
  let spentTotal = 0;

  for (const model of AI_ROSTER) {
    const curBudget = await readBudget(db, now);
    const reservable = Math.min(
      worstCaseCostMicro(model, promptTokens),
      curBudget.remaining_today_micro,
      curBudget.remaining_total_micro,
    );
    if (reservable <= 0) {
      outcomes.push({
        model,
        ok: false,
        status: "budget_refused",
        latency: null,
        cost: 0,
        returnedModel: null,
        provider: null,
        predictions: [],
        abstentions: [],
      });
      continue;
    }
    const reservation = await reserveBudget(db, now, reservable);
    if (!reservation.ok) {
      outcomes.push({
        model,
        ok: false,
        status: "budget_refused",
        latency: null,
        cost: 0,
        returnedModel: null,
        provider: null,
        predictions: [],
        abstentions: [],
      });
      await db
        .prepare(
          `INSERT OR REPLACE INTO ai_inference
             (round_id, model_id, provider, returned_model, dispatched_at, responded_at, latency_ms,
              http_status, prompt_tokens, completion_tokens, cost_micro, reserved_micro, status, detail)
           VALUES (?1,?2,NULL,NULL,?3,NULL,NULL,NULL,NULL,NULL,0,0,'budget_refused',?4)`,
        )
        .bind(roundId, model.model_id, cutoff, reservation.reason ?? "budget_refused")
        .run();
      continue;
    }
    reservedTotal += reservation.reserved_micro;
    const dispatched = Date.now();
    const reply = await callOpenRouter({
      apiKey,
      model: model.model_id,
      system: AI_SYSTEM_PROMPT,
      user: userPrompt,
      maxTokens: model.max_completion_tokens,
      reasoningEffort: model.reasoning_effort,
      reasoningMaxTokens: model.reasoning_max_tokens,
      reasoningDisabled: model.reasoning_disabled,
      providerRouting: model.provider_routing
        ? {
            order: model.provider_routing.order,
            requireParameters: model.provider_routing.require_parameters,
            allowFallbacks: model.provider_routing.allow_fallbacks,
          }
        : undefined,
      timeoutMs,
      fetchImpl: deps.fetchImpl,
    });
    const parsed = reply.ok
      ? parseAiOutput(reply.content, known)
      : { valid: false, reason: reply.error ?? `http_${reply.status}`, predictions: [], abstentions: [] };
    const reconciled = reply.ok
      ? actualCostMicro(model, reply.usage.prompt_tokens, reply.usage.completion_tokens)
      : null;
    const charge = reconciled ?? reservation.reserved_micro;
    await reconcileBudget(db, now, reservation.reserved_micro, charge);
    spentTotal += charge;
    const status = reply.ok
      ? parsed.valid
        ? "ok"
        : "invalid_output"
      : reply.error === "timeout"
        ? "timeout"
        : "http_error";
    await db
      .prepare(
        `INSERT OR REPLACE INTO ai_inference
           (round_id, model_id, provider, returned_model, dispatched_at, responded_at, latency_ms,
            http_status, prompt_tokens, completion_tokens, cost_micro, reserved_micro, status, detail,
            provider_request_id, finish_reason, reasoning_tokens, provider_meta)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18)`,
      )
      .bind(
        roundId,
        model.model_id,
        reply.provider,
        reply.returnedModel,
        dispatched / 1000,
        (dispatched + reply.latencyMs) / 1000,
        reply.latencyMs,
        reply.status,
        reply.usage.prompt_tokens,
        reply.usage.completion_tokens,
        charge,
        reservation.reserved_micro,
        status,
        parsed.valid ? "" : String(parsed.reason ?? "").slice(0, 200),
        reply.requestId,
        reply.finishReason,
        reply.usage.reasoning_tokens,
        JSON.stringify({
          horizon_hours: horizonHours,
          finish_reason: reply.finishReason,
          reasoning_tokens: reply.usage.reasoning_tokens,
          provider: reply.provider,
          returned_model: reply.returnedModel,
          max_completion_tokens: model.max_completion_tokens,
          reasoning_max_tokens: model.reasoning_max_tokens ?? null,
          reasoning_effort: model.reasoning_effort ?? null,
          reasoning_disabled: model.reasoning_disabled ?? false,
          provider_routing: model.provider_routing ?? null,
        }),
      )
      .run();
    outcomes.push({
      model,
      ok: reply.ok && parsed.valid,
      status,
      latency: reply.latencyMs,
      cost: charge,
      returnedModel: reply.returnedModel,
      provider: reply.provider,
      predictions: parsed.predictions,
      abstentions: parsed.abstentions,
    });
  }

  const okModels = outcomes.filter((o) => o.ok);
  if (okModels.length === 0) {
    await db
      .prepare("UPDATE ai_rounds SET status = 'failed_all_models' WHERE round_id = ?1 AND status = 'dispatching'")
      .bind(roundId)
      .run();
    return {
      ...base,
      round_id: roundId,
      origin_utc: originUtc,
      deadline_utc: deadlineUtc,
      expected_settlement_utc: expectedSettlementUtc,
      cases: packet.cases.length,
      models_failed: outcomes.length,
      reserved_micro: reservedTotal,
      spent_micro: spentTotal,
      reason: "all_models_failed",
      per_model: outcomes.map((o) => ({
        model_id: o.model.model_id,
        status: o.status,
        latency_ms: o.latency,
        cost_micro: o.cost,
      })),
    };
  }

  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT OR IGNORE INTO forecast_rounds
           (round_id, created_at, origin_utc, horizon_hours, target, provenance_tier,
            feature_version, prompt_version, status)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,'open')`,
      )
      .bind(
        roundId,
        now,
        originUtc,
        horizonHours,
        spec.targets[0],
        PROVENANCE_INDEPENDENT,
        MULTI_HORIZON_FEATURE_VERSION,
        AI_MULTI_HORIZON_PROMPT_VERSION,
      ),
  ];

  const leaves: string[] = [];
  let predictions = 0;
  let abstentions = 0;
  let seq = 0;

  for (const c of packet.cases) {
    const challengeId = randomHex(16);
    const targetDef = TARGET_DEFINITIONS[c.target];
    const evidenceObj = {
      challenge_id: challengeId,
      cutoff_utc: cutoff,
      feature_version: MULTI_HORIZON_FEATURE_VERSION,
      features: c.features,
      horizon_hours: c.horizon_hours,
      lifecycle_state: "independent_chain_native",
      origin_utc: originUtc,
      provenance_tier: PROVENANCE_INDEPENDENT,
      schema_version: "evidence/v2.0",
      stratum: "ai_competition",
      target: c.target,
      target_semantics: targetDef?.semantics ?? "sampled_threshold_crossing",
      case_id: c.case_id,
      evidence_packet_digest: packet.packet_digest,
    };
    const evidenceJson = JSON.stringify(evidenceObj);
    const evidenceHash = await sha256Hex(evidenceJson);
    stmts.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO forecast_challenges
             (challenge_id, round_id, subject_id, cluster_id, stratum, lifecycle_state,
              origin_utc, cutoff_utc, deadline_utc, horizon_hours, target,
              provenance_tier, evidence_hash, evidence_json, eligible)
           VALUES (?1,?2,?3,?4,'ai_competition','independent_chain_native',?5,?6,?7,?8,?9,?10,?11,?12,1)`,
        )
        .bind(
          challengeId,
          roundId,
          c.subject_id,
          c.subject_id,
          originUtc,
          cutoff,
          deadlineUtc,
          c.horizon_hours,
          c.target,
          PROVENANCE_INDEPENDENT,
          evidenceHash,
          evidenceJson,
        ),
    );

    const insertRecord = async (
      modelId: string,
      revision: string,
      tier: string,
      trained: number,
      probabilityPpm: number | null,
      abstainReason: string | null,
      settings: Record<string, unknown>,
      requestCostMicro: number,
    ) => {
      seq += 1;
      const nonce = randomHex(16);
      const digest = await commitmentDigest({
        challenge_id: challengeId,
        decision_utc: cutoff,
        horizon_hours: c.horizon_hours,
        model: modelId,
        nonce,
        origin_utc: originUtc,
        probability_ppm: probabilityPpm,
        sequence: seq,
        target: c.target,
      });
      leaves.push(digest);
      if (probabilityPpm === null) abstentions += 1;
      else predictions += 1;
      stmts.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO forecast_records
               (challenge_id, model_id, model_revision, tier, is_trained, prompt_version,
                feature_version, inference_settings_json, evidence_hash, probability_ppm,
                abstain_reason, decision_utc, latency_ms, cost_usd, commitment_digest,
                nonce_hex, sequence, created_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18)`,
          )
          .bind(
            challengeId,
            modelId,
            revision,
            tier,
            trained,
            AI_MULTI_HORIZON_PROMPT_VERSION,
            MULTI_HORIZON_FEATURE_VERSION,
            JSON.stringify(settings),
            evidenceHash,
            probabilityPpm,
            abstainReason,
            cutoff,
            Number(settings.latency_ms ?? 0),
            requestCostMicro / Math.max(1, packet.cases.length) / 1_000_000,
            digest,
            nonce,
            seq,
            now,
          ),
      );
    };

    const mhFeatures = c.features as unknown as MultiHorizonFeatures;
    for (const model of MULTI_HORIZON_MODELS) {
      const incompatibleUnits =
        model.model_id === "tier1_liquidity_activity_rules" &&
        mhFeatures.quote_asset_class !== "native_wrapped_sol";
      const ppm = incompatibleUnits ? null : model.predict(c.target, horizonHours, mhFeatures);
      await insertRecord(
        model.model_id,
        model.model_revision,
        model.tier,
        model.is_trained,
        ppm !== null && Number.isFinite(ppm) ? Math.round(ppm) : null,
        incompatibleUnits
          ? "unsupported_quote_units"
          : ppm !== null && Number.isFinite(ppm)
            ? null
            : "baseline_unavailable",
        {
          packet_digest: packet.packet_digest,
          lane: "ai_competition_matched_baseline",
          horizon_hours: horizonHours,
          target_semantics: targetDef?.semantics ?? "sampled_threshold_crossing",
        },
        0,
      );
    }

    for (const outcome of outcomes) {
      const pred = outcome.predictions.find((p) => p.case_id === c.case_id);
      const abstain = outcome.abstentions.find((a) => a.case_id === c.case_id);
      const ppm = pred ? Math.round(pred.probability * 1_000_000) : null;
      await insertRecord(
        `ai:${outcome.model.slot}`,
        `${outcome.model.model_id}@${AI_ROSTER_VERSION}`,
        "ai_competitor",
        0,
        ppm,
        ppm === null
          ? abstain?.reason ?? (outcome.ok ? "not_answered" : outcome.status)
          : null,
        {
          lane: "ai_competition",
          horizon_hours: horizonHours,
          target_semantics: targetDef?.semantics ?? "sampled_threshold_crossing",
          provider: outcome.provider,
          returned_model: outcome.returnedModel,
          pinned_model: outcome.model.model_id,
          roster_version: AI_ROSTER_VERSION,
          packet_digest: packet.packet_digest,
          latency_ms: outcome.latency,
          request_cost_micro: outcome.cost,
          cost_share_micro: Math.round(outcome.cost / Math.max(1, packet.cases.length)),
          status: outcome.status,
        },
        outcome.cost,
      );
    }
  }

  const merkleRoot = await merkleRootHex(leaves);
  const memo = `DR1|${roundId}|${leaves.length}|${merkleRoot}|${deadlineUtc}`;
  stmts.push(
    db
      .prepare(
        `INSERT OR IGNORE INTO forecast_commitments
           (round_id, merkle_root, leaf_count, memo_payload, cluster,
            tx_signature, finalized_slot, block_time, deadline_utc, verified, created_at)
         VALUES (?1,?2,?3,?4,'local_merkle_staged',NULL,NULL,NULL,?5,0,?6)`,
      )
      .bind(roundId, merkleRoot, leaves.length, memo, deadlineUtc, now),
  );
  stmts.push(
    db
      .prepare(
        `UPDATE ai_rounds SET merkle_root = ?1, leaf_count = ?2, status = 'committed'
         WHERE round_id = ?3 AND status = 'dispatching'`,
      )
      .bind(merkleRoot, leaves.length, roundId),
  );
  await db.batch(stmts);

  if (deps.attest) {
    try {
      await deps.attest(roundId);
    } catch {
      // Attestation is retried by the normal tick; the commitment already exists.
    }
  }

  return {
    ran: true,
    round_id: roundId,
    horizon_hours: horizonHours,
    origin_utc: originUtc,
    deadline_utc: deadlineUtc,
    expected_settlement_utc: expectedSettlementUtc,
    cases: packet.cases.length,
    models_ok: okModels.length,
    models_failed: outcomes.length - okModels.length,
    predictions,
    abstentions,
    reserved_micro: reservedTotal,
    spent_micro: spentTotal,
    merkle_root: merkleRoot,
    per_model: outcomes.map((o) => ({
      model_id: o.model.model_id,
      status: o.status,
      latency_ms: o.latency,
      cost_micro: o.cost,
    })),
  };
}

export interface AccountingReport {
  at: string;
  ledger: Record<string, number | string>;
  receipts: Record<string, number>;
  applied: { key: string; scope: string; bucket: string; d_reserved: number; d_spent: number; d_requests: number }[];
  corrections: { key: string; scope: string; detail: string; delta_micro: number }[];
  unattributed_micro: number;
  ok: boolean;
}

/**
 * Idempotent repair of the AI budget ledgers and of per-record cost apportioning.
 *
 * Nothing is reset to make the numbers agree. Each movement is written to
 * `ai_budget_adjustments` under a unique key BEFORE it is applied, so re-running is a
 * no-op; a reservation with no matching receipt is charged conservatively (never
 * refunded); and every repair is recorded in `ai_accounting_corrections`.
 */
export async function reconcileAiAccounting(
  db: D1Database,
  now: number,
  opts: { apply?: boolean; dayKey?: string } = {},
): Promise<AccountingReport> {
  const apply = opts.apply === true;
  const { day, total } = budgetBuckets(now);
  // Target the day bucket that actually holds money, not necessarily today: a stranded
  // reservation or an unattributed charge belongs to the day it was incurred.
  const held = await db
    .prepare(
      "SELECT bucket FROM ai_budget WHERE bucket LIKE 'day:%' AND (reserved_micro > 0 OR spent_micro > 0) ORDER BY bucket LIMIT 1",
    )
    .first<{ bucket: string }>();
  const dayKey = opts.dayKey ?? held?.bucket ?? day;
  const readBuckets = async () => {
    const res = await db
      .prepare("SELECT bucket, reserved_micro, spent_micro, requests FROM ai_budget")
      .all<{ bucket: string; reserved_micro: number; spent_micro: number; requests: number }>();
    const pick = (name: string) => {
      const row = (res.results ?? []).find((r) => r.bucket === name);
      return {
        reserved: Number(row?.reserved_micro ?? 0),
        spent: Number(row?.spent_micro ?? 0),
        requests: Number(row?.requests ?? 0),
      };
    };
    return { day: pick(dayKey), total: pick(total) };
  };
  const receipts = await db
    .prepare(
      `SELECT count(*) AS requests, coalesce(sum(reserved_micro),0) AS reserved,
              coalesce(sum(cost_micro),0) AS cost,
              sum(CASE WHEN provider_request_id IS NOT NULL THEN 1 ELSE 0 END) AS with_id
       FROM ai_inference`,
    )
    .first<{ requests: number; reserved: number; cost: number; with_id: number | null }>();
  const receiptCount = Number(receipts?.requests ?? 0);
  const receiptCost = Number(receipts?.cost ?? 0);
  const before = await readBuckets();
  const strandedCharged = await db
    .prepare(
      "SELECT coalesce(sum(delta_spent_micro),0) AS s FROM ai_budget_adjustments WHERE scope = 'stranded_reservation' AND bucket = ?1",
    )
    .bind(total)
    .first<{ s: number }>();
  const applied: AccountingReport["applied"] = [];
  const corrections: AccountingReport["corrections"] = [];

  const adjust = async (
    bucket: string,
    key: string,
    scope: string,
    dReserved: number,
    dSpent: number,
    dRequests: number,
    reason: string,
    evidence: string,
  ) => {
    if (!apply) return;
    const ins = await db
      .prepare(
        `INSERT OR IGNORE INTO ai_budget_adjustments
           (at, key, scope, bucket, delta_reserved_micro, delta_spent_micro, delta_requests,
            reason, evidence, applied)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,0)`,
      )
      .bind(now, key, scope, bucket, dReserved, dSpent, dRequests, reason, evidence)
      .run();
    if (ins.meta?.changes !== 1) return;
    await db.batch([
      db
        .prepare(
          `UPDATE ai_budget SET reserved_micro = max(0, reserved_micro + ?1),
                                spent_micro = max(0, spent_micro + ?2),
                                requests = max(0, requests + ?3), updated_at = ?4
           WHERE bucket = ?5`,
        )
        .bind(dReserved, dSpent, dRequests, now, bucket),
      db.prepare("UPDATE ai_budget_adjustments SET applied = 1 WHERE key = ?1").bind(key),
    ]);
    applied.push({ key, scope, bucket, d_reserved: dReserved, d_spent: dSpent, d_requests: dRequests });
  };

  // 1. Stranded reservation, evaluated per bucket: no receipt can prove a reservation
  //    was unused, so it is charged conservatively rather than refunded.
  for (const [bucket, held] of [
    [dayKey, before.day.reserved],
    [total, before.total.reserved],
  ] as [string, number][]) {
    if (held > 0) {
      await adjust(
        bucket,
        `stranded_reservation:${bucket}:${held}`,
        "stranded_reservation",
        -held,
        held,
        0,
        "Reservation without a matching receipt; charged conservatively to protect the ceiling.",
        `ledger_reserved=${held} receipts_reserved=${Number(receipts?.reserved ?? 0)}`,
      );
    }
  }

  // 2. Counters must equal the number of recorded dispatches.
  for (const [bucket, observed] of [
    [dayKey, before.day.requests],
    [total, before.total.requests],
  ] as [string, number][]) {
    if (observed !== receiptCount) {
      await adjust(
        bucket,
        `counter_repair:${bucket}:${observed}->${receiptCount}`,
        "counter_repair",
        0,
        0,
        receiptCount - observed,
        "Counter drifted from the dispatch count after interrupted non-atomic reservations.",
        `observed=${observed} receipts=${receiptCount}`,
      );
    }
  }

  // 3. Charges above the receipt total are retained and documented, never reversed.
  const unattributed = Math.max(
    0,
    before.total.spent - receiptCost - Number(strandedCharged?.s ?? 0),
  );
  if (unattributed > 0) {
    const key = `unattributed:${unattributed}`;
    if (apply) {
      await db
        .prepare(
          `INSERT OR IGNORE INTO ai_accounting_corrections (at, key, scope, detail, affected_rows, delta_micro)
           VALUES (?1,?2,'unattributed_charges',?3,0,?4)`,
        )
        .bind(
          now,
          key,
          "Ledger spend exceeds the sum of per-request receipts. Retained conservatively: a duplicate or interrupted dispatch cannot be disproved.",
          unattributed,
        )
        .run();
    }
    corrections.push({
      key,
      scope: "unattributed_charges",
      detail: "ledger spend above receipts; retained conservatively",
      delta_micro: unattributed,
    });
  }

  // 4. Whole-request cost replication: apportion each request's charge across its own
  //    records, so summing cost_usd can no longer overstate spend.
  const bySlot = new Map(AI_ROSTER.map((m) => [m.model_id, `ai:${m.slot}`]));
  const inferences = await db
    .prepare("SELECT round_id, model_id, cost_micro FROM ai_inference WHERE cost_micro > 0")
    .all<{ round_id: string; model_id: string; cost_micro: number }>();
  for (const row of inferences.results ?? []) {
    const modelSlot = bySlot.get(String(row.model_id)) ?? `ai:${String(row.model_id)}`;
    const agg = await db
      .prepare(
        `SELECT count(*) AS n, coalesce(sum(cost_usd),0) AS old_sum
         FROM forecast_records f JOIN forecast_challenges c USING(challenge_id)
         WHERE c.round_id = ?1 AND f.model_id = ?2`,
      )
      .bind(row.round_id, modelSlot)
      .first<{ n: number; old_sum: number }>();
    const n = Number(agg?.n ?? 0);
    if (n === 0) continue;
    const target = Number(row.cost_micro) / 1_000_000;
    const deltaMicro = Math.round((Number(agg?.old_sum ?? 0) - target) * 1_000_000);
    if (deltaMicro <= 0) continue;
    const key = `cost_apportion:${row.round_id}:${modelSlot}`;
    if (apply) {
      const ins = await db
        .prepare(
          `INSERT OR IGNORE INTO ai_accounting_corrections (at, key, scope, detail, affected_rows, delta_micro)
           VALUES (?1,?2,'cost_apportion',?3,?4,?5)`,
        )
        .bind(
          now,
          key,
          `Whole-request charge was copied onto every record; apportioned ${row.cost_micro} micro-USD across ${n} records (${row.round_id}, ${modelSlot}).`,
          n,
          deltaMicro,
        )
        .run();
      if (ins.meta?.changes !== 1) continue;
      await db
        .prepare(
          `UPDATE forecast_records SET cost_usd = ?1
           WHERE model_id = ?2 AND challenge_id IN
             (SELECT challenge_id FROM forecast_challenges WHERE round_id = ?3)`,
        )
        .bind(target / n, modelSlot, row.round_id)
        .run();
    }
    corrections.push({ key, scope: "cost_apportion", detail: `round ${row.round_id} ${modelSlot}: ${n} records`, delta_micro: deltaMicro });
  }

  const after = await readBuckets();
  return {
    at: new Date(now * 1000).toISOString(),
    ledger: {
      day: dayKey,
      day_reserved: after.day.reserved,
      day_spent: after.day.spent,
      day_requests: after.day.requests,
      total_reserved: after.total.reserved,
      total_spent: after.total.spent,
      total_requests: after.total.requests,
    },
    receipts: {
      requests: receiptCount,
      reserved_micro: Number(receipts?.reserved ?? 0),
      cost_micro: receiptCost,
      provider_requests_recorded: Number(receipts?.with_id ?? 0),
    },
    applied,
    corrections,
    unattributed_micro: unattributed,
    ok:
      after.total.reserved === 0 &&
      after.day.reserved === 0 &&
      after.total.requests === receiptCount,
  };
}

/**
 * One bounded diagnostic inference for a single roster slot.
 *
 * The database is the guard: `ai_diagnostics` is keyed by the configuration id, so a second
 * attempt is refused by the primary key rather than by discipline. The probe uses the slot's
 * production request configuration (reasoning mode, provider routing) and asks for the same
 * JSON envelope the competition requires, which is exactly what failed.
 */
export async function runDiagnosticInference(
  db: D1Database,
  env: AiEnv,
  opts: {
    diagnosticId: string;
    slot: string;
    now: number;
    fetchImpl?: Parameters<typeof callOpenRouter>[0]["fetchImpl"];
  },
): Promise<{ ran: boolean; reason?: string; result?: Record<string, unknown> }> {
  const model = AI_ROSTER.find((m) => m.slot === opts.slot);
  if (!model) return { ran: false, reason: "unknown_slot" };
  const apiKey = (env.OPENROUTER_API_KEY ?? "").trim();
  if (apiKey.length === 0) return { ran: false, reason: "missing_api_key" };
  const budget = await readBudget(db, opts.now);
  if (!budget.authorized) return { ran: false, reason: "authorization_expired" };

  const user = [
    "Return JSON only, matching this schema exactly:",
    '{"predictions":[{"case_id":"diag-1","probability":0.5}],"abstentions":[]}',
    "Use the given case_id and a probability in [0,1]. No prose.",
  ].join("\n");
  const config = {
    slot: model.slot,
    model_id: model.model_id,
    max_completion_tokens: model.max_completion_tokens,
    reasoning_disabled: model.reasoning_disabled ?? false,
    reasoning_max_tokens: model.reasoning_max_tokens ?? null,
    reasoning_effort: model.reasoning_effort ?? null,
    provider_routing: model.provider_routing ?? null,
  };

  // Claim the diagnostic before spending anything.
  const claim = await db
    .prepare(
      `INSERT OR IGNORE INTO ai_diagnostics
         (diagnostic_id, model_id, config_json, status, observed_at)
       VALUES (?1, ?2, ?3, 'dispatching', ?4)`,
    )
    .bind(opts.diagnosticId, model.model_id, JSON.stringify(config), opts.now)
    .run();
  if (claim.meta?.changes !== 1) {
    return { ran: false, reason: "diagnostic_already_used" };
  }

  const promptTokens = Math.ceil((AI_SYSTEM_PROMPT.length + user.length) / 3.2);
  const reservable = Math.min(
    worstCaseCostMicro(model, promptTokens),
    budget.remaining_today_micro,
  );
  if (reservable <= 0) {
    await db
      .prepare("UPDATE ai_diagnostics SET status = 'budget_refused' WHERE diagnostic_id = ?1")
      .bind(opts.diagnosticId)
      .run();
    return { ran: false, reason: "budget_refused" };
  }
  const reservation = await reserveBudget(db, opts.now, reservable);
  if (!reservation.ok) {
    await db
      .prepare("UPDATE ai_diagnostics SET status = 'budget_refused' WHERE diagnostic_id = ?1")
      .bind(opts.diagnosticId)
      .run();
    return { ran: false, reason: reservation.reason ?? "budget_refused" };
  }

  const reply = await callOpenRouter({
    apiKey,
    model: model.model_id,
    system: AI_SYSTEM_PROMPT,
    user,
    maxTokens: model.max_completion_tokens,
    reasoningEffort: model.reasoning_effort,
    reasoningMaxTokens: model.reasoning_max_tokens,
    reasoningDisabled: model.reasoning_disabled,
    providerRouting: model.provider_routing
      ? {
          order: model.provider_routing.order,
          requireParameters: model.provider_routing.require_parameters,
          allowFallbacks: model.provider_routing.allow_fallbacks,
        }
      : undefined,
    timeoutMs: Math.max(10_000, Math.min(90_000, Number(env.DR_AI_TIMEOUT_MS ?? "45000"))),
    fetchImpl: opts.fetchImpl,
  });
  const parsed = reply.ok
    ? parseAiOutput(reply.content, new Set(["diag-1"]))
    : { valid: false, reason: reply.error ?? `http_${reply.status}`, predictions: [], abstentions: [] };
  const charge =
    (reply.ok
      ? actualCostMicro(model, reply.usage.prompt_tokens, reply.usage.completion_tokens)
      : null) ?? reservation.reserved_micro;
  await reconcileBudget(db, opts.now, reservation.reserved_micro, charge);

  const status = reply.ok ? (parsed.valid ? "ok" : "invalid_output") : reply.error === "timeout" ? "timeout" : "http_error";
  await db
    .prepare(
      `UPDATE ai_diagnostics
          SET status = ?2, detail = ?3, http_status = ?4, finish_reason = ?5,
              reasoning_tokens = ?6, completion_tokens = ?7, provider = ?8, cost_micro = ?9
        WHERE diagnostic_id = ?1`,
    )
    .bind(
      opts.diagnosticId,
      status,
      String(parsed.valid ? "" : parsed.reason ?? "").slice(0, 200),
      reply.status,
      reply.finishReason,
      reply.usage.reasoning_tokens,
      reply.usage.completion_tokens,
      reply.provider,
      charge,
    )
    .run();

  return {
    ran: true,
    result: {
      diagnostic_id: opts.diagnosticId,
      slot: model.slot,
      model_id: model.model_id,
      status,
      http_status: reply.status,
      finish_reason: reply.finishReason,
      reasoning_tokens: reply.usage.reasoning_tokens,
      completion_tokens: reply.usage.completion_tokens,
      prompt_tokens: reply.usage.prompt_tokens,
      provider: reply.provider,
      returned_model: reply.returnedModel,
      parsed: parsed.valid,
      detail: parsed.valid ? null : String(parsed.reason ?? "").slice(0, 200),
      cost_micro: charge,
      config,
    },
  };
}
