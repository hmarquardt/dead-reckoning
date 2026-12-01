"""Phase 1 comprehensive offline test suite (identity, sampling, lifecycle, analytics, features, governance)."""

import math

import pytest

from observatory import (
    analytics,
    features,
    forecast,
    governance,
    identity,
    lifecycle,
    sampling,
    store,
)
from observatory.ingest import ingest
from observatory.store import SLOT

A, B, C, D, E, F = (ch * 32 for ch in "ABCDEF")
WSOL = "So11111111111111111111111111111111111111112"
USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
BASE_SLOT = 1796155200  # 2026-12-01T20:00:00Z


def mk_obs(
    slot: int,
    pool: str = A,
    liq: float | None = 5000.0,
    vol: float | None = 500.0,
    buys: int | None = 5,
    sells: int | None = 3,
    source: str = "snapshot",
    received_offset: float = 10.0,
    price: float | None = 0.01,
) -> identity.ObservationRecord:
    return identity.ObservationRecord(
        slot=slot,
        pool=pool,
        source=source,
        provider="pro",
        received=float(slot) + received_offset,
        request_id=1,
        schema_version=1,
        liquidity=liq,
        price=price,
        volume_h1=vol,
        buys_h1=buys,
        sells_h1=sells,
    )


def mk_pool_meta(
    pool: str = A,
    base: str = B,
    quote: str = WSOL,
    dex: str = "pump-fun",
    frame: int = BASE_SLOT,
    admitted: bool = True,
) -> identity.TradingPool:
    return identity.TradingPool(
        network_id=identity.NETWORK_SOLANA_MAINNET,
        pool=pool,
        base_mint=base,
        quote_asset=identity.classify_quote_asset(quote),
        dex=identity.classify_dex(dex),
        pool_created_at=float(frame - 60),
        first_discovered_at=float(frame + 5),
        first_admitted_at=float(frame + 5) if admitted else None,
        admission_frame=frame,
        admission_page="discovery",
    )


def test_identity_hierarchy_impersonation_and_mint_deduplication():
    assert identity.classify_quote_asset(WSOL).asset_class == "native_wrapped_sol"
    assert identity.classify_quote_asset(USDC).asset_class == "major_stablecoin"
    assert identity.classify_quote_asset(D).asset_class == "exotic_non_canonical"

    # Symbol impersonation & collision detection
    real_usdc = identity.build_token_mint(USDC, reported_symbol="USDC", decimals=6)
    fake_usdc = identity.build_token_mint(D, reported_symbol="USDC", decimals=6)
    assert real_usdc.impersonation_risk is False
    assert fake_usdc.impersonation_risk is True
    assert real_usdc.token_created_at is None
    assert real_usdc.token_creation_provenance == "unknown"
    collisions = identity.find_symbol_collisions([real_usdc, fake_usdc])
    assert "USDC" in collisions and len(collisions["USDC"]) == 2

    # Multi-pool same-mint aggregation without double-counting liquidity or token count
    p1 = mk_pool_meta(pool=A, base=B, dex="pump-fun", frame=BASE_SLOT)
    p2 = mk_pool_meta(pool=C, base=B, dex="pumpswap", frame=BASE_SLOT)
    obs = [
        mk_obs(BASE_SLOT, pool=A, liq=1000.0, source="discovery"),
        mk_obs(
            BASE_SLOT, pool=A, liq=1200.0, source="snapshot"
        ),  # preferred over discovery
        mk_obs(BASE_SLOT, pool=C, liq=3000.0, source="snapshot"),
    ]
    aggs = identity.aggregate_mint_panel([p1, p2], obs, BASE_SLOT)
    assert len(aggs) == 1
    assert aggs[0].known_pool_count == 2
    assert aggs[0].observed_pool_count == 2
    assert aggs[0].venue_count == 2
    assert aggs[0].total_liquidity_usd == 4200.0  # 1200 + 3000, not 1000+1200+3000!
    assert aggs[0].primary_pool == C
    assert aggs[0].partial_coverage is False

    # Pool C disappears at next slot -> identity preserved, missing_pool_count=1
    obs_next = [mk_obs(BASE_SLOT + SLOT, pool=A, liq=1100.0, source="snapshot")]
    aggs_next = identity.aggregate_mint_panel([p1, p2], obs_next, BASE_SLOT + SLOT)
    assert aggs_next[0].known_pool_count == 2
    assert aggs_next[0].observed_pool_count == 1
    assert aggs_next[0].missing_pool_count == 1
    assert aggs_next[0].partial_coverage is True


