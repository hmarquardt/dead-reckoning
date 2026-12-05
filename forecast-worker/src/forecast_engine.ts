/**
 * Autonomous Proof of Signal forecasting, canonical commitment, Merkle batching,
 * and idempotent resolution for independent Solana PumpSwap observations.
 */

import { PROVENANCE_INDEPENDENT, SLOT, bytesToHex } from "./pumpswap.ts";

const FORECAST_DOMAIN = "dead-reckoning/forecast/v1\0";
const LEAF_DOMAIN = "\x00dead-reckoning/merkle-leaf/v1\0";
const NODE_DOMAIN = "\x01dead-reckoning/merkle-node/v1\0";
export const FEATURE_VERSION = "independent/v2.0";
/**
 * Multi-horizon prospective protocol version (6h, 24h, 72h).
 * Separated from `independent/v2.0` (1h) so target, horizon and protocol-version
 * evaluation populations are never pooled.
 */
export const MULTI_HORIZON_FEATURE_VERSION = "independent/v3.0";
export const MULTI_HORIZON_PROMPT_VERSION = "pos-prompt/v2.0-mh";

export type LongerHorizonHours = 6 | 24 | 72;
export const LONGER_HORIZONS: readonly LongerHorizonHours[] = [6, 24, 72];

export type TargetSemantics =
  | "sampled_threshold_crossing"
  | "terminal_reserve_decline"
  | "persistent_distress";

export interface TargetDefinition {
  target: string;
  semantics: TargetSemantics;
  description: string;
}

/**
 * Explicit target definitions separating sampled threshold crossings, terminal
 * reserve declines, and persistent distress. Longer-horizon swap targets remain
 * disabled until transaction coverage is demonstrably sufficient.
 */
export const TARGET_DEFINITIONS: Readonly<Record<string, TargetDefinition>> = {
  quote_reserve_drop_50: {
    target: "quote_reserve_drop_50",
    semantics: "sampled_threshold_crossing",
    description:
      "Sampled threshold crossing: positive (1) if ANY finalized quote-vault snapshot in (origin, origin+horizon] has raw balance strictly below 50% of frozen origin raw balance (same vault and decimals). Negative (0) requires meeting the horizon's slot coverage, contiguous-gap, and final-hour observation rules with no crossing.",
  },
  quote_reserve_terminal_drop_50: {
    target: "quote_reserve_terminal_drop_50",
    semantics: "terminal_reserve_decline",
    description:
      "Terminal reserve decline: positive (1) if the latest finalized quote-vault snapshot in the closing 30-minute terminal window (origin+horizon-1800, origin+horizon] has raw balance strictly below 50% of frozen origin raw balance (same vault and decimals). Negative (0) if >= 50%. Censored if no valid finalized snapshot exists in the terminal window.",
  },
  quote_reserve_persistent_distress: {
    target: "quote_reserve_persistent_distress",
    semantics: "persistent_distress",
    description:
      "Persistent distress: positive (1) if a finalized snapshot fell below 50% of frozen origin raw balance AND every valid finalized snapshot throughout the closing persistence window (last 2h for 6h, last 6h for 24h, last 12h for 72h) remains strictly below 50%, with minimum slot coverage met. Negative (0) if minimum closing-window coverage is met and at least one closing-window snapshot is >= 50%. Censored otherwise.",
  },
  swap_activity_persists: {
    target: "swap_activity_persists",
    semantics: "sampled_threshold_crossing",
    description:
      "Sampled threshold crossing (1h only; disabled for 6h/24h/72h): positive (1) if at least one finalized qualifying swap witness exists in (origin, origin+horizon]. Negative (0) requires complete txcov/v1 finalized signature coverage.",
  },
};

export interface HorizonScheduleSpec {
  horizonHours: LongerHorizonHours;
  /** Predeclared UTC hours when this horizon is issued. */
  scheduleHoursUtc: readonly number[];
  /**
   * Staggered UTC minute (:15, :30, :45) so longer-horizon commitments never
   * contend with the :00 1h conventional and 1h AI attestation lanes.
   */
  scheduleMinuteUtc: number;
  /** Native-unit reserve targets only (swap targets stay disabled). */
  targets: readonly string[];
  /** Minimum post-epoch archived span (hours) required before issuance. */
  minArchiveHours: number;
  /** Minimum fraction of expected 15m slots for negative threshold-crossing settlement. */
  minCoverageRatio: number;
  /** Maximum permitted contiguous missing 15m slots for negative crossing settlement. */
  maxContiguousGapSlots: number;
  /** Closing terminal window length (seconds) for terminal reserve decline. */
  terminalWindowSeconds: number;
  /** Closing persistence window length (seconds) and minimum valid slots. */
  persistenceWindowSeconds: number;
  persistenceMinSlots: number;
  /** Finality settlement margin after horizon end (seconds). */
  settlementMarginSeconds: number;
}

/**
 * Modest, predeclared longer-horizon schedule:
 *   - 6h: every 6 hours at 00:15, 06:15, 12:15, 18:15 UTC
 *   - 24h: every 6 hours at 00:30, 06:30, 12:30, 18:30 UTC
 *   - 72h: once daily at 00:45 UTC
 */
export const HORIZON_SCHEDULES: Readonly<Record<LongerHorizonHours, HorizonScheduleSpec>> = {
  6: {
    horizonHours: 6,
    scheduleHoursUtc: [0, 6, 12, 18],
    scheduleMinuteUtc: 15,
    targets: ["quote_reserve_drop_50", "quote_reserve_terminal_drop_50"],
    minArchiveHours: 8,
    minCoverageRatio: 0.95,
    maxContiguousGapSlots: 4,
    terminalWindowSeconds: 1_800,
    persistenceWindowSeconds: 7_200,
    persistenceMinSlots: 6,
    settlementMarginSeconds: 1_200,
  },
  24: {
    horizonHours: 24,
    scheduleHoursUtc: [0, 6, 12, 18],
    scheduleMinuteUtc: 30,
    targets: ["quote_reserve_drop_50", "quote_reserve_persistent_distress"],
    minArchiveHours: 26,
    minCoverageRatio: 0.95,
    maxContiguousGapSlots: 4,
    terminalWindowSeconds: 1_800,
    persistenceWindowSeconds: 21_600,
    persistenceMinSlots: 20,
    settlementMarginSeconds: 1_200,
  },
  72: {
    horizonHours: 72,
    scheduleHoursUtc: [0],
    scheduleMinuteUtc: 45,
    targets: ["quote_reserve_drop_50", "quote_reserve_persistent_distress"],
    // Prospective 72h issuance needs >=48h of continuous post-epoch quote_raw history to
    // populate 24h lookbacks and multi-day immobility features; settlement itself still waits
    // the full 72h + 20m after origin.
    minArchiveHours: 48,
    minCoverageRatio: 0.95,
    maxContiguousGapSlots: 4,
    terminalWindowSeconds: 1_800,
    persistenceWindowSeconds: 43_200,
    persistenceMinSlots: 42,
    settlementMarginSeconds: 1_200,
  },
};

export function scheduledLongerHorizonForSlot(slot: number): LongerHorizonHours | null {
  const dt = new Date(slot * 1000);
  const hour = dt.getUTCHours();
  const minute = dt.getUTCMinutes();
  for (const h of LONGER_HORIZONS) {
    const spec = HORIZON_SCHEDULES[h];
    if (spec.scheduleMinuteUtc === minute && spec.scheduleHoursUtc.includes(hour)) {
      return h;
    }
  }
  return null;
}

export function isLongerHorizon(h: number): h is LongerHorizonHours {
  return h === 6 || h === 24 || h === 72;
}

/**
 * Measurement epoch for native quote-vault denominations in this lane.
 *
 * The stored quote-vault scale changed at the 2026-12-02T03:15:00Z deployment
 * boundary (18 of 20 pools step by 21x to 4.9e11x, then stay constant between
 * swaps). Observations on either side are preserved unchanged, but a reserve
 * ratio, difference or threshold test across that boundary is meaningless, so
 * resolution refuses to cross it rather than manufacturing a "drop".
 */
export const QUOTE_UNIT_EPOCH_START_UTC = 1796171700; // 2026-12-02T03:15:00Z
export const PROMPT_VERSION = "pos-prompt/v1.0";

export async function sha256(input: string | Uint8Array): Promise<Uint8Array> {
  const bytes =
    typeof input === "string" ? new TextEncoder().encode(input) : input;
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  return bytesToHex(await sha256(input));
}

