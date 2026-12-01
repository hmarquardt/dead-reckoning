"""Offline synthetic tests for Research Distillation, The Daily Reckoning, and Provider Independence."""

import math
import statistics

import pytest

from observatory import analytics, distill, forecast, governance, provider

A, B, C = (ch * 32 for ch in "ABC")
WSOL = "So11111111111111111111111111111111111111112"


def test_five_artifact_classifications_and_strict_retention_authorization():
    assert set(governance.ARTIFACT_CLASSIFICATIONS) == {
        "licensed_observations",
        "restricted_derivatives",
        "original_research",
        "independently_sourced_evidence",
        "operational_metadata",
    }

    # Restricted derivatives CANNOT be retained >24h without written grant_reference,
    # even when aggregated, anonymized, and mathematically non-reconstructible!
    with pytest.raises(PermissionError, match="non-reconstructability"):
        governance.RetentionAuthorization(
            classification=governance.ARTIFACT_RESTRICTED_DERIVATIVES,
            authorized=False,
            authority_source="aggregated_anonymized_non_reconstructible",
            max_retention_hours=720,
        )

    restricted_default = governance.default_authorization(
        governance.ARTIFACT_RESTRICTED_DERIVATIVES, synthetic=False
    )
    assert restricted_default.authorized is False
    assert restricted_default.max_retention_hours == 24
    with pytest.raises(PermissionError):
        restricted_default.assert_retention_allowed(48)

    # Written grant unlocks authorized retention explicitly
    granted = governance.default_authorization(
        governance.ARTIFACT_RESTRICTED_DERIVATIVES,
        grant_reference="CG-2026-GRANT-01",
        max_retention_hours=720,
    )
    assert granted.authorized is True
    granted.assert_retention_allowed(720)

    # Independently sourced onchain evidence & operational metadata have independent retention
    indep = governance.default_authorization(
        governance.ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE
    )
    assert indep.authorized is True
    indep.assert_retention_allowed(24 * 90)

    ops = governance.default_authorization(governance.ARTIFACT_OPERATIONAL_METADATA)
    assert ops.authorized is True
    ops.assert_retention_allowed(24 * 32)


def test_running_distribution_welford_and_merge_match_batch():
    xs = [12.5, 450.0, 999.0, 1200.0, 5400.0, 15000.0, 120000.0]
    d_all = distill.RunningDistribution()
    for x in xs:
        d_all.update(x)
    d_all.update(None)

    # Split and merge via Chan's formula
    d1, d2 = distill.RunningDistribution(), distill.RunningDistribution()
    for x in xs[:3]:
        d1.update(x)
    d1.update(None)
    for x in xs[3:]:
        d2.update(x)
    merged = d1.merge(d2)

    assert merged.count == d_all.count == len(xs)
    assert merged.missing_count == 1
    assert math.isclose(merged.mean, statistics.mean(xs), rel_tol=1e-9)
    assert math.isclose(merged.std, statistics.stdev(xs), rel_tol=1e-9)
    assert merged.min_val == min(xs) and merged.max_val == max(xs)
    assert merged.bins == d_all.bins
    assert sum(merged.bins) == len(xs)


def test_online_survival_and_transitions_match_batch_analytics():
    subjects = [
        analytics.SurvivalSubject("s1", 0, 2, True),
        analytics.SurvivalSubject("s2", 0, 3, False),
        analytics.SurvivalSubject("s3", 0, 5, True),
        analytics.SurvivalSubject("s4", 0, 5, True),
        analytics.SurvivalSubject("s5", 0, 7, False),
        analytics.SurvivalSubject("s6", 0, 9, True),
    ]
    batch_km = analytics.kaplan_meier(subjects, min_sample_size=10)

    online_km = distill.OnlineSurvivalRiskTable()
    for s in subjects:
        online_km.record_subject_outcome(s.entry_time, s.exit_time, s.event_observed)
    stream_km = online_km.estimate(min_sample_size=10)

    assert stream_km["n_subjects"] == batch_km["n_subjects"]
    assert stream_km["events"] == batch_km["events"]
    assert stream_km["censored"] == batch_km["censored"]
    assert stream_km["steps"] == batch_km["steps"]

    # Delayed entry parity
    delayed = [
        analytics.SurvivalSubject("d1", 0, 2, True),
        analytics.SurvivalSubject("d2", 0, 6, False),
        analytics.SurvivalSubject("d3", 4, 6, True),
    ]
    online_delayed = distill.OnlineSurvivalRiskTable()
    for s in delayed:
        online_delayed.record_subject_outcome(
            s.entry_time, s.exit_time, s.event_observed
        )
    assert (
        online_delayed.estimate(min_sample_size=2)["steps"]
        == analytics.kaplan_meier(delayed, min_sample_size=2)["steps"]
    )

    # Transition matrix parity
    trans = distill.OnlineTransitionAccumulator()
    trans.record("emerging", "liquidity_distressed")
    trans.record("emerging", "established")
    trans.record("dormant", "reviving")
    summary = trans.summary(min_row_n=10)
    assert summary["total_transitions"] == 3
    assert summary["rows"]["emerging"]["transitions"]["established"]["rate"] == 0.5


def test_online_forecast_calibration_matches_batch_scoring():
    probs = [900000, 800000, 200000, 100000, 500000]
    outcomes = [1, 1, 0, 0, 1]
    cal = distill.OnlineForecastCalibration()
    for p, y in zip(probs, outcomes):
        cal.record_resolved(p, y)
    cal.record_abstention()
    cal.record_censored()

    s = cal.summary(min_sample_size=10)
    assert s["resolved_n"] == 5
    assert s["abstained_n"] == 1
    assert s["censored_n"] == 1
    assert s["brier_score"] == forecast.brier_score(probs, outcomes)
    assert s["clipped_log_loss"] == forecast.clipped_log_loss(probs, outcomes)
    assert s["unstable"] is True
    assert sum(b["n"] for b in s["calibration_bins"]) == 5


