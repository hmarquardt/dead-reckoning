"""Proof of Signal forecast contracts, point-in-time resolution, and proper scoring.

Phase 0/1 local contract:
  - Strict receipt-time cutoff (origin_utc - 120s) prevents look-ahead bias.
  - Immutable canonical JSON envelope + salted SHA-256 commitment/reveal verification.
  - Explicit target eligibility, observation tolerance, right-censoring, and retention checks.
  - Production AI inference and Solana onchain attestations are deferred to Phase 2.
"""

import hashlib
import hmac
import json
import math
import re
from dataclasses import asdict, dataclass
from typing import Protocol

from .identity import ObservationRecord, deduplicate_slot_observations
from .licensing import authorized_retention_hours
from .lifecycle import LifecycleConfig, classify_pool_trajectory
from .store import SLOT

DOMAIN = b"dead-reckoning/forecast/v1\x00"
HORIZONS = (1, 6, 24, 72)
MARKET_TARGETS = {
    "distress",
    "active",
    "revival",
    "liquidity_drop_50",
    "inactivity_persists",
    "participation_up",
    "participation_down",
}
INDEPENDENT_TARGETS = {
    "quote_reserve_drop_50",
    "swap_activity_persists",
    "lp_supply_change",
}
TARGETS = MARKET_TARGETS | INDEPENDENT_TARGETS
TARGET_METADATA: dict[str, dict[str, str]] = {
    "liquidity_drop_50": {
        "priority": "primary",
        "evidence_class": "licensed_observations",
        "note": (
            "Primary orthogonal liquidity shock target; resolvable at every "
            "horizon the active authorized retention window supports."
        ),
    },
    "distress": {
        "priority": "primary",
        "evidence_class": "licensed_observations",
        "note": (
            "Primary lifecycle distress transition target; resolvable at every "
            "horizon the active authorized retention window supports."
        ),
    },
    "inactivity_persists": {
        "priority": "primary",
        "evidence_class": "licensed_observations",
        "note": (
            "Primary trading-inactivity persistence target; resolvable at every "
            "horizon the active authorized retention window supports."
        ),
    },
    "participation_up": {
        "priority": "primary",
        "evidence_class": "licensed_observations",
        "note": "Material positive h1 transaction surge target.",
    },
    "participation_down": {
        "priority": "primary",
        "evidence_class": "licensed_observations",
        "note": "Material h1 transaction contraction target (requires baseline tx_h1 >= 4).",
    },
    "revival": {
        "priority": "conditional",
        "evidence_class": "licensed_observations",
        "note": "Informative only once cohorts mature past >=6h continuous dormancy.",
    },
    "active": {
        "priority": "redundant_overlap",
        "evidence_class": "licensed_observations",
        "note": "Retained for Phase 0 compatibility; overlaps heavily with NOT distress AND NOT inactivity_persists.",
    },
    "quote_reserve_drop_50": {
        "priority": "primary",
        "evidence_class": "independently_sourced_evidence",
        "note": "Chain-native native-quote vault reserve drop <50% (PumpSwap direct RPC; no USD oracle required).",
    },
    "swap_activity_persists": {
        "priority": "primary",
        "evidence_class": "independently_sourced_evidence",
        "note": "Chain-native finalized PumpSwap swap activity persistence.",
    },
    "lp_supply_change": {
        "priority": "primary",
        "evidence_class": "independently_sourced_evidence",
        "note": "Chain-native PumpSwap LP token supply change (deposit/withdrawal indicator).",
    },
}
RECEIPT_TOLERANCE_SECONDS = 1200  # 20-minute tolerance at origin and horizon


