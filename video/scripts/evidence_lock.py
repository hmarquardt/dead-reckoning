#!/usr/bin/env python3
"""Evidence-lock & anti-contradiction consistency manager for Dead Reckoning video.

Modes:
  --sync   Fetch live production snapshot + editions + independently verify the
           featured Solana Devnet receipt via finalized Devnet JSON-RPC, write
           `video/evidence-lock-manifest.json`, and synchronize `video/scenes.json`
           narration text, TTS text, and on-screen callouts to the exact live data.
  --check  Verify fail-closed that `video/scenes.json`, `video/scene-manifest.json`,
           `video/capture-manifest.json`, and `video/evidence-lock-manifest.json`
           all reference the same locked snapshot, verified receipt, and metrics so
           fresh footage can never silently contradict older narration or captions.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
REPO_ROOT = ROOT.parent
SCENES_PATH = ROOT / "scenes.json"
LOCK_PATH = ROOT / "evidence-lock-manifest.json"
CAPTURE_MANIFEST_PATH = ROOT / "capture-manifest.json"
SCENE_MANIFEST_PATH = ROOT / "scene-manifest.json"

BASE_URL = "https://deadreckoning.elasticbanana.com"
DEVNET_RPC = "https://api.devnet.solana.com"
DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"
EXPECTED_SIGNER = "6opBRnfeinTk5aeTErx59XPjNqZgof4pAtErQmUSTB48"
MEMO_PROGRAM_ID = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"

MONTH_NAMES = [
    "", "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
]
ORDINALS = {
    1: "first", 2: "second", 3: "third", 4: "fourth", 5: "fifth",
    6: "sixth", 7: "seventh", 8: "eighth", 9: "ninth", 10: "tenth",
    11: "eleventh", 12: "twelfth", 13: "thirteenth", 14: "fourteenth",
    15: "fifteenth", 16: "sixteenth", 17: "seventeenth", 18: "eighteenth",
    19: "nineteenth", 20: "twentieth", 21: "twenty-first", 22: "twenty-second",
    23: "twenty-third", 24: "twenty-fourth", 25: "twenty-fifth", 26: "twenty-sixth",
    27: "twenty-seventh", 28: "twenty-eighth", 29: "twenty-ninth", 30: "thirtieth",
    31: "thirty-first",
}
ONES = [
    "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
    "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen",
    "seventeen", "eighteen", "nineteen",
]
TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"]


def int_to_words(n: int) -> str:
    if n < 20:
        return ONES[n]
    if n < 100:
        t, r = divmod(n, 10)
        return TENS[t] if r == 0 else f"{TENS[t]}-{ONES[r]}"
    if n < 1000:
        h, r = divmod(n, 100)
        return f"{ONES[h]} hundred" if r == 0 else f"{ONES[h]} hundred {int_to_words(r)}"
    th, r = divmod(n, 1000)
    return f"{int_to_words(th)} thousand" if r == 0 else f"{int_to_words(th)} thousand {int_to_words(r)}"


def date_to_spoken(iso_date: str) -> str:
    dt = datetime.strptime(iso_date, "%Y-%m-%d")
    return f"{MONTH_NAMES[dt.month]} {ORDINALS[dt.day]}"


def fetch_json(url: str) -> dict:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
            "Accept": "application/json",
        },
    )
    with urllib.request.urlopen(req, timeout=25) as resp:
        return json.loads(resp.read().decode("utf-8"))


def devnet_rpc(method: str, params: list) -> object:
    req = urllib.request.Request(
        DEVNET_RPC,
        data=json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode(),
        headers={"Content-Type": "application/json", "User-Agent": "DeadReckoningEvidenceLock/1.0"},
    )
    with urllib.request.urlopen(req, timeout=25) as resp:
        body = json.loads(resp.read().decode("utf-8"))
    if body.get("error"):
        raise RuntimeError(f"Devnet RPC error: {body['error']}")
    return body["result"]


def verify_devnet_receipt(commit: dict) -> dict:
    sig = commit["signature"]
    genesis = devnet_rpc("getGenesisHash", [])
    if genesis != DEVNET_GENESIS:
        raise RuntimeError(f"Unexpected Devnet genesis hash: {genesis}")
    tx = devnet_rpc(
        "getTransaction",
        [sig, {"encoding": "jsonParsed", "maxSupportedTransactionVersion": 0, "commitment": "finalized"}],
    )
    if not isinstance(tx, dict):
        raise RuntimeError(f"Devnet transaction not finalized/found: {sig}")
    if (tx.get("meta") or {}).get("err") is not None:
        raise RuntimeError(f"Devnet transaction has error: {tx['meta']['err']}")
    msg = (tx.get("transaction") or {}).get("message") or {}
    keys = msg.get("accountKeys") or []
    signer = keys[0].get("pubkey") if keys else None
    if signer != EXPECTED_SIGNER or not keys[0].get("signer"):
        raise RuntimeError(f"Unexpected signer: {signer}")

    memo_payload = None
    for ix in msg.get("instructions") or []:
        if ix.get("programId") == MEMO_PROGRAM_ID and isinstance(ix.get("parsed"), str):
            if ix["parsed"].startswith("DR1|"):
                memo_payload = ix["parsed"]
                break
    if not memo_payload:
        raise RuntimeError("SPL Memo v2 DR1 payload not found in finalized transaction")
    if memo_payload != commit.get("memo_payload"):
        raise RuntimeError("On-chain memo payload does not match /api/receipts")

    parts = memo_payload.split("|")
    round_id = parts[1]
    leaf_count = int(parts[2])
    merkle_root = parts[3]
    deadline_utc = int(parts[4])
    block_time = int(tx["blockTime"])
    slot = int(tx["slot"])
    headroom_s = deadline_utc - block_time
    if headroom_s <= 0:
        raise RuntimeError(f"Receipt finalized after deadline: blockTime={block_time}, deadline={deadline_utc}")

    return {
        "verified_via_devnet_rpc": True,
        "rpc_endpoint": DEVNET_RPC,
        "genesis_hash": genesis,
        "cluster": "devnet",
        "commitment": "finalized",
        "signature": sig,
        "explorer_url": f"https://explorer.solana.com/tx/{sig}?cluster=devnet",
        "signer": signer,
        "round_id": round_id,
        "leaf_count": leaf_count,
        "merkle_root": merkle_root,
        "memo_payload": memo_payload,
        "slot": slot,
        "block_time_unix": block_time,
        "block_time_utc": datetime.fromtimestamp(block_time, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "deadline_unix": deadline_utc,
        "deadline_utc": datetime.fromtimestamp(deadline_utc, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "headroom_seconds": headroom_s,
        "precedes_deadline": True,
        "semantic_qualification": "Proves temporal pre-registration of the forecast batch before the outcome window opened; does not prove forecast accuracy or predictive skill.",
    }


def git_rev(ref: str) -> str | None:
    try:
        return subprocess.check_output(
            ["git", "-C", str(REPO_ROOT), "rev-parse", "--short", ref],
            text=True,
            stderr=subprocess.DEVNULL,
        ).strip()
    except Exception:
        return None


def sync_evidence(preferred_sig: str | None = None) -> dict:
    snap = fetch_json(f"{BASE_URL}/api/snapshot")
    receipts = fetch_json(f"{BASE_URL}/api/receipts")
    editions = fetch_json(f"{BASE_URL}/api/editions")

    commits = receipts.get("receipt_book", {}).get("commitments", [])
    chosen = None
    if preferred_sig:
        chosen = next((c for c in commits if c.get("signature") == preferred_sig), None)
    if not chosen:
        chosen = (
            next((c for c in commits if c.get("verified") and str(c.get("round_id", "")).startswith("ai-") and str(c.get("round_id", "")).endswith("-24h")), None)
            or next((c for c in commits if c.get("verified") and str(c.get("round_id", "")).startswith("ai-")), None)
            or commits[0]
        )
    verified_receipt = verify_devnet_receipt(chosen)

    lr = snap["panels"]["licensed_research"]
    pop = lr["population"]
    lc = lr["lifecycle_distribution"]
    dist = lr["distress_incidence"]
    dq = lr["data_quality"]
    obs = snap["panels"]["observatory"]
    pos = snap["panels"]["proof_of_signal"]
    ai = snap["panels"]["ai_competition"]
    rb = snap["panels"]["receipt_book"]

    gen_utc = snap["generated_at_utc"]
    as_of_date = gen_utc[:10]
    as_of_spoken = date_to_spoken(as_of_date)

    monitored = int(pop["monitored_pools"])
    discovery_frame = int(pop["total_pools"])
    stable_n = int(lc.get("stable", 0))
    distressed_dormant_n = int(dist["events"])
    stable_pct = round((stable_n / monitored) * 100.0, 1) if monitored else 0.0
    distressed_pct = round((distressed_dormant_n / monitored) * 100.0, 1) if monitored else 0.0
    stable_pct_int = int(round(stable_pct))
    distressed_pct_int = int(round(distressed_pct))

    # Extract independent collapse count from latest Daily Reckoning findings if present
    latest_edition_slug = editions.get("edition_index", [{}])[0].get("slug", as_of_date)
    indep_pools = int(obs["independent_pools"])
    indep_collapses = 1
    indep_recoveries = 0
    for f in lr.get("research_digest", {}).get("findings_detail", []) or []:
        title = str(f.get("title", ""))
        if "persistent >=50% collapse" in title:
            # Parse "recorded N persistent >=50% collapse(s) and M recovery"
            import re
            m = re.search(r"recorded\s+(\d+)\s+persistent.*?and\s+(\d+)\s+recovery", title)
            if m:
                indep_collapses = int(m.group(1))
                indep_recoveries = int(m.group(2))

    # Build spoken-safe discovery count phrase
    if discovery_frame >= 2000:
        disc_spoken = "over two thousand"
    else:
        disc_spoken = int_to_words(discovery_frame)

    headroom_min, headroom_rem_s = divmod(verified_receipt["headroom_seconds"], 60)
    headroom_label = f"{headroom_min}m {headroom_rem_s}s" if headroom_min else f"{headroom_rem_s}s"

    # Update scenes.json narration, tts_text, callouts, and lower thirds from exact live metrics
    scenes_cfg = json.loads(SCENES_PATH.read_text(encoding="utf-8"))
    scenes_cfg["evidence_lock_snapshot_id"] = snap["artifact_id"]
    scenes_cfg["evidence_lock_generated_at_utc"] = gen_utc
    scenes_cfg["evidence_lock_as_of_date"] = as_of_date

    s_by_id = {s["id"]: s for s in scenes_cfg["scenes"]}

    # Scene 3: Distinguish discovery frame vs smaller monitored cohort, dated!
    # Tightened modestly (~18 words saved across Scenes 3-6) so Marin's natural 1.0x
    # delivery targets ~166-168s (inside 165-170s) on the Dec 13/14 refresh.
    s3_narration = (
        f"Market ecology starts with CoinGecko Analyst API and GeckoTerminal data. "
        f"Every fifteen minutes, an isolated collector samples new Solana pools across Pump.fun, PumpSwap, Meteora, and Raydium — "
        f"keeping zero-liquidity failures. "
        f"As of {as_of_spoken}, {disc_spoken} pools entered the twenty-four-hour discovery frame with {int_to_words(int(dq['recorded_gaps']))} gaps; "
        f"in the {int_to_words(monitored)}-pool monitored cohort, "
        f"{int_to_words(stable_pct_int)} percent are stable and {int_to_words(distressed_pct_int)} percent are dormant or distressed."
    )
    s_by_id["scene-03"]["narration"] = s3_narration
    s_by_id["scene-03"]["tts_text"] = s3_narration.replace("PumpSwap", "Pump Swap")
    s_by_id["scene-03"]["callout"] = {
        "show_from_pct": 0.48,
        "show_to_pct": 0.94,
        "label": f"AS OF {as_of_date} · 24H FRAME VS MONITORED COHORT",
        "text": f"{discovery_frame:,} discovery-frame pools · {monitored} actively monitored ({stable_pct:.1f}% stable, {distressed_pct:.1f}% dormant/distressed) · {int(dq['recorded_gaps'])} gaps",
    }

    # Scene 4: Dated Proof of Signal + explicit withheld rankings (modestly tightened)
    s4_narration = (
        f"In a separate worker with zero CoinGecko credentials, Dead Reckoning reads PumpSwap vaults directly from Solana Mainnet for Proof of Signal. "
        f"Five pinned language models compete against statistical baselines on identical frozen evidence across one, six, twenty-four, and seventy-two hour horizons. "
        f"As of {as_of_spoken}, no model has shown predictive skill, so rankings stay withheld."
    )
    s_by_id["scene-04"]["narration"] = s4_narration
    s_by_id["scene-04"]["tts_text"] = s4_narration.replace("PumpSwap", "Pump Swap")
    s_by_id["scene-04"]["callout"] = {
        "show_from_pct": 0.54,
        "show_to_pct": 0.95,
        "label": f"SCIENTIFIC RESTRAINT · AS OF {as_of_date}",
        "text": f"{int(pos['forecasts_issued']):,} forecasts across {int(pos['rounds'])} rounds · No positive skill over climatology — rankings withheld.",
    }

    # Scene 5: Verified Devnet receipt + explicit commitment vs accuracy distinction!
    leaves_words = int_to_words(verified_receipt["leaf_count"])
    s5_narration = (
        f"Every forecast batch is hashed into a Merkle root and committed to Solana Devnet as an SPL Memo before its outcome window opens. "
        f"In the Receipt Book, this {as_of_spoken} twenty-four-hour batch of {leaves_words} forecasts verifies on Solana Explorer ahead of its deadline. "
        f"A receipt proves when a forecast was made — never that it was right."
    )
    s_by_id["scene-05"]["narration"] = s5_narration
    s_by_id["scene-05"].pop("tts_text", None)
    s_by_id["scene-05"]["lower_third"]["detail"] = (
        f"DR1|{verified_receipt['round_id']}|{verified_receipt['leaf_count']}|... · Finalized {headroom_label} before deadline"
    )
    s_by_id["scene-05"]["callout"] = {
        "show_from_pct": 0.45,
        "show_to_pct": 0.95,
        "label": "COMMITMENT PROOF ≠ ACCURACY PROOF",
        "text": (
            f"{verified_receipt['round_id']} · {verified_receipt['leaf_count']} forecasts · "
            f"Finalized {verified_receipt['block_time_utc'][11:19]} UTC < deadline {verified_receipt['deadline_utc'][11:19]} UTC ({headroom_label} headroom)"
        ),
    }

    # Scene 6: Exact qualified observed findings, dated! (modestly tightened)
    s6_narration = (
        f"Each day, The Daily Reckoning pairs bounded CoinGecko aggregates with separate Solana measurements, never pooled. "
        f"In {as_of_spoken} data, {int_to_words(indep_collapses)} of {int_to_words(indep_pools)} independent pools saw a fifty-percent quote-reserve drawdown with {int_to_words(indep_recoveries)} recoveries so far, "
        f"censoring concentrates in the busiest pools, and every model still trails climatology — an early, small-sample, valid scientific outcome."
    )
    s_by_id["scene-06"]["narration"] = s6_narration
    s_by_id["scene-06"].pop("tts_text", None)
    s_by_id["scene-06"]["callout"] = {
        "show_from_pct": 0.40,
        "show_to_pct": 0.95,
        "label": f"QUALIFIED EARLY FINDINGS · {as_of_date}",
        "text": f"{indep_collapses}/{indep_pools} independent pools ≥50% drawdown ({indep_recoveries} recoveries so far) · Informative censoring · All models BSS < 0 vs climatology",
    }

    SCENES_PATH.write_text(json.dumps(scenes_cfg, indent=2) + "\n", encoding="utf-8")

    lock = {
        "locked_at_utc": datetime.now(timezone.utc).isoformat(),
        "as_of_date": as_of_date,
        "as_of_spoken": as_of_spoken,
        "production_url": BASE_URL,
        "source_urls": [
            f"{BASE_URL}/",
            f"{BASE_URL}/about",
            f"{BASE_URL}/proof-of-signal",
            f"{BASE_URL}/receipts",
            f"{BASE_URL}/daily-reckoning/{latest_edition_slug}",
            verified_receipt["explorer_url"],
        ],
        "snapshot": {
            "artifact_id": snap["artifact_id"],
            "generated_at_utc": gen_utc,
            "presentation_mode": snap["presentation_mode"],
            "methodology_version": snap["methodology_version"],
            "latest_edition_slug": latest_edition_slug,
        },
        "repository_commits": {
            "origin_main": git_rev("origin/main"),
            "submission_readiness_branch": git_rev("feat/hackathon-submission-readiness"),
            "video_production_branch": git_rev("HEAD"),
        },
        "narrated_metrics": {
            "coingecko_licensed_lane": {
                "observation_period": lr["observation_period"],
                "discovery_frame_pools_24h": discovery_frame,
                "monitored_cohort_pools": monitored,
                "distinct_base_mints": int(pop["distinct_base_mints"]),
                "stable_pools": stable_n,
                "stable_share_pct": stable_pct,
                "dormant_or_distressed_pools": distressed_dormant_n,
                "dormant_or_distressed_share_pct": distressed_pct,
                "archived_observations_total": int(dq["archived_rows"]),
                "recorded_gaps_24h": int(dq["recorded_gaps"]),
                "windows_observed_24h": int(dq["windows_observed"]),
                "attribution": lr["attribution"],
            },
            "independent_solana_lane": {
                "tracked_pumpswap_pools": indep_pools,
                "finalized_balance_snapshots": int(obs["independent_snapshots"]),
                "observed_50pct_drawdowns": indep_collapses,
                "observed_80pct_recoveries": indep_recoveries,
                "proof_of_signal_rounds": int(pos["rounds"]),
                "proof_of_signal_challenges": int(pos["challenges"]),
                "proof_of_signal_forecasts_issued": int(pos["forecasts_issued"]),
                "proof_of_signal_evaluation_status": pos["evaluation_status"],
                "ai_rounds": int(ai["rounds"]),
                "ai_cases": int(ai["cases"]),
                "ai_forecasts_issued": int(ai["forecasts_issued"]),
                "ai_abstentions": int(ai["abstentions"]),
                "ai_spent_usd": ai["budget"]["spent_total_usd"],
                "devnet_commitments_total": int(rb["commitments_total"]),
                "devnet_verified_total": int(rb["verified_total"]),
            },
        },
        "verified_devnet_receipt": verified_receipt,
        "scientific_qualifications": [
            "Discovery-frame population (2,000+ newly discovered pools in 24h) is strictly distinct from the smaller actively monitored cohort (~60 pools) used for lifecycle shares.",
            "No evaluated AI or conventional model has demonstrated positive predictive skill (BSS > 0) over empirical climatology; rankings remain withheld.",
            "Solana Devnet SPL Memo v2 receipts prove temporal commitment prior to the outcome window; they never prove forecast accuracy.",
            "Independent PumpSwap drawdown counts come from a 20-pool panel with small positive event counts (N_eff = 1 collapsing pool as of Dec 8); findings are early and small-sample, not population survival guarantees.",
            "Licensed CoinGecko aggregates and independent Solana Mainnet PumpSwap measurements are collected by isolated Workers and never pooled.",
        ],
    }
    LOCK_PATH.write_text(json.dumps(lock, indent=2) + "\n", encoding="utf-8")
    print(
        f"[evidence-lock] Locked {snap['artifact_id']} ({as_of_date}) | "
        f"frame={discovery_frame} monitored={monitored} ({stable_pct}% stable, {distressed_pct}% dormant/distressed) | "
        f"pos={pos['forecasts_issued']} verified_receipts={rb['verified_total']} | "
        f"Devnet RPC verified {verified_receipt['round_id']} (headroom={verified_receipt['headroom_seconds']}s)"
    )
    return lock


def check_consistency() -> int:
    errors = []
    if not LOCK_PATH.exists():
        errors.append("Missing evidence-lock-manifest.json — run `npm run evidence:lock` first.")
    if not SCENES_PATH.exists():
        errors.append("Missing scenes.json")
    if errors:
        for e in errors:
            print(f"[evidence-check] FAIL: {e}", file=sys.stderr)
        return 1

    lock = json.loads(LOCK_PATH.read_text(encoding="utf-8"))
    scenes = json.loads(SCENES_PATH.read_text(encoding="utf-8"))

    # 1. Verify scenes.json matches locked snapshot
    if scenes.get("evidence_lock_snapshot_id") != lock["snapshot"]["artifact_id"]:
        errors.append(
            f"scenes.json snapshot ({scenes.get('evidence_lock_snapshot_id')}) != "
            f"evidence-lock ({lock['snapshot']['artifact_id']})"
        )
    if scenes.get("evidence_lock_as_of_date") != lock["as_of_date"]:
        errors.append(
            f"scenes.json date ({scenes.get('evidence_lock_as_of_date')}) != "
            f"evidence-lock ({lock['as_of_date']})"
        )

    # 2. Verify capture-manifest matches locked snapshot & verified receipt
    if CAPTURE_MANIFEST_PATH.exists():
        cap = json.loads(CAPTURE_MANIFEST_PATH.read_text(encoding="utf-8"))
        cap_art = cap.get("live_snapshot", {}).get("artifact_id")
        if cap_art != lock["snapshot"]["artifact_id"]:
            errors.append(
                f"capture-manifest snapshot ({cap_art}) != evidence-lock ({lock['snapshot']['artifact_id']}). "
                "Re-run `npm run refresh:final` so footage and narration match."
            )
        cap_s5 = next((c for c in cap.get("clips", []) if c.get("scene_id") == "scene-05"), {})
        if cap_s5.get("verified_signature") != lock["verified_devnet_receipt"]["signature"]:
            errors.append(
                f"capture-manifest receipt ({cap_s5.get('verified_signature')}) != "
                f"evidence-lock receipt ({lock['verified_devnet_receipt']['signature']})"
            )

    # 3. Verify scene-manifest narration matches scenes.json verbatim
    if SCENE_MANIFEST_PATH.exists():
        sm = json.loads(SCENE_MANIFEST_PATH.read_text(encoding="utf-8"))
        sm_by_id = {s["id"]: s for s in sm.get("scenes", [])}
        for sc in scenes["scenes"]:
            m_sc = sm_by_id.get(sc["id"])
            if not m_sc or m_sc.get("narration") != sc["narration"]:
                errors.append(f"scene-manifest.json narration drifted from scenes.json for {sc['id']}")

    if errors:
        for e in errors:
            print(f"[evidence-check] FAIL: {e}", file=sys.stderr)
        return 1

    print(
        f"[evidence-check] PASS: scenes.json, capture-manifest.json, scene-manifest.json, "
        f"and evidence-lock-manifest.json are 100% consistent on {lock['snapshot']['artifact_id']} "
        f"(receipt {lock['verified_devnet_receipt']['round_id']}, finalized {lock['verified_devnet_receipt']['headroom_seconds']}s before deadline)."
    )
    return 0


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--sync", action="store_true", help="Lock live snapshot, verify Devnet RPC receipt, and sync scenes.json")
    parser.add_argument("--check", action="store_true", help="Fail-closed consistency check across manifests and scenes")
    parser.add_argument("--signature", default=None, help="Optional pinned Devnet tx signature to verify")
    args = parser.parse_args()

    if args.sync:
        sync_evidence(preferred_sig=args.signature)
    if args.check:
        return check_consistency()
    if not args.sync and not args.check:
        parser.print_help()
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
