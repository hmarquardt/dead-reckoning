"""Market ecology analytics: Kaplan-Meier survival, transitions, concentration, and migration proxies.

Scientific safeguards:
  - Explicit right-censoring and delayed entry (left truncation) support.
  - Greenwood standard errors and log-log 95% confidence intervals strictly within [0, 1].
  - Minimum sample-size guards flagging unstable estimates rather than presenting noisy rates.
  - Clear separation between first-event survival and recurrent lifecycle transitions.
  - Capital migration candidates are explicitly labeled as co-movement proxies, never direct
    onchain capital transfers.
"""

import math
from collections import Counter, defaultdict
from dataclasses import dataclass, replace

from .identity import (
    CohortMembership,
    LifecycleEvent,
    ObservationRecord,
    TradingPool,
    aggregate_mint_panel,
    deduplicate_slot_observations,
)
from .lifecycle import LifecycleConfig, classify_all_pools, classify_pool_trajectory
from .store import SLOT

Z_95 = 1.959963984540054


@dataclass(frozen=True)
class SurvivalSubject:
    subject_id: str
    entry_time: float  # >= 0; > 0 for delayed entry (left truncation)
    exit_time: float  # must satisfy exit_time > entry_time for positive time at risk
    event_observed: bool  # True = event occurred at exit_time; False = right-censored
    stratum: str = "all"
    dex: str = "all"


def wilson_interval(k: int, n: int, z: float = Z_95) -> dict:
    """Exact Wilson score confidence interval for binomial proportion k / n."""
    if n <= 0:
        return {"rate": None, "ci_low": None, "ci_high": None, "k": k, "n": n}
    p = k / n
    denom = 1.0 + (z * z) / n
    center = (p + (z * z) / (2.0 * n)) / denom
    half = (z * math.sqrt((p * (1.0 - p) + (z * z) / (4.0 * n)) / n)) / denom
    return {
        "rate": round(p, 6),
        "ci_low": round(max(0.0, center - half), 6),
        "ci_high": round(min(1.0, center + half), 6),
        "k": k,
        "n": n,
    }


def _km_curve(
    subjects: list[SurvivalSubject], min_sample_size: int, z: float
) -> list[dict]:
    valid = [s for s in subjects if s.exit_time > s.entry_time]
    event_times = sorted({s.exit_time for s in valid if s.event_observed})
    surv = 1.0
    greenwood_sum = 0.0
    steps = []
    for t in event_times:
        # Left-truncated risk set: entered strictly before t and exited at or after t
        n_risk = sum(1 for s in valid if s.entry_time < t <= s.exit_time)
        if n_risk <= 0:
            continue
        d_events = sum(
            1
            for s in valid
            if s.entry_time < t and s.exit_time == t and s.event_observed
        )
        c_censored = sum(
            1
            for s in valid
            if s.entry_time < t and s.exit_time == t and not s.event_observed
        )
        if d_events <= 0:
            continue
        surv *= 1.0 - (d_events / n_risk)
        if n_risk > d_events:
            greenwood_sum += d_events / (n_risk * (n_risk - d_events))
            se = surv * math.sqrt(greenwood_sum)
        else:
            se = 0.0

        # Log-log transformed CI (Kalbfleisch & Prentice) stays inside [0, 1]
        if 0.0 < surv < 1.0 and greenwood_sum > 0.0:
            log_s = math.log(surv)
            se_loglog = math.sqrt(greenwood_sum) / abs(log_s)
            ci_low = surv ** math.exp(z * se_loglog)
            ci_high = surv ** math.exp(-z * se_loglog)
        elif surv == 1.0:
            ci_low, ci_high = 1.0, 1.0
        else:
            ci_low, ci_high = 0.0, 0.0

        steps.append(
            {
                "time": t,
                "n_risk": n_risk,
                "events": d_events,
                "censored_at_t": c_censored,
                "survival": round(surv, 6),
                "se_greenwood": round(se, 6),
                "ci_low": round(max(0.0, min(1.0, ci_low)), 6),
                "ci_high": round(max(0.0, min(1.0, ci_high)), 6),
                "unstable": n_risk < min_sample_size,
            }
        )
    return steps


