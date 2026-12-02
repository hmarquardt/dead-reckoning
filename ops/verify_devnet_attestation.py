"""Independently verify a Devnet Memo commitment and its Merkle inclusion proofs.

Verification is performed against a *finalized* Devnet JSON-RPC response and the persisted
independent forecast records, using only the public Devnet endpoint. Nothing here can touch mainnet.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from observatory.attestation import (
    build_merkle_batch,
    generate_merkle_proof,
    verify_finalized_memo_transaction,
    verify_merkle_proof,
)
from observatory.store import PRIVATE, ROOT
from ops.audit_forecast_archive import check_round

DEVNET_RPC = "https://api.devnet.solana.com"


def _devnet_rpc(method: str, params: list) -> dict:
    resp = httpx.post(
        DEVNET_RPC,
        json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params},
        timeout=30,
    )
    resp.raise_for_status()
    body = resp.json()
    if body.get("error"):
        raise RuntimeError(f"devnet rpc error: {body['error']}")
    return body.get("result")


def _records_from_d1(round_id: str) -> list[dict]:
    if not re.fullmatch(r"indep-[0-9]{1,14}-1h", round_id):
        raise ValueError("Invalid independent round identifier")
    command = (
        "SELECT f.challenge_id, f.model_id, f.model_revision, f.decision_utc, "
        "c.origin_utc, f.probability_ppm, f.nonce_hex, f.sequence, f.commitment_digest, "
        "c.target, c.horizon_hours, c.deadline_utc, c.round_id "
        "FROM forecast_records f JOIN forecast_challenges c ON c.challenge_id=f.challenge_id "
        f"WHERE c.round_id = '{round_id}' ORDER BY f.challenge_id, f.model_id"
    )
    proc = subprocess.run(
        [
            "npx",
            "--no-install",
            "wrangler",
            "d1",
            "execute",
            "dead-reckoning-forecast",
            "--remote",
            "--json",
            "-c",
            "wrangler.local.jsonc",
            "--command",
            command,
        ],
        cwd=ROOT / "forecast-worker",
        capture_output=True,
        text=True,
        check=True,
    )
    return json.loads(proc.stdout)[0]["results"]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--signature", required=True, help="Finalized Devnet transaction signature"
    )
    parser.add_argument(
        "--round-id", required=True, help="Forecast round id (indep-<slot>-1h)"
    )
    parser.add_argument("--out", default=str(PRIVATE / "devnet-receipt.json"))
    args = parser.parse_args(argv)

    if (
        _devnet_rpc("getGenesisHash", [])
        != "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"
    ):
        raise ValueError("Wrong network")
    tx = _devnet_rpc(
        "getTransaction",
        [
            args.signature,
            {
                "encoding": "jsonParsed",
                "maxSupportedTransactionVersion": 0,
                "commitment": "finalized",
            },
        ],
    )
    if not tx:
        print(json.dumps({"verified": False, "reason": "transaction_not_found"}))
        return 1

    records = _records_from_d1(args.round_id)
    if not records:
        print(json.dumps({"verified": False, "reason": "round_records_not_found"}))
        return 1

    deadline_utc = int(records[0]["deadline_utc"])
    origin_utc = int(records[0]["origin_utc"])
    digests = sorted(r["commitment_digest"] for r in records)

    memo = None
    msg = (tx.get("transaction") or {}).get("message") or {}
    keys = msg.get("accountKeys") or []
    if (
        not keys
        or not keys[0].get("signer")
        or keys[0].get("pubkey") != "6opBRnfeinTk5aeTErx59XPjNqZgof4pAtErQmUSTB48"
        or tx["transaction"]["signatures"][0] != args.signature
    ):
        raise ValueError("Unexpected transaction or project signer")
    for ix in msg.get("instructions") or []:
        parsed = ix.get("parsed")
        if (
            ix.get("programId") == "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"
            and isinstance(parsed, str)
            and parsed.startswith("DR1|")
        ):
            memo = parsed
            break
    if memo is None:
        print(json.dumps({"verified": False, "reason": "memo_not_found"}))
        return 1

    parts = memo.split("|")
    memo_round, memo_leaves, memo_root, memo_deadline = (
        parts[1],
        int(parts[2]),
        parts[3].lower(),
        int(parts[4]),
    )

    # Recompute the domain-separated Merkle root from the persisted records.
    batch = build_merkle_batch(memo_round, digests, memo_deadline)
    check_round(
        {
            "round_id": args.round_id,
            "leaf_count": memo_leaves,
            "merkle_root": memo_root,
            "deadline_utc": deadline_utc,
            "memo_payload": memo,
        },
        records,
        {r["challenge_id"]: r for r in records},
    )
    root_matches = batch.root_hex == memo_root

    precedence = verify_finalized_memo_transaction(tx, memo, origin_utc)

    proofs = []
    for rec in records:
        proof = generate_merkle_proof(list(digests), rec["commitment_digest"])
        proofs.append(
            {
                "challenge_id": rec["challenge_id"],
                "model_revision": rec["model_revision"],
                "proof_steps": len(proof),
                "inclusion_verified": verify_merkle_proof(
                    rec["commitment_digest"], proof, memo_root
                ),
            }
        )

    receipt = {
        "round_id": memo_round,
        "challenge_id": records[0]["challenge_id"],
        "model_revision": records[0]["model_revision"],
        "target": records[0]["target"],
        "horizon_hours": int(records[0]["horizon_hours"]),
        "decision_utc": int(records[0]["decision_utc"]),
        "origin_utc": origin_utc,
        "deadline_utc": deadline_utc,
        "probability_ppm": records[0]["probability_ppm"],
        "nonce": records[0]["nonce_hex"],
        "sequence": int(records[0]["sequence"]),
        "protocol_version": "forecast/1",
        "commitment_digest": records[0]["commitment_digest"],
        "merkle_root": memo_root,
        "merkle_leaf_count": memo_leaves,
        "merkle_proof": [
            {"sibling_hex": step.sibling_hex, "position": step.position}
            for step in generate_merkle_proof(
                list(digests), records[0]["commitment_digest"]
            )
        ],
        "memo_payload": memo,
        "tx_signature": args.signature,
        "finalized_slot": tx.get("slot"),
        "block_time": tx.get("blockTime"),
        "cluster": "solana-devnet",
    }

    summary = {
        "verified": bool(
            precedence.get("valid")
            and root_matches
            and all(p["inclusion_verified"] for p in proofs)
        ),
        "cluster": "solana-devnet",
        "signature": args.signature,
        "finalized_slot": tx.get("slot"),
        "block_time": tx.get("blockTime"),
        "memo_payload": memo,
        "memo_matches_persisted_records": batch.memo_payload == memo,
        "merkle_root_matches_recomputed": root_matches,
        "temporal_precedence": precedence,
        "proofs_verified": sum(1 for p in proofs if p["inclusion_verified"]),
        "proofs_checked": len(proofs),
        "receipt_path": str(args.out),
    }
    if summary["verified"]:
        Path(args.out).write_text(
            json.dumps(receipt, indent=2) + "\n", encoding="utf-8"
        )
    print(json.dumps(summary, indent=2))
    return 0 if summary["verified"] else 1


if __name__ == "__main__":
    sys.exit(main())