function concatBytes(...arrays: Uint8Array[]): Uint8Array {
  const total = arrays.reduce((acc, a) => acc + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

export function randomHex(numBytes: number): string {
  const buf = new Uint8Array(numBytes);
  crypto.getRandomValues(buf);
  return bytesToHex(buf);
}

export async function commitmentDigest(params: {
  challenge_id: string;
  decision_utc: number;
  horizon_hours: number;
  model: string;
  nonce: string;
  origin_utc: number;
  probability_ppm: number | null;
  sequence: number;
  target: string;
}): Promise<string> {
  // Alphabetical keys matching Python json.dumps(..., sort_keys=True, separators=(",",":"))
  const envelope = {
    challenge_id: params.challenge_id,
    decision_utc: params.decision_utc,
    horizon_hours: params.horizon_hours,
    model: params.model,
    nonce: params.nonce,
    origin_utc: params.origin_utc,
    probability_ppm: params.probability_ppm,
    schema: "forecast/1",
    sequence: params.sequence,
    target: params.target,
  };
  const payload = FORECAST_DOMAIN + JSON.stringify(envelope);
  return sha256Hex(payload);
}

export async function merkleRootHex(digests: string[]): Promise<string> {
  const ordered = [...new Set(digests.map((d) => d.toLowerCase()))].sort();
  const leafPrefix = new TextEncoder().encode(LEAF_DOMAIN);
  const nodePrefix = new TextEncoder().encode(NODE_DOMAIN);
  let level = await Promise.all(
    ordered.map(async (hex) => {
      const raw = new Uint8Array(32);
      for (let i = 0; i < 32; i++) {
        raw[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
      }
      return sha256(concatBytes(leafPrefix, raw));
    }),
  );
  while (level.length > 1) {
    const nxt: Uint8Array[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = i + 1 < level.length ? level[i + 1] : level[i];
      nxt.push(await sha256(concatBytes(nodePrefix, left, right)));
    }
    level = nxt;
  }
  return bytesToHex(level[0]);
}

function sigmoid(z: number): number {
  return 1 / (1 + Math.exp(-Math.max(-60, Math.min(60, z))));
}

function clampPpm(p: number): number {
  return Math.max(0, Math.min(1_000_000, Math.round(p * 1_000_000)));
}

export interface IndependentModel {
  model_id: string;
  model_revision: string;
  tier: string;
  is_trained: number;
  predict(
    target: string,
    horizonHours: number,
    quoteAmt: number,
    swaps: number,
    ratio1h: number | null,
    drawdown6h?: number | null,
  ): number;
}

// Bit-for-bit matched to Python observatory/models.py (PersistenceBaseline, RuleBasedLiquidityActivityBaseline, EwmaTrendModel)
export const INDEPENDENT_MODELS: IndependentModel[] = [
  {
    model_id: "tier1_persistence",
    model_revision: "persistence/v1.0",
    tier: "tier1_baseline",
    is_trained: 0,
    predict(target, _h, _q, swaps, ratio1h, drawdown6h = null) {
      const draw = drawdown6h !== null ? drawdown6h : ratio1h !== null ? ratio1h - 1.0 : null;
      if (target === "quote_reserve_drop_50") {
        return draw !== null && draw <= -0.3 ? 700_000 : 350_000;
      }
      return swaps > 0 ? 800_000 : 150_000;
    },
  },
  {
    model_id: "tier1_liquidity_activity_rules",
    model_revision: "rules/v1.0",
    tier: "tier1_baseline",
    is_trained: 0,
    predict(target, h, q, _swaps, ratio1h, drawdown6h = null) {
      const draw = drawdown6h !== null ? drawdown6h : ratio1h !== null ? ratio1h - 1.0 : null;
      let risk = 0;
      if (q < 5.0) risk += 1.0;
      else if (q >= 100.0) risk -= 0.8;
      if (draw !== null && draw <= -0.25) risk += 1.1;
      const hadj = 0.25 * Math.log1p(h);
      if (target === "quote_reserve_drop_50") {
        return clampPpm(sigmoid(risk + hadj - 0.6));
      }
      return clampPpm(sigmoid(-risk - 0.4 + 0.15 * hadj));
    },
  },
  {
    model_id: "tier2_ewma_trend",
    model_revision: "ewma-trend/v1.0",
    tier: "tier2_statistical",
    is_trained: 0,
    predict(target, _h, _q, _swaps, ratio1h) {
      const lr = ratio1h !== null && ratio1h > 0 ? Math.log(Math.max(0.05, ratio1h)) : 0.0;
      const combined = 0.7 * lr;
      if (target === "quote_reserve_drop_50") {
        return clampPpm(sigmoid(-1.5 * combined - 0.3));
      }
      return clampPpm(sigmoid(1.5 * combined - 0.3));
    },
  },
];

export interface MultiHorizonFeatures {
  quote_vault_amount: number;
  quote_raw: string;
  quote_decimals: number;
  finalized_slot: number;
  received: number;
  quote_asset_class: string;
  liquidity_ratio_1h: number | null;
  liquidity_ratio_6h: number | null;
  liquidity_ratio_24h: number | null;
  liquidity_drawdown_6h: number | null;
  liquidity_drawdown_24h: number | null;
  reserve_changes_6h: number;
  reserve_changes_24h: number;
  unchanged_run_hours: number;
  log_return_vol_24h: number;
  observed_slots_24h: number;
  pool_age_hours: number;
  witnessed_swaps_1h: number;
  witnessed_swaps_6h: number;
  witnessed_swaps_24h: number;
  activity_counters_status: string;
  swap_count: null;
  deposit_count: null;
  withdraw_count: null;
}

export interface MultiHorizonModel {
  model_id: string;
  model_revision: string;
  tier: string;
  is_trained: number;
  predict(
    target: string,
    horizonHours: LongerHorizonHours,
    features: MultiHorizonFeatures,
  ): number;
}

function targetSemanticsFor(target: string): TargetSemantics {
  return TARGET_DEFINITIONS[target]?.semantics ?? "sampled_threshold_crossing";
}

function safeBigIntRatio(num: bigint, den: bigint): number | null {
  if (den <= 0n) return null;
  const scaled = (num * 1_000_000n) / den;
  const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
  const clamped = scaled > maxSafe ? maxSafe : scaled;
  return Math.round(Number(clamped)) / 1_000_000;
}

/**
 * Horizon-aware statistical baselines for 6h, 24h and 72h native-unit reserve targets.
 *
 * Each model uses multi-horizon reserve history, reserve immobility, volatility,
 * explicit horizon scaling, and target semantics (sampled threshold crossing vs
 * terminal reserve decline vs persistent distress). None relabels 1h probabilities.
 */
export const MULTI_HORIZON_MODELS: readonly MultiHorizonModel[] = [
  {
    model_id: "tier1_persistence",
    model_revision: "persistence/v2.0-mh",
    tier: "tier1_baseline",
    is_trained: 0,
    predict(target, h, f) {
      const draw =
        f.liquidity_drawdown_24h !== null
          ? Math.min(f.liquidity_drawdown_24h, f.liquidity_drawdown_6h ?? 0)
          : f.liquidity_drawdown_6h ?? (f.liquidity_ratio_1h !== null ? f.liquidity_ratio_1h - 1 : 0);
      // Base hourly hazard rate conditioned on observed multi-hour stress & reserve immobility.
      let hourlyHazard = 0.04;
      if (draw <= -0.4) hourlyHazard = 0.24;
      else if (draw <= -0.25) hourlyHazard = 0.14;
      else if (draw <= -0.1) hourlyHazard = 0.075;
      else if (f.unchanged_run_hours >= 24 && f.reserve_changes_24h === 0) hourlyHazard = 0.012;
      else if (f.unchanged_run_hours >= 6 && f.reserve_changes_6h === 0) hourlyHazard = 0.022;

      // Sublinear hazard compounding over horizon H (gamma = 0.55 reflects heavy-tailed dormancy).
      const crossingP = 1 - Math.pow(1 - hourlyHazard, Math.pow(h, 0.55));
      const sem = targetSemanticsFor(target);
      if (sem === "sampled_threshold_crossing") {
        return clampPpm(crossingP);
      }
      if (sem === "terminal_reserve_decline") {
        // Terminal decline is a subset of threshold crossing; already-stressed pools revert less.
        const retention = draw <= -0.25 ? 0.85 : 0.72;
        return clampPpm(crossingP * retention);
      }
      // Persistent distress requires staying below 50% throughout the entire closing window.
      const persistenceFactor = draw <= -0.35 ? 0.78 : draw <= -0.15 ? 0.62 : 0.52;
      return clampPpm(crossingP * persistenceFactor);
    },
  },
  {
    model_id: "tier1_liquidity_activity_rules",
    model_revision: "rules/v2.0-mh",
    tier: "tier1_baseline",
    is_trained: 0,
    predict(target, h, f) {
      let logit = -2.2;
      if (f.quote_vault_amount < 5.0) logit += 0.95;
      else if (f.quote_vault_amount < 25.0) logit += 0.35;
      else if (f.quote_vault_amount >= 100.0) logit -= 0.75;

      if (f.liquidity_drawdown_6h !== null && f.liquidity_drawdown_6h <= -0.25) logit += 0.9;
      if (f.liquidity_drawdown_24h !== null && f.liquidity_drawdown_24h <= -0.35) logit += 1.05;
      if (f.unchanged_run_hours >= 24 && f.reserve_changes_24h === 0) logit -= 0.85;
      else if (f.reserve_changes_24h >= 20) logit += 0.35;
      logit += Math.min(0.9, f.log_return_vol_24h * 2.0);

      // Explicit horizon progression: longer windows strictly widen cumulative crossing risk.
      logit += 0.42 * Math.log(h);

      const sem = targetSemanticsFor(target);
      if (sem === "terminal_reserve_decline") logit -= 0.45;
      else if (sem === "persistent_distress") logit -= 0.78;

      return clampPpm(sigmoid(logit));
    },
  },
  {
    model_id: "tier2_ewma_trend",
    model_revision: "ewma-trend/v2.0-mh",
    tier: "tier2_statistical",
    is_trained: 0,
    predict(target, h, f) {
      const lr1 =
        f.liquidity_ratio_1h !== null && f.liquidity_ratio_1h > 0
          ? Math.log(Math.max(0.05, Math.min(20, f.liquidity_ratio_1h)))
          : 0.0;
      const lr6 =
        f.liquidity_ratio_6h !== null && f.liquidity_ratio_6h > 0
          ? Math.log(Math.max(0.05, Math.min(20, f.liquidity_ratio_6h)))
          : lr1;
      const lr24 =
        f.liquidity_ratio_24h !== null && f.liquidity_ratio_24h > 0
          ? Math.log(Math.max(0.05, Math.min(20, f.liquidity_ratio_24h)))
          : lr6;

      // Horizon-matched EWMA weights: longer horizons weight longer lookbacks.
      const [w1, w6, w24] = h === 6 ? [0.45, 0.4, 0.15] : h === 24 ? [0.2, 0.4, 0.4] : [0.1, 0.3, 0.6];
      const trend = w1 * lr1 + w6 * lr6 + w24 * lr24;
      const horizonScale = Math.sqrt(h / 6);
      const volContrib = Math.min(1.2, f.log_return_vol_24h * Math.sqrt(h) * 0.65);
      const immobilityDiscount = f.unchanged_run_hours >= 12 ? -0.55 : 0.0;

      // Crossing logit scales with negative drift, volatility * sqrt(H), and horizon length.
      let logit =
        -1.95 - 1.65 * trend * Math.min(2.5, horizonScale) + volContrib + 0.36 * Math.log(h) + immobilityDiscount;

      const sem = targetSemanticsFor(target);
      if (sem === "terminal_reserve_decline") {
        // Volatility contributes less to terminal decline than to first-passage crossing.
        logit -= 0.38 + 0.3 * volContrib;
      } else if (sem === "persistent_distress") {
        logit -= 0.72 + 0.45 * volContrib;
      }
      return clampPpm(sigmoid(logit));
    },
  },
];

export async function checkPostEpochArchiveSpanHours(
  db: D1Database,
  cutoffUtc: number,
): Promise<number> {
  const row = await db
    .prepare(
      `SELECT min(chain_time) AS earliest, max(chain_time) AS latest
         FROM indep_snapshots
        WHERE received <= ?1 AND chain_time >= ?2 AND quote_raw IS NOT NULL`,
    )
    .bind(cutoffUtc, QUOTE_UNIT_EPOCH_START_UTC)
    .first<{ earliest: number | null; latest: number | null }>();
  if (!row?.earliest || !row?.latest || row.latest <= row.earliest) return 0;
  return Math.round(((row.latest - row.earliest) / 3600) * 100) / 100;
}

export interface MultiHorizonSubjectSnap {
  slot: number;
  pool: string;
  base_mint: string;
  quote_asset_class: string;
  quote_vault_amount: number;
  quote_raw: string;
  quote_decimals: number;
  received: number;
  finalized_slot: number;
  first_discovered_at: number;
}

/**
 * Extract strictly point-in-time multi-horizon native-unit features for a single pool.
 * Never crosses `QUOTE_UNIT_EPOCH_START_UTC` and never reads snapshots persisted after `cutoffUtc`.
 */
export async function extractMultiHorizonPoolFeatures(
  db: D1Database,
  snap: MultiHorizonSubjectSnap,
  evidenceSlot: number,
  cutoffUtc: number,
): Promise<MultiHorizonFeatures> {
  const historyRes = await db
    .prepare(
      `SELECT slot, chain_time, quote_raw
         FROM indep_snapshots
        WHERE pool = ?1
          AND slot >= ?2
          AND slot <= ?3
          AND received <= ?4
          AND chain_time >= ?5
          AND quote_raw IS NOT NULL
          AND quote_decimals = ?6
        ORDER BY slot ASC`,
    )
    .bind(
      snap.pool,
      evidenceSlot - 72 * 3600,
      evidenceSlot,
      cutoffUtc,
      QUOTE_UNIT_EPOCH_START_UTC,
      snap.quote_decimals,
    )
    .all<{ slot: number; chain_time: number; quote_raw: string }>();

  const rows = historyRes.results ?? [];
  const currentRaw = BigInt(snap.quote_raw);

  const ratioAtLookback = (lookbackSec: number): number | null => {
    const targetSlot = evidenceSlot - lookbackSec;
    const minSlot = targetSlot - 1800;
    let best: { slot: number; quote_raw: string } | null = null;
    for (const r of rows) {
      if (r.slot <= targetSlot && r.slot >= minSlot) {
        best = r;
      }
    }
    if (!best) return null;
    return safeBigIntRatio(currentRaw, BigInt(best.quote_raw));
  };

  const windowStats = (windowSec: number) => {
    const minSlot = evidenceSlot - windowSec;
    const slice = rows.filter((r) => r.slot >= minSlot);
    let maxRaw = currentRaw;
    let changes = 0;
    const logReturns: number[] = [];
    for (let i = 0; i < slice.length; i++) {
      const rRaw = BigInt(slice[i].quote_raw);
      if (rRaw > maxRaw) maxRaw = rRaw;
      if (i > 0) {
        const prevRaw = BigInt(slice[i - 1].quote_raw);
        if (rRaw !== prevRaw) {
          changes += 1;
          const stepRatio = safeBigIntRatio(rRaw, prevRaw);
          if (stepRatio !== null && stepRatio > 0) {
            logReturns.push(Math.log(Math.max(0.01, Math.min(100, stepRatio))));
          }
        } else {
          logReturns.push(0);
        }
      }
    }
    let drawdown: number | null = null;
    if (slice.length >= 2 && maxRaw > 0n) {
      if (currentRaw >= maxRaw) {
        drawdown = 0;
      } else {
        const drop = safeBigIntRatio(maxRaw - currentRaw, maxRaw);
        drawdown = drop === null ? null : -Math.round(drop * 1e6) / 1e6;
      }
    }
    let vol = 0;
    if (logReturns.length >= 2) {
      const mean = logReturns.reduce((a, b) => a + b, 0) / logReturns.length;
      const variance =
        logReturns.reduce((acc, x) => acc + (x - mean) * (x - mean), 0) / logReturns.length;
      vol = Math.round(Math.sqrt(variance) * 1e6) / 1e6;
    }
    return { drawdown, changes, vol, count: slice.length };
  };

  const stats6h = windowStats(6 * 3600);
  const stats24h = windowStats(24 * 3600);

  let runStartSlot = evidenceSlot;
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i].quote_raw === snap.quote_raw) {
      runStartSlot = rows[i].slot;
    } else {
      break;
    }
  }
  const unchangedRunHours = Math.round(((evidenceSlot - runStartSlot) / 3600) * 100) / 100;

  const witnessCounts = await db
    .prepare(
      `SELECT
         sum(CASE WHEN block_time > ?2 - 3600 THEN 1 ELSE 0 END) AS w1h,
         sum(CASE WHEN block_time > ?2 - 21600 THEN 1 ELSE 0 END) AS w6h,
         count(*) AS w24h
       FROM indep_swap_witnesses
       WHERE pool = ?1 AND block_time > ?2 - 86400 AND block_time <= ?2 AND received <= ?2`,
    )
    .bind(snap.pool, cutoffUtc)
    .first<{ w1h: number | null; w6h: number | null; w24h: number | null }>();

  const poolAgeHours = Math.max(
    0,
    Math.round(((cutoffUtc - Number(snap.first_discovered_at ?? cutoffUtc)) / 3600) * 100) / 100,
  );

  return {
    quote_vault_amount: snap.quote_vault_amount,
    quote_raw: snap.quote_raw,
    quote_decimals: snap.quote_decimals,
    finalized_slot: snap.finalized_slot,
    received: snap.received,
    quote_asset_class: snap.quote_asset_class,
    liquidity_ratio_1h: ratioAtLookback(3600),
    liquidity_ratio_6h: ratioAtLookback(6 * 3600),
    liquidity_ratio_24h: ratioAtLookback(24 * 3600),
    liquidity_drawdown_6h: stats6h.drawdown,
    liquidity_drawdown_24h: stats24h.drawdown,
    reserve_changes_6h: stats6h.changes,
    reserve_changes_24h: stats24h.changes,
    unchanged_run_hours: unchangedRunHours,
    log_return_vol_24h: stats24h.vol,
    observed_slots_24h: stats24h.count,
    pool_age_hours: poolAgeHours,
    witnessed_swaps_1h: Number(witnessCounts?.w1h ?? 0),
    witnessed_swaps_6h: Number(witnessCounts?.w6h ?? 0),
    witnessed_swaps_24h: Number(witnessCounts?.w24h ?? 0),
    activity_counters_status: "unavailable_not_sampled",
    swap_count: null,
    deposit_count: null,
    withdraw_count: null,
  };
}

