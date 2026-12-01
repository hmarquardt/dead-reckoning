"""Solana cryptographic forecast commitments: domain-separated Merkle trees, proofs, Memo v2 & verifier.

What a Solana commitment PROVES:
  - That the exact canonical forecast envelope (and its model revision, prediction/abstention,
    target, horizon, and salt) existed prior to the finalized Solana transaction blockTime.

What a Solana commitment DOES NOT PROVE:
  - The accuracy or truthfulness of upstream market observations.
  - The fairness or independence of downstream outcome resolution (which must be audited
    separately via versioned open code and independent evidence).
  - That a model did not abstain or leak external data outside the commitment boundary.

Governance invariant:
  - Commitments and Memo payloads contain ONLY protocol version, round ID, leaf count,
    Merkle root, and deadline — NEVER licensed observations, raw prices, or hashes of
    licensed provider payloads.
"""

import hashlib
import hmac
import json
import subprocess
from dataclasses import dataclass
from pathlib import Path

from .store import ROOT

LEAF_DOMAIN = b"\x00dead-reckoning/merkle-leaf/v1\x00"
NODE_DOMAIN = b"\x01dead-reckoning/merkle-node/v1\x00"
MEMO_PROGRAM_ID = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"
SOLANA_DEVNET_RPC = "https://api.devnet.solana.com"


@dataclass(frozen=True)
class MerkleProofStep:
    sibling_hex: str
    position: str  # "left" | "right"


@dataclass(frozen=True)
class MerkleBatch:
    round_id: str
    deadline_utc: int
    ordered_digests: tuple[str, ...]
    root_hex: str
    memo_payload: str


def _leaf_hash(digest_hex: str) -> bytes:
    raw = bytes.fromhex(digest_hex)
    if len(raw) != 32:
        raise ValueError("Expected 32-byte SHA-256 commitment digest")
    return hashlib.sha256(LEAF_DOMAIN + raw).digest()


def _node_hash(left: bytes, right: bytes) -> bytes:
    return hashlib.sha256(NODE_DOMAIN + left + right).digest()


def format_memo_payload(
    round_id: str, leaf_count: int, root_hex: str, deadline_utc: int
) -> str:
    if not round_id or "|" in round_id or len(round_id) > 48:
        raise ValueError("Invalid round_id for Solana Memo payload")
    if leaf_count <= 0:
        raise ValueError("leaf_count must be positive")
    if len(bytes.fromhex(root_hex)) != 32:
        raise ValueError("root_hex must be 32-byte lowercase hex")
    payload = f"DR1|{round_id}|{leaf_count}|{root_hex.lower()}|{int(deadline_utc)}"
    if len(payload.encode("utf-8")) > 160:
        raise ValueError("Memo payload exceeds compact size bound")
    return payload


def build_merkle_batch(
    round_id: str, digests: list[str], deadline_utc: int
) -> MerkleBatch:
    """Build a deterministic sorted Merkle root and compact Memo v2 payload."""
    if not digests:
        raise ValueError("Cannot build Merkle batch from empty digest list")
    ordered = tuple(sorted({d.lower() for d in digests}))
    level = [_leaf_hash(d) for d in ordered]
    while len(level) > 1:
        nxt = []
        for i in range(0, len(level), 2):
            left = level[i]
            right = level[i + 1] if i + 1 < len(level) else level[i]
            nxt.append(_node_hash(left, right))
        level = nxt
    root_hex = level[0].hex()
    memo = format_memo_payload(round_id, len(ordered), root_hex, deadline_utc)
    return MerkleBatch(
        round_id=round_id,
        deadline_utc=deadline_utc,
        ordered_digests=ordered,
        root_hex=root_hex,
        memo_payload=memo,
    )


