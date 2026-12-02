"""Immutable Proof of Signal competition store, pre-registered rounds, and idempotent resolution."""

import json
import os
import secrets
import sqlite3
import time
from pathlib import Path

from .features import FEATURE_VERSION
from .forecast import (
    INDEPENDENT_TARGETS,
    RECEIPT_TOLERANCE_SECONDS,
    Challenge,
    ForecastResolution,
    commitment,
    resolve_challenge,
    retention_resolvability,
)
from .governance import ARTIFACT_LICENSED_OBSERVATIONS
from .identity import ObservationRecord
from .licensing import authorized_retention_hours
from .models import PROMPT_VERSION, EvidencePacket, Forecaster
from .store import PRIVATE

COMPETITION_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS forecast_rounds (
    round_id TEXT PRIMARY KEY,
    created_at REAL NOT NULL,
    origin_utc INTEGER NOT NULL,
    horizon_hours INTEGER NOT NULL,
    target TEXT NOT NULL,
    provenance_tier TEXT NOT NULL,
    feature_version TEXT NOT NULL,
    prompt_version TEXT NOT NULL,
    status TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS forecast_challenges (
    challenge_id TEXT PRIMARY KEY,
    round_id TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    cluster_id TEXT NOT NULL,
    stratum TEXT NOT NULL,
    lifecycle_state TEXT NOT NULL,
    origin_utc INTEGER NOT NULL,
    cutoff_utc INTEGER NOT NULL,
    deadline_utc INTEGER NOT NULL,
    horizon_hours INTEGER NOT NULL,
    target TEXT NOT NULL,
    provenance_tier TEXT NOT NULL,
    evidence_hash TEXT NOT NULL,
    evidence_json TEXT NOT NULL,
    eligible INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS fc_round_idx ON forecast_challenges(round_id);
CREATE INDEX IF NOT EXISTS fc_origin_idx ON forecast_challenges(origin_utc);

CREATE TABLE IF NOT EXISTS forecast_records (
    challenge_id TEXT NOT NULL,
    model_id TEXT NOT NULL,
    model_revision TEXT NOT NULL,
    tier TEXT NOT NULL,
    is_trained INTEGER NOT NULL,
    prompt_version TEXT,
    feature_version TEXT NOT NULL,
    inference_settings_json TEXT NOT NULL,
    evidence_hash TEXT NOT NULL,
    probability_ppm INTEGER,
    abstain_reason TEXT,
    decision_utc INTEGER NOT NULL,
    latency_ms REAL NOT NULL,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cost_usd REAL NOT NULL DEFAULT 0.0,
    commitment_digest TEXT NOT NULL,
    nonce_hex TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    created_at REAL NOT NULL,
    PRIMARY KEY (challenge_id, model_id)
);
CREATE INDEX IF NOT EXISTS fr_model_idx ON forecast_records(model_id);

CREATE TABLE IF NOT EXISTS forecast_resolutions (
    challenge_id TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    outcome INTEGER,
    resolved_at REAL NOT NULL,
    observed_slots INTEGER NOT NULL,
    expected_slots INTEGER NOT NULL,
    explanation TEXT NOT NULL,
    provenance_tier TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS forecast_commitments (
    round_id TEXT NOT NULL,
    merkle_root TEXT NOT NULL,
    leaf_count INTEGER NOT NULL,
    memo_payload TEXT NOT NULL,
    cluster TEXT NOT NULL,
    tx_signature TEXT,
    finalized_slot INTEGER,
    block_time INTEGER,
    deadline_utc INTEGER NOT NULL,
    verified INTEGER NOT NULL DEFAULT 0,
    created_at REAL NOT NULL,
    PRIMARY KEY (round_id, merkle_root)
);

CREATE TABLE IF NOT EXISTS forecast_budget (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at REAL NOT NULL,
    model_id TEXT NOT NULL,
    cost_usd REAL NOT NULL,
    status TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS fb_at_idx ON forecast_budget(at);
"""


def connect_competition_db(path: Path | str | None = None) -> sqlite3.Connection:
    os.umask(0o077)
    if path is None:
        PRIVATE.mkdir(mode=0o700, exist_ok=True)
        path = PRIVATE / "competition.sqlite"
    db = sqlite3.connect(path, timeout=30)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA secure_delete=ON")
    db.execute("PRAGMA journal_mode=WAL")
    db.executescript(COMPETITION_SCHEMA_SQL)
    return db


def register_round(
    db: sqlite3.Connection,
    *,
    round_id: str,
    origin_utc: int,
    horizon_hours: int,
    target: str,
    provenance_tier: str,
    subjects: list[dict],
    retention_hours: int | None = None,
    now: float | None = None,
) -> list[EvidencePacket]:
    """Pre-register a forecast round and freeze identical EvidencePackets before any model runs.

    ``retention_hours`` defaults to the currently authorised licensed retention
    window; licensed rounds for horizons that retention cannot resolve are
    refused rather than silently censored.
    """
    now = time.time() if now is None else now
    if provenance_tier == ARTIFACT_LICENSED_OBSERVATIONS:
        if retention_hours is None:
            retention_hours = authorized_retention_hours(now)
        ok, note = retention_resolvability(
            horizon_hours, retention_hours=retention_hours
        )
        if not ok:
            raise PermissionError(note)

    cutoff_utc = origin_utc - 120
    deadline_utc = origin_utc - 1
    packets: list[EvidencePacket] = []

    with db:
        db.execute(
            """
            INSERT OR IGNORE INTO forecast_rounds
                (round_id, created_at, origin_utc, horizon_hours, target,
                 provenance_tier, feature_version, prompt_version, status)
            VALUES (?,?,?,?,?,?,?,?,?)
            """,
            (
                round_id,
                now,
                origin_utc,
                horizon_hours,
                target,
                provenance_tier,
                FEATURE_VERSION,
                PROMPT_VERSION,
                "open",
            ),
        )
        for item in subjects:
            cid = item.get("challenge_id") or secrets.token_hex(16)
            # Validate challenge constraints early
            Challenge(cid, origin_utc, horizon_hours, target)
            pkt = EvidencePacket(
                schema_version="evidence/v1.0",
                challenge_id=cid,
                origin_utc=origin_utc,
                cutoff_utc=cutoff_utc,
                horizon_hours=horizon_hours,
                target=target,
                provenance_tier=provenance_tier,
                feature_version=FEATURE_VERSION,
                stratum=str(item.get("stratum", "unknown")),
                lifecycle_state=str(item.get("lifecycle_state", "unknown")),
                features=dict(item["features"]),
            )
            db.execute(
                """
                INSERT OR IGNORE INTO forecast_challenges
                    (challenge_id, round_id, subject_id, cluster_id, stratum, lifecycle_state,
                     origin_utc, cutoff_utc, deadline_utc, horizon_hours, target,
                     provenance_tier, evidence_hash, evidence_json, eligible)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)
                """,
                (
                    cid,
                    round_id,
                    str(item["subject_id"]),
                    str(item.get("cluster_id", item["subject_id"])),
                    pkt.stratum,
                    pkt.lifecycle_state,
                    origin_utc,
                    cutoff_utc,
                    deadline_utc,
                    horizon_hours,
                    target,
                    provenance_tier,
                    pkt.evidence_hash,
                    pkt.canonical_json(),
                ),
            )
            packets.append(pkt)
    return packets


def _daily_inference_spend(db: sqlite3.Connection, now: float) -> float:
    midnight = int(now // 86400) * 86400
    row = db.execute(
        "SELECT coalesce(sum(cost_usd), 0.0) FROM forecast_budget WHERE at >= ?",
        (midnight,),
    ).fetchone()
    return float(row[0] or 0.0)


def _cumulative_inference_spend(db: sqlite3.Connection) -> float:
    row = db.execute(
        "SELECT coalesce(sum(cost_usd), 0.0) FROM forecast_budget"
    ).fetchone()
    return float(row[0] or 0.0)


def run_competition_round(
    db: sqlite3.Connection,
    round_id: str,
    models: list[Forecaster],
    *,
    decision_utc: int,
    daily_budget_usd: float = 1.0,
    cumulative_budget_usd: float | None = None,
    reserve_worst_case_usd: float = 0.0,
    now: float | None = None,
) -> dict:
    """Execute all competing models against identical frozen challenges; persist immutable records."""
    now = time.time() if now is None else now
    challenges = list(
        db.execute(
            "SELECT * FROM forecast_challenges WHERE round_id=? AND eligible=1 ORDER BY challenge_id",
            (round_id,),
        )
    )
    recorded = 0
    skipped_existing = 0
    abstained = 0
    budget_blocked = 0

    for seq_idx, ch_row in enumerate(challenges, start=1):
        ch = Challenge(
            ch_row["challenge_id"],
            ch_row["origin_utc"],
            ch_row["horizon_hours"],
            ch_row["target"],
        )
        if not ch.cutoff <= decision_utc < ch.origin_utc:
            raise ValueError(
                f"decision_utc ({decision_utc}) outside pre-registered window [{ch.cutoff}, {ch.origin_utc})"
            )
        pkt_dict = json.loads(ch_row["evidence_json"])
        pkt = EvidencePacket(**pkt_dict)
        if pkt.evidence_hash != ch_row["evidence_hash"]:
            raise ValueError("Frozen evidence_hash integrity mismatch")

        for model in models:
            exists = db.execute(
                "SELECT 1 FROM forecast_records WHERE challenge_id=? AND model_id=?",
                (ch.challenge_id, model.model_id),
            ).fetchone()
            if exists:
                skipped_existing += 1
                continue

            budget_reason: str | None = None
            reservation_id: int | None = None
            if model.tier == "tier3_ai":
                reserve_amt = max(0.0, float(reserve_worst_case_usd))
                daily_used = _daily_inference_spend(db, now)
                cum_used = _cumulative_inference_spend(db)
                if daily_used >= daily_budget_usd or (
                    reserve_amt > 0 and daily_used + reserve_amt > daily_budget_usd
                ):
                    budget_reason = "daily_inference_budget_exhausted"
                elif cumulative_budget_usd is not None and (
                    cum_used >= cumulative_budget_usd
                    or (
                        reserve_amt > 0
                        and cum_used + reserve_amt > cumulative_budget_usd
                    )
                ):
                    budget_reason = "cumulative_inference_budget_exhausted"
                elif reserve_amt > 0:
                    # Pre-request atomic worst-case cost reservation
                    with db:
                        rcur = db.execute(
                            "INSERT INTO forecast_budget (at, model_id, cost_usd, status) VALUES (?,?,?,?)",
                            (now, model.model_id, reserve_amt, "reserved"),
                        )
                        reservation_id = int(rcur.lastrowid or 0)

            if budget_reason is not None:
                budget_blocked += 1
                nonce = secrets.token_hex(32)
                digest = commitment(
                    ch, model.model_revision, None, nonce, seq_idx, decision_utc
                )
                with db:
                    db.execute(
                        """
                        INSERT OR IGNORE INTO forecast_records
                            (challenge_id, model_id, model_revision, tier, is_trained,
                             prompt_version, feature_version, inference_settings_json,
                             evidence_hash, probability_ppm, abstain_reason, decision_utc,
                             latency_ms, input_tokens, output_tokens, cost_usd,
                             commitment_digest, nonce_hex, sequence, created_at)
                        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                        """,
                        (
                            ch.challenge_id,
                            model.model_id,
                            model.model_revision,
                            model.tier,
                            int(model.is_trained),
                            PROMPT_VERSION,
                            pkt.feature_version,
                            "{}",
                            pkt.evidence_hash,
                            None,
                            budget_reason,
                            decision_utc,
                            0.0,
                            0,
                            0,
                            0.0,
                            digest,
                            nonce,
                            seq_idx,
                            now,
                        ),
                    )
                abstained += 1
                continue

            out = model.predict(pkt)
            nonce = secrets.token_hex(32)
            digest = commitment(
                ch,
                out.model_revision,
                out.probability_ppm,
                nonce,
                seq_idx,
                decision_utc,
            )
            with db:
                cur = db.execute(
                    """
                    INSERT OR IGNORE INTO forecast_records
                        (challenge_id, model_id, model_revision, tier, is_trained,
                         prompt_version, feature_version, inference_settings_json,
                         evidence_hash, probability_ppm, abstain_reason, decision_utc,
                         latency_ms, input_tokens, output_tokens, cost_usd,
                         commitment_digest, nonce_hex, sequence, created_at)
                    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                    """,
                    (
                        ch.challenge_id,
                        out.model_id,
                        out.model_revision,
                        out.tier,
                        int(out.is_trained),
                        out.prompt_version,
                        pkt.feature_version,
                        json.dumps(out.inference_settings, sort_keys=True),
                        pkt.evidence_hash,
                        out.probability_ppm,
                        out.abstain_reason,
                        decision_utc,
                        out.latency_ms,
                        out.input_tokens,
                        out.output_tokens,
                        out.cost_usd,
                        digest,
                        nonce,
                        seq_idx,
                        now,
                    ),
                )
                if cur.rowcount == 1:
                    recorded += 1
                    if out.probability_ppm is None:
                        abstained += 1
                if reservation_id:
                    db.execute(
                        "UPDATE forecast_budget SET cost_usd=?, status=? WHERE id=?",
                        (out.cost_usd, "settled", reservation_id),
                    )
                elif cur.rowcount == 1 and out.cost_usd > 0:
                    db.execute(
                        "INSERT INTO forecast_budget (at, model_id, cost_usd, status) VALUES (?,?,?,?)",
                        (now, out.model_id, out.cost_usd, "recorded"),
                    )

    return {
        "round_id": round_id,
        "challenges": len(challenges),
        "recorded": recorded,
        "skipped_existing": skipped_existing,
        "abstained": abstained,
        "budget_blocked": budget_blocked,
    }


def resolve_independent_challenge(
    challenge: Challenge,
    subject_id: str,
    snapshots: list[dict],
) -> ForecastResolution:
    """Resolve chain-native PumpSwap independent targets strictly from finalized RPC snapshots."""
    ordered = sorted(
        [s for s in snapshots if s["pool"] == subject_id],
        key=lambda x: (x["slot"], x["received"]),
    )
    pre = [
        s
        for s in ordered
        if challenge.cutoff - RECEIPT_TOLERANCE_SECONDS
        <= s["received"]
        <= challenge.cutoff
    ]
    expected_slots = challenge.horizon_hours * 4
    if not pre:
        return ForecastResolution(
            challenge.challenge_id,
            subject_id,
            challenge.target,
            challenge.horizon_hours,
            "ineligible_at_origin",
            None,
            True,
            0,
            expected_slots,
            "No valid pre-cutoff finalized chain snapshot within 20-minute tolerance.",
        )

    origin = pre[-1]
    origin_slot = int(origin["slot"])
    horizon_slot = origin_slot + challenge.horizon_hours * 3600
    window = [s for s in ordered if origin_slot < int(s["slot"]) <= horizon_slot]
    full_cov = len(window) >= expected_slots

    if challenge.target == "quote_reserve_drop_50":
        q0 = origin.get("quote_vault_amount")
        if q0 is None or q0 <= 0:
            return ForecastResolution(
                challenge.challenge_id,
                subject_id,
                challenge.target,
                challenge.horizon_hours,
                "ineligible_at_origin",
                None,
                True,
                len(window),
                expected_slots,
                "Origin native quote_vault_amount is null or non-positive.",
            )
        for s in window:
            q = s.get("quote_vault_amount")
            if q is not None and q < 0.5 * q0:
                return ForecastResolution(
                    challenge.challenge_id,
                    subject_id,
                    challenge.target,
                    challenge.horizon_hours,
                    "resolved_positive",
                    1,
                    True,
                    len(window),
                    expected_slots,
                    f"Native quote reserve dropped from {q0:.4f} to {q:.4f} (<50%) at slot {s['slot']}.",
                )
        if not full_cov:
            return ForecastResolution(
                challenge.challenge_id,
                subject_id,
                challenge.target,
                challenge.horizon_hours,
                "censored_incomplete_coverage",
                None,
                True,
                len(window),
                expected_slots,
                "Negative ever-event native reserve drop requires full interval coverage.",
            )
        return ForecastResolution(
            challenge.challenge_id,
            subject_id,
            challenge.target,
            challenge.horizon_hours,
            "resolved_negative",
            0,
            True,
            len(window),
            expected_slots,
            f"Native quote reserve stayed >=50% of {q0:.4f} across all covered slots.",
        )

    if challenge.target == "swap_activity_persists":
        swaps = sum(int(s.get("swap_count") or 0) for s in window)
        if swaps > 0:
            return ForecastResolution(
                challenge.challenge_id,
                subject_id,
                challenge.target,
                challenge.horizon_hours,
                "resolved_positive",
                1,
                True,
                len(window),
                expected_slots,
                f"Observed {swaps} finalized swap(s) within horizon.",
            )
        if not full_cov:
            return ForecastResolution(
                challenge.challenge_id,
                subject_id,
                challenge.target,
                challenge.horizon_hours,
                "censored_incomplete_coverage",
                None,
                True,
                len(window),
                expected_slots,
                "Zero swaps observed but interval coverage incomplete.",
            )
        return ForecastResolution(
            challenge.challenge_id,
            subject_id,
            challenge.target,
            challenge.horizon_hours,
            "resolved_negative",
            0,
            True,
            len(window),
            expected_slots,
            "Zero finalized swaps observed across full covered horizon.",
        )

    if challenge.target == "lp_supply_change":
        lp0 = origin.get("lp_supply")
        if lp0 is None or lp0 <= 0:
            return ForecastResolution(
                challenge.challenge_id,
                subject_id,
                challenge.target,
                challenge.horizon_hours,
                "ineligible_at_origin",
                None,
                True,
                len(window),
                expected_slots,
                "Origin lp_supply unavailable or zero.",
            )
        for s in window:
            lp = s.get("lp_supply")
            if lp is not None and abs(lp - lp0) / lp0 >= 0.01:
                return ForecastResolution(
                    challenge.challenge_id,
                    subject_id,
                    challenge.target,
                    challenge.horizon_hours,
                    "resolved_positive",
                    1,
                    True,
                    len(window),
                    expected_slots,
                    f"LP supply changed >=1% ({lp0} -> {lp}) at slot {s['slot']}.",
                )
        if not full_cov:
            return ForecastResolution(
                challenge.challenge_id,
                subject_id,
                challenge.target,
                challenge.horizon_hours,
                "censored_incomplete_coverage",
                None,
                True,
                len(window),
                expected_slots,
                "Incomplete coverage across horizon for lp_supply_change.",
            )
        return ForecastResolution(
            challenge.challenge_id,
            subject_id,
            challenge.target,
            challenge.horizon_hours,
            "resolved_negative",
            0,
            True,
            len(window),
            expected_slots,
            "LP supply remained within 1% across all covered slots.",
        )

    return ForecastResolution(
        challenge.challenge_id,
        subject_id,
        challenge.target,
        challenge.horizon_hours,
        "invalid_evidence",
        None,
        True,
        len(window),
        expected_slots,
        f"Unsupported independent target {challenge.target}",
    )


def resolve_pending_challenges(
    db: sqlite3.Connection,
    *,
    now: float,
    market_observations: list[ObservationRecord] | None = None,
    independent_snapshots: list[dict] | None = None,
    licensed_retention_hours: int = 24,
) -> dict:
    """Idempotently settle all matured unresolved challenges; never duplicates or mutates settled rows."""
    pending = list(
        db.execute(
            """
            SELECT c.* FROM forecast_challenges c
            LEFT JOIN forecast_resolutions r ON r.challenge_id = c.challenge_id
            WHERE r.challenge_id IS NULL
            ORDER BY c.origin_utc, c.challenge_id
            """
        )
    )
    settled = 0
    unresolved_not_mature = 0
    by_status: dict[str, int] = {}

    for row in pending:
        ch = Challenge(
            row["challenge_id"],
            row["origin_utc"],
            row["horizon_hours"],
            row["target"],
        )
        # Wait until horizon + receipt tolerance before settling
        if now < ch.horizon_utc + RECEIPT_TOLERANCE_SECONDS:
            unresolved_not_mature += 1
            continue

        if ch.target in INDEPENDENT_TARGETS:
            res = resolve_independent_challenge(
                ch, row["subject_id"], independent_snapshots or []
            )
        else:
            res = resolve_challenge(
                ch,
                row["subject_id"],
                market_observations or [],
                retention_hours=licensed_retention_hours,
            )

        with db:
            cur = db.execute(
                """
                INSERT OR IGNORE INTO forecast_resolutions
                    (challenge_id, status, outcome, resolved_at,
                     observed_slots, expected_slots, explanation, provenance_tier)
                VALUES (?,?,?,?,?,?,?,?)
                """,
                (
                    ch.challenge_id,
                    res.status,
                    res.outcome,
                    now,
                    res.observed_slots,
                    res.expected_slots,
                    res.explanation,
                    row["provenance_tier"],
                ),
            )
            if cur.rowcount == 1:
                settled += 1
                by_status[res.status] = by_status.get(res.status, 0) + 1

    return {
        "settled": settled,
        "unresolved_not_mature": unresolved_not_mature,
        "by_status": by_status,
    }
