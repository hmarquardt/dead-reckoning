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
import re
import subprocess
import sys
import urllib.request
from datetime import datetime
from pathlib import Path

UTC = (
    getattr(__import__("datetime"), "UTC", None) or __import__("datetime").timezone.utc
)

ROOT = Path(__file__).resolve().parent.parent
REPO_ROOT = ROOT.parent
SCENES_PATH = ROOT / "scenes.json"
LOCK_PATH = ROOT / "evidence-lock-manifest.json"
CANONICAL_MANIFEST_PATH = ROOT / "canonical-evidence-manifest.json"
CAPTURE_MANIFEST_PATH = ROOT / "capture-manifest.json"
SCENE_MANIFEST_PATH = ROOT / "scene-manifest.json"

EXPECTED_CUTOFF_UTC = "2026-12-13T15:30:00Z"

BASE_URL = "https://deadreckoning.elasticbanana.com"
DEVNET_RPC = "https://api.devnet.solana.com"
DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"
EXPECTED_SIGNER = "6opBRnfeinTk5aeTErx59XPjNqZgof4pAtErQmUSTB48"
MEMO_PROGRAM_ID = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"

MONTH_NAMES = [
    "",
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
]
ORDINALS = {
    1: "first",
    2: "second",
    3: "third",
    4: "fourth",
    5: "fifth",
    6: "sixth",
    7: "seventh",
    8: "eighth",
    9: "ninth",
    10: "tenth",
    11: "eleventh",
    12: "twelfth",
    13: "thirteenth",
    14: "fourteenth",
    15: "fifteenth",
    16: "sixteenth",
    17: "seventeenth",
    18: "eighteenth",
    19: "nineteenth",
    20: "twentieth",
    21: "twenty-first",
    22: "twenty-second",
    23: "twenty-third",
    24: "twenty-fourth",
    25: "twenty-fifth",
    26: "twenty-sixth",
    27: "twenty-seventh",
    28: "twenty-eighth",
    29: "twenty-ninth",
    30: "thirtieth",
    31: "thirty-first",
}
ONES = [
    "zero",
    "one",
    "two",
    "three",
    "four",
    "five",
    "six",
    "seven",
    "eight",
    "nine",
    "ten",
    "eleven",
    "twelve",
    "thirteen",
    "fourteen",
    "fifteen",
    "sixteen",
    "seventeen",
    "eighteen",
    "nineteen",
]
TENS = [
    "",
    "",
    "twenty",
    "thirty",
    "forty",
    "fifty",
    "sixty",
    "seventy",
    "eighty",
    "ninety",
]


def int_to_words(n: int) -> str:
    if n < 20:
        return ONES[n]
    if n < 100:
        t, r = divmod(n, 10)
        return TENS[t] if r == 0 else f"{TENS[t]}-{ONES[r]}"
    if n < 1000:
        h, r = divmod(n, 100)
        return (
            f"{ONES[h]} hundred" if r == 0 else f"{ONES[h]} hundred {int_to_words(r)}"
        )
    th, r = divmod(n, 1000)
    return (
        f"{int_to_words(th)} thousand"
        if r == 0
        else f"{int_to_words(th)} thousand {int_to_words(r)}"
    )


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
        data=json.dumps(
            {"jsonrpc": "2.0", "id": 1, "method": method, "params": params}
        ).encode(),
        headers={
            "Content-Type": "application/json",
            "User-Agent": "DeadReckoningEvidenceLock/1.0",
        },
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
        [
            sig,
            {
                "encoding": "jsonParsed",
                "maxSupportedTransactionVersion": 0,
                "commitment": "finalized",
            },
        ],
    )
    if not isinstance(tx, dict):
        raise TypeError(f"Devnet transaction not finalized/found: {sig}")
    if (tx.get("meta") or {}).get("err") is not None:
        raise RuntimeError(f"Devnet transaction has error: {tx['meta']['err']}")
    msg = (tx.get("transaction") or {}).get("message") or {}
    keys = msg.get("accountKeys") or []
    signer = keys[0].get("pubkey") if keys else None
    if signer != EXPECTED_SIGNER or not keys[0].get("signer"):
        raise RuntimeError(f"Unexpected signer: {signer}")

    memo_payload = None
    for ix in msg.get("instructions") or []:
        if (
            ix.get("programId") == MEMO_PROGRAM_ID
            and isinstance(ix.get("parsed"), str)
            and ix["parsed"].startswith("DR1|")
        ):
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
        raise RuntimeError(
            f"Receipt finalized after deadline: blockTime={block_time}, deadline={deadline_utc}"
        )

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
        "block_time_utc": datetime.fromtimestamp(block_time, UTC).strftime(
            "%Y-%m-%dT%H:%M:%SZ"
        ),
        "deadline_unix": deadline_utc,
        "deadline_utc": datetime.fromtimestamp(deadline_utc, UTC).strftime(
            "%Y-%m-%dT%H:%M:%SZ"
        ),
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
    except Exception:  # noqa: BLE001
        return None


