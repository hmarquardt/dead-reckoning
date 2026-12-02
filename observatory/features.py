"""Versioned point-in-time feature extraction with strict receipt-time cutoff (zero look-ahead)."""

import math
from dataclasses import dataclass

from .identity import (
    ObservationRecord,
    TradingPool,
    deduplicate_slot_observations,
)
from .lifecycle import LifecycleConfig, classify_pool_trajectory
from .store import SLOT

FEATURE_VERSION = "features/v1.0"
FRESHNESS_LIMIT_SECONDS = 1200  # 20-minute freshness window before cutoff


@dataclass(frozen=True)
class PointInTimeFeatureVector:
    feature_version: str
    pool: str
    origin_utc: int
    cutoff_utc: int
    latest_received: float
    freshness_lag_s: float
    dex_family: str
    quote_asset_class: str
    mint_known_pool_count: int
    age_since_discovery_s: float
    age_since_pool_creation_s: float | None
    liquidity_usd: float | None
    log1p_liquidity: float | None
    price_usd: float | None
    volume_h1_usd: float | None
    buys_h1: int | None
    sells_h1: int | None
    tx_h1: int | None
    buy_ratio_h1: float | None
    liquidity_ratio_1h: float | None
    liquidity_ratio_6h: float | None
    liquidity_drawdown_6h: float | None
    tx_ratio_1h: float | None
    consecutive_zero_tx_slots: int
    coverage_ratio_1h: float
    coverage_ratio_6h: float
    lifecycle_state: str
    lifecycle_rule_version: str