def generate_merkle_proof(
    ordered_digests: tuple[str, ...] | list[str], target_digest: str
) -> list[MerkleProofStep]:
    """Generate a Merkle inclusion proof for target_digest inside ordered_digests."""
    target = target_digest.lower()
    ordered = [d.lower() for d in ordered_digests]
    try:
        idx = ordered.index(target)
    except ValueError as exc:
        raise ValueError("target_digest not found in batch") from exc

    level = [_leaf_hash(d) for d in ordered]
    steps: list[MerkleProofStep] = []
    while len(level) > 1:
        is_right = idx % 2 == 1
        sib_idx = idx - 1 if is_right else (idx + 1 if idx + 1 < len(level) else idx)
        steps.append(
            MerkleProofStep(
                sibling_hex=level[sib_idx].hex(),
                position="left" if is_right else "right",
            )
        )
        nxt = []
        for i in range(0, len(level), 2):
            left = level[i]
            right = level[i + 1] if i + 1 < len(level) else level[i]
            nxt.append(_node_hash(left, right))
        level = nxt
        idx //= 2
    return steps


def verify_merkle_proof(
    target_digest: str, proof: list[MerkleProofStep], expected_root_hex: str
) -> bool:
    """Independently verify that target_digest belongs to expected_root_hex."""
    cur = _leaf_hash(target_digest.lower())
    for step in proof:
        sib = bytes.fromhex(step.sibling_hex)
        if step.position == "left":
            cur = _node_hash(sib, cur)
        elif step.position == "right":
            cur = _node_hash(cur, sib)
        else:
            raise ValueError("Invalid Merkle proof position")
    return hmac.compare_digest(cur.hex(), expected_root_hex.lower())


def verify_finalized_memo_transaction(
    rpc_tx_result: dict | None,
    expected_memo: str,
    earliest_origin_utc: int,
) -> dict:
    """Independently verify a finalized Solana Memo transaction JSON-RPC response."""
    if not rpc_tx_result:
        return {"valid": False, "reason": "transaction_not_found_or_not_finalized"}
    meta = rpc_tx_result.get("meta") or {}
    if meta.get("err") is not None:
        return {"valid": False, "reason": "transaction_execution_error"}
    block_time = rpc_tx_result.get("blockTime")
    slot = rpc_tx_result.get("slot")
    if block_time is None or slot is None:
        return {"valid": False, "reason": "missing_finalized_block_time_or_slot"}
    if int(block_time) >= int(earliest_origin_utc):
        return {
            "valid": False,
            "reason": "commitment_not_prior_to_origin",
            "block_time": int(block_time),
            "earliest_origin_utc": int(earliest_origin_utc),
        }

    # Check parsed memo instruction or raw log messages
    found_memo = False
    msg = (rpc_tx_result.get("transaction") or {}).get("message") or {}
    for ix in msg.get("instructions") or []:
        if ix.get("programId") == MEMO_PROGRAM_ID and ix.get("parsed") == expected_memo:
            found_memo = True
            break
    if not found_memo:
        for line in meta.get("logMessages") or []:
            if expected_memo in line:
                found_memo = True
                break

    if not found_memo:
        return {"valid": False, "reason": "expected_memo_payload_not_found"}

    return {
        "valid": True,
        "finalized_slot": int(slot),
        "block_time": int(block_time),
        "precedence_margin_s": int(earliest_origin_utc) - int(block_time),
        "memo": expected_memo,
    }


def build_signed_memo_tx_offline(memo_payload: str, keypair_path: Path) -> dict:
    """Invoke zero-dependency Node Ed25519 helper to build and verify a signed Memo v2 tx offline."""
    proc = subprocess.run(
        [
            "node",
            str(ROOT / "ops/solana_memo.mjs"),
            "build-offline",
            "--memo",
            memo_payload,
            "--keypair",
            str(keypair_path),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    return json.loads(proc.stdout)


def submit_devnet_memo(
    memo_payload: str,
    keypair_path: Path,
    rpc_url: str = SOLANA_DEVNET_RPC,
) -> dict:
    """Submit a Memo v2 transaction on Solana Devnet ONLY (never mainnet)."""
    if "mainnet" in rpc_url.lower():
        raise PermissionError(
            "Mainnet transaction submission is blocked without explicit approval."
        )
    proc = subprocess.run(
        [
            "node",
            str(ROOT / "ops/solana_memo.mjs"),
            "submit-devnet",
            "--memo",
            memo_payload,
            "--keypair",
            str(keypair_path),
            "--rpc",
            rpc_url,
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    return json.loads(proc.stdout)