@dataclass(frozen=True)
class Challenge:
    challenge_id: str
    origin_utc: int
    horizon_hours: int
    target: str

    @property
    def cutoff(self) -> int:
        return self.origin_utc - 120

    @property
    def horizon_utc(self) -> int:
        return self.origin_utc + self.horizon_hours * 3600

    def __post_init__(self):
        if not re.fullmatch("[0-9a-f]{32}", self.challenge_id):
            raise ValueError("Challenge requires an independent 128-bit identifier")
        if type(self.origin_utc) is not int or not 0 < self.origin_utc < 2**53:
            raise ValueError("Origin must be an exact UTC epoch second")
        if (
            type(self.horizon_hours) is not int
            or self.horizon_hours not in HORIZONS
            or self.target not in TARGETS
        ):
            raise ValueError("Unknown forecast target or horizon")


@dataclass(frozen=True)
class PoolFeatures:
    received: float
    liquidity: float | None
    volume_h1: float | None
    buys_h1: int | None
    sells_h1: int | None


@dataclass(frozen=True)
class ForecastResolution:
    challenge_id: str
    pool: str
    target: str
    horizon_hours: int
    status: str  # resolved_positive | resolved_negative | censored_incomplete_coverage | ineligible_at_origin | unavailable_retention_exceeded
    outcome: int | None  # 1, 0, or None when censored/ineligible/unavailable
    resolvable_under_retention: bool
    observed_slots: int
    expected_slots: int
    explanation: str


def retention_resolvability(
    horizon_hours: int,
    retention_hours: int = 24,
    feature_lookback_hours: int = 1,
    settlement_margin_hours: int = 1,
) -> tuple[bool, str]:
    """Strictly verify whether a horizon can be resolved under active retention.

    Accounting for feature lookback, origin freshness (20m), cutoff (2m), horizon
    settlement tolerance (20m), and cron jitter (up to 15m), valid resolution
    requires horizon_hours + feature_lookback_hours + settlement_margin_hours <=
    retention_hours.  Under the conservative 24h working-cache bound only 1h and
    6h horizons are resolvable; longer horizons become resolvable only when the
    authorized retention window actually covers their full outcome window.
    """
    required_hours = horizon_hours + feature_lookback_hours + settlement_margin_hours
    if required_hours <= retention_hours:
        return (
            True,
            f"{horizon_hours}h horizon resolvable ({required_hours}h total required <= {retention_hours}h retention).",
        )
    return (
        False,
        (
            f"{horizon_hours}h horizon requires >={required_hours}h (incl. feature lookback, "
            f"settlement tolerance, and cron delay) which exceeds permitted {retention_hours}h retention."
        ),
    )


def as_of(db, pool, challenge):
    row = db.execute(
        """
        SELECT received,liquidity,volume_h1,buys_h1,sells_h1 FROM observations
        WHERE pool=? AND received BETWEEN ? AND ? AND schema_version=1
        ORDER BY slot DESC,(source='snapshot') DESC,received DESC LIMIT 1
        """,
        (pool, challenge.cutoff - RECEIPT_TOLERANCE_SECONDS, challenge.cutoff),
    ).fetchone()
    return PoolFeatures(*row) if row else None


class ModelAdapter(Protocol):
    revision: str

    def predict(self, challenge: Challenge, features: PoolFeatures) -> int | None:
        """Return probability in millionths or abstain."""


def commitment(
    challenge: Challenge,
    revision: str,
    probability_ppm: int | None,
    nonce_hex: str,
    sequence: int,
    decision_utc: int,
) -> str:
    if not re.fullmatch(r"[A-Za-z0-9._/-]{1,100}", revision):
        raise ValueError("Invalid registered model revision")
    if probability_ppm is not None and (
        type(probability_ppm) is not int or not 0 <= probability_ppm <= 1_000_000
    ):
        raise ValueError("Probability must be integer millionths")
    if not re.fullmatch("[0-9a-f]{64}", nonce_hex):
        raise ValueError("Expected a 256-bit nonce encoded in lowercase hex")
    if type(sequence) is not int or not 0 <= sequence < 2**53:
        raise ValueError("Invalid sequence")
    if (
        type(decision_utc) is not int
        or not challenge.cutoff <= decision_utc < challenge.origin_utc
    ):
        raise ValueError("Decision outside pre-registered window")
    # This schema limits JCS values to ASCII identifiers, safe-range integers and null.
    # Fixed keys, no floats, Unicode normalization or implementation-specific whitespace.
    envelope = {
        **asdict(challenge),
        "schema": "forecast/1",
        "model": revision,
        "probability_ppm": probability_ppm,
        "nonce": nonce_hex,
        "sequence": sequence,
        "decision_utc": decision_utc,
    }
    canonical = json.dumps(
        envelope, sort_keys=True, separators=(",", ":"), allow_nan=False
    )
    return hashlib.sha256(DOMAIN + canonical.encode("ascii")).hexdigest()


