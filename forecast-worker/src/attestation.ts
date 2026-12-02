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

/**
 * Attest the newest unverified forecast commitment on Solana Devnet.
 *
 * Exactly one commitment is broadcast per tick (bounded, idempotent, cooldown-guarded) so a
 * transient Devnet failure cannot produce an unbounded retry storm. Mainnet is impossible here.
 */
export async function attestDevnetCommitment(
  opts: AttestationEngineOptions,
): Promise<AttestationRunResult> {
  const pollAttempts = opts.pollAttempts ?? 6;
  const pollIntervalMs = opts.pollIntervalMs ?? 3_000;
  const cooldownSeconds = opts.cooldownSeconds ?? 900;

  if (!opts.signer) {
    return { attempted: false, skipped_reason: "devnet_signer_not_configured", outcomes: [] };
  }
  assertDevnetEndpoint(opts.rpcUrl);

  const pending = await opts.db
    .prepare(
      `SELECT c.round_id, c.merkle_root, c.leaf_count, c.memo_payload, c.deadline_utc,
              r.origin_utc, r.horizon_hours
       FROM forecast_commitments c
       LEFT JOIN forecast_rounds r ON r.round_id = c.round_id
       WHERE c.verified = 0 AND NOT EXISTS (SELECT 1 FROM forecast_attestations a WHERE a.round_id = c.round_id AND (a.tx_signature IS NOT NULL OR a.reason = 'commitment_window_elapsed'))
       ORDER BY c.created_at DESC
       LIMIT 3`,
    )
    .all<{
      round_id: string;
      merkle_root: string;
      leaf_count: number;
      memo_payload: string;
      deadline_utc: number;
      origin_utc: number | null;
      horizon_hours: number | null;
    }>();

  if (pending.results.length === 0) {
    return { attempted: false, skipped_reason: "no_unverified_commitment", outcomes: [] };
  }

  let skipped: string | null = null;
  for (const row of pending.results) {
    const prior = await opts.db
      .prepare(
        "SELECT created_at, verified FROM forecast_attestations WHERE round_id = ?1 AND cluster = ?2",
      )
      .bind(row.round_id, DEVNET_CLUSTER)
      .first<{ created_at: number; verified: number }>();
    if (
      prior &&
      Number(prior.verified) === 0 &&
      opts.now - Number(prior.created_at) < cooldownSeconds
    ) {
      skipped = "attestation_cooldown";
      continue;
    }

    const expectedMemo = canonicalMemoPayload(
      row.round_id,
      Number(row.leaf_count),
      row.merkle_root,
      Number(row.deadline_utc),
    );
    if (expectedMemo !== row.memo_payload) {
      await recordAttestation(opts.db, {
        round_id: row.round_id,
        signer: opts.signer.pubkey,
        memo: row.memo_payload,
        txSignature: null,
        finalizedSlot: null,
        blockTime: null,
        verified: false,
        reason: "memo_payload_mismatch",
        originUtc: row.origin_utc,
        horizonHours: row.horizon_hours,
        now: opts.now,
      });
      return { attempted: false, skipped_reason: "memo_payload_mismatch", outcomes: [] };
    }

    // A commitment whose broadcast window has already closed can never be prospective; skip it
    // without spending a Devnet transaction or pretending it was timely.
    if (opts.now > Number(row.deadline_utc)) {
      await recordAttestation(opts.db, {
        round_id: row.round_id,
        signer: opts.signer.pubkey,
        memo: expectedMemo,
        txSignature: null,
        finalizedSlot: null,
        blockTime: null,
        verified: false,
        reason: "commitment_window_elapsed",
        originUtc: row.origin_utc,
        horizonHours: row.horizon_hours,
        now: opts.now,
      });
      return { attempted: false, skipped_reason: "commitment_window_elapsed", outcomes: [] };
    }

    const resolutionDeadline =
      row.origin_utc !== null && row.horizon_hours !== null
        ? Number(row.origin_utc) + Number(row.horizon_hours) * 3_600
        : null;

    const genesis = await devnetRpc(opts.rpcUrl, opts.fetchImpl, "getGenesisHash", []);
    if (!genesis.ok || genesis.body.result !== DEVNET_GENESIS) throw new Error("unexpected_devnet_genesis");
    const bh = await devnetRpc(opts.rpcUrl, opts.fetchImpl, "getLatestBlockhash", [
      { commitment: "finalized" },
    ]);
    const blockhash = (
      (bh.body.result as { value?: { blockhash?: string } } | undefined)?.value?.blockhash ?? ""
    ).trim();
    if (!blockhash) {
      await recordAttestation(opts.db, {
        round_id: row.round_id,
        signer: opts.signer.pubkey,
        memo: expectedMemo,
        txSignature: null,
        finalizedSlot: null,
        blockTime: null,
        verified: false,
        reason: `missing_devnet_blockhash:${bh.status}${bh.error ? `:${bh.error.slice(0, 60)}` : ""}`,
        originUtc: row.origin_utc,
        horizonHours: row.horizon_hours,
        now: opts.now,
      });
      return {
        attempted: false,
        skipped_reason: `missing_devnet_blockhash:${bh.status}`,
        outcomes: [],
      };
    }

    const built = await buildSignedMemoTransaction(opts.signer, blockhash, expectedMemo);
    if ((opts.clock?.() ?? opts.now) > row.deadline_utc) {
      return {attempted: false, skipped_reason: "commitment_window_elapsed", outcomes: []};
    }
    const send = await devnetRpc(opts.rpcUrl, opts.fetchImpl, "sendTransaction", [
      built.txBase64,
      { encoding: "base64", preflightCommitment: "confirmed" },
    ]);
    const signature = built.signatureBase58;

    if (!send.ok || send.body.result !== signature) {
      const reason = `send_failed:${send.status}`;
      await recordAttestation(opts.db, {
        round_id: row.round_id,
        signer: opts.signer.pubkey,
        memo: expectedMemo,
        txSignature: signature,
        finalizedSlot: null,
        blockTime: null,
        verified: false,
        reason,
        originUtc: row.origin_utc,
        horizonHours: row.horizon_hours,
        now: opts.now,
      });
      return {
        attempted: true,
        skipped_reason: null,
        outcomes: [
          {
            round_id: row.round_id,
            attempted: true,
            submitted: false,
            verified: false,
            signature,
            slot: null,
            block_time: null,
            reason,
            cluster: DEVNET_CLUSTER,
          },
        ],
      };
    }

    let tx: Record<string, unknown> | null = null;
    for (let attempt = 0; attempt < pollAttempts && tx === null; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
      const res = await devnetRpc(opts.rpcUrl, opts.fetchImpl, "getTransaction", [
        signature,
        {
          encoding: "jsonParsed",
          maxSupportedTransactionVersion: 0,
          commitment: "finalized",
        },
      ]);
      if (res.body.result) tx = res.body.result as Record<string, unknown>;
    }

    const verification = verifyFinalizedMemo({
      tx,
      expectedMemo,
      expectedSigner: opts.signer.pubkey,
      expectedSignature: signature,
      precedenceDeadlineUtc: Number(row.deadline_utc),
      resolutionDeadlineUtc: resolutionDeadline,
    });

    const observedAt = opts.clock?.() ?? opts.now;
    if (verification.valid && observedAt > row.deadline_utc) {
      verification.valid = false;
      verification.reason = "finality_observed_after_deadline";
    }
    await recordAttestation(opts.db, {
      round_id: row.round_id,
      signer: opts.signer.pubkey,
      memo: expectedMemo,
      txSignature: signature,
      finalizedSlot: verification.slot ?? null,
      blockTime: verification.blockTime ?? null,
      verified: verification.valid,
      reason: verification.reason,
      originUtc: row.origin_utc,
      horizonHours: row.horizon_hours,
      now: observedAt,
    });

    if (verification.valid) {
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
      attempted: true,
      skipped_reason: null,
      outcomes: [
        {
          round_id: row.round_id,
          attempted: true,
          submitted: true,
          verified: verification.valid,
          signature,
          slot: verification.slot ?? null,
          block_time: verification.blockTime ?? null,
          reason: verification.reason,
          cluster: DEVNET_CLUSTER,
        },
      ],
    };
  }

  return { attempted: false, skipped_reason: skipped ?? "no_eligible_commitment", outcomes: [] };
}


