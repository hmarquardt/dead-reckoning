"""Versioned, deterministic lifecycle classification engine with hysteresis and gap safety.

States (lifecycle/v1.1):
  - newly_observed
  - emerging
  - expanding
  - established
  - contracting
  - liquidity_distressed
  - dormant
  - operationally_collapsed
  - reviving
  - insufficient_evidence

Core scientific invariants:
  - Missing observations or gaps (> max_gap_seconds) NEVER independently trigger
    dormancy or operational collapse.
  - Hysteresis and multi-slot persistence prevent single-tick noise oscillation.
  - All thresholds and window sizes live in frozen, versioned LifecycleConfig.
  - Every classification carries a human-readable explanation and independent flags.
"""

from dataclasses import dataclass
from statistics import median

from .identity import LifecycleEvent, ObservationRecord, deduplicate_slot_observations
from .store import SLOT

LIFECYCLE_VERSION = "lifecycle/v1.1"

STATES = (
    "newly_observed",
    "emerging",
    "expanding",
    "established",
    "contracting",
    "liquidity_distressed",
    "dormant",
    "operationally_collapsed",
    "reviving",
    "insufficient_evidence",
)


@dataclass(frozen=True)
class LifecycleConfig:
    version: str = LIFECYCLE_VERSION
    slot_seconds: int = SLOT
    max_gap_seconds: int = 1200  # 20-minute inter-receipt continuity bound
    newly_observed_max_slots: int = 2
    active_liquidity_usd: float = 1000.0
    established_liquidity_usd: float = 10000.0
    established_min_covered_slots: int = 24  # 6 hours at 15m
    distress_liquidity_usd: float = 1000.0
    distress_exit_liquidity_usd: float = 1250.0  # +25% hysteresis buffer
    distress_relative_ratio: float = 0.20
    distress_exit_relative_ratio: float = 0.30
    distress_confirm_slots: int = 2
    distress_exit_slots: int = 2
    distress_median_window_slots: int = 96  # 24 hours
    growth_window_slots: int = 24  # 6 hours
    growth_min_slots: int = 4  # 1 hour minimum trajectory for expanding
    growth_multiplier: float = 2.0
    growth_confirm_slots: int = 2
    contracting_ratio: float = 0.50
    contracting_exit_ratio: float = 0.65  # hysteresis exit buffer
    contracting_confirm_slots: int = 2
    dormant_continuous_slots: int = 24  # 6 continuous covered hours
    collapse_liquidity_usd: float = 100.0
    collapse_continuous_slots: int = 96  # 24 continuous covered hours
    revival_continuous_slots: int = 4  # 1 continuous covered hour


@dataclass(frozen=True)
class PoolLifecycleSnapshot:
    pool: str
    as_of_slot: int
    as_of_received: float | None
    state: str
    prior_state: str | None
    prior_episode: str | None
    rule_version: str
    flags: tuple[str, ...]
    coverage_ratio_6h: float
    consecutive_gap_slots: int
    liquidity_usd: float | None
    volume_h1_usd: float | None
    tx_h1: int | None
    explanation: str


def _tx_count(obs: ObservationRecord) -> int | None:
    if obs.buys_h1 is None and obs.sells_h1 is None:
        return None
    if obs.buys_h1 is None or obs.sells_h1 is None:
        return None
    return obs.buys_h1 + obs.sells_h1


def _is_inactive(obs: ObservationRecord) -> bool | None:
    tx = _tx_count(obs)
    if tx is None or obs.volume_h1 is None:
        return None
    return tx == 0 and obs.volume_h1 == 0.0


def _is_active(obs: ObservationRecord, cfg: LifecycleConfig) -> bool | None:
    tx = _tx_count(obs)
    if obs.liquidity is None or tx is None:
        return None
    return obs.liquidity >= cfg.active_liquidity_usd and tx > 0


