"""Sampling audit, bounded collection capacity modeling, and aligned credit reconciliation."""

import math
import time
from collections import Counter, defaultdict

from .identity import classify_quote_asset
from .store import utc


def _quantile(sorted_vals: list[float], q: float) -> float | None:
    if not sorted_vals:
        return None
    idx = (len(sorted_vals) - 1) * q
    lo = math.floor(idx)
    hi = math.ceil(idx)
    if lo == hi:
        return round(sorted_vals[lo], 2)
    frac = idx - lo
    return round(sorted_vals[lo] * (1 - frac) + sorted_vals[hi] * frac, 2)


def capacity_scenarios(
    targets: tuple[int, ...] = (100, 250, 500),
    daily_cap: int = 1200,
    monthly_cap: int = 30000,
    d1_rows_per_discovery: int = 44,
    d1_rows_per_snapshot_pool: int = 4,
) -> list[dict]:
    """Compute bounded CoinGecko credit, D1 write, storage, and Worker execution envelopes."""
    scenarios = []
    for p in targets:
        batches = math.ceil(p / 20)
        discovery_day = 96  # 15m page-1 discovery
        supplemental_day = 6  # 4h block lottery supplemental page
        headroom_day = 24  # hourly /key headroom + credit reconciliation
        overhead = discovery_day + supplemental_day + headroom_day

        cadence_options = []
        for snap_minutes, snaps_per_day in ((15, 96), (30, 48), (60, 24)):
            daily_credits = overhead + snaps_per_day * batches
            monthly_credits = daily_credits * 31
            fits_caps = daily_credits <= daily_cap and monthly_credits <= monthly_cap
            # D1 rows written (incl. index overhead ~2.5x base rows)
            base_rows_per_slot = d1_rows_per_discovery + (
                p * d1_rows_per_snapshot_pool if snap_minutes == 15 else 0
            )
            if snap_minutes == 15:
                d1_writes_day = 96 * base_rows_per_slot
            else:
                d1_writes_day = (
                    96 * d1_rows_per_discovery
                    + snaps_per_day * p * d1_rows_per_snapshot_pool
                )
            d1_writes_month = d1_writes_day * 31
            # 24h rolling D1 storage: ~0.45 KB/row normalized + ~1.8 KB/batch raw (6h)
            d1_storage_mb_24h = round(
                ((96 * 20 + snaps_per_day * p) * 0.45 + (24 * (1 + batches) * 4.5))
                / 1024,
                2,
            )
            subrequests_per_slot = (
                2 + batches + 1
            )  # discovery + lottery + batches + /key
            est_wall_sec = round(0.7 + 0.55 * (1 + batches), 2)
            est_cpu_ms = round(3.0 + 1.8 * batches, 1)
            cadence_options.append(
                {
                    "snapshot_interval_min": snap_minutes,
                    "batches_per_snapshot": batches,
                    "daily_credits": daily_credits,
                    "monthly_credits_31d": monthly_credits,
                    "fits_existing_caps": fits_caps,
                    "daily_cap_utilization_pct": round(
                        100 * daily_credits / daily_cap, 1
                    ),
                    "monthly_cap_utilization_pct": round(
                        100 * monthly_credits / monthly_cap, 1
                    ),
                    "est_d1_rows_written_31d": d1_writes_month,
                    "est_d1_storage_24h_mb": d1_storage_mb_24h,
                    "max_subrequests_per_invocation": subrequests_per_slot,
                    "est_worker_wall_sec": est_wall_sec,
                    "est_worker_cpu_ms": est_cpu_ms,
                }
            )
        scenarios.append(
            {
                "target_monitored_pools": p,
                "batches_per_snapshot": batches,
                "recommended_15m_feasible": cadence_options[0]["fits_existing_caps"],
                "cadence_options": cadence_options,
            }
        )
    return scenarios