/** Conventional-lane preparation interval and pre-origin commitment margin. */
export const CONVENTIONAL_PREPARATION_SECONDS = 180;
export const CONVENTIONAL_COMMIT_MARGIN_SECONDS = 30;

export async function runIndependentForecastRound(
  db: D1Database,
  slot: number,
  now: number,
  maxChallenges: number,
  clock: () => number = () => now,
): Promise<{ roundId: string; challenges: number; forecasts: number; merkleRoot: string | null }> {
  // Run hourly rounds at top-of-hour slots (slot % 3600 === 0) or if zero rounds exist yet
  const anyRound = await db
    .prepare("SELECT count(*) AS n FROM forecast_rounds")
    .first<{ n: number }>();
  if ((anyRound?.n ?? 0) > 0 && slot % 3600 !== 0) {
    return { roundId: "", challenges: 0, forecasts: 0, merkleRoot: null };
  }

  const cutoffUtc = Math.ceil(now);
  // Preparation interval for the conventional lane. At 60 s the Devnet commitment had to be
  // broadcast, finalized and *observed* within 59 s of the round being written, which is why
  // one round was recorded `finality_observed_after_deadline` even though its transaction
  // landed 2 s before the origin. 180 s keeps a full 150 s for submit + finality observation
  // and still closes the commitment 30 s before the outcome window opens, so the temporal
  // precedence rule (commitment strictly before origin) is unchanged.
  const originUtc = cutoffUtc + CONVENTIONAL_PREPARATION_SECONDS;
  const deadlineUtc = originUtc - CONVENTIONAL_COMMIT_MARGIN_SECONDS;

  const roundId = `indep-${slot}-1h`;

  const existingRound = await db
    .prepare("SELECT 1 FROM forecast_rounds WHERE round_id = ?1")
    .bind(roundId)
    .first();
  if (existingRound) {
    return { roundId, challenges: 0, forecasts: 0, merkleRoot: null };
  }

  const snapsRes = await db
    .prepare(
      `SELECT s.*, p.base_mint, p.quote_asset_class,
              (SELECT count(*) FROM indep_swap_witnesses w WHERE w.pool = s.pool
               AND w.block_time > ?3 - 900 AND w.block_time <= ?3 AND w.received <= ?3) AS witnessed_swaps
       FROM indep_snapshots s
       JOIN indep_pools p ON p.pool = s.pool
       WHERE s.slot = ?1 AND s.received <= ?3 AND s.chain_time BETWEEN ?3 - 1200 AND ?3 AND s.quote_raw IS NOT NULL AND s.quote_vault_amount IS NOT NULL AND s.quote_vault_amount > 0
       ORDER BY s.pool LIMIT ?2`,
    )
    .bind(slot, maxChallenges, cutoffUtc)
    .all<{
      pool: string;
      base_mint: string;
      quote_asset_class: string;
      quote_vault_amount: number;
      quote_raw: string;
      quote_decimals: number;
      received: number;
      finalized_slot: number;
      base_vault_amount: number | null;
      lp_supply: number | null;
      witnessed_swaps: number;
      unique_signers: number;
    }>();

  if (snapsRes.results.length === 0) {
    return { roundId, challenges: 0, forecasts: 0, merkleRoot: null };
  }

  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT OR IGNORE INTO forecast_rounds
           (round_id, created_at, origin_utc, horizon_hours, target,
            provenance_tier, feature_version, prompt_version, status)
         VALUES (?1,?2,?3,1,'quote_reserve_drop_50',?4,?5,?6,'open')`,
      )
      .bind(
        roundId,
        now,
        originUtc,
        PROVENANCE_INDEPENDENT,
        FEATURE_VERSION,
        PROMPT_VERSION,
      ),
  ];

  const digests: string[] = [];
  let seq = 0;

  for (const s of snapsRes.results) {
    const prevRow = await db
      .prepare(
        "SELECT quote_vault_amount FROM indep_snapshots WHERE pool = ?1 AND slot = ?2 AND received <= ?3 AND quote_raw IS NOT NULL",
      )
      .bind(s.pool, slot - 4 * SLOT, cutoffUtc)
      .first<{ quote_vault_amount: number | null }>();
    const ratio1h =
      prevRow?.quote_vault_amount && prevRow.quote_vault_amount > 0
        ? s.quote_vault_amount / prevRow.quote_vault_amount
        : null;
    const stratum =
      s.quote_asset_class !== "native_wrapped_sol" ? s.quote_asset_class : s.quote_vault_amount < 10
        ? "low_native"
        : s.quote_vault_amount < 100
          ? "mid_native"
          : "high_native";

    for (const target of ["quote_reserve_drop_50", "swap_activity_persists"]) {
      const challengeId = randomHex(16);
      const evidenceObj = {
        challenge_id: challengeId,
        cutoff_utc: cutoffUtc,
        feature_version: FEATURE_VERSION,
        features: {
          quote_vault_amount: s.quote_vault_amount,
          quote_raw: s.quote_raw,
          quote_decimals: s.quote_decimals,
          finalized_slot: s.finalized_slot,
          received: s.received,
          liquidity_ratio_1h: ratio1h,
          recent_swaps: s.witnessed_swaps,
          unique_signers: s.unique_signers,
          quote_asset_class: s.quote_asset_class,
        },
        horizon_hours: 1,
        lifecycle_state: "independent_chain_native",
        origin_utc: originUtc,
        provenance_tier: PROVENANCE_INDEPENDENT,
        schema_version: "evidence/v1.0",
        stratum,
        target,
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
             VALUES (?1,?2,?3,?4,?5,'independent_chain_native',?6,?7,?8,1,?9,?10,?11,?12,1)`,
          )
          .bind(
            challengeId,
            roundId,
            s.pool,
            s.base_mint,
            stratum,
            originUtc,
            cutoffUtc,
            deadlineUtc,
            target,
            PROVENANCE_INDEPENDENT,
            evidenceHash,
            evidenceJson,
          ),
      );

      for (const m of INDEPENDENT_MODELS) {
        seq += 1;
        const incompatibleUnits = m.model_id === "tier1_liquidity_activity_rules" && s.quote_asset_class !== "native_wrapped_sol";
        const prob = incompatibleUnits ? null : m.predict(target, 1, s.quote_vault_amount, s.witnessed_swaps, ratio1h);
        const decisionUtc = Math.ceil(clock());
        const nonce = randomHex(32);
        const digest = await commitmentDigest({
          challenge_id: challengeId,
          decision_utc: decisionUtc,
          horizon_hours: 1,
          model: m.model_revision,
          nonce,
          origin_utc: originUtc,
          probability_ppm: prob,
          sequence: seq,
          target,
        });
        digests.push(digest);
        stmts.push(
          db
            .prepare(
              `INSERT OR IGNORE INTO forecast_records
                 (challenge_id, model_id, model_revision, tier, is_trained,
                  prompt_version, feature_version, inference_settings_json,
                  evidence_hash, probability_ppm, abstain_reason, decision_utc,
                  latency_ms, cost_usd, commitment_digest, nonce_hex, sequence, created_at)
               VALUES (?1,?2,?3,?4,?5,NULL,?6,'{}',?7,?8,?14,?9,0,0.0,?10,?11,?12,?13)`,
            )
            .bind(
              challengeId,
              m.model_id,
              m.model_revision,
              m.tier,
              m.is_trained,
              FEATURE_VERSION,
              evidenceHash,
              prob,
              decisionUtc,
              digest,
              nonce,
              seq,
              decisionUtc,
              incompatibleUnits ? "unsupported_quote_units" : null,
            ),
        );
      }
    }
  }

  let root: string | null = null;
  if (digests.length > 0) {
    root = await merkleRootHex(digests);
    const memo = `DR1|${roundId}|${digests.length}|${root}|${deadlineUtc}`;
    stmts.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO forecast_commitments
             (round_id, merkle_root, leaf_count, memo_payload, cluster,
              tx_signature, finalized_slot, block_time, deadline_utc, verified, created_at)
           VALUES (?1,?2,?3,?4,'local_merkle_staged',NULL,NULL,NULL,?5,0,?6)`,
        )
        .bind(roundId, root, digests.length, memo, deadlineUtc, now),
    );
  }

  if (clock() > deadlineUtc) return { roundId: "", challenges: 0, forecasts: 0, merkleRoot: null };
  await db.batch(stmts);
  return {
    roundId,
    challenges: snapsRes.results.length * 2,
    forecasts: digests.length,
    merkleRoot: root,
  };
}

export interface LongerHorizonRoundResult {
  roundId: string;
  horizonHours: LongerHorizonHours;
  targets: string[];
  originUtc: number | null;
  deadlineUtc: number | null;
  expectedSettlementUtc: number | null;
  challenges: number;
  forecasts: number;
  merkleRoot: string | null;
  skippedReason?: string;
}

/**
 * Issue a genuine prospective 6h, 24h, or 72h conventional forecast round.
 *
 * Strictly preserves:
 *   - separate protocol version (`independent/v3.0`) so 1h cohorts are untouched
 *   - archive-depth verification before issuance
 *   - native-unit reserve targets only (swap targets stay disabled)
 *   - strict prospective timing (`cutoff < deadline < origin`)
 *   - staggered scheduling (:15, :30, :45 UTC) so :00 1h lanes are never starved
 */
export async function runLongerHorizonForecastRound(
  db: D1Database,
  slot: number,
  now: number,
  horizonHours: LongerHorizonHours,
  maxChallenges: number,
  opts: {
    clock?: () => number;
    force?: boolean;
  } = {},
): Promise<LongerHorizonRoundResult> {
  const spec = HORIZON_SCHEDULES[horizonHours];
  const clock = opts.clock ?? (() => now);
  const empty: LongerHorizonRoundResult = {
    roundId: "",
    horizonHours,
    targets: [...spec.targets],
    originUtc: null,
    deadlineUtc: null,
    expectedSettlementUtc: null,
    challenges: 0,
    forecasts: 0,
    merkleRoot: null,
  };

  if (!opts.force && scheduledLongerHorizonForSlot(slot) !== horizonHours) {
    return { ...empty, skippedReason: "outside_horizon_schedule" };
  }

  const cutoffUtc = Math.ceil(clock());
  const archiveSpanHours = await checkPostEpochArchiveSpanHours(db, cutoffUtc);
  if (archiveSpanHours < spec.minArchiveHours) {
    return {
      ...empty,
      skippedReason: `insufficient_archive_span:${archiveSpanHours.toFixed(1)}h<${spec.minArchiveHours}h`,
    };
  }

  const roundId = `indep-${slot}-${horizonHours}h`;
  const existingRound = await db
    .prepare("SELECT 1 FROM forecast_rounds WHERE round_id = ?1")
    .bind(roundId)
    .first();
  if (existingRound) {
    return { ...empty, roundId, skippedReason: "round_exists" };
  }

  // Pin to the newest finalized snapshot persisted at or before cutoff so operator triggers
  // or slightly delayed ticks never select an uncollected scheduling slot.
  const snapsRes = await db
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
    .bind(cutoffUtc, maxChallenges, QUOTE_UNIT_EPOCH_START_UTC)
    .all<MultiHorizonSubjectSnap>();

  const subjects = snapsRes.results ?? [];
  if (subjects.length === 0) {
    return { ...empty, roundId, skippedReason: "no_eligible_evidence" };
  }

  const originUtc = cutoffUtc + CONVENTIONAL_PREPARATION_SECONDS;
  const deadlineUtc = originUtc - CONVENTIONAL_COMMIT_MARGIN_SECONDS;
  const expectedSettlementUtc = originUtc + horizonHours * 3600 + spec.settlementMarginSeconds;
  const evidenceSlot = Math.max(...subjects.map((r) => Number(r.slot)));

  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT OR IGNORE INTO forecast_rounds
           (round_id, created_at, origin_utc, horizon_hours, target,
            provenance_tier, feature_version, prompt_version, status)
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
        MULTI_HORIZON_PROMPT_VERSION,
      ),
  ];

  const digests: string[] = [];
  let seq = 0;

  for (const s of subjects) {
    const features = await extractMultiHorizonPoolFeatures(db, s, evidenceSlot, cutoffUtc);
    const stratum =
      s.quote_asset_class !== "native_wrapped_sol"
        ? s.quote_asset_class
        : s.quote_vault_amount < 10
          ? "low_native"
          : s.quote_vault_amount < 100
            ? "mid_native"
            : "high_native";

    for (const target of spec.targets) {
      const challengeId = randomHex(16);
      const targetDef = TARGET_DEFINITIONS[target];
      const evidenceObj = {
        challenge_id: challengeId,
        cutoff_utc: cutoffUtc,
        feature_version: MULTI_HORIZON_FEATURE_VERSION,
        features,
        horizon_hours: horizonHours,
        lifecycle_state: "independent_chain_native",
        origin_utc: originUtc,
        provenance_tier: PROVENANCE_INDEPENDENT,
        schema_version: "evidence/v2.0",
        stratum,
        target,
        target_semantics: targetDef?.semantics ?? "sampled_threshold_crossing",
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
             VALUES (?1,?2,?3,?4,?5,'independent_chain_native',?6,?7,?8,?9,?10,?11,?12,?13,1)`,
          )
          .bind(
            challengeId,
            roundId,
            s.pool,
            s.base_mint,
            stratum,
            originUtc,
            cutoffUtc,
            deadlineUtc,
            horizonHours,
            target,
            PROVENANCE_INDEPENDENT,
            evidenceHash,
            evidenceJson,
          ),
      );

      for (const m of MULTI_HORIZON_MODELS) {
        seq += 1;
        const incompatibleUnits =
          m.model_id === "tier1_liquidity_activity_rules" &&
          s.quote_asset_class !== "native_wrapped_sol";
        const prob = incompatibleUnits ? null : m.predict(target, horizonHours, features);
        const decisionUtc = Math.ceil(clock());
        const nonce = randomHex(32);
        const digest = await commitmentDigest({
          challenge_id: challengeId,
          decision_utc: decisionUtc,
          horizon_hours: horizonHours,
          model: m.model_revision,
          nonce,
          origin_utc: originUtc,
          probability_ppm: prob,
          sequence: seq,
          target,
        });
        digests.push(digest);
        stmts.push(
          db
            .prepare(
              `INSERT OR IGNORE INTO forecast_records
                 (challenge_id, model_id, model_revision, tier, is_trained,
                  prompt_version, feature_version, inference_settings_json,
                  evidence_hash, probability_ppm, abstain_reason, decision_utc,
                  latency_ms, cost_usd, commitment_digest, nonce_hex, sequence, created_at)
               VALUES (?1,?2,?3,?4,?5,NULL,?6,?15,?7,?8,?14,?9,0,0.0,?10,?11,?12,?13)`,
            )
            .bind(
              challengeId,
              m.model_id,
              m.model_revision,
              m.tier,
              m.is_trained,
              MULTI_HORIZON_FEATURE_VERSION,
              evidenceHash,
              prob,
              decisionUtc,
              digest,
              nonce,
              seq,
              decisionUtc,
              incompatibleUnits ? "unsupported_quote_units" : null,
              JSON.stringify({
                horizon_hours: horizonHours,
                target_semantics: targetDef?.semantics ?? "sampled_threshold_crossing",
              }),
            ),
        );
      }
    }
  }

  let root: string | null = null;
  if (digests.length > 0) {
    root = await merkleRootHex(digests);
    const memo = `DR1|${roundId}|${digests.length}|${root}|${deadlineUtc}`;
    stmts.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO forecast_commitments
             (round_id, merkle_root, leaf_count, memo_payload, cluster,
              tx_signature, finalized_slot, block_time, deadline_utc, verified, created_at)
           VALUES (?1,?2,?3,?4,'local_merkle_staged',NULL,NULL,NULL,?5,0,?6)`,
        )
        .bind(roundId, root, digests.length, memo, deadlineUtc, now),
    );
  }

  if (clock() > deadlineUtc) {
    return { ...empty, roundId, skippedReason: "deadline_passed_before_commit" };
  }
  await db.batch(stmts);
  return {
    roundId,
    horizonHours,
    targets: [...spec.targets],
    originUtc,
    deadlineUtc,
    expectedSettlementUtc,
    challenges: subjects.length * spec.targets.length,
    forecasts: digests.length,
    merkleRoot: root,
  };
}

export async function resolveMaturedIndependentChallenges(
  db: D1Database,
  now: number,
): Promise<{ settled: number }> {
  const pendingRes = await db
    .prepare(
      `SELECT c.*, f.feature_version FROM forecast_challenges c
       JOIN forecast_rounds f ON f.round_id = c.round_id
       LEFT JOIN forecast_resolutions r ON r.challenge_id = c.challenge_id
       WHERE r.challenge_id IS NULL AND (c.origin_utc + c.horizon_hours * 3600 + 1200) <= ?1
       ORDER BY c.origin_utc LIMIT 120`,
    )
    .bind(now)
    .all<{
      challenge_id: string;
      subject_id: string;
      feature_version: string;
      evidence_json: string;
      origin_utc: number;
      cutoff_utc: number;
      horizon_hours: number;
      target: string;
      provenance_tier: string;
    }>();

  let settled = 0;
  for (const ch of pendingRes.results) {
    const expectedSlots = ch.horizon_hours * 4;
    let status = "censored_incomplete_coverage";
    let outcome: number | null = null;
    let obsSlots = 0;
    let explanation = "Historical cohort lacks timestamped raw outcome evidence.";
    const end = ch.origin_utc + ch.horizon_hours * 3600;
    let coverageProtocol: string | null = null;
    const isProspectiveReserveVersion =
      ch.feature_version === FEATURE_VERSION ||
      ch.feature_version === MULTI_HORIZON_FEATURE_VERSION;
    if (ch.feature_version === FEATURE_VERSION && ch.target === "swap_activity_persists") {
      const hit = await db.prepare(`SELECT signature FROM indep_swap_witnesses
        WHERE pool = ?1 AND block_time > ?2 AND block_time <= ?3 AND received <= ?4 LIMIT 1`)
        .bind(ch.subject_id, ch.origin_utc, end, now).first<{signature: string}>();
      const coverage = await db.prepare(
        `SELECT status, gaps, signatures_in_window, txs_fetched, swaps_found,
                evidence_digest, closed_at, last_error
           FROM indep_coverage_windows
          WHERE pool = ?1 AND window_start = ?2 AND window_end = ?3 AND protocol = 'txcov/v1'`)
        .bind(ch.subject_id, ch.origin_utc, end)
        .first<{ status: string; gaps: number; signatures_in_window: number;
          txs_fetched: number; swaps_found: number; evidence_digest: string | null;
          closed_at: number | null; last_error: string }>();
      if (hit) {
        status = "resolved_positive";
        outcome = 1;
        coverageProtocol =
          coverage?.status === "complete" || coverage?.status === "witnessed_positive"
            ? "txcov/v1"
            : null;
        explanation = `Finalized in-window swap transaction ${hit.signature}.`;
      } else if (coverage && coverage.status === "complete" && coverage.closed_at !== null) {
        // A negative answer requires demonstrated completeness, never an empty page.
        status = "resolved_negative";
        outcome = 0;
        coverageProtocol = "txcov/v1";
        explanation =
          `Complete finalized signature coverage of the window: ` +
          `${coverage.signatures_in_window} signatures examined, ` +
          `${coverage.txs_fetched} transactions classified, ` +
          `${coverage.swaps_found} qualifying swaps (txcov/v1, digest ${coverage.evidence_digest}).`;
      } else if (
        coverage &&
        (coverage.status === "planned" ||
          coverage.status === "partial" ||
          coverage.status === "failed") &&
        now <= end + 7_200
      ) {
        // Queued (`planned`), in-progress (`partial`), or retryable (`failed`) sweeps stay
        // pending up to the explicit maximum settlement deadline (end + 7200 s) so no window
        // is censored prematurely solely because of queue position.
        continue;
      } else if (coverage && coverage.status === "planned") {
        explanation =
          "Transaction coverage queue deadline elapsed before sweep started (queue_deadline_elapsed_unstarted).";
      } else if (coverage) {
        explanation =
          `Transaction coverage ${coverage.status}` +
          (coverage.last_error ? ` (${coverage.last_error})` : "") +
          `; an incomplete sweep cannot establish a swap-free interval.`;
      } else {
        explanation = "Sampled transaction history cannot establish a swap-free interval.";
      }
    } else if (
      isProspectiveReserveVersion &&
      (ch.target === "quote_reserve_drop_50" ||
        ch.target === "quote_reserve_terminal_drop_50" ||
        ch.target === "quote_reserve_persistent_distress")
    ) {
      if (ch.origin_utc < QUOTE_UNIT_EPOCH_START_UTC) {
        // Cross-epoch reserve arithmetic is not permitted: the stored native scale
        // changed at this boundary, so any comparison would be a unit artefact.
        explanation =
          "Origin predates the native-unit measurement epoch (2026-12-02T03:15:00Z); " +
          "reserve values on either side are not comparable and the challenge is censored.";
      } else {
        const origin = JSON.parse(ch.evidence_json).features;
        const win = await db
          .prepare(
            `SELECT quote_raw, chain_time, finalized_slot FROM indep_snapshots
              WHERE pool = ?1 AND chain_time > ?2 AND chain_time <= ?3 AND received <= ?4
                AND finalized_slot > ?5 AND quote_decimals = ?6 AND quote_raw IS NOT NULL
              ORDER BY chain_time ASC, finalized_slot ASC`,
          )
          .bind(
            ch.subject_id,
            ch.origin_utc,
            end,
            now,
            origin.finalized_slot,
            origin.quote_decimals,
          )
          .all<{ quote_raw: string; chain_time: number; finalized_slot: number }>();

        const rows = win.results ?? [];
        const originRaw = BigInt(origin.quote_raw);
        const slotIndices = [
          ...new Set(
            rows
              .map((w) => Math.ceil((w.chain_time - ch.origin_utc) / SLOT))
              .filter((idx) => idx >= 1 && idx <= expectedSlots),
          ),
        ].sort((a, b) => a - b);
        obsSlots = slotIndices.length;

        if (ch.target === "quote_reserve_drop_50") {
          const hit = rows.find((w) => 2n * BigInt(w.quote_raw) < originRaw);
          if (hit) {
            status = "resolved_positive";
            outcome = 1;
            explanation = `Sampled threshold crossing: finalized vault snapshot at chain slot ${hit.finalized_slot} fell below half the frozen raw balance.`;
          } else if (ch.feature_version === FEATURE_VERSION) {
            if (obsSlots === expectedSlots) {
              status = "resolved_negative";
              outcome = 0;
              explanation =
                "No sampled balance fell below half the origin balance; every interval had a valid snapshot.";
            } else {
              explanation = `Valid finalized balance in ${obsSlots} of ${expectedSlots} observation intervals.`;
            }
          } else {
            // Multi-horizon threshold crossing negative requires meeting horizon coverage,
            // max contiguous gap, and final-hour observation rules.
            const spec = isLongerHorizon(ch.horizon_hours)
              ? HORIZON_SCHEDULES[ch.horizon_hours]
              : HORIZON_SCHEDULES[6];
            const minRequired = Math.ceil(expectedSlots * spec.minCoverageRatio);
            let maxGap = 0;
            let prevIdx = 0;
            for (const idx of slotIndices) {
              maxGap = Math.max(maxGap, idx - prevIdx - 1);
              prevIdx = idx;
            }
            maxGap = Math.max(maxGap, expectedSlots - prevIdx);
            const hasFinalHour = rows.some((w) => w.chain_time > end - 3600);
            if (obsSlots >= minRequired && maxGap <= spec.maxContiguousGapSlots && hasFinalHour) {
              status = "resolved_negative";
              outcome = 0;
              explanation =
                `Sampled threshold crossing negative: no balance fell below 50% across ` +
                `${obsSlots}/${expectedSlots} finalized intervals (max gap ${maxGap} slots, final hour observed).`;
            } else {
              explanation =
                `Insufficient coverage for ${ch.horizon_hours}h threshold crossing negative: ` +
                `${obsSlots}/${expectedSlots} intervals (min ${minRequired}), max gap ${maxGap} ` +
                `(limit ${spec.maxContiguousGapSlots}), final_hour=${hasFinalHour}.`;
            }
          }
        } else if (ch.target === "quote_reserve_terminal_drop_50") {
          const spec = isLongerHorizon(ch.horizon_hours)
            ? HORIZON_SCHEDULES[ch.horizon_hours]
            : HORIZON_SCHEDULES[6];
          const termRows = rows.filter((w) => w.chain_time > end - spec.terminalWindowSeconds);
          const last = termRows[termRows.length - 1];
          if (!last) {
            explanation = `No valid finalized snapshot in the closing ${spec.terminalWindowSeconds / 60}m terminal window.`;
          } else if (2n * BigInt(last.quote_raw) < originRaw) {
            status = "resolved_positive";
            outcome = 1;
            explanation = `Terminal reserve decline: final snapshot at chain slot ${last.finalized_slot} remained strictly below 50% of frozen origin raw balance.`;
          } else {
            status = "resolved_negative";
            outcome = 0;
            explanation = `Terminal reserve decline negative: final snapshot at chain slot ${last.finalized_slot} was >= 50% of frozen origin raw balance.`;
          }
        } else if (ch.target === "quote_reserve_persistent_distress") {
          const spec = isLongerHorizon(ch.horizon_hours)
            ? HORIZON_SCHEDULES[ch.horizon_hours]
            : HORIZON_SCHEDULES[24];
          const persistStart = end - spec.persistenceWindowSeconds;
          const persistRows = rows.filter((w) => w.chain_time > persistStart);
          const persistSlots = new Set(
            persistRows.map((w) => Math.ceil((w.chain_time - persistStart) / SLOT)),
          ).size;
          if (persistSlots < spec.persistenceMinSlots) {
            explanation =
              `Insufficient finalized observations in closing ${spec.persistenceWindowSeconds / 3600}h ` +
              `persistence window: ${persistSlots}/${spec.persistenceMinSlots} slots.`;
          } else if (persistRows.every((w) => 2n * BigInt(w.quote_raw) < originRaw)) {
            status = "resolved_positive";
            outcome = 1;
            explanation =
              `Persistent distress: every valid finalized snapshot across ${persistSlots} slots in the ` +
              `closing ${spec.persistenceWindowSeconds / 3600}h window remained strictly below 50% of origin.`;
          } else {
            status = "resolved_negative";
            outcome = 0;
            explanation =
              `Persistent distress negative: reserve was >= 50% of origin in at least one of ` +
              `${persistSlots} finalized slots during the closing ${spec.persistenceWindowSeconds / 3600}h window.`;
          }
        }
      }
    }

    const res = await db
      .prepare(
        `INSERT OR IGNORE INTO forecast_resolutions
           (challenge_id, status, outcome, resolved_at, observed_slots,
            expected_slots, explanation, provenance_tier, coverage_protocol)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)`,
      )
      .bind(
        ch.challenge_id,
        status,
        outcome,
        now,
        obsSlots,
        expectedSlots,
        explanation,
        ch.provenance_tier,
        coverageProtocol,
      )
      .run();
    if (res.meta?.changes === 1) settled += 1;
  }
  return { settled };
}

export interface IndependentEcologySummary {
  window_hours: number;
  observation_start_utc: string | null;
  observation_end_utc: string | null;
  pools_monitored: number;
  pools_with_post_epoch_history: number;
  post_epoch_snapshots: number;
  /** Observed reserve immobility — explicitly NOT proof of zero trading. */
  reserve_immobility: {
    immobile_pools: number;
    moving_pools: number;
    median_unchanged_run_hours: number;
    caveat: string;
  };
  /** Native-unit reserve changes (never summed into USD). */
  native_reserves: {
    mean_end_to_start_ratio: number | null;
    median_end_to_start_ratio: number | null;
    drawdowns_50pct_any: number;
    persistent_collapses: number;
    observed_recoveries_80pct: number;
    zero_quote_raw_observations: number;
  };
  /** Transaction-verified inactivity via txcov/v1 (separate from reserve immobility). */
  transaction_coverage_24h: {
    protocol: string;
    binary_resolved: number;
    resolved_negative_verified: number;
    resolved_positive: number;
    censored: number;
    binary_resolution_rate: number | null;
    windows_complete: number;
    windows_witnessed_positive: number;
    windows_planned: number;
    windows_partial: number;
    windows_failed: number;
    swap_witnesses_24h: number;
  };
  /** Cached snapshot activity counter integrity status. */
  activity_counters: {
    status: "unavailable_not_sampled";
    legacy_unmeasured_zero_rows: number;
    unavailable_marked_rows: number;
    note: string;
  };
  /** Horizon issuance summary (1h, 6h, 24h, 72h). */
  horizons: {
    horizon_hours: number;
    feature_version: string;
    rounds: number;
    challenges: number;
    resolved: number;
    verified_rounds: number;
  }[];
}

/**
 * Aggregate-only independent ecology & measurement-integrity summary.
 * Contains ZERO pool addresses, ZERO mint addresses, and ZERO licensed data.
 */
export async function collectIndependentEcologySummary(
  db: D1Database,
  now: number,
  windowHours = 72,
): Promise<IndependentEcologySummary> {
  const minTime = Math.max(QUOTE_UNIT_EPOCH_START_UTC, Math.trunc(now) - windowHours * 3600);
  const since24h = now - 86_400;

  const [poolCountRow, counterStatus, snapRows, covRes, covWin, witness24, horizonRows] =
    await Promise.all([
      db.prepare("SELECT count(*) AS n FROM indep_pools").first<{ n: number }>(),
      db
        .prepare(
          `SELECT
             sum(CASE WHEN activity_counters_status = 'legacy_unmeasured_zero' THEN 1 ELSE 0 END) AS legacy_n,
             sum(CASE WHEN activity_counters_status = 'unavailable_not_sampled' THEN 1 ELSE 0 END) AS unavail_n
           FROM indep_snapshots`,
        )
        .first<{ legacy_n: number | null; unavail_n: number | null }>(),
      db
        .prepare(
          `SELECT pool, slot, chain_time, quote_raw, quote_decimals
             FROM indep_snapshots
            WHERE chain_time >= ?1 AND received <= ?2 AND quote_raw IS NOT NULL
            ORDER BY pool ASC, slot ASC`,
        )
        .bind(minTime, now)
        .all<{
          pool: string;
          slot: number;
          chain_time: number;
          quote_raw: string;
          quote_decimals: number;
        }>(),
      db
        .prepare(
          `SELECT
             sum(CASE WHEN r.status = 'resolved_positive' THEN 1 ELSE 0 END) AS pos,
             sum(CASE WHEN r.status = 'resolved_negative' THEN 1 ELSE 0 END) AS neg,
             sum(CASE WHEN r.status = 'censored_incomplete_coverage' THEN 1 ELSE 0 END) AS cens
           FROM forecast_resolutions r
           JOIN forecast_challenges c USING(challenge_id)
           WHERE c.target = 'swap_activity_persists' AND r.resolved_at > ?1`,
        )
        .bind(since24h)
        .first<{ pos: number | null; neg: number | null; cens: number | null }>(),
      db
        .prepare(
          `SELECT
             sum(CASE WHEN status = 'complete' THEN 1 ELSE 0 END) AS complete_n,
             sum(CASE WHEN status = 'witnessed_positive' THEN 1 ELSE 0 END) AS witnessed_n,
             sum(CASE WHEN status = 'planned' THEN 1 ELSE 0 END) AS planned_n,
             sum(CASE WHEN status = 'partial' THEN 1 ELSE 0 END) AS partial_n,
             sum(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed_n
           FROM indep_coverage_windows
           WHERE protocol = 'txcov/v1' AND opened_at > ?1`,
        )
        .bind(since24h)
        .first<{
          complete_n: number | null;
          witnessed_n: number | null;
          planned_n: number | null;
          partial_n: number | null;
          failed_n: number | null;
        }>(),
      db
        .prepare(
          "SELECT count(*) AS n FROM indep_swap_witnesses WHERE block_time > ?1 AND received <= ?2",
        )
        .bind(since24h, now)
        .first<{ n: number }>(),
      db
        .prepare(
          `SELECT f.horizon_hours, f.feature_version,
                  count(DISTINCT f.round_id) AS rounds,
                  count(c.challenge_id) AS challenges,
                  sum(CASE WHEN r.challenge_id IS NOT NULL THEN 1 ELSE 0 END) AS resolved,
                  count(DISTINCT CASE WHEN fc.verified = 1 THEN f.round_id END) AS verified_rounds
             FROM forecast_rounds f
             LEFT JOIN forecast_challenges c ON c.round_id = f.round_id
             LEFT JOIN forecast_resolutions r ON r.challenge_id = c.challenge_id
             LEFT JOIN forecast_commitments fc ON fc.round_id = f.round_id
            GROUP BY f.horizon_hours, f.feature_version
            ORDER BY f.horizon_hours ASC, f.feature_version ASC`,
        )
        .all<{
          horizon_hours: number;
          feature_version: string;
          rounds: number;
          challenges: number;
          resolved: number | null;
          verified_rounds: number;
        }>(),
    ]);

  const byPool = new Map<string, { slot: number; chain_time: number; quote_raw: string; quote_decimals: number }[]>();
  let minChainTime = Number.POSITIVE_INFINITY;
  let maxChainTime = 0;
  let zeroRawCount = 0;
  for (const r of snapRows.results ?? []) {
    if (r.chain_time < minChainTime) minChainTime = r.chain_time;
    if (r.chain_time > maxChainTime) maxChainTime = r.chain_time;
    if (BigInt(r.quote_raw) === 0n) zeroRawCount += 1;
    const list = byPool.get(r.pool) ?? [];
    list.push(r);
    byPool.set(r.pool, list);
  }

  let immobilePools = 0;
  let movingPools = 0;
  let drawdowns50 = 0;
  let persistentCollapses = 0;
  let recoveries80 = 0;
  const endRatios: number[] = [];
  const unchangedRuns: number[] = [];

  for (const rows of byPool.values()) {
    if (rows.length < 2) continue;
    const first = rows[0];
    const last = rows[rows.length - 1];
    // Only compare rows with matching decimals.
    const sameDec = rows.filter((r) => r.quote_decimals === first.quote_decimals);
    if (sameDec.length < 2) continue;
    const baseRaw = BigInt(sameDec[0].quote_raw);
    const endRaw = BigInt(sameDec[sameDec.length - 1].quote_raw);
    let changes = 0;
    let longestRunSlots = 0;
    let curRunStart = sameDec[0].slot;
    let dipped50 = false;
    for (let i = 0; i < sameDec.length; i++) {
      const curRaw = BigInt(sameDec[i].quote_raw);
      if (baseRaw > 0n && 2n * curRaw < baseRaw) dipped50 = true;
      if (i > 0) {
        if (sameDec[i].quote_raw !== sameDec[i - 1].quote_raw) {
          changes += 1;
          longestRunSlots = Math.max(longestRunSlots, sameDec[i - 1].slot - curRunStart);
          curRunStart = sameDec[i].slot;
        }
      }
    }
    longestRunSlots = Math.max(longestRunSlots, sameDec[sameDec.length - 1].slot - curRunStart);
    unchangedRuns.push(Math.round((longestRunSlots / 3600) * 100) / 100);
    if (changes === 0) immobilePools += 1;
    else movingPools += 1;

    if (baseRaw > 0n) {
      const ratio = safeBigIntRatio(endRaw, baseRaw);
      if (ratio !== null) endRatios.push(ratio);
      if (dipped50) {
        drawdowns50 += 1;
        if (2n * endRaw < baseRaw) persistentCollapses += 1;
        else if (5n * endRaw >= 4n * baseRaw) recoveries80 += 1;
      }
    }
    void last;
  }

  const median = (vals: number[]): number | null => {
    if (vals.length === 0) return null;
    const sorted = [...vals].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const m = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    return Math.round(m * 10000) / 10000;
  };
  const meanRatio =
    endRatios.length === 0
      ? null
      : Math.round((endRatios.reduce((a, b) => a + b, 0) / endRatios.length) * 10000) / 10000;

  const pos24 = Number(covRes?.pos ?? 0);
  const neg24 = Number(covRes?.neg ?? 0);
  const cens24 = Number(covRes?.cens ?? 0);
  const bin24 = pos24 + neg24;
  const tot24 = bin24 + cens24;

  const actualSpanHours =
    maxChainTime > minChainTime && Number.isFinite(minChainTime)
      ? Math.round(((maxChainTime - minChainTime) / 3600) * 100) / 100
      : 0;

  return {
    window_hours: actualSpanHours,
    observation_start_utc:
      Number.isFinite(minChainTime) && minChainTime > 0
        ? new Date(minChainTime * 1000).toISOString()
        : null,
    observation_end_utc:
      maxChainTime > 0 ? new Date(maxChainTime * 1000).toISOString() : null,
    pools_monitored: Number(poolCountRow?.n ?? 0),
    pools_with_post_epoch_history: byPool.size,
    post_epoch_snapshots: (snapRows.results ?? []).length,
    reserve_immobility: {
      immobile_pools: immobilePools,
      moving_pools: movingPools,
      median_unchanged_run_hours: median(unchangedRuns) ?? 0,
      caveat:
        "Unchanged vault reserves indicate observed reserve immobility, not proof of zero trading; transaction-verified inactivity is measured separately via txcov/v1.",
    },
    native_reserves: {
      mean_end_to_start_ratio: meanRatio,
      median_end_to_start_ratio: median(endRatios),
      drawdowns_50pct_any: drawdowns50,
      persistent_collapses: persistentCollapses,
      observed_recoveries_80pct: recoveries80,
      zero_quote_raw_observations: zeroRawCount,
    },
    transaction_coverage_24h: {
      protocol: "txcov/v1",
      binary_resolved: bin24,
      resolved_negative_verified: neg24,
      resolved_positive: pos24,
      censored: cens24,
      binary_resolution_rate: tot24 > 0 ? Math.round((bin24 / tot24) * 10000) / 10000 : null,
      windows_complete: Number(covWin?.complete_n ?? 0),
      windows_witnessed_positive: Number(covWin?.witnessed_n ?? 0),
      windows_planned: Number(covWin?.planned_n ?? 0),
      windows_partial: Number(covWin?.partial_n ?? 0),
      windows_failed: Number(covWin?.failed_n ?? 0),
      swap_witnesses_24h: Number(witness24?.n ?? 0),
    },
    activity_counters: {
      status: "unavailable_not_sampled",
      legacy_unmeasured_zero_rows: Number(counterStatus?.legacy_n ?? 0),
      unavailable_marked_rows: Number(counterStatus?.unavail_n ?? 0),
      note:
        "Vault-state snapshots do not sample per-pool transaction counts. Historical rows are preserved unchanged and annotated legacy_unmeasured_zero; new rows record NULL observed_* counters and activity_counters_status=unavailable_not_sampled.",
    },
    horizons: (horizonRows.results ?? []).map((r) => ({
      horizon_hours: Number(r.horizon_hours),
      feature_version: r.feature_version,
      rounds: Number(r.rounds),
      challenges: Number(r.challenges),
      resolved: Number(r.resolved ?? 0),
      verified_rounds: Number(r.verified_rounds),
    })),
  };
}