def classify_pool_trajectory(
    pool: str,
    observations: list[ObservationRecord],
    config: LifecycleConfig | None = None,
    as_of_slot: int | None = None,
) -> tuple[list[PoolLifecycleSnapshot], list[LifecycleEvent]]:
    """Replay a pool's chronological observations and emit deterministic states + transitions.

    Missing slots in the 15-minute grid are explicitly detected via slot arithmetic and
    inter-receipt gaps (> config.max_gap_seconds), resetting any continuous-coverage
    counters (dormancy, operational collapse, revival) so missing data can never
    masquerade as collapse or dormancy.
    """
    cfg = config or LifecycleConfig()
    dedup = deduplicate_slot_observations(
        [
            o
            for o in observations
            if o.pool == pool and (as_of_slot is None or o.slot <= as_of_slot)
        ]
    )
    ordered = [dedup[k] for k in sorted(dedup)]
    if not ordered:
        empty_slot = as_of_slot if as_of_slot is not None else 0
        snap = PoolLifecycleSnapshot(
            pool=pool,
            as_of_slot=empty_slot,
            as_of_received=None,
            state="insufficient_evidence",
            prior_state=None,
            prior_episode=None,
            rule_version=cfg.version,
            flags=("no_observations",),
            coverage_ratio_6h=0.0,
            consecutive_gap_slots=0,
            liquidity_usd=None,
            volume_h1_usd=None,
            tx_h1=None,
            explanation="No valid observations available for this pool.",
        )
        return [snap], []

    first_slot = ordered[0].slot
    end_slot = as_of_slot if as_of_slot is not None else ordered[-1].slot
    obs_by_slot = {o.slot: o for o in ordered}

    snapshots: list[PoolLifecycleSnapshot] = []
    events: list[LifecycleEvent] = []

    # Stateful hysteresis and persistence counters
    state: str | None = None
    in_distress = False
    in_contracting = False
    confirmed_dormant_or_collapsed: str | None = None
    in_revival = False

    distress_enter_streak = 0
    distress_exit_streak = 0
    contracting_enter_streak = 0
    expanding_streak = 0
    inactive_streak = 0
    collapse_streak = 0
    revival_streak = 0
    active_streak = 0
    consecutive_gap_slots = 0
    valid_obs_seen = 0
    last_valid_received: float | None = None

    recent_obs: list[ObservationRecord] = []

    slot = first_slot
    while slot <= end_slot:
        obs = obs_by_slot.get(slot)
        # 6-hour rolling coverage denominator up to current slot
        win_start = max(
            first_slot, slot - (cfg.growth_window_slots - 1) * cfg.slot_seconds
        )
        expected_6h = ((slot - win_start) // cfg.slot_seconds) + 1
        observed_6h = sum(
            1 for s in range(win_start, slot + 1, cfg.slot_seconds) if s in obs_by_slot
        )
        cov_6h = round(observed_6h / expected_6h, 4) if expected_6h > 0 else 0.0

        # Check gap continuity
        if obs is None:
            consecutive_gap_slots += 1
            # Missing slots break continuous streaks — NEVER evidence of dormancy or collapse!
            inactive_streak = 0
            collapse_streak = 0
            revival_streak = 0
            expanding_streak = 0
            distress_enter_streak = 0
            distress_exit_streak = 0
            contracting_enter_streak = 0

            prior = state
            new_state = "insufficient_evidence"
            explanation = (
                f"Missing scheduled observation at slot {slot} "
                f"({consecutive_gap_slots} consecutive missing slot(s)); "
                "continuous dormancy/collapse counters reset; missingness is never treated as collapse."
            )
            flags = ("missing_observation", "coverage_gap")
            snap = PoolLifecycleSnapshot(
                pool=pool,
                as_of_slot=slot,
                as_of_received=last_valid_received,
                state=new_state,
                prior_state=prior,
                prior_episode=confirmed_dormant_or_collapsed,
                rule_version=cfg.version,
                flags=flags,
                coverage_ratio_6h=cov_6h,
                consecutive_gap_slots=consecutive_gap_slots,
                liquidity_usd=None,
                volume_h1_usd=None,
                tx_h1=None,
                explanation=explanation,
            )
            snapshots.append(snap)
            if prior is not None and new_state != prior:
                events.append(
                    LifecycleEvent(
                        subject_type="pool",
                        subject_id=pool,
                        rule_version=cfg.version,
                        from_state=prior,
                        to_state=new_state,
                        event_slot=slot,
                        confirmed_at=float(slot),
                        explanation=explanation,
                    )
                )
            state = new_state
            slot += cfg.slot_seconds
            continue

        # Valid observation present; verify inter-receipt gap <= max_gap_seconds
        gap_exceeded = (
            last_valid_received is not None
            and (obs.received - last_valid_received) > cfg.max_gap_seconds
        )
        if gap_exceeded:
            inactive_streak = 0
            collapse_streak = 0
            revival_streak = 0
            expanding_streak = 0
            distress_enter_streak = 0
            distress_exit_streak = 0
            contracting_enter_streak = 0

        consecutive_gap_slots = 0
        valid_obs_seen += 1
        last_valid_received = obs.received
        recent_obs.append(obs)
        # Keep up to 24h + buffer
        min_keep = slot - (cfg.distress_median_window_slots + 4) * cfg.slot_seconds
        recent_obs = [o for o in recent_obs if o.slot >= min_keep]

        liq = obs.liquidity
        tx = _tx_count(obs)
        vol = obs.volume_h1
        inactive = _is_inactive(obs)
        active = _is_active(obs, cfg)

        # 1. Inactivity, dormancy, and collapse streaks (strictly require non-null & continuity)
        if inactive is True:
            inactive_streak += 1
        else:
            inactive_streak = 0

        if liq is not None and liq < cfg.collapse_liquidity_usd and inactive is True:
            collapse_streak += 1
        else:
            collapse_streak = 0

        # 2. Trailing 24h positive median reserve (requires full 24h covered pre-event history)
        hist_24h = [
            o
            for o in recent_obs
            if (slot - cfg.distress_median_window_slots * cfg.slot_seconds)
            <= o.slot
            < slot
            and o.liquidity is not None
            and o.liquidity > 0
        ]
        has_full_24h = len(hist_24h) >= cfg.distress_median_window_slots
        median_24h = median([o.liquidity for o in hist_24h]) if has_full_24h else None

        # 3. Liquidity distress with hysteresis
        below_distress = False
        above_distress_exit = False
        if liq is not None:
            abs_distress = liq < cfg.distress_liquidity_usd
            rel_distress = (
                median_24h is not None
                and liq <= cfg.distress_relative_ratio * median_24h
            )
            below_distress = abs_distress or rel_distress

            abs_exit = liq >= cfg.distress_exit_liquidity_usd
            rel_exit = (
                median_24h is None
                or liq > cfg.distress_exit_relative_ratio * median_24h
            )
            above_distress_exit = abs_exit and rel_exit

        if below_distress:
            distress_enter_streak += 1
            distress_exit_streak = 0
        elif above_distress_exit:
            distress_exit_streak += 1
            distress_enter_streak = 0
        else:
            # Inside hysteresis band [$1000, $1250): hold current distress status
            distress_enter_streak = 0
            distress_exit_streak = 0

        if not in_distress and distress_enter_streak >= cfg.distress_confirm_slots:
            in_distress = True
        elif in_distress and distress_exit_streak >= cfg.distress_exit_slots:
            in_distress = False

        # 4. 6-hour growth & contraction trajectory
        win_6h = [
            o
            for o in recent_obs
            if (slot - cfg.growth_window_slots * cfg.slot_seconds) <= o.slot <= slot
            and o.liquidity is not None
            and o.liquidity > 0
        ]
        start_6h_liq = (
            win_6h[0].liquidity if len(win_6h) >= cfg.growth_min_slots else None
        )
        peak_6h_liq = (
            max((o.liquidity for o in win_6h), default=None)
            if len(win_6h) >= 2
            else None
        )

        if (
            liq is not None
            and start_6h_liq is not None
            and liq >= cfg.growth_multiplier * start_6h_liq
            and liq >= cfg.active_liquidity_usd
            and tx is not None
            and tx > 0
        ):
            expanding_streak += 1
        else:
            expanding_streak = 0

        if (
            liq is not None
            and peak_6h_liq is not None
            and liq <= cfg.contracting_ratio * peak_6h_liq
        ):
            contracting_enter_streak += 1
        else:
            contracting_enter_streak = 0

        if (
            not in_contracting
            and contracting_enter_streak >= cfg.contracting_confirm_slots
        ):
            in_contracting = True
        elif in_contracting and (
            liq is not None
            and peak_6h_liq is not None
            and liq >= cfg.contracting_exit_ratio * peak_6h_liq
        ):
            in_contracting = False

        # 5. Active & Revival streaks
        if active is True:
            active_streak += 1
        else:
            active_streak = 0

        if confirmed_dormant_or_collapsed is not None:
            if active is True:
                revival_streak += 1
            else:
                revival_streak = 0
            if revival_streak >= cfg.revival_continuous_slots:
                in_revival = True
        else:
            revival_streak = 0
            in_revival = False

        # Track confirmed collapse/dormancy episodes
        is_collapsed = collapse_streak >= cfg.collapse_continuous_slots
        is_dormant = inactive_streak >= cfg.dormant_continuous_slots
        if is_collapsed:
            confirmed_dormant_or_collapsed = "operationally_collapsed"
            in_revival = False
            revival_streak = 0
        elif is_dormant and confirmed_dormant_or_collapsed != "operationally_collapsed":
            confirmed_dormant_or_collapsed = "dormant"
            in_revival = False
            revival_streak = 0

        # Independent flags
        flags_list: list[str] = []
        if liq is None:
            flags_list.append("unknown_liquidity")
        if gap_exceeded:
            flags_list.append("inter_receipt_gap_exceeded")
        if is_collapsed:
            flags_list.append("operationally_collapsed")
        if is_dormant:
            flags_list.append("dormant")
        elif inactive is True and inactive_streak > 0:
            flags_list.append("temporarily_inactive")
        if in_revival:
            flags_list.append("reviving")
        if in_distress:
            flags_list.append("liquidity_distressed")
        if in_contracting:
            flags_list.append("contracting")
        if expanding_streak >= cfg.growth_confirm_slots:
            flags_list.append("expanding")
        if active is True:
            flags_list.append("active")

        # Priority resolution into canonical display state
        prior = state
        if is_collapsed:
            new_state = "operationally_collapsed"
            explanation = (
                f"Liquidity ${liq:.2f} (<${cfg.collapse_liquidity_usd:.0f}) with 0 trades and $0 volume "
                f"across {collapse_streak} continuous covered slots (>=24h)."
            )
        elif in_revival:
            new_state = "reviving"
            explanation = (
                f"Confirmed revival after {confirmed_dormant_or_collapsed}: liquidity ${liq:.2f} "
                f"(>=${cfg.active_liquidity_usd:.0f}) and {tx} h1 trades across {revival_streak} continuous slots."
            )
        elif is_dormant:
            new_state = "dormant"
            explanation = f"Zero reported h1 trades and $0 h1 volume across {inactive_streak} continuous covered slots (>=6h)."
        elif liq is None:
            new_state = "insufficient_evidence"
            explanation = "Reported pool reserve_in_usd is null; liquidity state cannot be ascertained."
        elif in_distress:
            new_state = "liquidity_distressed"
            explanation = (
                f"Liquidity ${liq:.2f} met distress rule (<${cfg.distress_liquidity_usd:.0f} or <=20% of 24h median) "
                f"with {cfg.distress_confirm_slots}-slot persistence (exit requires >=${cfg.distress_exit_liquidity_usd:.0f})."
            )
        elif in_contracting:
            new_state = "contracting"
            explanation = (
                f"Liquidity ${liq:.2f} fell to <=50% of 6h peak (${peak_6h_liq:.2f}) "
                f"for >={cfg.contracting_confirm_slots} consecutive slots."
            )
        elif expanding_streak >= cfg.growth_confirm_slots:
            new_state = "expanding"
            explanation = (
                f"Liquidity ${liq:.2f} expanded >={cfg.growth_multiplier:.1f}x from 6h baseline "
                f"(${start_6h_liq:.2f}) with {tx} h1 trades sustained over {expanding_streak} slots."
            )
        elif valid_obs_seen <= cfg.newly_observed_max_slots:
            new_state = "newly_observed"
            explanation = (
                f"Initial observation window ({valid_obs_seen}/{cfg.newly_observed_max_slots} slots); "
                f"liquidity=${liq:.2f}, h1_tx={tx}."
            )
        elif active is True and (
            liq >= cfg.established_liquidity_usd
            or active_streak >= cfg.established_min_covered_slots
        ):
            new_state = "established"
            explanation = (
                f"Sustained healthy pool: liquidity ${liq:.2f}, {tx} h1 trades, "
                f"{active_streak} consecutive active slots."
            )
        elif active is True or (liq >= cfg.collapse_liquidity_usd and (tx or 0) > 0):
            new_state = "emerging"
            explanation = (
                f"Early active pool: liquidity ${liq:.2f}, {tx} h1 trades "
                f"({valid_obs_seen} valid observations)."
            )
        elif inactive is True:
            # Temporary inactivity (<6h) without distress or collapse: hold prior non-distress state or emerging
            new_state = (
                prior
                if prior in ("established", "emerging", "expanding", "newly_observed")
                else "emerging"
            )
            explanation = (
                f"Temporary trading inactivity ({inactive_streak} slot(s) < 6h dormancy threshold) "
                f"with liquidity ${liq:.2f}; retained {new_state} pending dormancy confirmation."
            )
        else:
            new_state = "insufficient_evidence"
            explanation = f"Incomplete activity fields at slot {slot} (liquidity=${liq:.2f}, h1_tx={tx}, h1_vol={vol})."

        snap = PoolLifecycleSnapshot(
            pool=pool,
            as_of_slot=slot,
            as_of_received=obs.received,
            state=new_state,
            prior_state=prior,
            prior_episode=confirmed_dormant_or_collapsed,
            rule_version=cfg.version,
            flags=tuple(flags_list),
            coverage_ratio_6h=cov_6h,
            consecutive_gap_slots=0,
            liquidity_usd=liq,
            volume_h1_usd=vol,
            tx_h1=tx,
            explanation=explanation,
        )
        snapshots.append(snap)
        if prior is not None and new_state != prior:
            events.append(
                LifecycleEvent(
                    subject_type="pool",
                    subject_id=pool,
                    rule_version=cfg.version,
                    from_state=prior,
                    to_state=new_state,
                    event_slot=slot,
                    confirmed_at=obs.received,
                    explanation=explanation,
                )
            )
        # Clear prior episode once revival has transitioned cleanly into established/expanding
        if in_revival and active_streak >= cfg.revival_continuous_slots + 4:
            in_revival = False
            confirmed_dormant_or_collapsed = None

        state = new_state
        slot += cfg.slot_seconds

    return snapshots, events


def classify_all_pools(
    pools: list[str],
    observations: list[ObservationRecord],
    config: LifecycleConfig | None = None,
    as_of_slot: int | None = None,
) -> tuple[dict[str, PoolLifecycleSnapshot], list[LifecycleEvent]]:
    """Classify the latest state and full transition history for every pool."""
    by_pool: dict[str, list[ObservationRecord]] = {}
    for o in observations:
        by_pool.setdefault(o.pool, []).append(o)

    latest: dict[str, PoolLifecycleSnapshot] = {}
    all_events: list[LifecycleEvent] = []
    for p in sorted(pools):
        snaps, evs = classify_pool_trajectory(
            p, by_pool.get(p, []), config=config, as_of_slot=as_of_slot
        )
        latest[p] = snaps[-1]
        all_events.extend(evs)
    return latest, all_events