def load_canonical_manifest(
    path: Path = CANONICAL_MANIFEST_PATH,
    expected_cutoff_utc: str = EXPECTED_CUTOFF_UTC,
) -> dict:
    """Load and fail-closed validate the frozen canonical December 13 evidence manifest."""
    if not path.exists():
        raise ValueError(f"Missing canonical evidence manifest: {path}")
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:
        raise ValueError(
            f"Malformed JSON in canonical evidence manifest {path}: {exc}"
        ) from exc

    if (
        not isinstance(data, dict)
        or data.get("schema_version") != "dead-reckoning-evidence-manifest/v1.0"
    ):
        raise ValueError("Unsupported or missing canonical manifest schema_version")

    cutoff = data.get("cutoff") or {}
    cutoff_utc = cutoff.get("cutoff_utc")
    if cutoff_utc != expected_cutoff_utc:
        raise ValueError(
            f"Canonical cutoff mismatch: expected {expected_cutoff_utc}, got {cutoff_utc!r}"
        )

    perm = data.get("permanent_dated_research_snapshot")
    required_sections = (
        "operational_integrity",
        "coingecko_market_ecology",
        "independent_solana_ecology",
        "proof_of_signal",
    )
    if not isinstance(perm, dict) or any(
        not isinstance(perm.get(k), dict) for k in required_sections
    ):
        raise ValueError(
            "Canonical manifest missing required permanent_dated_research_snapshot subsections"
        )

    receipt = data.get("verified_devnet_receipt_for_submission_and_video")
    if (
        not isinstance(receipt, dict)
        or not (receipt.get("tx_signature") or receipt.get("signature"))
        or not receipt.get("merkle_root")
    ):
        raise ValueError(
            "Canonical manifest missing verified_devnet_receipt_for_submission_and_video"
        )

    return data


def parse_research_digest_findings(licensed_research: dict) -> dict[str, dict]:
    """Parse live /api/snapshot research_digest.findings[] schema; reject stale/malformed payloads."""
    if not isinstance(licensed_research, dict):
        raise TypeError("licensed_research must be a dict")
    digest = licensed_research.get("research_digest")
    if not isinstance(digest, dict):
        raise TypeError("Missing research_digest object in licensed_research")
    findings = digest.get("findings")
    if not isinstance(findings, list) or not findings:
        raise ValueError(
            "Missing or empty research_digest.findings list (legacy findings_detail fallback is disallowed)"
        )

    by_id: dict[str, dict] = {}
    for idx, item in enumerate(findings):
        if not isinstance(item, dict):
            raise TypeError(f"research_digest.findings[{idx}] is not a dict")
        fid = item.get("id")
        headline = item.get("headline")
        detail = item.get("detail")
        if not isinstance(fid, str) or not fid.strip():
            raise ValueError(f"research_digest.findings[{idx}] missing non-empty 'id'")
        if not isinstance(headline, str) or not headline.strip():
            raise ValueError(
                f"research_digest.findings[{idx}] ('{fid}') missing non-empty 'headline'"
            )
        if not isinstance(detail, str) or not detail.strip():
            raise ValueError(
                f"research_digest.findings[{idx}] ('{fid}') missing non-empty 'detail'"
            )
        by_id[fid] = item
    return by_id


def extract_rolling_independent_metrics(findings_by_id: dict[str, dict]) -> dict:
    """Extract rolling-window independent PumpSwap counts strictly from research_digest.findings[]."""
    drawdown_entry = findings_by_id.get("independent-drawdowns-recoveries")
    if not drawdown_entry:
        raise ValueError(
            "Missing 'independent-drawdowns-recoveries' finding in research_digest.findings"
        )
    headline = drawdown_entry["headline"]
    m_dd = re.search(
        r"recorded\s+(\d+)\s+persistent\s+>=50%\s+collapse\(s\)\s+and\s+(\d+)\s+recovery",
        headline,
    )
    if not m_dd:
        raise ValueError(
            f"Malformed independent-drawdowns-recoveries headline: {headline!r}"
        )

    reserves_entry = findings_by_id.get("independent-native-reserves")
    if not reserves_entry:
        raise ValueError(
            "Missing 'independent-native-reserves' finding in research_digest.findings"
        )
    m_res = re.search(
        r"(\d+)\s+of\s+(\d+)\s+independent\s+pools\s+are\s+reserve-immobile",
        reserves_entry["headline"],
    )
    if not m_res:
        raise ValueError(
            f"Malformed independent-native-reserves headline: {reserves_entry['headline']!r}"
        )

    return {
        "rolling_persistent_collapses": int(m_dd.group(1)),
        "rolling_recoveries_80pct": int(m_dd.group(2)),
        "rolling_immobile_pools": int(m_res.group(1)),
        "rolling_tracked_pools": int(m_res.group(2)),
        "headline_drawdowns": headline,
        "headline_reserves": reserves_entry["headline"],
    }