def kaplan_meier(
    subjects: list[SurvivalSubject],
    min_sample_size: int = 10,
    z: float = Z_95,
) -> dict:
    """Kaplan-Meier survival estimator with delayed entry, Greenwood SE, log-log CI, and censoring bounds."""
    valid = [s for s in subjects if s.exit_time > s.entry_time]
    excluded = len(subjects) - len(valid)
    total_events = sum(1 for s in valid if s.event_observed)
    total_censored = len(valid) - total_events
    delayed_entry = any(s.entry_time > 0 for s in valid)

    steps = _km_curve(valid, min_sample_size=min_sample_size, z=z)

    # Sensitivity bounds for informative dropout / right censoring
    all_pos = [
        SurvivalSubject(s.subject_id, s.entry_time, s.exit_time, True, s.stratum, s.dex)
        for s in valid
    ]
    max_t = max((s.exit_time for s in valid), default=0.0)
    all_neg = [
        SurvivalSubject(
            s.subject_id,
            s.entry_time,
            s.exit_time if s.event_observed else max_t + 1.0,
            s.event_observed,
            s.stratum,
            s.dex,
        )
        for s in valid
    ]
    pos_steps = _km_curve(all_pos, min_sample_size=min_sample_size, z=z)
    neg_steps = _km_curve(all_neg, min_sample_size=min_sample_size, z=z)

    final_surv = steps[-1]["survival"] if steps else (1.0 if valid else None)
    lower_bound = pos_steps[-1]["survival"] if pos_steps else (1.0 if valid else None)
    upper_bound = neg_steps[-1]["survival"] if neg_steps else (1.0 if valid else None)

    return {
        "n_subjects": len(valid),
        "excluded_nonpositive_risk_time": excluded,
        "events": total_events,
        "censored": total_censored,
        "censored_fraction": round(total_censored / len(valid), 4) if valid else None,
        "delayed_entry": delayed_entry,
        "min_sample_size": min_sample_size,
        "unstable": len(valid) < min_sample_size,
        "warning": (
            f"Sample size ({len(valid)}) is below minimum threshold ({min_sample_size}); "
            "treat survival estimates as preliminary."
            if len(valid) < min_sample_size
            else None
        ),
        "final_survival": final_surv,
        "sensitivity_bounds": {
            "all_censored_event_lower_bound": lower_bound,
            "all_censored_survive_upper_bound": upper_bound,
        },
        "steps": steps,
    }


def _survival_at(steps: list[dict], t: float) -> float:
    s = 1.0
    for step in steps:
        if step["time"] <= t:
            s = step["survival"]
        else:
            break
    return s


def age_conditioned_survival(
    subjects: list[SurvivalSubject],
    current_age: float,
    horizon: float,
    min_sample_size: int = 10,
) -> dict:
    """Estimate P(T > current_age + horizon | T > current_age) = S(a + h) / S(a)."""
    if current_age < 0 or horizon <= 0:
        raise ValueError("Require current_age >= 0 and horizon > 0")
    km = kaplan_meier(subjects, min_sample_size=min_sample_size)
    valid = [s for s in subjects if s.exit_time > s.entry_time]
    n_at_age = sum(1 for s in valid if s.entry_time <= current_age < s.exit_time)
    s_a = _survival_at(km["steps"], current_age)
    s_ah = _survival_at(km["steps"], current_age + horizon)
    cond = (
        round(s_ah / s_a, 6)
        if (
            n_at_age > 0
            and s_a > 0
            and any(s.entry_time < current_age + horizon <= s.exit_time for s in valid)
        )
        else None
    )
    return {
        "current_age": current_age,
        "horizon": horizon,
        "n_at_risk_at_age": n_at_age,
        "s_at_age": round(s_a, 6),
        "s_at_age_plus_horizon": round(s_ah, 6),
        "conditional_survival": cond,
        "unstable": n_at_age < min_sample_size,
    }


def transition_matrix(events: list[LifecycleEvent], min_row_n: int = 10) -> dict:
    """Empirical recurrent lifecycle transition counts and row-normalized probabilities with Wilson CIs."""
    counts: dict[str, Counter] = defaultdict(Counter)
    for ev in events:
        if ev.from_state is not None:
            counts[ev.from_state][ev.to_state] += 1

    matrix = {}
    for src in sorted(counts):
        row_total = sum(counts[src].values())
        matrix[src] = {
            "row_total": row_total,
            "unstable": row_total < min_row_n,
            "transitions": {
                dst: wilson_interval(cnt, row_total)
                for dst, cnt in sorted(counts[src].items())
            },
        }
    return {
        "total_transitions": sum(sum(c.values()) for c in counts.values()),
        "min_row_n": min_row_n,
        "rows": matrix,
    }