def test_stratum_quota_and_max_monitored_cap(tmp_path, monkeypatch):
    monkeypatch.setattr(store, "PRIVATE", tmp_path)
    monkeypatch.setenv("DR_STRATUM_QUOTA", "2")
    monkeypatch.setenv("DR_MAX_MONITORED_POOLS", "3")
    conn = store.connect(tmp_path / "quota.db")
    try:

        def row(addr, liq):
            return {
                "id": "solana_" + addr,
                "type": "pool",
                "attributes": {
                    "address": addr,
                    "pool_created_at": "2026-12-01T19:00:00Z",
                    "reserve_in_usd": str(liq),
                    "transactions": {"h1": {"buys": 1, "sells": 1}},
                    "volume_usd": {"h1": "100"},
                },
                "relationships": {
                    "base_token": {"data": {"id": "solana_" + B}},
                    "quote_token": {"data": {"id": "solana_" + WSOL}},
                    "dex": {"data": {"id": "pump-fun"}},
                },
            }

        # 3 low pools + 3 high pools -> quota=2 would want 4, but max_monitored=3 caps at 3!
        rows = [
            row(A, 500),
            row(B, 600),
            row(C, 700),
            row(D, 20000),
            row(E, 25000),
            row(F, 30000),
        ]
        ingest(conn, BASE_SLOT, "discovery", "pro", (1, BASE_SLOT + 5, {"data": rows}))
        selected = conn.execute("SELECT sum(selected) FROM pools").fetchone()[0]
        assert selected == 3
        high_sel = conn.execute(
            "SELECT sum(selected) FROM pools WHERE stratum='high'"
        ).fetchone()[0]
        low_sel = conn.execute(
            "SELECT sum(selected) FROM pools WHERE stratum='low'"
        ).fetchone()[0]
        assert high_sel == 2 and low_sel == 1
    finally:
        conn.close()


def test_capacity_scenarios_match_budget_ceilings():
    scens = {s["target_monitored_pools"]: s for s in sampling.capacity_scenarios()}
    # 100 pools fits 15-minute cadence within 1200/day and 30000/31d
    assert scens[100]["recommended_15m_feasible"] is True
    assert scens[100]["cadence_options"][0]["daily_credits"] == 606
    # 250 pools exceeds 15m, fits 30m
    assert scens[250]["recommended_15m_feasible"] is False
    assert scens[250]["cadence_options"][1]["fits_existing_caps"] is True
    # 500 pools exceeds 15m and 30m, fits 60m
    assert scens[500]["recommended_15m_feasible"] is False
    assert scens[500]["cadence_options"][2]["fits_existing_caps"] is True