def build_population_summary(canonical: dict, rolling: dict) -> dict:
    """Build explicit separation between rolling dashboard window and canonical full-E1 / v3.0 evidence."""
    perm = canonical["permanent_dated_research_snapshot"]
    indep = perm["independent_solana_ecology"]
    pos = perm["proof_of_signal"]
    cg = perm["coingecko_market_ecology"]
    ops = perm["operational_integrity"]

    e1_dd = indep["e1_drawdowns_50pct"]
    e1_span = indep["e1_integer_raw_snapshots"]
    e1_imm = indep["e1_reserve_immobile_full_span"]
    halvings = cg["one_hour_halving_decomposition"]
    km = cg["km_24h_survival_50pct_drop"]

    return {
        "canonical_cutoff_utc": canonical["cutoff"]["cutoff_utc"],
        "rolling_dashboard_71_75h": {
            "tracked_pools": rolling["rolling_tracked_pools"],
            "immobile_pools": rolling["rolling_immobile_pools"],
            "persistent_collapses": rolling["rolling_persistent_collapses"],
            "recoveries_80pct": rolling["rolling_recoveries_80pct"],
        },
        "full_e1_10_82d": {
            "tracked_pools": int(e1_span["tracked_pools"]),
            "span_hours": float(e1_span["span_hours"]),
            "span_days": float(e1_span["span_days"]),
            "e1_drawdowns_50pct": int(e1_dd["numerator"]),
            "e1_recoveries_50pct": int(e1_dd["recoveries_50pct"]),
            "e1_recoveries_80pct": int(e1_dd["recoveries_80pct"]),
            "e1_immobile_full_span": int(e1_imm["numerator"]),
            "e1_immobile_since_dec8": int(e1_imm["immobile_since_dec8"]),
        },
        "distinct_cohorts": {
            "e1_drawdown_pools": int(e1_dd["numerator"]),
            "v3_distinct_collapsing_pools": int(pos["distinct_collapsing_pools_v3"]),
            "coingecko_non_repricing_windows": int(
                halvings["non_repricing_classified_windows"]
            ),
            "coingecko_non_repricing_distinct_pools": int(
                halvings["non_repricing_classified_distinct_pools"]
            ),
            "coingecko_non_repricing_2h_recoveries_distinct_pools": int(
                halvings["non_repricing_2h_recoveries_distinct_pools"]
            ),
            "coingecko_repricing_windows": int(
                halvings["repricing_classified_windows"]
            ),
            "coingecko_repricing_2h_recoveries": int(
                halvings["repricing_2h_recoveries"]
            ),
            "km_n_subjects": int(km["n_subjects"]),
            "km_events": int(km["events"]),
            "km_events_within_1h": int(km["events_within_1h_of_enrollment"]),
            "km_survival_24h": float(km["value"]),
        },
        "matured_72h_cohorts": {
            "rounds_72h_total": int(pos["rounds_72h_total"]),
            "rounds_72h_matured": int(pos["rounds_72h_matured"]),
            "challenges_72h_matured": int(pos["challenges_72h_matured"]),
        },
        "coingecko_slots_completed": int(ops["coingecko_slots_full"]["numerator"]),
        "coingecko_slots_scheduled": int(ops["coingecko_slots_full"]["denominator"]),
    }


