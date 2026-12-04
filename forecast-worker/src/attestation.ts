/**
 * Devnet-only Solana Memo v2 commitment attestation, executed inside Cloudflare.
 *
 * Scope and safety:
 *   - DEVNET ONLY. Every submission path rejects any endpoint containing `mainnet`; the memo
 *     program is executed on free Devnet SOL and no mainnet expenditure is possible from here.
 *   - The Ed25519 signer seed lives in an encrypted Worker secret (`DR_DEVNET_SIGNER`), so no
 *     laptop has to be online for an attestation to be produced.
 *   - The wire transaction is byte-for-byte compatible with `ops/solana_memo.mjs` (zero-dependency
 *     reference implementation), which is asserted by an offline parity test.
 *   - Every signature is locally self-verified before broadcast, and every broadcast is re-verified
 *     from a `finalized` JSON-RPC response (payload, slot, blockTime, temporal precedence).
 */

import { base58Encode, base58Decode } from "./pumpswap.ts";

export const MEMO_PROGRAM_ID = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
export const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
export const DEVNET_CLUSTER = "devnet";
export const DEVNET_RPC_URL = "https://api.devnet.solana.com";
const PKCS8_ED25519_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
]);

export interface DevnetSigner {
  pubkey: string;
  seed: Uint8Array;
}

/** Reject any endpoint that is not Devnet. Mainnet spending is prohibited. */
export function assertDevnetEndpoint(url: string): void {
  const lower = url.toLowerCase();
  if (lower.includes("mainnet")) {
    throw new Error("mainnet_submission_prohibited");
  }
  const parsed = new URL(url);
  if (!["https://api.devnet.solana.com", "https://api-devnet.helius-rpc.com"].includes(parsed.origin) ||
      parsed.username || parsed.password || parsed.pathname !== "/") throw new Error("unapproved_devnet_endpoint");

}

/**
 * Resolve the Devnet endpoint used for attestation.
 *
 * Cloudflare shared egress is blocked by the public Devnet RPC (the same empirical finding that
 * produced `403`/`429` on the public Mainnet hosts). When the authenticated provider secret points at
 * a provider that also serves Devnet (e.g. `mainnet.<provider>` → `api-devnet.<provider>`), the same
 * free entitlement is reused for Devnet only. The resulting URL is never logged, returned, or stored.
 */
export function deriveDevnetEndpoint(options: {
  configured: string;
  mainnetSecret: string;
}): { url: string; family: string } {
  const configured = options.configured.trim();
  if (configured.length > 0 && configured !== DEVNET_RPC_URL) {
    assertDevnetEndpoint(configured);
    return { url: configured, family: "configured" };
  }
  const secret = options.mainnetSecret.trim();
  if (secret.length > 0) {
    try {
      const parsed = new URL(secret);
      const host = parsed.host.toLowerCase();
      if (host === "mainnet.helius-rpc.com") {
        parsed.host = "api-devnet.helius-rpc.com";
        const url = parsed.toString();
        assertDevnetEndpoint(url);
        return { url, family: "keyed_devnet" };
      }
    } catch {
      // Malformed secret: fall back to the public Devnet endpoint.
    }
  }
  assertDevnetEndpoint(DEVNET_RPC_URL);
  return { url: DEVNET_RPC_URL, family: "public_devnet" };
}

/**
 * Parse the `DR_DEVNET_SIGNER` secret. Accepted forms:
 *   - `"<pubkeyBase58>:<seedBase58>"` (compact, preferred)
 *   - `{"pubkey":"...","seed_b58":"..."}` (JSON)
 */
