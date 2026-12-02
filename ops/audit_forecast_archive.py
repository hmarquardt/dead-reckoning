"""Read independent D1 table JSON arrays from a private directory. Emit aggregate audit results."""

import argparse
import hashlib
import json
import math
from collections import defaultdict
from pathlib import Path
from statistics import mean


def digest(data):
    return hashlib.sha256(data).digest()


def check_round(commit, records, challenges):
    leaves = []
    for r in records:
        ch = challenges[r["challenge_id"]]
        envelope = {
            "schema": "forecast/1",
            "challenge_id": r["challenge_id"],
            "model": r["model_revision"],
            "decision_utc": r["decision_utc"],
            "origin_utc": ch["origin_utc"],
            "horizon_hours": ch["horizon_hours"],
            "target": ch["target"],
            "nonce": r["nonce_hex"],
            "sequence": r["sequence"],
            "probability_ppm": r["probability_ppm"],
        }
        data = json.dumps(envelope, sort_keys=True, separators=(",", ":")).encode()
        leaf = digest(b"dead-reckoning/forecast/v1\0" + data)
        if leaf.hex() != r["commitment_digest"]:
            raise ValueError("Archive reveal mismatch")
        leaves.append(leaf)
    if len(set(leaves)) != len(leaves) or len(leaves) != commit["leaf_count"]:
        raise ValueError("Archive count mismatch")
    level = [digest(b"\x00dead-reckoning/merkle-leaf/v1\0" + d) for d in sorted(leaves)]
    levels = [level]
    while len(level) > 1:
        level = [
            digest(b"\x01dead-reckoning/merkle-node/v1\0" + a + b)
            for a, b in zip(level[::2], (level + [level[-1]])[1::2])
        ]
        levels.append(level)
    for index, value in enumerate(levels[0]):
        for siblings in levels[:-1]:
            other = siblings[min(index ^ 1, len(siblings) - 1)]
            pair = other + value if index % 2 else value + other
            value = digest(b"\x01dead-reckoning/merkle-node/v1\0" + pair)
            index //= 2
        if value.hex() != commit["merkle_root"]:
            raise ValueError("Archive inclusion mismatch")
    memo = f"DR1|{commit['round_id']}|{len(leaves)}|{level[0].hex()}|{commit['deadline_utc']}"
    if memo != commit["memo_payload"]:
        raise ValueError("Archive memo mismatch")


def audit(directory, as_of):
    def table(name):
        return json.loads((directory / (name + ".json")).read_text())

    challenges = {c["challenge_id"]: c for c in table("forecast_challenges")}
    records = defaultdict(list)
    predictions = defaultdict(dict)
    for r in table("forecast_records"):
        cid = r["challenge_id"]
        records[challenges[cid]["round_id"]].append(r)
        predictions[cid][r["model_id"]] = r["probability_ppm"] / 1_000_000
    for commit in table("forecast_commitments"):
        check_round(commit, records[commit["round_id"]], challenges)

    groups = defaultdict(list)
    for r in table("forecast_resolutions"):
        if r["resolved_at"] <= as_of and r["outcome"] in (0, 1):
            c = challenges[r["challenge_id"]]
            groups[c["target"], c["horizon_hours"]].append(c | r)
    for (target, horizon), rows in sorted(groups.items()):
        print(
            target,
            horizon,
            "hours",
            len(rows),
            "labels",
            sum(r["outcome"] for r in rows),
            "events",
            len({r["cluster_id"] for r in rows}),
            "base mints",
            len({r["round_id"] for r in rows}),
            "rounds",
        )
        scores = defaultdict(list)
        for r in rows:
            prior = [i["outcome"] for i in rows if i["resolved_at"] < r["cutoff_utc"]]
            probs = predictions[r["challenge_id"]] | {
                "fixed_half": 0.5,
                "past_only_laplace": (1 + sum(prior)) / (2 + len(prior)),
            }
            for model, p in probs.items():
                y = r["outcome"]
                pc = min(1 - 1e-6, max(1e-6, p))
                scores[model].append(((p - y) ** 2, -math.log(pc if y else 1 - pc)))
        for model, losses in sorted(scores.items()):
            print(model, *(round(mean(col), 6) for col in zip(*losses)))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument(
        "--as-of", type=float, required=True, help="UTC epoch resolution cutoff"
    )
    args = parser.parse_args()
    audit(args.directory, args.as_of)