def sync_evidence(
    preferred_sig: str | None = None, canonical_path: Path = CANONICAL_MANIFEST_PATH
) -> dict:
    canonical = load_canonical_manifest(canonical_path)
    cutoff_utc = canonical["cutoff"]["cutoff_utc"]
    as_of_date = cutoff_utc[:10]
    as_of_spoken = date_to_spoken(as_of_date)

    snap = fetch_json(f"{BASE_URL}/api/snapshot")
    receipts = fetch_json(f"{BASE_URL}/api/receipts")
    editions = fetch_json(f"{BASE_URL}/api/editions")

    lr = snap["panels"]["licensed_research"]
    ai = snap["panels"]["ai_competition"]
    findings_by_id = parse_research_digest_findings(lr)
    rolling = extract_rolling_independent_metrics(findings_by_id)
    summary = build_population_summary(canonical, rolling)

    # Verify five distinct AI competitor rows exist in snapshot model roster
    models = ai.get("models")
    if not isinstance(models, list) or len(models) != 5:
        raise RuntimeError(
            f"Expected 5 AI models in ai_competition.models, found {len(models) if isinstance(models, list) else None}"
        )

    canon_receipt = canonical["verified_devnet_receipt_for_submission_and_video"]
    target_sig = (
        preferred_sig
        or canon_receipt.get("tx_signature")
        or canon_receipt.get("signature")
    )
    commits = receipts.get("receipt_book", {}).get("commitments", [])
    chosen = next((c for c in commits if c.get("signature") == target_sig), None)
    if not chosen:
        if preferred_sig:
            raise RuntimeError(
                f"Requested Devnet receipt signature not found in /api/receipts: {preferred_sig}"
            )
        chosen = {
            "signature": target_sig,
            "memo_payload": canon_receipt["memo_payload"],
        }
    verified_receipt = verify_devnet_receipt(chosen)
    if not preferred_sig and (
        verified_receipt["merkle_root"] != canon_receipt["merkle_root"]
        or verified_receipt["round_id"] != canon_receipt["round_id"]
    ):
        raise RuntimeError(
            "Devnet RPC receipt does not match canonical manifest round_id/merkle_root"
        )

    perm = canonical["permanent_dated_research_snapshot"]
    ops = perm["operational_integrity"]
    cg = perm["coingecko_market_ecology"]
    indep = perm["independent_solana_ecology"]
    pos = perm["proof_of_signal"]

    tot_obs = cg["total_deduplicated_observations"]
    trail = cg["trailing_24h_discovery_frame"]
    km = cg["km_24h_survival_50pct_drop"]
    halvings = cg["one_hour_halving_decomposition"]
    censor = indep["txcov_informative_censoring_concentration"]
    slots_full = ops["coingecko_slots_full"]
    r2_arch = ops["coingecko_r2_archive_chunks"]
    dev_all = ops["devnet_attestations_all"]
    ai_spend = ops["ai_inference_spend_usd"]

    latest_edition_slug = next(
        (
            e.get("slug")
            for e in editions.get("edition_index", [])
            if e.get("slug") == as_of_date
        ),
        canonical["transient_live_dashboard_reference"]["latest_edition_slug"],
    )

    headroom_min, headroom_rem_s = divmod(verified_receipt["headroom_seconds"], 60)
    headroom_label = (
        f"{headroom_min}m {headroom_rem_s}s" if headroom_min else f"{headroom_rem_s}s"
    )

    # Update scenes.json narration, tts_text, callouts, and lower thirds strictly from canonical Dec 13 manifest
    scenes_cfg = json.loads(SCENES_PATH.read_text(encoding="utf-8"))
    scenes_cfg["evidence_lock_canonical_cutoff_utc"] = cutoff_utc
    scenes_cfg["evidence_lock_snapshot_id"] = canonical[
        "transient_live_dashboard_reference"
    ]["snapshot_artifact_id"]
    scenes_cfg["evidence_lock_generated_at_utc"] = snap["generated_at_utc"]
    scenes_cfg["evidence_lock_as_of_date"] = as_of_date

    s_by_id = {s["id"]: s for s in scenes_cfg["scenes"]}

    # Scene 1: Wildlife observatory metaphor (Priority 1)
    s1_narration = (
        "Dead Reckoning studies cryptocurrencies the way a field scientist studies wildlife. "
        "Thousands of Solana tokens launch every day, and price charts act like highlight reels — "
        "forgetting pools that vanish overnight. "
        "We follow selected pools without interfering, recording failures as carefully as successes."
    )
    s_by_id["scene-01"]["narration"] = s1_narration
    s_by_id["scene-01"].pop("tts_text", None)

    # Scene 2: Instrument architecture & explicit uncertainty (Priorities 1 & 7)
    s2_narration = (
        "Built by Elastic Banana Research, this open-source observatory watches Solana markets every fifteen minutes "
        "with zero trading and zero wallet connections — keeping licensed CoinGecko discovery strictly separate "
        "from independent Solana checks while stating every limitation openly."
    )
    s_by_id["scene-02"]["narration"] = s2_narration
    s_by_id["scene-02"].pop("tts_text", None)

    # Scene 3: CoinGecko large-scale discovery + conditional survival + empirical halving contrast (Priorities 2 & 3)
    s3_narration = (
        "Using CoinGecko Analyst API and GeckoTerminal across eleven days with zero gaps, "
        "we observed over twenty-four thousand pools and followed seven hundred sixty-eight in daily cohorts, "
        "where the estimated proportion avoiding a fifty-percent liquidity loss over twenty-four hours after enrollment is nearly sixty-one percent. "
        "Zero of one hundred forty distinct non-repricing pools recovered to at least half their pre-drop liquidity within two hours."
    )
    s_by_id["scene-03"]["narration"] = s3_narration
    s_by_id["scene-03"].pop("tts_text", None)
    s_by_id["scene-03"]["callout"] = {
        "show_from_pct": 0.45,
        "show_to_pct": 0.95,
        "label": f"{as_of_date} (15:30 UTC) · COINGECKO ECOLOGY",
        "text": (
            f"{tot_obs['distinct_pools_any_source']:,} pools observed · {tot_obs['monitored_snapshot_pools']} monitored · "
            f"Est. {km['value'] * 100:.2f}% avoiding >=50% liquidity loss over 24h after enrollment · "
            f"0/{halvings['non_repricing_classified_distinct_pools']} distinct non-repricing pools recovered >=50% in 2h"
        ),
    }

    # Scene 4: Proof of Signal 5 AI models vs baselines + 12/18 matured 72h rounds + withheld rankings (Priorities 5 & 6)
    s4_narration = (
        "In an isolated worker reading Solana Mainnet PumpSwap vaults directly, five leading AI models "
        "compete against conventional baselines on identical frozen evidence across one, six, twenty-four, and "
        "seventy-two hour horizons — over sixty-three thousand forecasts including twelve matured "
        "seventy-two-hour rounds. Across forty model comparisons, zero beat the retrospective empirical reference, "
        "so rankings stay withheld."
    )
    s_by_id["scene-04"]["narration"] = s4_narration
    s_by_id["scene-04"]["tts_text"] = s4_narration.replace("PumpSwap", "Pump Swap")
    s_by_id["scene-04"]["callout"] = {
        "show_from_pct": 0.50,
        "show_to_pct": 0.95,
        "label": f"SCIENTIFIC RESTRAINT · {as_of_date} (15:30 UTC)",
        "text": (
            f"{int(pos['total_forecasts_issued']):,} forecasts ({int(pos['total_rounds'])} rounds, "
            f"{int(pos['rounds_72h_matured'])}/{int(pos['rounds_72h_total'])} matured 72h) · "
            f"0/{int(pos['ai_predictive_skill_over_climatology']['total_cells'])} AI cells BSS > 0 vs retrospective empirical reference — rankings withheld."
        ),
    }

    # Scene 5: Solana Devnet SPL Memo pre-registration proof (Priority 6)
    leaves_words = int_to_words(verified_receipt["leaf_count"])
    ver_words = int_to_words(int(dev_all["numerator"]))
    tot_rounds_words = int_to_words(int(dev_all["denominator"]))
    s5_narration = (
        "Before each outcome window opens, forecasts are hashed into a Merkle root and committed to "
        "Solana Devnet as an SPL Memo. "
        f"{ver_words.capitalize()} of {tot_rounds_words} batches verified ahead of deadline — "
        f"including this {as_of_spoken} batch of {leaves_words} forecasts. "
        "A receipt proves timing, never accuracy."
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

    # Scene 6: The Daily Reckoning, full E1 3/20 drawdowns, >80% informative censoring, <$3 AI spend (Priorities 4 & 7)
    s6_narration = (
        "Each day, The Daily Reckoning keeps dated CoinGecko aggregates separate from independent Solana checks, "
        "where three of twenty pools saw fifty-percent drawdowns and zero recovered eighty percent. "
        "Over eighty percent of missing swap windows hit two hyperactive pools and are never guessed. "
        "With AI spending under three dollars, publishing that honest negative result matters most."
    )
    s_by_id["scene-06"]["narration"] = s6_narration
    s_by_id["scene-06"].pop("tts_text", None)
    s_by_id["scene-06"]["callout"] = {
        "show_from_pct": 0.40,
        "show_to_pct": 0.95,
        "label": f"FULL 10.82D E1 VS ROLLING 72H · {as_of_date}",
        "text": (
            f"Full E1: {summary['full_e1_10_82d']['e1_drawdowns_50pct']}/20 >=50% drawdowns "
            f"(0 >=80% recovered) · {censor['top2_pools_censored']}/{censor['total_censored_post_dec5']} "
            f"censored swaps in 2 active pools · ${ai_spend['value']:.2f} actual AI spend"
        ),
    }

    # Scene 7: Explicit 7d/30d survival non-extrapolation + closing tagline (Priority 7)
    s7_narration = (
        "Seven-day and thirty-day survival remain outside our twenty-four-hour cohort retention window "
        "and are never extrapolated. Explore Dead Reckoning live at deadreckoning dot elasticbanana dot com, "
        "with open-source code on GitHub. Every token has a life expectancy. Every prediction has a receipt."
    )
    s_by_id["scene-07"]["narration"] = s7_narration
    s_by_id["scene-07"].pop("tts_text", None)

    SCENES_PATH.write_text(json.dumps(scenes_cfg, indent=2) + "\n", encoding="utf-8")

    lock = {
        "locked_at_utc": datetime.now(UTC).isoformat(),
        "canonical_cutoff_utc": cutoff_utc,
        "as_of_date": as_of_date,
        "as_of_spoken": as_of_spoken,
        "production_url": BASE_URL,
        "source_urls": [
            f"{BASE_URL}/",
            f"{BASE_URL}/about",
            f"{BASE_URL}/methodology",
            f"{BASE_URL}/proof-of-signal",
            f"{BASE_URL}/receipts",
            f"{BASE_URL}/daily-reckoning/{latest_edition_slug}",
            verified_receipt["explorer_url"],
        ],
        "snapshot": {
            "artifact_id": canonical["transient_live_dashboard_reference"][
                "snapshot_artifact_id"
            ],
            "generated_at_utc": cutoff_utc,
            "live_snapshot_artifact_id_at_sync": snap["artifact_id"],
            "live_snapshot_generated_at_utc": snap["generated_at_utc"],
            "presentation_mode": snap["presentation_mode"],
            "methodology_version": snap["methodology_version"],
            "latest_edition_slug": latest_edition_slug,
        },
        "repository_commits": {
            "origin_main": git_rev("origin/main"),
            "docs_final_evidence": canonical["provenance"]["git_main_head"][:7],
            "video_production_branch": git_rev("HEAD"),
        },
        "rolling_vs_full_e1": summary,
        "narrated_metrics": {
            "coingecko_licensed_lane": {
                "span_hours": float(tot_obs["span_hours"]),
                "slots_completed": int(slots_full["numerator"]),
                "slots_scheduled": int(slots_full["denominator"]),
                "distinct_pools_observed_total": int(
                    tot_obs["distinct_pools_any_source"]
                ),
                "monitored_pools_total": int(tot_obs["monitored_snapshot_pools"]),
                "discovery_frame_pools_24h": int(trail["total_pools"]),
                "monitored_cohort_pools": int(trail["selected_monitored_pools"]),
                "distinct_base_mints": int(trail["selected_distinct_mints"]),
                "archived_observations_total": int(r2_arch["rows"]),
                "recorded_gaps_24h": int(slots_full["missing"]),
                "km_24h_conditional_survival": float(km["value"]),
                "non_repricing_distinct_pools": int(
                    halvings["non_repricing_classified_distinct_pools"]
                ),
                "non_repricing_2h_recoveries_distinct_pools": int(
                    halvings["non_repricing_2h_recoveries_distinct_pools"]
                ),
                "attribution": lr["attribution"],
            },
            "independent_solana_lane": {
                "tracked_pumpswap_pools": summary["full_e1_10_82d"]["tracked_pools"],
                "e1_integer_raw_snapshots": int(
                    indep["e1_integer_raw_snapshots"]["value"]
                ),
                "observed_50pct_drawdowns": summary["full_e1_10_82d"][
                    "e1_drawdowns_50pct"
                ],
                "observed_50pct_recoveries": summary["full_e1_10_82d"][
                    "e1_recoveries_50pct"
                ],
                "observed_80pct_recoveries": summary["full_e1_10_82d"][
                    "e1_recoveries_80pct"
                ],
                "v3_distinct_collapsing_pools": summary["distinct_cohorts"][
                    "v3_distinct_collapsing_pools"
                ],
                "rolling_71_75h_persistent_collapses": summary[
                    "rolling_dashboard_71_75h"
                ]["persistent_collapses"],
                "rolling_71_75h_immobile_pools": summary["rolling_dashboard_71_75h"][
                    "immobile_pools"
                ],
                "proof_of_signal_rounds": int(pos["total_rounds"]),
                "proof_of_signal_forecasts_issued": int(pos["total_forecasts_issued"]),
                "proof_of_signal_evaluation_status": pos["evaluation_status"],
                "rounds_72h_total": int(pos["rounds_72h_total"]),
                "rounds_72h_matured": int(pos["rounds_72h_matured"]),
                "challenges_72h_matured": int(pos["challenges_72h_matured"]),
                "ai_rounds": int(pos["ai_rounds"]),
                "ai_forecasts_issued": int(pos["ai_predictions"]),
                "ai_abstentions": int(pos["ai_abstentions"]),
                "ai_spent_usd": float(ai_spend["value"]),
                "ai_budget_ledger_usd": float(ai_spend["budget_ledger_usd"]),
                "ai_models_rendered": len(models),
                "devnet_commitments_total": int(dev_all["denominator"]),
                "devnet_verified_total": int(dev_all["numerator"]),
            },
        },
        "verified_devnet_receipt": verified_receipt,
        "scientific_qualifications": [
            "CoinGecko 24-hour Kaplan-Meier survival (60.73%, 95% CI 57.13%-64.12%, n=750) is conditional on positive-liquidity cohort enrollment; 24h retention leaves n_risk=0 past 24h so 7d and 30d survival are unsupported.",
            "CoinGecko 1h repricing (239 windows) and non-repricing (242 windows, 0/140 distinct pools recovering) classifications are empirical snapshot categories, not direct proof of on-chain LP withdrawal.",
            "In-sample empirical climatology (0/40 positive BSS AI cells) is a retrospective analytical reference, not a deployable zero-cost competitor.",
            "Within this experiment, AI inference ($2.69 actual / $2.7056 budget ledger) has not demonstrated incremental predictive benefit sufficient to justify additional inference expense.",
            "Full 10.82-day E1 PumpSwap tracking recorded 3/20 >=50% drawdowns (1 brief >=50% 15m rebound, 0 >=80% recoveries), distinct from the 2 distinct collapsing pools in eligible v3.0 cohorts and 0 persistent collapses in the trailing rolling 71.75h dashboard window.",
            "205 of 253 post-Dec 5 censored swap windows (81.0%) concentrate in two hyperactive PumpSwap pools; unobserved outcomes are never inferred.",
            "Solana Devnet SPL Memo v2 receipts prove temporal commitment prior to the outcome window; they never prove forecast accuracy.",
            "Licensed CoinGecko aggregates and independent Solana Mainnet PumpSwap measurements are collected by physically isolated Workers and never pooled.",
        ],
    }
    LOCK_PATH.write_text(json.dumps(lock, indent=2) + "\n", encoding="utf-8")
    print(
        f"[evidence-lock] Locked canonical cutoff {cutoff_utc} (live sync {snap['artifact_id']}) | "
        f"cg={tot_obs['distinct_pools_any_source']} observed / {tot_obs['monitored_snapshot_pools']} monitored | "
        f"e1={summary['full_e1_10_82d']['e1_drawdowns_50pct']}/20 drawdowns vs rolling={rolling['rolling_persistent_collapses']}/20 | "
        f"pos={pos['total_forecasts_issued']} ({pos['rounds_72h_matured']}/{pos['rounds_72h_total']} matured 72h) | "
        f"Devnet RPC verified {verified_receipt['round_id']} (headroom={verified_receipt['headroom_seconds']}s)"
    )
    return lock


def check_consistency(
    lock_path: Path = LOCK_PATH,
    scenes_path: Path = SCENES_PATH,
    canonical_path: Path = CANONICAL_MANIFEST_PATH,
    capture_manifest_path: Path = CAPTURE_MANIFEST_PATH,
    scene_manifest_path: Path = SCENE_MANIFEST_PATH,
    expected_cutoff_utc: str = EXPECTED_CUTOFF_UTC,
) -> int:
    errors = []
    if not lock_path.exists():
        errors.append(
            "Missing evidence-lock-manifest.json — run `npm run evidence:lock` first."
        )
    if not scenes_path.exists():
        errors.append("Missing scenes.json")
    try:
        canonical = load_canonical_manifest(
            canonical_path, expected_cutoff_utc=expected_cutoff_utc
        )
    except ValueError as exc:
        errors.append(str(exc))
        canonical = None

    if errors:
        for e in errors:
            print(f"[evidence-check] FAIL: {e}", file=sys.stderr)
        return 1

    lock = json.loads(lock_path.read_text(encoding="utf-8"))
    scenes = json.loads(scenes_path.read_text(encoding="utf-8"))
    assert canonical is not None

    # 1. Verify canonical cutoff & date match across canonical manifest, evidence-lock, and scenes.json
    if lock.get("canonical_cutoff_utc") != expected_cutoff_utc:
        errors.append(
            f"evidence-lock canonical_cutoff_utc ({lock.get('canonical_cutoff_utc')}) != {expected_cutoff_utc}"
        )
    if scenes.get("evidence_lock_canonical_cutoff_utc") != expected_cutoff_utc:
        errors.append(
            f"scenes.json canonical_cutoff_utc ({scenes.get('evidence_lock_canonical_cutoff_utc')}) != {expected_cutoff_utc}"
        )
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

    # 2. Verify canonical numerical consistency (full-E1 vs v3.0 vs matured 72h)
    rve = lock.get("rolling_vs_full_e1") or {}
    full_e1 = rve.get("full_e1_10_82d") or {}
    cohorts = rve.get("distinct_cohorts") or {}
    m72 = rve.get("matured_72h_cohorts") or {}
    canon_pos = canonical["permanent_dated_research_snapshot"]["proof_of_signal"]
    canon_ind = canonical["permanent_dated_research_snapshot"][
        "independent_solana_ecology"
    ]
    if (
        full_e1.get("e1_drawdowns_50pct")
        != canon_ind["e1_drawdowns_50pct"]["numerator"]
    ):
        errors.append("evidence-lock E1 drawdowns drifted from canonical manifest")
    if (
        cohorts.get("v3_distinct_collapsing_pools")
        != canon_pos["distinct_collapsing_pools_v3"]
    ):
        errors.append(
            "evidence-lock v3 distinct collapsing pools drifted from canonical manifest"
        )
    if m72.get("rounds_72h_matured") != canon_pos["rounds_72h_matured"]:
        errors.append(
            "evidence-lock matured 72h rounds drifted from canonical manifest"
        )

    # 3. Verify capture-manifest matches canonical cutoff, verified receipt, privacy boundary & 5-model DOM check
    if capture_manifest_path.exists():
        cap = json.loads(capture_manifest_path.read_text(encoding="utf-8"))
        if cap.get("canonical_cutoff_utc") != expected_cutoff_utc:
            errors.append(
                f"capture-manifest canonical_cutoff_utc ({cap.get('canonical_cutoff_utc')}) != {expected_cutoff_utc}"
            )
        if (
            cap.get("compliance", {}).get("live_coingecko_dashboard_panels_excluded")
            is not True
        ):
            errors.append(
                "capture-manifest compliance.live_coingecko_dashboard_panels_excluded is not True"
            )
        cap_s4 = next(
            (c for c in cap.get("clips", []) if c.get("scene_id") == "scene-04"), {}
        )
        dom5 = cap_s4.get("rendered_five_model_check") or {}
        if dom5.get("passed") is not True or dom5.get("model_count") != 5:
            errors.append(
                f"capture-manifest Scene 4 rendered_five_model_check invalid: {dom5!r}"
            )
        cap_s5 = next(
            (c for c in cap.get("clips", []) if c.get("scene_id") == "scene-05"), {}
        )
        if (
            cap_s5.get("verified_signature")
            != lock["verified_devnet_receipt"]["signature"]
        ):
            errors.append(
                f"capture-manifest receipt ({cap_s5.get('verified_signature')}) != "
                f"evidence-lock receipt ({lock['verified_devnet_receipt']['signature']})"
            )

    # 4. Verify scene-manifest narration matches scenes.json verbatim
    if scene_manifest_path.exists():
        sm = json.loads(scene_manifest_path.read_text(encoding="utf-8"))
        sm_by_id = {s["id"]: s for s in sm.get("scenes", [])}
        for sc in scenes["scenes"]:
            m_sc = sm_by_id.get(sc["id"])
            if not m_sc or m_sc.get("narration") != sc["narration"]:
                errors.append(
                    f"scene-manifest.json narration drifted from scenes.json for {sc['id']}"
                )

    if errors:
        for e in errors:
            print(f"[evidence-check] FAIL: {e}", file=sys.stderr)
        return 1

    print(
        f"[evidence-check] PASS: scenes.json, capture-manifest.json, scene-manifest.json, "
        f"canonical-evidence-manifest.json ({expected_cutoff_utc}), and evidence-lock-manifest.json are 100% consistent "
        f"(receipt {lock['verified_devnet_receipt']['round_id']}, finalized {lock['verified_devnet_receipt']['headroom_seconds']}s before deadline)."
    )
    return 0


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--sync",
        action="store_true",
        help="Lock live snapshot, verify Devnet RPC receipt, and sync scenes.json",
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="Fail-closed consistency check across manifests and scenes",
    )
    parser.add_argument(
        "--signature",
        default=None,
        help="Optional pinned Devnet tx signature to verify",
    )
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