def verify_reveal(
    expected_digest,
    challenge,
    revision,
    probability_ppm,
    nonce_hex,
    sequence,
    decision_utc,
):
    digest = commitment(
        challenge, revision, probability_ppm, nonce_hex, sequence, decision_utc
    )
    return hmac.compare_digest(digest, expected_digest)


def _tx(obs: ObservationRecord) -> int | None:
    if obs.buys_h1 is None or obs.sells_h1 is None:
        return None
    return obs.buys_h1 + obs.sells_h1


def resolve_challenge(
    challenge: Challenge,
    pool: str,
    observations: list[ObservationRecord],
    retention_hours: int | None = None,
    lifecycle_config: LifecycleConfig | None = None,
) -> ForecastResolution:
    """Resolve a pre-registered forecast challenge with explicit eligibility and censoring.

    ``retention_hours`` defaults to the currently authorised licensed retention
    window, so 24h/72h horizons resolve only when retention genuinely covers the
    full outcome period (including feature lookback and settlement tolerance).
    """
    if retention_hours is None:
        retention_hours = authorized_retention_hours()
    resolvable, retention_note = retention_resolvability(
        challenge.horizon_hours, retention_hours=retention_hours
    )
    if not resolvable:
        return ForecastResolution(
            challenge_id=challenge.challenge_id,
            pool=pool,
            target=challenge.target,
            horizon_hours=challenge.horizon_hours,
            status="unavailable_retention_exceeded",
            outcome=None,
            resolvable_under_retention=False,
            observed_slots=0,
            expected_slots=challenge.horizon_hours * 4,
            explanation=retention_note,
        )

    dedup = deduplicate_slot_observations([o for o in observations if o.pool == pool])
    ordered = [dedup[k] for k in sorted(dedup)]

    # Latest valid pre-cutoff observation for origin eligibility
    pre_cutoff = [
        o
        for o in ordered
        if challenge.cutoff - RECEIPT_TOLERANCE_SECONDS
        <= o.received
        <= challenge.cutoff
    ]
    if not pre_cutoff:
        return ForecastResolution(
            challenge_id=challenge.challenge_id,
            pool=pool,
            target=challenge.target,
            horizon_hours=challenge.horizon_hours,
            status="ineligible_at_origin",
            outcome=None,
            resolvable_under_retention=True,
            observed_slots=0,
            expected_slots=challenge.horizon_hours * 4,
            explanation="No valid observation within 20-minute pre-cutoff freshness window.",
        )

    origin_obs = pre_cutoff[-1]
    origin_slot = origin_obs.slot
    horizon_slot = origin_slot + challenge.horizon_hours * 3600
    expected_slots = challenge.horizon_hours * 4

    window_obs = [o for o in ordered if origin_slot < o.slot <= horizon_slot]
    # Check continuous coverage across (origin_slot, horizon_slot]
    full_coverage = len(window_obs) == expected_slots
    if full_coverage:
        prev_recv = origin_obs.received
        for o in window_obs:
            if o.received - prev_recv > RECEIPT_TOLERANCE_SECONDS:
                full_coverage = False
                break
            prev_recv = o.received

    horizon_obs = next(
        (
            o
            for o in ordered
            if o.slot >= horizon_slot
            and o.received <= challenge.horizon_utc + RECEIPT_TOLERANCE_SECONDS
        ),
        None,
    )

    cfg = lifecycle_config or LifecycleConfig()

    def _result(
        status: str, outcome: int | None, explanation: str
    ) -> ForecastResolution:
        return ForecastResolution(
            challenge_id=challenge.challenge_id,
            pool=pool,
            target=challenge.target,
            horizon_hours=challenge.horizon_hours,
            status=status,
            outcome=outcome,
            resolvable_under_retention=True,
            observed_slots=len(window_obs),
            expected_slots=expected_slots,
            explanation=explanation,
        )

    if challenge.target == "liquidity_drop_50":
        if origin_obs.liquidity is None or origin_obs.liquidity <= 0:
            return _result(
                "ineligible_at_origin",
                None,
                "Starting liquidity is null or non-positive.",
            )
        threshold = 0.5 * origin_obs.liquidity
        for o in window_obs:
            if o.liquidity is not None and o.liquidity < threshold:
                return _result(
                    "resolved_positive",
                    1,
                    f"Liquidity dropped to ${o.liquidity:.2f} (<50% of ${origin_obs.liquidity:.2f}) at slot {o.slot}.",
                )
        if not full_coverage or any(o.liquidity is None for o in window_obs):
            return _result(
                "censored_incomplete_coverage",
                None,
                "Negative ever-event label requires full non-null interval coverage.",
            )
        return _result(
            "resolved_negative",
            0,
            f"Liquidity remained >=50% of ${origin_obs.liquidity:.2f} across all {expected_slots} covered slots.",
        )

    if challenge.target == "inactivity_persists":
        origin_tx = _tx(origin_obs)
        if origin_tx is None or origin_obs.volume_h1 is None:
            return _result(
                "ineligible_at_origin", None, "Origin activity metrics missing."
            )
        # Required continuous inactive slots: all slots for 1h/6h, or 24 slots (6h) within 24h/72h
        req_slots = min(expected_slots, 24)
        streak = 0
        prev_slot = origin_slot
        for o in window_obs:
            if o.slot > prev_slot + SLOT:
                streak = 0
            o_tx = _tx(o)
            if o_tx == 0 and o.volume_h1 == 0.0:
                streak += 1
                if streak >= req_slots:
                    return _result(
                        "resolved_positive",
                        1,
                        f"Zero trades and $0 volume persisted for {streak} continuous slots (threshold {req_slots}).",
                    )
            else:
                streak = 0
            prev_slot = o.slot
        if not full_coverage or any(
            _tx(o) is None or o.volume_h1 is None for o in window_obs
        ):
            return _result(
                "censored_incomplete_coverage",
                None,
                "Incomplete coverage across horizon; inactivity persistence censored.",
            )
        return _result(
            "resolved_negative",
            0,
            f"Trading activity resumed or prevented {req_slots} continuous inactive slots.",
        )

    if challenge.target in ("participation_up", "participation_down"):
        origin_tx = _tx(origin_obs)
        if origin_tx is None:
            return _result(
                "ineligible_at_origin", None, "Origin h1 transaction count missing."
            )
        if challenge.target == "participation_down" and origin_tx < 4:
            return _result(
                "ineligible_at_origin",
                None,
                f"Origin tx_h1={origin_tx} < 4 minimum baseline for participation_down.",
            )
        if horizon_obs is None or _tx(horizon_obs) is None:
            return _result(
                "censored_incomplete_coverage",
                None,
                "Missing valid horizon observation within 20-minute tolerance.",
            )
        h_tx = _tx(horizon_obs)
        assert h_tx is not None
        if challenge.target == "participation_up":
            hit = h_tx >= max(origin_tx * 2, origin_tx + 10)
            return _result(
                "resolved_positive" if hit else "resolved_negative",
                1 if hit else 0,
                f"tx_h1 moved from {origin_tx} to {h_tx} at horizon slot {horizon_obs.slot}.",
            )
        hit = h_tx <= origin_tx * 0.5
        return _result(
            "resolved_positive" if hit else "resolved_negative",
            1 if hit else 0,
            f"tx_h1 moved from {origin_tx} to {h_tx} at horizon slot {horizon_obs.slot}.",
        )

    if challenge.target == "active":
        if (
            horizon_obs is None
            or horizon_obs.liquidity is None
            or _tx(horizon_obs) is None
        ):
            return _result(
                "censored_incomplete_coverage",
                None,
                "Missing valid horizon observation within 20-minute tolerance.",
            )
        h_tx = _tx(horizon_obs)
        assert h_tx is not None
        is_act = horizon_obs.liquidity >= cfg.active_liquidity_usd and h_tx > 0
        return _result(
            "resolved_positive" if is_act else "resolved_negative",
            1 if is_act else 0,
            f"At horizon slot {horizon_obs.slot}: liquidity=${horizon_obs.liquidity:.2f}, tx_h1={h_tx}.",
        )

    # Lifecycle-based ever-event targets: distress & revival
    pre_snaps, _ = classify_pool_trajectory(
        pool,
        [o for o in ordered if o.received <= challenge.cutoff],
        config=cfg,
        as_of_slot=origin_slot,
    )
    origin_state = pre_snaps[-1].state

    if challenge.target == "distress":
        if origin_state == "liquidity_distressed":
            return _result(
                "ineligible_at_origin",
                None,
                "Pool is already in liquidity_distressed state at origin.",
            )
        full_snaps, _ = classify_pool_trajectory(
            pool, ordered, config=cfg, as_of_slot=horizon_slot
        )
        post = [s for s in full_snaps if origin_slot < s.as_of_slot <= horizon_slot]
        hit_snap = next((s for s in post if s.state == "liquidity_distressed"), None)
        if hit_snap is not None:
            return _result(
                "resolved_positive",
                1,
                f"Pool entered liquidity_distressed at slot {hit_snap.as_of_slot}.",
            )
        if not full_coverage:
            return _result(
                "censored_incomplete_coverage",
                None,
                "Negative distress label requires full interval coverage.",
            )
        return _result(
            "resolved_negative",
            0,
            f"Pool avoided liquidity_distressed across all {expected_slots} covered slots.",
        )

    if challenge.target == "revival":
        if origin_state not in ("dormant", "operationally_collapsed"):
            return _result(
                "ineligible_at_origin",
                None,
                f"Revival target requires dormant or operationally_collapsed at origin (got {origin_state}).",
            )
        full_snaps, _ = classify_pool_trajectory(
            pool, ordered, config=cfg, as_of_slot=horizon_slot
        )
        post = [s for s in full_snaps if origin_slot < s.as_of_slot <= horizon_slot]
        hit_snap = next((s for s in post if s.state == "reviving"), None)
        if hit_snap is not None:
            return _result(
                "resolved_positive",
                1,
                f"Confirmed revival at slot {hit_snap.as_of_slot}.",
            )
        if not full_coverage:
            return _result(
                "censored_incomplete_coverage",
                None,
                "Negative revival label requires full interval coverage.",
            )
        return _result(
            "resolved_negative",
            0,
            f"No confirmed revival across all {expected_slots} covered slots.",
        )

    raise ValueError(f"Unsupported target: {challenge.target}")


def brier_score(probs_ppm: list[int], outcomes: list[int]) -> float | None:
    if not probs_ppm or len(probs_ppm) != len(outcomes):
        return None
    total = sum(((p / 1_000_000) - y) ** 2 for p, y in zip(probs_ppm, outcomes))
    return round(total / len(probs_ppm), 6)


def clipped_log_loss(
    probs_ppm: list[int], outcomes: list[int], eps: float = 1e-6
) -> float | None:
    if not probs_ppm or len(probs_ppm) != len(outcomes):
        return None
    total = 0.0
    for p_ppm, y in zip(probs_ppm, outcomes):
        p = max(eps, min(1.0 - eps, p_ppm / 1_000_000))
        total += -(y * math.log(p) + (1 - y) * math.log(1.0 - p))
    return round(total / len(probs_ppm), 6)