def concentration_metrics(values: list[float]) -> dict:
    """Compute HHI, effective N, top-k share, and Gini coefficient over non-negative values."""
    clean = sorted(v for v in values if v is not None and v >= 0)
    n = len(clean)
    total = sum(clean)
    if n == 0 or total <= 0:
        return {
            "n": n,
            "total": round(total, 2),
            "hhi": None,
            "effective_n": None,
            "top1_share": None,
            "top5_share": None,
            "top10_share": None,
            "gini": None,
        }
    shares = [v / total for v in clean]
    hhi = sum(s * s for s in shares)
    desc = list(reversed(shares))
    # Exact Gini formula on sorted ascending values: sum((2*i - n - 1) * x_i) / (n * sum(x))
    gini_num = sum((2 * (i + 1) - n - 1) * v for i, v in enumerate(clean))
    gini = gini_num / (n * total)
    return {
        "n": n,
        "total": round(total, 2),
        "hhi": round(hhi, 6),
        "effective_n": round(1.0 / hhi, 2) if hhi > 0 else None,
        "top1_share": round(sum(desc[:1]), 6),
        "top5_share": round(sum(desc[:5]), 6),
        "top10_share": round(sum(desc[:10]), 6),
        "gini": round(max(0.0, min(1.0, gini)), 6),
    }


def detect_migration_proxies(
    pools: list[TradingPool],
    observations: list[ObservationRecord],
    window_slots: int = 24,
) -> list[dict]:
    """Detect multi-pool same-mint USD liquidity co-movement proxies over a covered window.

    Explicitly reported as co-movement proxies — never direct onchain capital transfers.
    """
    dedup = deduplicate_slot_observations(observations)
    by_mint: dict[str, list[TradingPool]] = defaultdict(list)
    for p in pools:
        by_mint[p.base_mint].append(p)

    slots_by_pool: dict[str, dict[int, ObservationRecord]] = defaultdict(dict)
    for (slot, pool), obs in dedup.items():
        slots_by_pool[pool][slot] = obs

    proxies = []
    for base_mint, mint_pools in sorted(by_mint.items()):
        if len(mint_pools) < 2:
            continue
        all_slots = sorted({s for p in mint_pools for s in slots_by_pool[p.pool]})
        for end_slot in all_slots:
            start_slot = end_slot - window_slots * SLOT
            if start_slot < 0:
                continue
            for i, pa in enumerate(mint_pools):
                oa_start = slots_by_pool[pa.pool].get(start_slot)
                oa_end = slots_by_pool[pa.pool].get(end_slot)
                if (
                    not oa_start
                    or not oa_end
                    or oa_start.liquidity is None
                    or oa_end.liquidity is None
                    or oa_start.liquidity <= 0
                ):
                    continue
                if oa_end.liquidity > 0.5 * oa_start.liquidity:
                    continue
                loss_a = oa_start.liquidity - oa_end.liquidity
                for j, pb in enumerate(mint_pools):
                    if i == j:
                        continue
                    ob_start = slots_by_pool[pb.pool].get(start_slot)
                    ob_end = slots_by_pool[pb.pool].get(end_slot)
                    if (
                        not ob_start
                        or not ob_end
                        or ob_start.liquidity is None
                        or ob_end.liquidity is None
                    ):
                        continue
                    gain_b = ob_end.liquidity - ob_start.liquidity
                    comb_start = oa_start.liquidity + ob_start.liquidity
                    comb_end = oa_end.liquidity + ob_end.liquidity
                    if gain_b >= 0.5 * loss_a and comb_end >= 0.8 * comb_start:
                        proxies.append(
                            {
                                "kind": "co_movement_proxy",
                                "caveat": "Reported USD reserve co-movement only; not a directly observed onchain transfer.",
                                "base_mint": base_mint,
                                "from_pool": pa.pool,
                                "from_dex": pa.dex.dex_id,
                                "to_pool": pb.pool,
                                "to_dex": pb.dex.dex_id,
                                "start_slot": start_slot,
                                "end_slot": end_slot,
                                "from_loss_usd": round(loss_a, 2),
                                "to_gain_usd": round(gain_b, 2),
                                "combined_retention_ratio": round(
                                    comb_end / comb_start, 4
                                ),
                            }
                        )
    return proxies


