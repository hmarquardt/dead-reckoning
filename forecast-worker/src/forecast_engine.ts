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
       ORDER BY c.origin_utc LIMIT 40`,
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
        coverageProtocol = coverage?.status === "complete" ? "txcov/v1" : null;
        explanation = `Finalized in-window swap transaction ${hit.signature}.`;
      } else if (coverage && coverage.status === "complete" && coverage.closed_at !== null) {
        // A negative answer requires demonstrated completeness, never an empty page.
        status = "resolved_negative";
        outcome = 0;
        coverageProtocol = "txcov/v1";
        explanation = `Complete finalized signature coverage of the window: ` +
          `${coverage.signatures_in_window} signatures examined, ` +
          `${coverage.txs_fetched} transactions classified, ` +
          `${coverage.swaps_found} qualifying swaps (txcov/v1, digest ${coverage.evidence_digest}).`;
      } else if (coverage && coverage.status === "partial" && now <= end + 7_200) {
        // A sweep is in progress for this window. Censoring now would throw away paid
        // evidence that is a tick or two from completing, so the challenge stays pending
        // until either the sweep closes the window or the deferral deadline passes.
        continue;
      } else if (coverage) {
        explanation = `Transaction coverage ${coverage.status}` +
          (coverage.last_error ? ` (${coverage.last_error})` : "") +
          `; an incomplete sweep cannot establish a swap-free interval.`;
      } else {
        explanation = "Sampled transaction history cannot establish a swap-free interval.";
      }
    } else if (ch.feature_version === FEATURE_VERSION && ch.target === "quote_reserve_drop_50") {
      if (ch.origin_utc < QUOTE_UNIT_EPOCH_START_UTC) {
        // Cross-epoch reserve arithmetic is not permitted: the stored native scale
        // changed at this boundary, so any comparison would be a unit artefact.
        explanation =
          "Origin predates the native-unit measurement epoch (2026-12-02T03:15:00Z); " +
          "reserve values on either side are not comparable and the challenge is censored.";
      } else {
        const origin = JSON.parse(ch.evidence_json).features;
        const win = await db.prepare(`SELECT quote_raw, chain_time, finalized_slot FROM indep_snapshots
          WHERE pool = ?1 AND chain_time > ?2 AND chain_time <= ?3 AND received <= ?4
            AND finalized_slot > ?5 AND quote_decimals = ?6 AND quote_raw IS NOT NULL`)
          .bind(ch.subject_id, ch.origin_utc, end, now, origin.finalized_slot, origin.quote_decimals)
          .all<{quote_raw: string; chain_time: number; finalized_slot: number}>();
        obsSlots = new Set(win.results.map(w => Math.ceil((w.chain_time - ch.origin_utc) / SLOT))).size;
        const hit = win.results.find(w => 2n * BigInt(w.quote_raw) < BigInt(origin.quote_raw));
        if (hit) {
          status = "resolved_positive";
          outcome = 1;
          explanation = `Finalized vault snapshot at chain slot ${hit.finalized_slot} fell below half the frozen raw balance.`;
        } else if (obsSlots === expectedSlots) {
          status = "resolved_negative";
          outcome = 0;
          explanation = "No sampled balance fell below half the origin balance; every interval had a valid snapshot.";
        } else {
          explanation = `Valid finalized balance in ${obsSlots} of ${expectedSlots} observation intervals.`;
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
