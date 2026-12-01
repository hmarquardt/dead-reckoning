/**
 * Independent client-side cryptographic verifier using Web Crypto API (SHA-256).
 * Matches `observatory/forecast.py` and `observatory/attestation.py` bit-for-bit.
 */

const FORECAST_DOMAIN = "dead-reckoning/forecast/v1\0";
const LEAF_DOMAIN = "\x00dead-reckoning/merkle-leaf/v1\0";
const NODE_DOMAIN = "\x01dead-reckoning/merkle-node/v1\0";

function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex) {
  const clean = String(hex).trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(clean)) {
    throw new Error("Expected 64-character lowercase hex SHA-256 digest");
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function concatBytes(...arrays) {
  const total = arrays.reduce((acc, a) => acc + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

async function sha256Bytes(data) {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const buf = await crypto.subtle.digest("SHA-256", bytes);
  return new Uint8Array(buf);
}

export async function computeForecastCommitment(receipt) {
  // Exact alphabetical key ordering matching Python json.dumps(..., sort_keys=True, separators=(",", ":"))
  const envelope = {
    challenge_id: receipt.challenge_id,
    decision_utc: Number(receipt.decision_utc),
    horizon_hours: Number(receipt.horizon_hours),
    model: receipt.model_revision,
    nonce: receipt.nonce,
    origin_utc: Number(receipt.origin_utc),
    probability_ppm:
      receipt.probability_ppm === null || receipt.probability_ppm === undefined
        ? null
        : Number(receipt.probability_ppm),
    schema: receipt.protocol_version || "forecast/1",
    sequence: Number(receipt.sequence),
    target: receipt.target,
  };
  const payload = FORECAST_DOMAIN + JSON.stringify(envelope);
  return bytesToHex(await sha256Bytes(payload));
}

export async function verifyMerkleInclusion(leafDigestHex, proofSteps, expectedRootHex) {
  const leafPrefix = new TextEncoder().encode(LEAF_DOMAIN);
  const nodePrefix = new TextEncoder().encode(NODE_DOMAIN);
  let cur = await sha256Bytes(concatBytes(leafPrefix, hexToBytes(leafDigestHex)));

  for (const step of proofSteps || []) {
    const sib = hexToBytes(step.sibling_hex);
    if (step.position === "left") {
      cur = await sha256Bytes(concatBytes(nodePrefix, sib, cur));
    } else if (step.position === "right") {
      cur = await sha256Bytes(concatBytes(nodePrefix, cur, sib));
    } else {
      throw new Error(`Invalid Merkle proof step position: ${step.position}`);
    }
  }
  const computedRoot = bytesToHex(cur);
  return {
    computedRoot,
    matches: computedRoot === String(expectedRootHex).trim().toLowerCase(),
  };
}

export async function verifyReceiptLocally(receipt) {
  const checks = [];
  let allOk = true;

  // 1. Strict temporal precedence
  const decisionUtc = Number(receipt.decision_utc);
  const deadlineUtc = Number(receipt.deadline_utc);
  const originUtc = Number(receipt.origin_utc);
  const precedenceOk =
    Number.isFinite(decisionUtc) &&
    Number.isFinite(deadlineUtc) &&
    Number.isFinite(originUtc) &&
    decisionUtc <= deadlineUtc &&
    deadlineUtc < originUtc;
  checks.push({
    name: "Temporal precedence (decision_utc <= deadline_utc < origin_utc)",
    ok: precedenceOk,
    detail: `decision=${decisionUtc}, deadline=${deadlineUtc}, origin=${originUtc}`,
  });
  if (!precedenceOk) allOk = false;

  // 2. Canonical forecast/1 SHA-256 digest
  let computedDigest = "";
  let digestOk = false;
  try {
    computedDigest = await computeForecastCommitment(receipt);
    digestOk = computedDigest === String(receipt.commitment_digest || "").toLowerCase();
  } catch (err) {
    computedDigest = `error: ${err.message}`;
  }
  checks.push({
    name: "Canonical forecast/1 SHA-256 commitment digest",
    ok: digestOk,
    detail: digestOk
      ? `MATCH ${computedDigest.slice(0, 20)}...`
      : `MISMATCH computed=${computedDigest.slice(0, 20)}... expected=${String(receipt.commitment_digest || "").slice(0, 20)}...`,
  });
  if (!digestOk) allOk = false;

  // 3. Domain-separated Merkle inclusion proof (0x00 leaf / 0x01 node)
  let merkleOk = false;
  let merkleDetail = "";
  try {
    const res = await verifyMerkleInclusion(
      computedDigest,
      receipt.merkle_proof,
      receipt.merkle_root,
    );
    merkleOk = res.matches;
    merkleDetail = merkleOk
      ? `MATCH root ${res.computedRoot.slice(0, 20)}... (${(receipt.merkle_proof || []).length} proof steps)`
      : `MISMATCH root computed=${res.computedRoot.slice(0, 20)}... expected=${String(receipt.merkle_root || "").slice(0, 20)}...`;
  } catch (err) {
    merkleDetail = `error: ${err.message}`;
  }
  checks.push({
    name: "Domain-separated Merkle inclusion proof (0x00/0x01)",
    ok: merkleOk,
    detail: merkleDetail,
  });
  if (!merkleOk) allOk = false;

  // 4. Compact SPL Memo v2 payload binding
  const expectedMemo = `DR1|${receipt.round_id}|${receipt.merkle_leaf_count}|${String(receipt.merkle_root || "").toLowerCase()}|${deadlineUtc}`;
  const memoOk = receipt.memo_payload === expectedMemo;
  checks.push({
    name: "SPL Memo v2 payload format binding",
    ok: memoOk,
    detail: memoOk ? expectedMemo : `Expected ${expectedMemo}`,
  });
  if (!memoOk) allOk = false;

  return { ok: allOk, checks, computedDigest };
}