def _build_first_event_subjects(
    pools: list[TradingPool],
    observations: list[ObservationRecord],
    target_state: str,
    config: LifecycleConfig,
    delayed_entry_from_creation: bool = False,
) -> list[SurvivalSubject]:
    by_pool: dict[str, list[ObservationRecord]] = defaultdict(list)
    for o in observations:
        by_pool[o.pool].append(o)

    subjects: list[SurvivalSubject] = []
    for p in pools:
        p_obs = by_pool.get(p.pool, [])
        if not p_obs:
            continue
        snaps, _ = classify_pool_trajectory(p.pool, p_obs, config=config)
        if delayed_entry_from_creation and (
            p.pool_created_at is None or p.pool_created_at > snaps[0].as_of_slot
        ):
            continue
        origin = (
            p.pool_created_at
            if (delayed_entry_from_creation and p.pool_created_at)
            else snaps[0].as_of_slot
        )
        entry_t = (
            max(0.0, snaps[0].as_of_slot - origin)
            if delayed_entry_from_creation
            else 0.0
        )

        # Skip pools already in target state at entry for first-event incidence
        if snaps[0].state == target_state:
            continue

        event_snap = next((s for s in snaps[1:] if s.state == target_state), None)
        if event_snap is not None:
            exit_t = float(event_snap.as_of_slot - origin)
            observed = True
        else:
            # Right-censor at last adequately observed slot
            last_valid = next(
                (s for s in reversed(snaps) if s.state != "insufficient_evidence"),
                None,
            )
            if last_valid is None:
                continue
            exit_t = float(last_valid.as_of_slot - origin)
            observed = False

        if exit_t > entry_t:
            subjects.append(
                SurvivalSubject(
                    subject_id=p.pool,
                    entry_time=entry_t,
                    exit_time=exit_t,
                    event_observed=observed,
                    stratum="all",
                    dex=p.dex.dex_id,
                )
            )
    return subjects