def test_lifecycle_hysteresis_transitions_and_missing_never_collapses():
    cfg = lifecycle.LifecycleConfig()

    # 1. Hysteresis: single dip below $1000 does NOT trigger distress; 2 consecutive does;
    #    rebound to $1100 (inside hysteresis band) holds distress; 2 slots >= $1250 exits.
    obs_hyst = [
        mk_obs(BASE_SLOT + 0 * SLOT, liq=5000.0, buys=5, sells=5),
        mk_obs(BASE_SLOT + 1 * SLOT, liq=5000.0, buys=5, sells=5),
        mk_obs(BASE_SLOT + 2 * SLOT, liq=5000.0, buys=5, sells=5),
        mk_obs(
            BASE_SLOT + 3 * SLOT, liq=800.0, buys=1, sells=1
        ),  # 1st dip -> not yet distressed
        mk_obs(
            BASE_SLOT + 4 * SLOT, liq=1500.0, buys=2, sells=2
        ),  # rebound -> resets dip streak
        mk_obs(BASE_SLOT + 5 * SLOT, liq=700.0, buys=1, sells=1),  # 1st dip
        mk_obs(
            BASE_SLOT + 6 * SLOT, liq=650.0, buys=1, sells=1
        ),  # 2nd dip -> liquidity_distressed!
        mk_obs(
            BASE_SLOT + 7 * SLOT, liq=1100.0, buys=2, sells=2
        ),  # inside hysteresis band -> stays distressed
        mk_obs(BASE_SLOT + 8 * SLOT, liq=1300.0, buys=3, sells=3),  # 1st exit slot
        mk_obs(
            BASE_SLOT + 9 * SLOT, liq=1400.0, buys=4, sells=4
        ),  # 2nd exit slot -> exits distress!
    ]
    snaps, events = lifecycle.classify_pool_trajectory(A, obs_hyst, config=cfg)
    assert snaps[0].state == "newly_observed"
    assert snaps[2].state == "emerging"
    assert snaps[3].state != "liquidity_distressed"
    assert snaps[6].state == "liquidity_distressed"
    assert snaps[7].state == "liquidity_distressed"
    assert snaps[9].state != "liquidity_distressed"
    assert all(s.explanation for s in snaps)
    assert len(events) >= 2

    # 2. Missing data NEVER causes dormancy or operational collapse!
    obs_gapped = [
        mk_obs(BASE_SLOT, liq=50.0, vol=0.0, buys=0, sells=0),
        # Skip 100 slots (>24 hours of missingness!)
        mk_obs(BASE_SLOT + 101 * SLOT, liq=50.0, vol=0.0, buys=0, sells=0),
    ]
    gap_snaps, _ = lifecycle.classify_pool_trajectory(A, obs_gapped, config=cfg)
    assert all(s.state not in ("dormant", "operationally_collapsed") for s in gap_snaps)
    assert gap_snaps[50].state == "insufficient_evidence"
    assert "missing_observation" in gap_snaps[50].flags

    # 3. Expanding, contracting, established, dormant (24 covered slots), collapsed (96 slots), reviving (4 active slots)
    obs_expand = [
        mk_obs(BASE_SLOT + i * SLOT, liq=1000.0 if i < 3 else 2500.0, buys=5, sells=5)
        for i in range(6)
    ]
    exp_snaps, _ = lifecycle.classify_pool_trajectory(A, obs_expand, config=cfg)
    assert exp_snaps[-1].state == "expanding"

    obs_contract = [
        mk_obs(BASE_SLOT + i * SLOT, liq=10000.0 if i < 3 else 4500.0, buys=5, sells=5)
        for i in range(6)
    ]
    con_snaps, _ = lifecycle.classify_pool_trajectory(A, obs_contract, config=cfg)
    assert con_snaps[2].state == "established"
    assert con_snaps[-1].state == "contracting"

    # Full collapse (96 continuous covered slots L<$100, T=0, V=0) followed by revival (4 active slots)
    obs_full = [
        mk_obs(BASE_SLOT + i * SLOT, liq=50.0, vol=0.0, buys=0, sells=0)
        for i in range(96)
    ] + [
        mk_obs(BASE_SLOT + (96 + j) * SLOT, liq=2500.0, vol=400.0, buys=8, sells=4)
        for j in range(4)
    ]
    full_snaps, full_events = lifecycle.classify_pool_trajectory(
        A, obs_full, config=cfg
    )
    assert full_snaps[23].state == "dormant"
    assert full_snaps[95].state == "operationally_collapsed"
    assert full_snaps[-1].state == "reviving"
    assert full_snaps[-1].prior_episode == "operationally_collapsed"
    assert any(e.to_state == "reviving" for e in full_events)