export function parseDevnetSignerSecret(raw: string | undefined): DevnetSigner | null {
  const trimmed = (raw ?? "").trim();
  if (trimmed.length === 0) return null;
  let pubkey = "";
  let seedB58 = "";
  if (trimmed.startsWith("{")) {
    const parsed = JSON.parse(trimmed) as { pubkey?: string; seed_b58?: string };
    pubkey = String(parsed.pubkey ?? "");
    seedB58 = String(parsed.seed_b58 ?? "");
  } else {
    const parts = trimmed.split(":");
    if (parts.length !== 2) throw new Error("invalid_devnet_signer_format");
    pubkey = parts[0];
    seedB58 = parts[1];
  }
  const seed = base58Decode(seedB58);
  const pubBytes = base58Decode(pubkey);
  if (seed.length !== 32 || pubBytes.length !== 32) {
    throw new Error("invalid_devnet_signer_key_length");
  }
  return { pubkey, seed };
}

function shortVec(len: number): Uint8Array {
  const out: number[] = [];
  let val = len;
  for (;;) {
    let elem = val & 0x7f;
    val >>= 7;
    if (val === 0) {
      out.push(elem);
      break;
    }
    out.push(elem | 0x80);
  }
  return new Uint8Array(out);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((acc, p) => acc + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export type DevnetFetchLike = typeof fetch;

async function devnetRpc(
  rpcUrl: string,
  fetchImpl: DevnetFetchLike,
  method: string,
  params: unknown[],
): Promise<{ ok: boolean; status: number; body: Record<string, unknown>; error?: string }> {
  const res = await fetchImpl(rpcUrl, {
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  let body: Record<string, unknown> = {};
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  const rpcError = (body.error as { message?: string } | undefined)?.message;
  return { ok: res.ok && !rpcError, status: res.status, body, error: rpcError };
}

export interface FinalizedMemoVerification {
  valid: boolean;
  reason: string;
  blockTime?: number;
  slot?: number;
  precedenceMarginS?: number;
}

/**
 * Independently verify a finalized Devnet Memo transaction: payload equality, execution success,
 * finality metadata and temporal precedence against the forecast resolution horizon.
 */
export function verifyFinalizedMemo(opts: {
  tx: Record<string, unknown> | null;
  expectedMemo: string;
  expectedSigner: string;
  expectedSignature: string;
  /** Memo deadline (`origin_utc - 1`): the commitment must be finalized strictly before it. */
  precedenceDeadlineUtc: number | null;
  /** Optional secondary bound: the resolution horizon for the forecast round. */
  resolutionDeadlineUtc?: number | null;
}): FinalizedMemoVerification {
  const tx = opts.tx;
  if (!tx) return { valid: false, reason: "transaction_not_found_or_not_finalized" };
  const meta = (tx.meta as Record<string, unknown> | null) ?? null;
  if (!meta || meta.err !== null) return { valid: false, reason: "transaction_execution_error" };
  const blockTime = typeof tx.blockTime === "number" ? tx.blockTime : null;
  const slot = typeof tx.slot === "number" ? tx.slot : null;
  if (blockTime === null || slot === null) {
    return { valid: false, reason: "missing_finalized_block_time_or_slot" };
  }

  let found = false;
  const msg = (tx.transaction as Record<string, unknown> | undefined)?.message as
    | Record<string, unknown>
    | undefined;
  const instructions = Array.isArray(msg?.instructions) ? msg?.instructions : [];
  for (const ix of instructions as Record<string, unknown>[]) {
    if (ix?.programId === MEMO_PROGRAM_ID && ix?.parsed === opts.expectedMemo) {
      found = true;
      break;
    }
  }
  if (!found) return { valid: false, reason: "expected_memo_payload_not_found" };

  const signatures = (tx.transaction as Record<string, unknown>).signatures;
  const keys = msg?.accountKeys;
  if (!Array.isArray(signatures) || signatures[0] !== opts.expectedSignature ||
      !Array.isArray(keys) || keys[0]?.signer !== true || keys[0]?.pubkey !== opts.expectedSigner) {
    return {valid: false, reason: "unexpected_transaction_or_signer"};
  }

  if (opts.precedenceDeadlineUtc !== null && blockTime > opts.precedenceDeadlineUtc) {
    return {
      valid: false,
      reason: "commitment_not_prior_to_origin",
      blockTime,
      slot,
      precedenceMarginS: opts.precedenceDeadlineUtc - blockTime,
    };
  }
  if (
    typeof opts.resolutionDeadlineUtc === "number" &&
    blockTime >= opts.resolutionDeadlineUtc
  ) {
    return {
      valid: false,
      reason: "commitment_not_prior_to_resolution_horizon",
      blockTime,
      slot,
    };
  }

  return {
    valid: true,
    reason: "verified",
    blockTime,
    slot,
    precedenceMarginS:
      opts.precedenceDeadlineUtc === null ? undefined : opts.precedenceDeadlineUtc - blockTime,
  };
}

export interface AttestationEngineOptions {
  db: D1Database;
  signer: DevnetSigner | null;
  rpcUrl: string;
  now: number;
  fetchImpl: DevnetFetchLike;
  clock?: () => number;
  cooldownSeconds?: number;
  pollAttempts?: number;
  pollIntervalMs?: number;
}

export interface AttestationOutcome {
  round_id: string;
  attempted: boolean;
  submitted: boolean;
  verified: boolean;
  signature: string | null;
  slot: number | null;
  block_time: number | null;
  reason: string;
  cluster: typeof DEVNET_CLUSTER;
}

/** Rebuild the canonical Memo payload from persisted columns so DB tampering fails closed. */
export function canonicalMemoPayload(
  roundId: string,
  leafCount: number,
  merkleRoot: string,
  deadlineUtc: number,
): string {
  return `DR1|${roundId}|${leafCount}|${merkleRoot.toLowerCase()}|${Math.trunc(deadlineUtc)}`;
}

async function recordAttestation(
  db: D1Database,
  row: {
    round_id: string;
    signer: string;
    memo: string;
    txSignature: string | null;
    finalizedSlot: number | null;
    blockTime: number | null;
    verified: boolean;
    reason: string;
    originUtc: number | null;
    horizonHours: number | null;
    now: number;
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO forecast_attestations
         (round_id, cluster, signer, memo_payload, tx_signature, finalized_slot, block_time,
          verified, reason, origin_utc, horizon_hours, created_at)
       VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)
       ON CONFLICT(round_id, cluster) DO UPDATE SET
         signer = excluded.signer,
         memo_payload = excluded.memo_payload,
         tx_signature = excluded.tx_signature,
         finalized_slot = excluded.finalized_slot,
         block_time = excluded.block_time,
         verified = excluded.verified,
         reason = excluded.reason,
         origin_utc = excluded.origin_utc,
         horizon_hours = excluded.horizon_hours,
         created_at = excluded.created_at`,
    )
    .bind(
      row.round_id,
      DEVNET_CLUSTER,
      row.signer,
      row.memo,
      row.txSignature,
      row.finalizedSlot,
      row.blockTime,
      row.verified ? 1 : 0,
      row.reason,
      row.originUtc,
      row.horizonHours,
      row.now,
    )
    .run();
}

export interface SignedMemoTransaction {
  signatureBase58: string;
  txBase64: string;
  messageBase64: string;
  signerPubkey: string;
  verifiedLocal: boolean;
}

/** Build, sign and locally self-verify a legacy Memo v2 transaction (Devnet). */
export async function buildSignedMemoTransaction(
  signer: DevnetSigner,
  blockhashBase58: string,
  memoText: string,
): Promise<SignedMemoTransaction> {
  const memoBytes = new TextEncoder().encode(memoText);
  if (memoBytes.length === 0 || memoBytes.length > 566) {
    throw new Error("invalid_memo_length");
  }
  const memoProgram = base58Decode(MEMO_PROGRAM_ID);
  const blockhash = base58Decode(blockhashBase58);
  if (blockhash.length !== 32) throw new Error("invalid_blockhash_length");
  const pubBytes = base58Decode(signer.pubkey);

  const header = new Uint8Array([1, 0, 1]);
  const accountKeys = concat([shortVec(2), pubBytes, memoProgram]);
  const instruction = concat([
    new Uint8Array([1]), // programIdIndex
    shortVec(1),
    new Uint8Array([0]), // signer account index
    shortVec(memoBytes.length),
    memoBytes,
  ]);
  const message = concat([header, accountKeys, blockhash, shortVec(1), instruction]);

  const pkcs8 = concat([PKCS8_ED25519_PREFIX, signer.seed]);
  const privateKey = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, false, [
    "sign",
  ]);
  const signature = new Uint8Array(
    await crypto.subtle.sign({ name: "Ed25519" }, privateKey, message),
  );
  const publicKey = await crypto.subtle.importKey("raw", pubBytes, { name: "Ed25519" }, false, [
    "verify",
  ]);
  const verifiedLocal = await crypto.subtle.verify(
    { name: "Ed25519" },
    publicKey,
    signature,
    message,
  );
  if (!verifiedLocal) throw new Error("local_ed25519_self_verification_failed");

  return {
    signatureBase58: base58Encode(signature),
    txBase64: toBase64(concat([shortVec(1), signature, message])),
    messageBase64: toBase64(message),
    signerPubkey: signer.pubkey,
    verifiedLocal,
  };
}

export interface AttestationRunResult {
  attempted: boolean;
  skipped_reason: string | null;
  outcomes: AttestationOutcome[];
}

/** Reasons after which a commitment can never become prospective evidence. */
const TERMINAL_ATTESTATION_REASONS: readonly string[] = [
  "commitment_window_elapsed",
  // Finalized, but observed too late to be prospective. The transaction is part of the
  // record and must never be rewritten into a plainer "expired" row.
  "finality_observed_after_deadline",
  "memo_payload_mismatch",
  "commitment_not_prior_to_origin",
  "commitment_not_prior_to_resolution_horizon",
  "unexpected_transaction_or_signer",
  "transaction_execution_error",
  "expected_memo_payload_not_found",
];

/**
 * A broadcast whose finality simply was not observed in time. The transaction exists, so the
 * correct next step is to read it again -- never to broadcast a second commitment.
 */
const REVERIFIABLE_ATTESTATION_REASONS: readonly string[] = [
  "transaction_not_found_or_not_finalized",
];

export interface AttestationSchedulerOptions extends AttestationEngineOptions {
  /** Commitments broadcast (or re-verified) per tick. Two lanes => at least two. */
  maxSubmissions?: number;
  /** Bounded retries per round before it is left to expire. */
  maxAttemptsPerRound?: number;
  /** Minimum gap between attempts on the same round. */
  retryBackoffSeconds?: number;
  /** How long an execution may hold a round before another may take it. */
  claimSeconds?: number;
  maxPolls?: number;
  /** `deadline` (scheduled ticks) or `newest` (operator pilot, which attests its own round). */
  orderBy?: "deadline" | "newest";
  onlyRoundId?: string | null;
}

export interface AttestationSchedulerResult {
  attempted: boolean;
  skipped_reason: string | null;
  considered: number;
  submitted: number;
  reverified: number;
  verified: number;
  expired: number;
  deferred: number;
  outcomes: AttestationOutcome[];
}

interface DueCommitment {
  round_id: string;
  merkle_root: string;
  leaf_count: number;
  memo_payload: string;
  deadline_utc: number;
  attempts: number | null;
  origin_utc: number | null;
  horizon_hours: number | null;
  prior_signature: string | null;
  prior_reason: string | null;
  prior_at: number | null;
}

/**
 * Broadcast every commitment that is due, ordered by its own deadline.
 *
 * The previous implementation broadcast exactly one commitment per tick, newest first, and
 * returned immediately. Within a single tick the conventional round is created after the AI
 * round, so the conventional commitment always won the single slot; the AI commitment was then
 * retried 15 minutes later, by which time its (origin - 300 s) window had closed. Four
 * scheduled AI rounds expired that way while every operator pilot -- which attests inline --
 * succeeded.
 *
 * This scheduler removes the contention instead of widening it:
 *   - several commitments per tick (one per lane), so both can be submitted in the same tick;
 *   - earliest deadline first, so the commitment closest to expiry is never starved;
 *   - an atomic, time-bounded claim per round, so duplicate or overlapping executions cannot
 *     broadcast the same commitment twice;
 *   - bounded attempts with backoff, so a failing round cannot storm Devnet;
 *   - a submitted-but-unobserved transaction is re-read, never re-broadcast;
 *   - anything past its deadline is recorded as expired and is never backdated.
 */
export async function attestDueCommitments(
  opts: AttestationSchedulerOptions,
): Promise<AttestationSchedulerResult> {
  const pollAttempts = opts.maxPolls ?? opts.pollAttempts ?? 6;
  const pollIntervalMs = opts.pollIntervalMs ?? 2_500;
  const maxSubmissions = Math.max(1, opts.maxSubmissions ?? 2);
  const maxAttempts = Math.max(1, opts.maxAttemptsPerRound ?? 3);
  const backoff = Math.max(0, opts.retryBackoffSeconds ?? 120);
  const claimSeconds = Math.max(30, opts.claimSeconds ?? 240);
  const orderBy = opts.orderBy ?? "deadline";
  const clock = opts.clock ?? (() => opts.now);

  const empty: AttestationSchedulerResult = {
    attempted: false,
    skipped_reason: null,
    considered: 0,
    submitted: 0,
    reverified: 0,
    verified: 0,
    expired: 0,
    deferred: 0,
    outcomes: [],
  };

  if (!opts.signer) {
    return { ...empty, skipped_reason: "devnet_signer_not_configured" };
  }
  assertDevnetEndpoint(opts.rpcUrl);

  const terminalList = TERMINAL_ATTESTATION_REASONS.map((r) => `'${r}'`).join(",");
  const order =
    orderBy === "newest" ? "c.created_at DESC" : "c.deadline_utc ASC, c.created_at ASC";
  const filter = opts.onlyRoundId ? "AND c.round_id = ?1" : "";
  const bindings = opts.onlyRoundId ? [opts.onlyRoundId] : [];

  const due = await opts.db
    .prepare(
      `SELECT c.round_id, c.merkle_root, c.leaf_count, c.memo_payload, c.deadline_utc,
              c.attempts, r.origin_utc, r.horizon_hours,
              a.tx_signature AS prior_signature, a.reason AS prior_reason,
              a.created_at AS prior_at
         FROM forecast_commitments c
         LEFT JOIN forecast_rounds r ON r.round_id = c.round_id
         LEFT JOIN forecast_attestations a
                ON a.round_id = c.round_id AND a.cluster = '${DEVNET_CLUSTER}'
        WHERE c.verified = 0
          AND (a.reason IS NULL OR a.reason NOT IN (${terminalList}))
          ${filter}
        ORDER BY ${order}
        LIMIT ?${bindings.length + 1}`,
    )
    .bind(...bindings, maxSubmissions * 4)
    .all<DueCommitment>();

  const rows = due.results ?? [];
  if (rows.length === 0) {
    return { ...empty, skipped_reason: "no_unverified_commitment" };
  }

  const result: AttestationSchedulerResult = { ...empty, considered: rows.length };
  const owner = `attest-${Math.trunc(clock())}-${Math.random().toString(36).slice(2, 10)}`;
  let processed = 0;

  for (const row of rows) {
    if (processed >= maxSubmissions) break;
    const deadline = Number(row.deadline_utc);
    try {
      // Expiry is a fact about time, not a retry: record it once and never broadcast.
      if (clock() > deadline) {
        // Only a round with no attestation history gets the expiry record: an existing
        // record (a late finality, a send failure) is evidence and is left untouched.
        if (row.prior_reason === null) {
          await recordAttestation(opts.db, {
            round_id: row.round_id,
            signer: opts.signer.pubkey,
            memo: row.memo_payload,
            txSignature: row.prior_signature,
            finalizedSlot: null,
            blockTime: null,
            verified: false,
            reason: "commitment_window_elapsed",
            originUtc: row.origin_utc,
            horizonHours: row.horizon_hours,
            now: clock(),
          });
        }
        result.expired += 1;
        result.outcomes.push({
          round_id: row.round_id,
          attempted: false,
          submitted: false,
          verified: false,
          signature: row.prior_signature,
          slot: null,
          block_time: null,
          reason: "commitment_window_elapsed",
          cluster: DEVNET_CLUSTER,
        });
        continue;
      }

      if (Number(row.attempts ?? 0) >= maxAttempts) {
        result.deferred += 1;
        continue;
      }

      const sinceLast = row.prior_at === null ? Number.POSITIVE_INFINITY : clock() - Number(row.prior_at);
      const canReverify =
        row.prior_signature !== null &&
        REVERIFIABLE_ATTESTATION_REASONS.includes(String(row.prior_reason)) &&
        sinceLast >= backoff;
      if (!canReverify && sinceLast < backoff) {
        result.deferred += 1;
        continue;
      }

      // Atomic claim: two overlapping executions cannot both broadcast this round.
      const claim = (await opts.db.batch([
        opts.db
          .prepare(
            `UPDATE forecast_commitments
                SET claim_owner = ?1, claim_expires_at = ?2
              WHERE round_id = ?3 AND merkle_root = ?4
                AND (claim_owner IS NULL OR claim_expires_at <= ?5)
              RETURNING round_id`,
          )
          .bind(owner, clock() + claimSeconds, row.round_id, row.merkle_root, clock()),
      ])) as { results?: unknown[] }[];
      if (((claim[0]?.results ?? []) as unknown[]).length === 0) {
        result.deferred += 1;
        continue;
      }

      let outcome: AttestationOutcome;
      try {
        outcome = canReverify
          ? await reverifyCommitment(opts, row, pollAttempts, pollIntervalMs, clock)
          : await broadcastCommitment(opts, row, pollAttempts, pollIntervalMs, clock);
      } finally {
        await opts.db
          .prepare(
            "UPDATE forecast_commitments SET claim_owner = NULL, claim_expires_at = NULL WHERE round_id = ?1 AND claim_owner = ?2",
          )
          .bind(row.round_id, owner)
          .run();
      }

      processed += 1;
      if (outcome.submitted) {
        if (outcome.reason === "reverified") result.reverified += 1;
        else result.submitted += 1;
      }
      if (outcome.verified) result.verified += 1;
      result.outcomes.push(outcome);
    } catch (err) {
      // A Devnet budget or transport failure is reported, never retried in a loop.
      result.deferred += 1;
      result.skipped_reason = err instanceof Error ? err.message : String(err);
      break;
    }
  }

  // Callers get one skip reason that describes why nothing was broadcast.
  if (result.submitted + result.reverified === 0) {
    result.skipped_reason =
      result.skipped_reason ??
      (result.expired > 0
        ? "commitment_window_elapsed"
        : result.deferred > 0
          ? "attestation_deferred"
          : "no_eligible_commitment");
  }
  result.attempted = result.submitted + result.reverified > 0;
  return result;
}

/** Poll Devnet for a finalized transaction, never past the commitment deadline. */
async function pollFinalized(
  opts: AttestationEngineOptions,
  signature: string,
  deadlineUtc: number,
  attempts: number,
  intervalMs: number,
  clock: () => number,
): Promise<Record<string, unknown> | null> {
  let tx: Record<string, unknown> | null = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const remaining = deadlineUtc - clock();
    if (remaining <= 1) break;
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(intervalMs, Math.max(250, remaining * 1000))),
    );
    const res = await devnetRpc(opts.rpcUrl, opts.fetchImpl, "getTransaction", [
      signature,
      { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "finalized" },
    ]);
    if (res.body.result) {
      tx = res.body.result as Record<string, unknown>;
      break;
    }
  }
  return tx;
}

/**
 * Broadcast one commitment and record exactly what happened.
 *
 * Temporal precedence is unchanged: the transaction must be finalized strictly before the
 * memo deadline, and finality must be *observed* before it, otherwise the attempt is recorded
 * as unverified rather than counted as prospective evidence.
 */
async function broadcastCommitment(
  opts: AttestationEngineOptions,
  row: DueCommitment,
  pollAttempts: number,
  pollIntervalMs: number,
  clock: () => number,
): Promise<AttestationOutcome> {
  const signer = opts.signer as DevnetSigner;
  const deadline = Number(row.deadline_utc);
  const expectedMemo = canonicalMemoPayload(
    row.round_id,
    Number(row.leaf_count),
    row.merkle_root,
    deadline,
  );
  const base = {
    round_id: row.round_id,
    attempted: true,
    submitted: false,
    verified: false,
    signature: null as string | null,
    slot: null as number | null,
    block_time: null as number | null,
    cluster: DEVNET_CLUSTER as typeof DEVNET_CLUSTER,
  };
  const fail = async (reason: string, signature: string | null, submitted: boolean) => {
    await recordAttestation(opts.db, {
      round_id: row.round_id,
      signer: signer.pubkey,
      memo: expectedMemo,
      txSignature: signature,
      finalizedSlot: null,
      blockTime: null,
      verified: false,
      reason,
      originUtc: row.origin_utc,
      horizonHours: row.horizon_hours,
      now: clock(),
    });
    return { ...base, submitted, signature, reason };
  };

  if (expectedMemo !== row.memo_payload) {
    return fail("memo_payload_mismatch", null, false);
  }

  const genesis = await devnetRpc(opts.rpcUrl, opts.fetchImpl, "getGenesisHash", []);
  if (!genesis.ok || genesis.body.result !== DEVNET_GENESIS) {
    throw new Error("unexpected_devnet_genesis");
  }
  const bh = await devnetRpc(opts.rpcUrl, opts.fetchImpl, "getLatestBlockhash", [
    { commitment: "finalized" },
  ]);
  const blockhash = (
    (bh.body.result as { value?: { blockhash?: string } } | undefined)?.value?.blockhash ?? ""
  ).trim();
  if (!blockhash) {
    return fail(
      `missing_devnet_blockhash:${bh.status}${bh.error ? `:${bh.error.slice(0, 60)}` : ""}`,
      null,
      false,
    );
  }

  const built = await buildSignedMemoTransaction(signer, blockhash, expectedMemo);
  if (clock() > deadline) return fail("commitment_window_elapsed", null, false);

  const send = await devnetRpc(opts.rpcUrl, opts.fetchImpl, "sendTransaction", [
    built.txBase64,
    { encoding: "base64", preflightCommitment: "confirmed" },
  ]);
  const signature = built.signatureBase58;
  await opts.db
    .prepare("UPDATE forecast_commitments SET attempts = attempts + 1 WHERE round_id = ?1")
    .bind(row.round_id)
    .run();

  if (!send.ok || send.body.result !== signature) {
    return fail(`send_failed:${send.status}`, signature, false);
  }

  const tx = await pollFinalized(opts, signature, deadline, pollAttempts, pollIntervalMs, clock);
  return settleVerification(opts, row, expectedMemo, signature, tx, clock, "broadcast");
}

/** Re-read an already broadcast commitment instead of broadcasting a second one. */
async function reverifyCommitment(
  opts: AttestationEngineOptions,
  row: DueCommitment,
  pollAttempts: number,
  pollIntervalMs: number,
  clock: () => number,
): Promise<AttestationOutcome> {
  const signature = String(row.prior_signature);
  const deadline = Number(row.deadline_utc);
  const expectedMemo = canonicalMemoPayload(
    row.round_id,
    Number(row.leaf_count),
    row.merkle_root,
    deadline,
  );
  await opts.db
    .prepare("UPDATE forecast_commitments SET attempts = attempts + 1 WHERE round_id = ?1")
    .bind(row.round_id)
    .run();
  const tx = await pollFinalized(opts, signature, deadline, pollAttempts, pollIntervalMs, clock);
  return settleVerification(opts, row, expectedMemo, signature, tx, clock, "reverify");
}

/** Shared verification + recording path for a signature that was already broadcast. */
async function settleVerification(
  opts: AttestationEngineOptions,
  row: DueCommitment,
  expectedMemo: string,
  signature: string,
  tx: Record<string, unknown> | null,
  clock: () => number,
  mode: "broadcast" | "reverify",
): Promise<AttestationOutcome> {
  const signer = opts.signer as DevnetSigner;
  const deadline = Number(row.deadline_utc);
  const resolutionDeadline =
    row.origin_utc !== null && row.horizon_hours !== null
      ? Number(row.origin_utc) + Number(row.horizon_hours) * 3_600
      : null;
  const verification = verifyFinalizedMemo({
    tx,
    expectedMemo,
    expectedSigner: signer.pubkey,
    expectedSignature: signature,
    precedenceDeadlineUtc: deadline,
    resolutionDeadlineUtc: resolutionDeadline,
  });
  const observedAt = clock();
  let valid = verification.valid;
  let reason = verification.reason;
  if (valid && observedAt > deadline) {
    valid = false;
    reason = "finality_observed_after_deadline";
  }
  await recordAttestation(opts.db, {
    round_id: row.round_id,
    signer: signer.pubkey,
    memo: expectedMemo,
    txSignature: signature,
    finalizedSlot: verification.slot ?? null,
    blockTime: verification.blockTime ?? null,
    verified: valid,
    reason: valid && mode === "reverify" ? "reverified" : reason,
    originUtc: row.origin_utc,
    horizonHours: row.horizon_hours,
    now: observedAt,
  });

  if (valid) {
    await opts.db
      .prepare(
        `UPDATE forecast_commitments
           SET cluster = ?2, tx_signature = ?3, finalized_slot = ?4, block_time = ?5, verified = 1
         WHERE round_id = ?1 AND merkle_root = ?6`,
      )
      .bind(
        row.round_id,
        DEVNET_CLUSTER,
        signature,
        verification.slot ?? null,
        verification.blockTime ?? null,
        row.merkle_root,
      )
      .run();
  }

  return {
    round_id: row.round_id,
    attempted: true,
    submitted: true,
    verified: valid,
    signature,
    slot: verification.slot ?? null,
    block_time: verification.blockTime ?? null,
    reason: valid && mode === "reverify" ? "reverified" : reason,
    cluster: DEVNET_CLUSTER,
  };
}

/**
 * Operator-facing single-commitment attestation (used by the pilot endpoint, which attests
 * the round it just created). Delegates to the same scheduler with one slot and newest-first
 * ordering, so there is exactly one implementation of the broadcast rules.
 */
export async function attestDevnetCommitment(
  opts: AttestationEngineOptions,
): Promise<AttestationRunResult> {
  const res = await attestDueCommitments({ ...opts, maxSubmissions: 1, orderBy: "newest" });
  return {
    attempted: res.attempted,
    skipped_reason: res.skipped_reason,
    outcomes: res.outcomes,
  };
}