def audit_sampling(db) -> dict:
    """Quantify coverage, conditional inclusion probabilities, pagination lag, and completeness."""
    pools = list(db.execute("SELECT * FROM pools ORDER BY frame, pool"))
    obs = list(db.execute("SELECT * FROM observations ORDER BY slot, pool, source"))
    checkpoints = list(db.execute("SELECT * FROM checkpoints ORDER BY slot, task"))
    gaps = list(db.execute("SELECT * FROM gaps ORDER BY slot"))

    total_pools = len(pools)
    distinct_mints = len({r["base"] for r in pools})
    selected_pools = [r for r in pools if r["selected"] == 1]
    selected_mints = len({r["base"] for r in selected_pools})

    dex_counts = Counter(r["dex"] for r in pools)
    dex_selected = Counter(r["dex"] for r in selected_pools)
    stratum_counts = Counter(r["stratum"] for r in pools)
    stratum_selected = Counter(r["stratum"] for r in selected_pools)
    quote_classes = Counter(classify_quote_asset(r["quote"]).asset_class for r in pools)

    lags = sorted(
        r["first_seen"] - r["created"]
        for r in pools
        if r["created"] is not None and r["first_seen"] is not None
    )

    # Initial discovery liquidity distribution
    init_liqs = sorted(
        r["liquidity"]
        for r in db.execute(
            """
            SELECT o.liquidity
            FROM observations o
            JOIN pools p ON p.pool = o.pool AND p.frame = o.slot
            WHERE o.source LIKE 'discovery%' AND o.liquidity IS NOT NULL
            """
        )
    )

    # Frame-by-frame turnover & conditional within-frame inclusion probabilities
    by_frame: dict[int, list] = defaultdict(list)
    for r in pools:
        by_frame[r["frame"]].append(r)

    frame_stats = []
    for frame in sorted(by_frame):
        members = by_frame[frame]
        sel_by_stratum = Counter(r["stratum"] for r in members if r["selected"])
        elig_by_stratum = {}
        for r in members:
            elig_by_stratum[r["stratum"]] = max(
                elig_by_stratum.get(r["stratum"], 0), r["eligible_n"] or 0
            )
        inc_probs = {
            s: round(min(1.0, sel_by_stratum[s] / elig_by_stratum[s]), 4)
            for s in sorted(elig_by_stratum)
            if elig_by_stratum[s] > 0 and sel_by_stratum[s] > 0
        }
        frame_lags = sorted(
            r["first_seen"] - r["created"] for r in members if r["created"] is not None
        )
        frame_stats.append(
            {
                "frame_utc": utc(frame),
                "newly_seen": len(members),
                "selected": sum(r["selected"] for r in members),
                "pilot": any(r["pilot"] for r in members),
                "within_frame_inclusion_prob": inc_probs,
                "median_age_at_discovery_s": _quantile(frame_lags, 0.5),
            }
        )

    # Cohort observation completeness for selected pools
    obs_slots_by_pool: dict[str, set[int]] = defaultdict(set)
    for o in obs:
        if o["source"] == "snapshot":
            obs_slots_by_pool[o["pool"]].add(o["slot"])

    discovery_slots = sorted(
        {c["slot"] for c in checkpoints if c["task"] == "discovery"}
    )
    latest_slot = discovery_slots[-1] if discovery_slots else None
    expected_total = 0
    observed_total = 0
    for sp in selected_pools:
        if latest_slot is None:
            continue
        start_slot = sp["frame"]
        expected_slots = {s for s in discovery_slots if start_slot <= s <= latest_slot}
        expected_total += len(expected_slots)
        observed_total += len(expected_slots & obs_slots_by_pool[sp["pool"]])

    completeness = (
        round(observed_total / expected_total, 4) if expected_total > 0 else None
    )

    return {
        "population_representativeness": "unidentifiable_without_chain_native_frame",
        "totals": {
            "pools_discovered": total_pools,
            "distinct_base_mints": distinct_mints,
            "multi_pool_mint_overhead": total_pools - distinct_mints,
            "selected_pools": len(selected_pools),
            "selected_distinct_mints": selected_mints,
            "discovery_slots": len(discovery_slots),
            "total_observations": len(obs),
            "recorded_gaps": len(gaps),
        },
        "age_at_discovery_seconds": {
            "count": len(lags),
            "min": round(lags[0], 1) if lags else None,
            "p50": _quantile(lags, 0.5),
            "p90": _quantile(lags, 0.9),
            "max": round(lags[-1], 1) if lags else None,
        },
        "initial_liquidity_usd": {
            "known_count": len(init_liqs),
            "unknown_count": total_pools - len(init_liqs),
            "unknown_share": round((total_pools - len(init_liqs)) / total_pools, 4)
            if total_pools
            else None,
            "p25": _quantile(init_liqs, 0.25),
            "p50": _quantile(init_liqs, 0.5),
            "p90": _quantile(init_liqs, 0.9),
            "max": round(init_liqs[-1], 2) if init_liqs else None,
        },
        "stratum_distribution": {
            s: {"discovered": stratum_counts[s], "selected": stratum_selected[s]}
            for s in sorted(stratum_counts)
        },
        "dex_representation": {
            d: {
                "discovered": dex_counts[d],
                "share": round(dex_counts[d] / total_pools, 4) if total_pools else 0.0,
                "selected": dex_selected[d],
            }
            for d, _ in dex_counts.most_common()
        },
        "quote_asset_classes": dict(quote_classes),
        "cohort_observation_completeness": {
            "expected_snapshot_slots": expected_total,
            "observed_snapshot_slots": observed_total,
            "completeness_ratio": completeness,
        },
        "frames": frame_stats,
    }