def test_kaplan_meier_validated_against_exact_analytical_textbook_values():
    # Classic small survival dataset with ties and right-censoring:
    # Event times: t=2 (1 event, n=6 -> S=5/6), t=3 (1 censored -> n drops to 4),
    # t=5 (2 events, n=4 -> S=5/6 * 2/4 = 5/12), t=7 (1 censored -> n=1), t=9 (1 event, n=1 -> S=0)
    subjects = [
        analytics.SurvivalSubject("s1", 0, 2, True),
        analytics.SurvivalSubject("s2", 0, 3, False),
        analytics.SurvivalSubject("s3", 0, 5, True),
        analytics.SurvivalSubject("s4", 0, 5, True),
        analytics.SurvivalSubject("s5", 0, 7, False),
        analytics.SurvivalSubject("s6", 0, 9, True),
    ]
    res = analytics.kaplan_meier(subjects, min_sample_size=10)
    assert res["unstable"] is True
    assert res["n_subjects"] == 6
    assert res["events"] == 4
    assert res["censored"] == 2
    steps = {s["time"]: s for s in res["steps"]}

    assert math.isclose(steps[2]["survival"], 5 / 6, abs_tol=1e-5)
    # Greenwood SE at t=2: (5/6) * sqrt(1 / (6 * 5))
    se_2 = (5 / 6) * math.sqrt(1 / 30)
    assert math.isclose(steps[2]["se_greenwood"], se_2, abs_tol=1e-5)

    assert math.isclose(steps[5]["survival"], 5 / 12, abs_tol=1e-5)
    # Greenwood SE at t=5: (5/12) * sqrt(1/30 + 2/(4*2))
    se_5 = (5 / 12) * math.sqrt(1 / 30 + 2 / 8)
    assert math.isclose(steps[5]["se_greenwood"], se_5, abs_tol=1e-5)
    assert (
        0.0 <= steps[5]["ci_low"] <= steps[5]["survival"] <= steps[5]["ci_high"] <= 1.0
    )

    assert steps[9]["survival"] == 0.0

    # Delayed entry (left truncation): subject entering at t=4 is NOT at risk at t=2
    delayed = [
        analytics.SurvivalSubject("d1", 0, 2, True),
        analytics.SurvivalSubject("d2", 0, 6, False),
        analytics.SurvivalSubject("d3", 4, 6, True),
    ]
    d_res = analytics.kaplan_meier(delayed, min_sample_size=2)
    assert d_res["delayed_entry"] is True
    d_steps = {s["time"]: s for s in d_res["steps"]}
    # At t=2: only d1, d2 are at risk (n=2) -> S(2) = 0.5
    assert d_steps[2]["n_risk"] == 2 and d_steps[2]["survival"] == 0.5
    # At t=6: d2, d3 are at risk (n=2, 1 event) -> S(6) = 0.25
    assert d_steps[6]["n_risk"] == 2 and d_steps[6]["survival"] == 0.25

    # Age-conditioned survival: P(T > 6 | T > 2) = 0.25 / 0.5 = 0.5
    cond = analytics.age_conditioned_survival(
        delayed, current_age=2, horizon=4, min_sample_size=2
    )
    assert cond["conditional_survival"] == 0.5

    # Concentration metrics closed-form checks
    eq = analytics.concentration_metrics([100.0, 100.0, 100.0, 100.0])
    assert eq["hhi"] == 0.25 and eq["gini"] == 0.0 and eq["effective_n"] == 4.0
    mono = analytics.concentration_metrics([0.0, 0.0, 0.0, 100.0])
    assert mono["hhi"] == 1.0 and mono["gini"] == 0.75


def test_migration_proxy_detection():
    p1 = mk_pool_meta(pool=A, base=B, dex="pump-fun", frame=BASE_SLOT)
    p2 = mk_pool_meta(pool=C, base=B, dex="pumpswap", frame=BASE_SLOT)
    end_slot = BASE_SLOT + 24 * SLOT
    obs = [
        mk_obs(BASE_SLOT, pool=A, liq=10000.0),
        mk_obs(BASE_SLOT, pool=C, liq=1000.0),
        mk_obs(end_slot, pool=A, liq=2000.0),  # lost $8,000 (>=50%)
        mk_obs(
            end_slot, pool=C, liq=8000.0
        ),  # gained $7,000 (>=50% of $8k), combined $10k >= 80% of $11k
    ]
    proxies = analytics.detect_migration_proxies([p1, p2], obs, window_slots=24)
    assert len(proxies) == 1
    assert proxies[0]["kind"] == "co_movement_proxy"
    assert proxies[0]["from_pool"] == A and proxies[0]["to_pool"] == C