def test_population_distiller_and_daily_reckoning_anti_circumvention():
    distiller = distill.PopulationEcologyDistiller(
        source_classification=governance.ARTIFACT_RESTRICTED_DERIVATIVES
    )
    for i in range(12):
        distiller.ingest_discovery_point(
            slot=1796155200 + (i // 4) * 900,
            dex="pump-fun" if i % 2 == 0 else "pumpswap",
            liquidity_usd=500.0 * (i + 1),
            age_seconds=30.0 * (i + 1),
            cohort_id="frame-1796155200",
        )
        distiller.distress_survival.record_subject_outcome(0, (i + 1) * 900, i % 3 == 0)
    distiller.transitions.record("emerging", "liquidity_distressed")
    distiller.calibration.record_resolved(750000, 1)
    distiller.record_population_snapshot(
        monitored_pools=12,
        distinct_mints=11,
        state_counts={"emerging": 8, "liquidity_distressed": 4},
        pool_liquidities=[500.0 * (i + 1) for i in range(12)],
        ever_dormant_or_collapsed=2,
        revived_given_dormant=1,
    )

    art = distiller.emit_artifact(
        generated_at_utc="2026-12-01T21:45:00Z",
        start_utc="2026-12-01T19:30:00Z",
        end_utc="2026-12-01T21:45:00Z",
        provider_ids=["synthetic-generator"],
        synthetic=True,
    )
    assert art.schema_version == "research-artifact/v1.0"
    assert art.contains_per_entity_history is False
    assert art.sample_size["monitored_pools"] == 12
    assert art.sample_size["unstable"] is False
    assert A not in art.to_json()

    edition = distill.build_daily_reckoning_edition(
        edition_date_utc="2026-12-01",
        published_at_utc="2026-12-01T22:00:00Z",
        artifact=art,
        original_findings=[
            "Synthetic cohort exhibited 33.3% liquidity distress prevalence under v1.1 rules.",
            "Page-1 discovery turnover remained elevated across consecutive 15-minute frames.",
        ],
        limitations=[
            "Synthetic validation edition; does not represent live Solana population.",
        ],
        synthetic_draft=True,
    )
    md = distill.render_daily_reckoning_markdown(edition)
    assert "The Daily Reckoning — 2026-12-01 UTC" in md
    assert "Data by Coingecko API" in md
    assert "SYNTHETIC VALIDATION DRAFT" in md

    # Anti-circumvention: per-entity Solana addresses are rejected!
    with pytest.raises(PermissionError, match="Per-entity Solana addresses"):
        distill.build_daily_reckoning_edition(
            edition_date_utc="2026-12-01",
            published_at_utc="2026-12-01T22:00:00Z",
            artifact=art,
            original_findings=[f"Pool {A} dropped sharply."],
            limitations=["Synthetic."],
            synthetic_draft=True,
        )


def test_provider_independent_interface_coingecko_and_solana_rpc():
    cg = provider.CoinGeckoProviderAdapter()
    cg_row = {
        "id": "solana_" + A,
        "type": "pool",
        "attributes": {
            "address": A,
            "pool_created_at": "2026-12-01T19:00:00Z",
            "reserve_in_usd": "4500.5",
            "base_token_price_usd": "0.02",
            "transactions": {"h1": {"buys": 4, "sells": 2}},
            "volume_usd": {"h1": "800.0"},
        },
        "relationships": {
            "base_token": {"data": {"id": "solana_" + B}},
            "quote_token": {"data": {"id": "solana_" + WSOL}},
            "dex": {"data": {"id": "pump-fun"}},
        },
    }
    cg_obs = cg.normalize_pool_rows([cg_row], slot=1796155200, received=1796155210.0)
    assert len(cg_obs) == 1
    assert cg_obs[0].provenance_tier == governance.ARTIFACT_LICENSED_OBSERVATIONS
    assert cg_obs[0].liquidity_usd == 4500.5

    rpc = provider.SolanaRpcProviderAdapter()
    mint_prov = rpc.parse_mint_account(
        mint=B,
        rpc_account_result={
            "context": {"slot": 310000000},
            "value": {
                "data": {
                    "parsed": {
                        "info": {
                            "decimals": 6,
                            "supply": "1000000000000000",
                            "mintAuthority": None,
                            "freezeAuthority": None,
                        }
                    }
                }
            },
        },
        earliest_signature_block_time=1796150000,
    )
    assert (
        mint_prov.provenance_tier == governance.ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE
    )
    assert mint_prov.mint_authority_active is False
    assert mint_prov.mint_initialized_block_time == 1796150000

    rpc_obs = rpc.normalize_pool_rows(
        [
            {
                "pool": A,
                "base_mint": B,
                "quote_mint": WSOL,
                "dex": "pumpswap",
                "finalized_slot": 310000100,
                "base_vault_amount": 500000.0,
                "quote_vault_amount": 25.5,
            }
        ],
        slot=1796155200,
        received=1796155215.0,
    )
    assert (
        rpc_obs[0].provenance_tier == governance.ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE
    )
    assert rpc_obs[0].liquidity_usd is None  # no unverified USD oracle assumed
    assert rpc_obs[0].quote_vault_amount == 25.5