def build_point_in_time_features(
    pool_meta: TradingPool,
    all_pools: list[TradingPool],
    observations: list[ObservationRecord],
    origin_utc: int,
    cutoff_offset_s: int = 120,
    freshness_limit_s: int = FRESHNESS_LIMIT_SECONDS,
    lifecycle_config: LifecycleConfig | None = None,
) -> PointInTimeFeatureVector | None:
    """Construct an as-of feature vector strictly using observations with received <= origin_utc - cutoff_offset_s.

    Returns None if no valid observation exists inside [cutoff - freshness_limit_s, cutoff].
    Never inspects any observation with received > cutoff or any pool discovered after cutoff.
    """
    cutoff = origin_utc - cutoff_offset_s
    if pool_meta.first_discovered_at > cutoff:
        return None
    # Strict point-in-time filter by RECEIPT timestamp (prevents slot-time look-ahead & backfill leakage).
    pit_obs = [
        o
        for o in observations
        if o.pool == pool_meta.pool and o.received <= cutoff and o.slot <= cutoff
    ]
    if not pit_obs:
        return None

    dedup = deduplicate_slot_observations(pit_obs)
    ordered = [dedup[k] for k in sorted(dedup)]
    latest = ordered[-1]
    if latest.received < cutoff - freshness_limit_s:
        return None

    # Count only pools for the same mint already discovered by cutoff!
    mint_pools_as_of = sum(
        1
        for p in all_pools
        if p.base_mint == pool_meta.base_mint and p.first_discovered_at <= cutoff
    )

    cfg = lifecycle_config or LifecycleConfig()
    snaps, _ = classify_pool_trajectory(
        pool_meta.pool, ordered, config=cfg, as_of_slot=latest.slot
    )
    latest_snap = snaps[-1]

    # Lookback helper strictly within ordered (already <= cutoff)
    def _obs_near(target_slot: int, tol_slots: int = 1) -> ObservationRecord | None:
        best = None
        best_dist = tol_slots * SLOT + 1
        for o in ordered:
            dist = abs(o.slot - target_slot)
            if dist <= tol_slots * SLOT and dist < best_dist:
                best = o
                best_dist = dist
        return best

    obs_1h = _obs_near(latest.slot - 4 * SLOT)
    obs_6h = _obs_near(latest.slot - 24 * SLOT)

    liq = latest.liquidity
    liq_ratio_1h = (
        round(liq / obs_1h.liquidity, 6)
        if (liq is not None and obs_1h and obs_1h.liquidity and obs_1h.liquidity > 0)
        else None
    )
    liq_ratio_6h = (
        round(liq / obs_6h.liquidity, 6)
        if (liq is not None and obs_6h and obs_6h.liquidity and obs_6h.liquidity > 0)
        else None
    )

    win_6h = [o for o in ordered if latest.slot - 23 * SLOT <= o.slot <= latest.slot]
    win_1h = [o for o in ordered if latest.slot - 3 * SLOT <= o.slot <= latest.slot]
    liqs_6h = [
        o.liquidity for o in win_6h if o.liquidity is not None and o.liquidity > 0
    ]
    peak_6h = max(liqs_6h) if liqs_6h else None
    drawdown_6h = (
        round((liq - peak_6h) / peak_6h, 6)
        if (liq is not None and peak_6h and peak_6h > 0)
        else None
    )

    tx = (
        (latest.buys_h1 + latest.sells_h1)
        if (latest.buys_h1 is not None and latest.sells_h1 is not None)
        else None
    )
    buy_ratio = (
        round(latest.buys_h1 / tx, 6)
        if (tx is not None and tx > 0 and latest.buys_h1 is not None)
        else None
    )
    tx_1h_ago = (
        (obs_1h.buys_h1 + obs_1h.sells_h1)
        if (obs_1h and obs_1h.buys_h1 is not None and obs_1h.sells_h1 is not None)
        else None
    )
    tx_ratio_1h = (
        round(tx / tx_1h_ago, 6)
        if (tx is not None and tx_1h_ago is not None and tx_1h_ago > 0)
        else None
    )

    zero_tx_streak = 0
    prev_slot = latest.slot
    for o in reversed(ordered):
        if o.slot < prev_slot - SLOT:
            break
        o_tx = (
            (o.buys_h1 + o.sells_h1)
            if (o.buys_h1 is not None and o.sells_h1 is not None)
            else None
        )
        if o_tx == 0 and o.volume_h1 == 0.0:
            zero_tx_streak += 1
            prev_slot = o.slot
        else:
            break

    first_slot = ordered[0].slot
    exp_1h = min(4, ((latest.slot - first_slot) // SLOT) + 1)
    exp_6h = min(24, ((latest.slot - first_slot) // SLOT) + 1)
    cov_1h = round(len(win_1h) / exp_1h, 4) if exp_1h > 0 else 0.0
    cov_6h = round(len(win_6h) / exp_6h, 4) if exp_6h > 0 else 0.0

    age_disc = max(0.0, cutoff - pool_meta.first_discovered_at)
    age_created = (
        max(0.0, cutoff - pool_meta.pool_created_at)
        if pool_meta.pool_created_at is not None
        else None
    )

    return PointInTimeFeatureVector(
        feature_version=FEATURE_VERSION,
        pool=pool_meta.pool,
        origin_utc=origin_utc,
        cutoff_utc=cutoff,
        latest_received=latest.received,
        freshness_lag_s=round(cutoff - latest.received, 3),
        dex_family=pool_meta.dex.family,
        quote_asset_class=pool_meta.quote_asset.asset_class,
        mint_known_pool_count=max(1, mint_pools_as_of),
        age_since_discovery_s=round(age_disc, 3),
        age_since_pool_creation_s=round(age_created, 3)
        if age_created is not None
        else None,
        liquidity_usd=liq,
        log1p_liquidity=round(math.log1p(liq), 6) if liq is not None else None,
        price_usd=latest.price,
        volume_h1_usd=latest.volume_h1,
        buys_h1=latest.buys_h1,
        sells_h1=latest.sells_h1,
        tx_h1=tx,
        buy_ratio_h1=buy_ratio,
        liquidity_ratio_1h=liq_ratio_1h,
        liquidity_ratio_6h=liq_ratio_6h,
        liquidity_drawdown_6h=drawdown_6h,
        tx_ratio_1h=tx_ratio_1h,
        consecutive_zero_tx_slots=zero_tx_streak,
        coverage_ratio_1h=cov_1h,
        coverage_ratio_6h=cov_6h,
        lifecycle_state=latest_snap.state,
        lifecycle_rule_version=latest_snap.rule_version,
    )