def ecology_report(
    pools: list[TradingPool],
    observations: list[ObservationRecord],
    cohorts: list[CohortMembership],
    config: LifecycleConfig | None = None,
    min_sample_size: int = 10,
) -> dict:
    """Produce a comprehensive aggregate Market Ecology diagnostic report."""
    cfg = config or LifecycleConfig()
    selected_pools = [p for p in pools if p.first_admitted_at is not None]
    target_pools = selected_pools if selected_pools else pools

    latest_states, all_events = classify_all_pools(
        [p.pool for p in target_pools], observations, config=cfg
    )
    state_counts = Counter(s.state for s in latest_states.values())

    # First-event liquidity distress KM survival + 0.5x / 2.0x sensitivity cutoffs
    distress_subjects = _build_first_event_subjects(
        target_pools, observations, "liquidity_distressed", cfg
    )
    km_primary = kaplan_meier(distress_subjects, min_sample_size=min_sample_size)
    km_half = kaplan_meier(
        _build_first_event_subjects(
            target_pools,
            observations,
            "liquidity_distressed",
            replace(
                cfg,
                distress_liquidity_usd=cfg.distress_liquidity_usd * 0.5,
                distress_exit_liquidity_usd=cfg.distress_exit_liquidity_usd * 0.5,
            ),
        ),
        min_sample_size=min_sample_size,
    )
    km_double = kaplan_meier(
        _build_first_event_subjects(
            target_pools,
            observations,
            "liquidity_distressed",
            replace(
                cfg,
                distress_liquidity_usd=cfg.distress_liquidity_usd * 2.0,
                distress_exit_liquidity_usd=cfg.distress_exit_liquidity_usd * 2.0,
            ),
        ),
        min_sample_size=min_sample_size,
    )

    # Dormancy & revival empirical rates
    dormant_ever = {
        ev.subject_id
        for ev in all_events
        if ev.to_state in ("dormant", "operationally_collapsed")
    } | {
        pid
        for pid, snap in latest_states.items()
        if snap.state in ("dormant", "operationally_collapsed")
    }
    revived_ever = {ev.subject_id for ev in all_events if ev.to_state == "reviving"} | {
        pid for pid, snap in latest_states.items() if snap.state == "reviving"
    }

    # Latest slot deduplicated mint aggregation + concentration
    latest_slot = max((o.slot for o in observations), default=None)
    mint_aggs = (
        aggregate_mint_panel(pools, observations, latest_slot)
        if latest_slot is not None
        else []
    )
    pool_liqs = [
        s.liquidity_usd for s in latest_states.values() if s.liquidity_usd is not None
    ]
    mint_liqs = [
        m.total_liquidity_usd for m in mint_aggs if m.total_liquidity_usd is not None
    ]
    pool_txs = [float(s.tx_h1) for s in latest_states.values() if s.tx_h1 is not None]

    # DEX comparison
    dex_groups: dict[str, list[TradingPool]] = defaultdict(list)
    for p in pools:
        dex_groups[p.dex.dex_id].append(p)
    dex_comparison = {}
    for dex_id, members in sorted(dex_groups.items(), key=lambda kv: -len(kv[1])):
        lags = [
            m.first_discovered_at - m.pool_created_at
            for m in members
            if m.pool_created_at is not None
        ]
        distressed_n = sum(
            1
            for m in members
            if m.pool in latest_states
            and latest_states[m.pool].state == "liquidity_distressed"
        )
        dex_comparison[dex_id] = {
            "family": members[0].dex.family,
            "pools_discovered": len(members),
            "distinct_base_mints": len({m.base_mint for m in members}),
            "selected_pools": sum(
                1 for m in members if m.first_admitted_at is not None
            ),
            "avg_discovery_lag_s": round(sum(lags) / len(lags), 1) if lags else None,
            "monitored_distressed": distressed_n,
        }

    # Discovery population turnover across frames
    by_frame: dict[int, set[str]] = defaultdict(set)
    for o in observations:
        if o.source == "discovery":
            by_frame[o.slot].add(o.pool)
    sorted_frames = sorted(by_frame)
    turnovers = []
    for i in range(1, len(sorted_frames)):
        prev_set = by_frame[sorted_frames[i - 1]]
        cur_set = by_frame[sorted_frames[i]]
        overlap = len(prev_set & cur_set)
        new_share = round(1.0 - overlap / len(cur_set), 4) if cur_set else None
        turnovers.append(
            {
                "slot": sorted_frames[i],
                "frame_size": len(cur_set),
                "overlap_with_prev": overlap,
                "turnover_ratio": new_share,
            }
        )

    return {
        "rule_version": cfg.version,
        "min_sample_size": min_sample_size,
        "population": {
            "total_pools": len(pools),
            "distinct_base_mints": len({p.base_mint for p in pools}),
            "selected_pools": len(selected_pools),
            "cohorts": len({c.cohort_id for c in cohorts}),
            "latest_slot": latest_slot,
        },
        "lifecycle_distribution": dict(sorted(state_counts.items())),
        "lifecycle_transitions": transition_matrix(
            all_events, min_row_n=min_sample_size
        ),
        "dormancy_and_revival": {
            "monitored_n": len(target_pools),
            "ever_dormant_or_collapsed": wilson_interval(
                len(dormant_ever), len(target_pools)
            ),
            "revived_given_dormant": wilson_interval(
                len(revived_ever & dormant_ever), len(dormant_ever)
            ),
            "unstable": len(target_pools) < min_sample_size,
        },
        "first_event_distress_survival": {
            "primary_cutoff_usd": cfg.distress_liquidity_usd,
            "primary": km_primary,
            "sensitivity_half_cutoff": {
                "cutoff_usd": cfg.distress_liquidity_usd * 0.5,
                "events": km_half["events"],
                "final_survival": km_half["final_survival"],
            },
            "sensitivity_double_cutoff": {
                "cutoff_usd": cfg.distress_liquidity_usd * 2.0,
                "events": km_double["events"],
                "final_survival": km_double["final_survival"],
            },
        },
        "concentration": {
            "monitored_pool_liquidity": concentration_metrics(pool_liqs),
            "latest_slot_deduplicated_mint_liquidity": concentration_metrics(mint_liqs),
            "monitored_pool_h1_transactions": concentration_metrics(pool_txs),
        },
        "capital_migration_proxies": detect_migration_proxies(pools, observations),
        "dex_ecosystem_comparison": dex_comparison,
        "population_turnover": turnovers,
    }