def test_point_in_time_features_zero_lookahead_and_forecast_resolution():
    origin = (
        BASE_SLOT + 4 * SLOT + 300
    )  # cutoff = origin - 120 = BASE_SLOT + 4*SLOT + 180
    p1 = mk_pool_meta(pool=A, base=B, frame=BASE_SLOT)
    p2_future = mk_pool_meta(pool=C, base=B, frame=BASE_SLOT + 6 * SLOT)

    pre_obs = [
        mk_obs(BASE_SLOT + i * SLOT, pool=A, liq=2000.0, buys=5, sells=5)
        for i in range(5)
    ]
    # Future observation arriving after cutoff must have ZERO impact on features!
    future_obs = [
        mk_obs(BASE_SLOT + 5 * SLOT, pool=A, liq=50.0, vol=0.0, buys=0, sells=0)
    ]

    f_before = features.build_point_in_time_features(p1, [p1], pre_obs, origin)
    f_with_future = features.build_point_in_time_features(
        p1, [p1, p2_future], pre_obs + future_obs, origin
    )
    assert f_before is not None
    assert f_before == f_with_future
    assert f_before.mint_known_pool_count == 1
    assert f_before.liquidity_usd == 2000.0

    # Stale origin (>20 min old) returns None
    assert (
        features.build_point_in_time_features(p1, [p1], pre_obs, origin + 3600) is None
    )

    # Resolution: liquidity_drop_50 positive vs negative vs censored
    ch_drop = forecast.Challenge("1" * 32, origin, 1, "liquidity_drop_50")
    pos_obs = pre_obs + [
        mk_obs(BASE_SLOT + 5 * SLOT, pool=A, liq=1800.0),
        mk_obs(BASE_SLOT + 6 * SLOT, pool=A, liq=900.0),  # <50% of 2000
        mk_obs(BASE_SLOT + 7 * SLOT, pool=A, liq=900.0),
        mk_obs(BASE_SLOT + 8 * SLOT, pool=A, liq=900.0),
    ]
    r_pos = forecast.resolve_challenge(ch_drop, A, pos_obs, retention_hours=24)
    assert r_pos.status == "resolved_positive" and r_pos.outcome == 1

    neg_obs = pre_obs + [
        mk_obs(BASE_SLOT + (5 + i) * SLOT, pool=A, liq=1900.0) for i in range(4)
    ]
    r_neg = forecast.resolve_challenge(ch_drop, A, neg_obs, retention_hours=24)
    assert r_neg.status == "resolved_negative" and r_neg.outcome == 0

    # Missing 1 slot -> negative label MUST be censored
    cens_obs = pre_obs + [
        mk_obs(BASE_SLOT + 5 * SLOT, pool=A, liq=1900.0),
        mk_obs(BASE_SLOT + 7 * SLOT, pool=A, liq=1900.0),
        mk_obs(BASE_SLOT + 8 * SLOT, pool=A, liq=1900.0),
    ]
    r_cens = forecast.resolve_challenge(ch_drop, A, cens_obs, retention_hours=24)
    assert r_cens.status == "censored_incomplete_coverage" and r_cens.outcome is None

    # 72h target under 24h retention -> unavailable_retention_exceeded
    ch_72 = forecast.Challenge("2" * 32, origin, 72, "distress")
    r_72 = forecast.resolve_challenge(ch_72, A, pos_obs, retention_hours=24)
    assert r_72.status == "unavailable_retention_exceeded"
    assert r_72.resolvable_under_retention is False

    # Participation up & down resolution
    ch_up = forecast.Challenge("3" * 32, origin, 1, "participation_up")
    up_obs = pre_obs + [
        mk_obs(BASE_SLOT + (5 + i) * SLOT, pool=A, liq=2000.0, buys=15, sells=10)
        for i in range(4)
    ]
    assert forecast.resolve_challenge(ch_up, A, up_obs).outcome == 1

    # Synthetic scoring sanity check
    assert forecast.brier_score([900000, 100000], [1, 0]) == 0.01
    assert forecast.clipped_log_loss([900000, 100000], [1, 0]) < 0.11


def test_retention_policy_and_audit(tmp_path, monkeypatch):
    monkeypatch.setattr(store, "PRIVATE", tmp_path)
    monkeypatch.setattr(governance, "PRIVATE", tmp_path)
    with pytest.raises(ValueError, match="archive authorization"):
        governance.RetentionPolicy(raw_hours=6, data_hours=72, archive_authorized=False)

    auth_pol = governance.RetentionPolicy(
        raw_hours=6, data_hours=72, archive_authorized=True, authorized_archive_days=3
    )
    assert auth_pol.max_horizon_hours_resolvable() == 72

    conn = store.connect(tmp_path / "ret.db")
    try:
        dump = tmp_path / "d1-migration.sql"
        dump.write_text("-- temp\n")
        report = governance.audit_retention(conn, now=BASE_SLOT + 100)
        assert report["compliant"] is False
        assert any("d1-migration.sql" in f for f in report["findings"])

        # Prune removes aged sql dumps
        import os

        os.utime(dump, (BASE_SLOT - 30000, BASE_SLOT - 30000))
        store.prune(conn, BASE_SLOT + 100)
        assert not dump.exists()
        clean = governance.audit_retention(conn, now=BASE_SLOT + 100)
        assert clean["compliant"] is True
    finally:
        conn.close()