def reconcile_credits(db, now: float | None = None, window_days: int = 31) -> dict:
    """Reconcile aligned local credit reservations against vendor-reported usage."""
    now = time.time() if now is None else now
    cutoff = now - window_days * 86400
    midnight = int(now // 86400) * 86400

    by_provider = {}
    for r in db.execute(
        """
        SELECT
            provider,
            coalesce(sum(credits), 0) AS reserved,
            coalesce(sum(CASE WHEN at >= ? THEN credits ELSE 0 END), 0) AS reserved_today_utc,
            coalesce(sum(CASE WHEN status = '200' THEN credits ELSE 0 END), 0) AS consumed_200,
            coalesce(sum(CASE WHEN status = 'data' THEN credits ELSE 0 END), 0) AS stream_reserved,
            coalesce(sum(CASE WHEN status IN ('reserved','transport','expired_before_send') THEN credits ELSE 0 END), 0) AS uncertain,
            coalesce(sum(CASE WHEN status NOT IN ('200','data','reserved','transport','expired_before_send') THEN credits ELSE 0 END), 0) AS error_non_200
        FROM requests
        WHERE at > ?
        GROUP BY provider
        ORDER BY provider
        """,
        (midnight, cutoff),
    ):
        by_provider[r["provider"]] = dict(r)

    recon_rows = [
        dict(r)
        for r in db.execute(
            """
            SELECT at, provider, local_reserved_31d, local_consumed_200, local_uncertain,
                   vendor_total_monthly, vendor_key_monthly, vendor_remaining_monthly,
                   delta_reserved_vs_vendor, note
            FROM credit_reconciliation
            ORDER BY id DESC LIMIT 5
            """
        )
    ]
    return {
        "at": utc(now),
        "window_days": window_days,
        "by_provider": by_provider,
        "total_reserved": sum(v["reserved"] for v in by_provider.values()),
        "total_consumed_200": sum(v["consumed_200"] for v in by_provider.values()),
        "total_stream_reserved": sum(
            v["stream_reserved"] for v in by_provider.values()
        ),
        "total_uncertain": sum(v["uncertain"] for v in by_provider.values()),
        "recent_vendor_reconciliations": recon_rows,
    }
