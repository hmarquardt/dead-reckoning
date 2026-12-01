"""Phase 2 comprehensive offline test suite: Proof of Signal, independent Solana evidence & Daily Reckoning."""

import base64
import json
import math
import struct
from pathlib import Path

import httpx
import pytest

from observatory.analytics import SurvivalSubject
from observatory.attestation import (
    MEMO_PROGRAM_ID,
    build_merkle_batch,
    build_signed_memo_tx_offline,
    format_memo_payload,
    generate_merkle_proof,
    submit_devnet_memo,
    verify_finalized_memo_transaction,
    verify_merkle_proof,
)
from observatory.competition import (
    connect_competition_db,
    register_round,
    resolve_independent_challenge,
    resolve_pending_challenges,
    run_competition_round,
)
from observatory.daily_reckoning import generate_daily_reckoning_package
from observatory.distill import PopulationEcologyDistiller
from observatory.evaluation import (
    build_leaderboard,
    cluster_bootstrap_ci,
    compare_models_matched,
    murphy_brier_decomposition,
)
from observatory.features import FEATURE_VERSION
from observatory.forecast import (
    INDEPENDENT_TARGETS,
    MARKET_TARGETS,
    TARGET_METADATA,
    Challenge,
    commitment,
    retention_resolvability,
)
from observatory.governance import (
    ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE,
    ARTIFACT_LICENSED_OBSERVATIONS,
    ARTIFACT_RESTRICTED_DERIVATIVES,
)
from observatory.identity import ObservationRecord, classify_quote_asset
from observatory.models import (
    EVIDENCE_SCHEMA_VERSION,
    AnthropicAgentAdapter,
    DeepSeekAgentAdapter,
    EvidencePacket,
    EwmaTrendModel,
    ForecastOutput,
    GeminiAgentAdapter,
    LogisticRegressionModel,
    OpenAIAgentAdapter,
    PersistenceBaseline,
    RuleBasedLiquidityActivityBaseline,
    StratifiedBaseRateBaseline,
    SurvivalHazardForecaster,
    UnconditionalBaseRateBaseline,
    build_forecast_prompt,
    check_ai_transfer_governance,
    check_training_governance,
    discover_available_ai_providers,
    parse_ai_probability_response,
    validate_probability_ppm,
)
from observatory.solana_pilot import (
    PUMPSWAP_POOL_DISCRIMINATOR,
    PUMPSWAP_PROGRAM_ID,
    SolanaRpcClient,
    b58encode,
    classify_pumpswap_tx,
    connect_independent_db,
    decode_pumpswap_pool_account,
    run_pumpswap_pilot_cycle,
)


def _packet(
    challenge_id: str = "ch-1",
    *,
    target: str = "quote_reserve_drop_50",
    horizon_hours: int = 1,
    provenance_tier: str = ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE,
    stratum: str = "mid_native",
    lifecycle_state: str = "independent_chain_native",
    features: dict | None = None,
) -> EvidencePacket:
    return EvidencePacket(
        schema_version=EVIDENCE_SCHEMA_VERSION,
        challenge_id=challenge_id,
        origin_utc=1_800_003_600,
        cutoff_utc=1_800_003_480,
        horizon_hours=horizon_hours,
        target=target,
        provenance_tier=provenance_tier,
        feature_version=FEATURE_VERSION,
        stratum=stratum,
        lifecycle_state=lifecycle_state,
        features=features
        if features is not None
        else {
            "log1p_liquidity": 6.2,
            "quote_vault_amount": 45.0,
            "liquidity_ratio_1h": 0.85,
            "liquidity_drawdown_6h": 0.15,
            "tx_h1": 12,
            "buy_ratio_1h": 0.55,
            "consecutive_zero_tx_slots": 0,
            "coverage_ratio_1h": 1.0,
            "age_since_discovery_s": 7200,
            "recent_swaps": 4,
        },
    )


def _make_pumpswap_pool_b64(
    *, lp_supply: int = 123_456_789, quote_sol: bool = True
) -> str:
    wsol = bytes.fromhex(
        "069b8857feab8184fb687f634618c035dac439dc1aeb3b5598a0f00000000001"
    )
    buf = bytearray(301)
    buf[0:8] = PUMPSWAP_POOL_DISCRIMINATOR
    buf[8] = 253
    struct.pack_into("<H", buf, 9, 2)
    buf[11:43] = bytes([0x11]) * 32
    buf[43:75] = bytes([0x22]) * 32
    buf[75:107] = wsol if quote_sol else bytes([0x33]) * 32
    buf[107:139] = bytes([0x44]) * 32
    buf[139:171] = bytes([0x55]) * 32
    buf[171:203] = bytes([0x66]) * 32
    struct.pack_into("<Q", buf, 203, lp_supply)
    return base64.b64encode(bytes(buf)).decode("ascii")


# ---------------------------------------------------------------------------
# 2.0 Scientific Readiness & Target Resolvability
# ---------------------------------------------------------------------------


def test_retention_resolvability_disqualifies_both_24h_and_72h_under_24h_retention():
    ok_1h, reason_1h = retention_resolvability(1, retention_hours=24)
    ok_6h, reason_6h = retention_resolvability(6, retention_hours=24)
    ok_24h, reason_24h = retention_resolvability(24, retention_hours=24)
    ok_72h, reason_72h = retention_resolvability(72, retention_hours=24)

    assert ok_1h is True and "resolvable" in reason_1h
    assert ok_6h is True and "resolvable" in reason_6h
    assert ok_24h is False and "exceeds" in reason_24h
    assert ok_72h is False and "exceeds" in reason_72h

    # Under extended 96h retention (only if authorized), 24h & 72h become resolvable
    assert retention_resolvability(24, retention_hours=96)[0] is True
    assert retention_resolvability(72, retention_hours=96)[0] is True

    # Target catalog distinguishes market vs independent targets and flags overlap
    assert "quote_reserve_drop_50" in INDEPENDENT_TARGETS
    assert "liquidity_drop_50" in MARKET_TARGETS
    assert TARGET_METADATA["active"]["priority"] == "redundant_overlap"
    assert TARGET_METADATA["revival"]["priority"] == "conditional"


# ---------------------------------------------------------------------------
# 2.1 Three-Tier Forecasting Engine & Licensing Governance Boundaries
# ---------------------------------------------------------------------------


def test_probability_validation_and_licensing_governance_boundaries():
    assert validate_probability_ppm(None) is None
    assert validate_probability_ppm(0) == 0
    assert validate_probability_ppm(1_000_000) == 1_000_000
    with pytest.raises(ValueError):
        validate_probability_ppm(-1)
    with pytest.raises(ValueError):
        validate_probability_ppm(1_000_001)
    with pytest.raises(ValueError):
        validate_probability_ppm(True)
    with pytest.raises(ValueError):
        validate_probability_ppm(0.5)

    # Licensed data training & external AI transfer MUST fail closed without grant
    with pytest.raises(PermissionError):
        check_training_governance(ARTIFACT_LICENSED_OBSERVATIONS)
    with pytest.raises(PermissionError):
        check_training_governance(
            ARTIFACT_LICENSED_OBSERVATIONS,
            training_authorized=True,
            grant_reference=None,
        )
    check_training_governance(
        ARTIFACT_LICENSED_OBSERVATIONS,
        training_authorized=True,
        grant_reference="GRANT-WRITTEN-2026-001",
    )
    check_training_governance(ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE)

    with pytest.raises(PermissionError):
        check_ai_transfer_governance(ARTIFACT_LICENSED_OBSERVATIONS)
    check_ai_transfer_governance(ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE)


def test_tier1_baselines_and_tier2_statistical_models():
    train = []
    for i in range(40):
        high_risk = i % 2 == 0
        p = _packet(
            f"tr-{i}",
            stratum="low_native" if high_risk else "high_native",
            features={
                "log1p_liquidity": 2.0 if high_risk else 10.0,
                "quote_vault_amount": 3.0 if high_risk else 250.0,
                "liquidity_ratio_1h": 0.45 if high_risk else 1.15,
                "liquidity_drawdown_6h": 0.55 if high_risk else 0.05,
                "tx_h1": 0 if high_risk else 25,
                "buy_ratio_1h": 0.2 if high_risk else 0.7,
                "consecutive_zero_tx_slots": 4 if high_risk else 0,
                "coverage_ratio_1h": 1.0,
                "age_since_discovery_s": 1800,
                "recent_swaps": 0 if high_risk else 9,
            },
        )
        train.append((p, 1 if high_risk else 0))

    risky_pkt = train[0][0]
    safe_pkt = train[1][0]

    # Tier 1 Baselines
    m_pers = PersistenceBaseline()
    m_uncond = UnconditionalBaseRateBaseline().fit(train)
    m_strat = StratifiedBaseRateBaseline(prior_strength=2.0).fit(train)
    m_rules = RuleBasedLiquidityActivityBaseline()

    for m in (m_pers, m_uncond, m_strat, m_rules):
        out = m.predict(risky_pkt)
        assert isinstance(out, ForecastOutput)
        assert out.probability_ppm is not None and 0 <= out.probability_ppm <= 1_000_000
    assert (
        m_strat.predict(risky_pkt).probability_ppm
        > m_strat.predict(safe_pkt).probability_ppm
    )
    assert (
        m_rules.predict(risky_pkt).probability_ppm
        > m_rules.predict(safe_pkt).probability_ppm
    )

    # Tier 2 Statistical models: Logistic regression, EWMA trend, Survival hazard
    m_lr = LogisticRegressionModel(l2=0.5, lr=0.2, epochs=200).fit(train)
    assert (
        m_lr.predict(risky_pkt).probability_ppm > m_lr.predict(safe_pkt).probability_ppm
    )

    m_ewma = EwmaTrendModel()
    assert (
        m_ewma.predict(risky_pkt).probability_ppm
        > m_ewma.predict(safe_pkt).probability_ppm
    )

    subjects = [
        SurvivalSubject(
            subject_id=f"s-{i}",
            entry_time=0.0,
            exit_time=3600.0 if i < 12 else 14400.0,
            event_observed=i < 12,
        )
        for i in range(20)
    ]
    m_surv = SurvivalHazardForecaster(min_risk_n=5).fit(
        "quote_reserve_drop_50",
        subjects,
        provenance_tier=ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE,
    )
    surv_out = m_surv.predict(risky_pkt)
    assert (
        surv_out.probability_ppm is not None
        and 0 <= surv_out.probability_ppm <= 1_000_000
    )

    # Refuses fitting on licensed_observations without explicit authorization
    licensed_pkt = _packet("lic-1", provenance_tier=ARTIFACT_LICENSED_OBSERVATIONS)
    with pytest.raises(PermissionError):
        LogisticRegressionModel().fit([(licensed_pkt, 1)])
    with pytest.raises(PermissionError):
        SurvivalHazardForecaster().fit(
            "liquidity_drain_50",
            subjects,
            provenance_tier=ARTIFACT_LICENSED_OBSERVATIONS,
        )


def test_tier3_ai_adapters_mocked_and_governance_and_provider_discovery(monkeypatch):
    pkt = _packet("ai-ch-1")
    prompt = build_forecast_prompt(pkt)
    assert "quote_reserve_drop_50" in prompt
    assert parse_ai_probability_response('{"probability_ppm": 420000}') == (
        420_000,
        None,
    )
    assert parse_ai_probability_response(
        '{"probability_ppm": null, "abstain_reason": "insufficient_signal"}'
    ) == (None, "insufficient_signal")
    assert parse_ai_probability_response("not valid json")[0] is None

    def _mock_client(payload: dict, status_code: int = 200) -> httpx.Client:
        transport = httpx.MockTransport(
            lambda req: httpx.Response(status_code, json=payload)
        )
        return httpx.Client(transport=transport)

    stub_cred = "stub"

    # OpenAI
    oa = OpenAIAgentAdapter(
        "gpt-4o-mini",
        api_key=stub_cred,
        client=_mock_client(
            {
                "choices": [{"message": {"content": '{"probability_ppm": 350000}'}}],
                "usage": {"prompt_tokens": 200, "completion_tokens": 20},
            }
        ),
    )
    out_oa = oa.predict(pkt)
    assert out_oa.probability_ppm == 350_000
    assert out_oa.cost_usd > 0 and out_oa.input_tokens == 200

    # DeepSeek
    ds = DeepSeekAgentAdapter(
        "deepseek-chat",
        api_key=stub_cred,
        client=_mock_client(
            {
                "choices": [{"message": {"content": '{"probability_ppm": 610000}'}}],
                "usage": {"prompt_tokens": 180, "completion_tokens": 15},
            }
        ),
    )
    assert ds.predict(pkt).probability_ppm == 610_000

    # Gemini
    gm = GeminiAgentAdapter(
        "gemini-2.5-flash",
        api_key=stub_cred,
        client=_mock_client(
            {
                "candidates": [
                    {"content": {"parts": [{"text": '{"probability_ppm": 280000}'}]}}
                ],
                "usageMetadata": {"promptTokenCount": 190, "candidatesTokenCount": 12},
            }
        ),
    )
    assert gm.predict(pkt).probability_ppm == 280_000

    # Anthropic
    an = AnthropicAgentAdapter(
        "claude-haiku-4-5",
        api_key=stub_cred,
        client=_mock_client(
            {
                "content": [{"type": "text", "text": '{"probability_ppm": 520000}'}],
                "usage": {"input_tokens": 210, "output_tokens": 18},
            }
        ),
    )
    assert an.predict(pkt).probability_ppm == 520_000

    # HTTP 429 error -> clean abstention, never crash
    an_err = AnthropicAgentAdapter(
        "claude-haiku-4-5",
        api_key=stub_cred,
        client=_mock_client({"error": "rate_limited"}, status_code=429),
    )
    err_out = an_err.predict(pkt)
    assert err_out.probability_ppm is None
    assert err_out.abstain_reason is not None

    # Missing key -> clean abstention
    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)
    ds_nokey = DeepSeekAgentAdapter("deepseek-chat", api_key=None)
    assert ds_nokey.predict(pkt).abstain_reason == "missing_DEEPSEEK_API_KEY"

    # Licensed data transfer blocked unless explicitly authorized
    lic_pkt = _packet("lic-ai", provenance_tier=ARTIFACT_LICENSED_OBSERVATIONS)
    with pytest.raises(PermissionError):
        oa.predict(lic_pkt)

    # Provider discovery reports boolean presence ONLY (never raw secret values)
    monkeypatch.setenv("OPENAI_API_KEY", "dummy-value-must-never-appear")
    disc = discover_available_ai_providers()
    serialized = json.dumps(disc)
    assert "dummy-value-must-never-appear" not in serialized
    assert disc["openai"]["configured"] is True


# ---------------------------------------------------------------------------
# 2.2, 2.3 & 2.4 Fair Competition, Idempotent Resolution & Evaluation
# ---------------------------------------------------------------------------


def test_competition_immutability_budget_resolution_and_leaderboard(tmp_path: Path):
    db = connect_competition_db(tmp_path / "comp.sqlite")
    t0 = 1_800_000_000

    # Registering a 24h licensed round under 24h retention MUST fail closed
    with pytest.raises(PermissionError, match="exceeds"):
        register_round(
            db,
            round_id="bad-24h",
            origin_utc=t0 + 60,
            horizon_hours=24,
            target="liquidity_drain_50",
            provenance_tier=ARTIFACT_LICENSED_OBSERVATIONS,
            subjects=[{"subject_id": "p1", "cluster_id": "m1", "features": {}}],
            retention_hours=24,
        )

    # Register independent 1h round across 12 distinct base-mint clusters
    subjects = [
        {
            "subject_id": f"pool-{i}",
            "cluster_id": f"mint-{i}",
            "stratum": "low_native" if i < 6 else "high_native",
            "lifecycle_state": "independent_chain_native",
            "features": {
                "quote_vault_amount": 4.0 if i < 6 else 150.0,
                "liquidity_ratio_1h": 0.6 if i < 6 else 1.05,
                "recent_swaps": 0 if i < 6 else 5,
            },
        }
        for i in range(12)
    ]
    packets = register_round(
        db,
        round_id="indep-r1",
        origin_utc=t0 + 60,
        horizon_hours=1,
        target="quote_reserve_drop_50",
        provenance_tier=ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE,
        subjects=subjects,
        now=float(t0),
    )
    assert len(packets) == 12

    # Late decision_utc >= origin_utc MUST be rejected
    with pytest.raises(ValueError, match="decision_utc"):
        run_competition_round(
            db,
            "indep-r1",
            [PersistenceBaseline()],
            decision_utc=t0 + 60,
            now=float(t0 + 60),
        )

    # Run fair competition with 3 models sharing identical EvidencePackets
    models = [
        PersistenceBaseline(),
        RuleBasedLiquidityActivityBaseline(),
        EwmaTrendModel(),
    ]
    run1 = run_competition_round(
        db, "indep-r1", models, decision_utc=t0 + 10, now=float(t0 + 10)
    )
    assert run1["recorded"] == 36
    assert run1["skipped_existing"] == 0

    # Re-running the same round MUST NOT overwrite existing forecasts (immutable first-write)
    run2 = run_competition_round(
        db, "indep-r1", models, decision_utc=t0 + 20, now=float(t0 + 20)
    )
    assert run2["recorded"] == 0
    assert run2["skipped_existing"] == 36

    # Build independent snapshots: pools 0..5 drop >50%, pools 6..10 stay stable, pool 11 censored
    snaps = []
    for i in range(12):
        q0 = 4.0 if i < 6 else 150.0
        snaps.append(
            {
                "slot": t0,
                "pool": f"pool-{i}",
                "received": float(t0 - 120),
                "quote_vault_amount": q0,
                "swap_count": 1,
                "lp_supply": 1000,
            }
        )
        n_follow = 2 if i == 11 else 4
        for step in range(1, n_follow + 1):
            q_val = q0 * 0.35 if (i < 6 and step >= 2) else q0 * 0.95
            snaps.append(
                {
                    "slot": t0 + step * 900,
                    "pool": f"pool-{i}",
                    "received": float(t0 + step * 900),
                    "quote_vault_amount": q_val,
                    "swap_count": 0 if i < 6 else 2,
                    "lp_supply": 1000,
                }
            )

    # Before maturity -> 0 settled
    early = resolve_pending_challenges(
        db, now=float(t0 + 1800), independent_snapshots=snaps
    )
    assert early["settled"] == 0

    # After maturity -> 12 settled (6 positive, 5 negative, 1 censored)
    settled1 = resolve_pending_challenges(
        db, now=float(t0 + 6000), independent_snapshots=snaps
    )
    assert settled1["settled"] == 12
    assert settled1["by_status"] == {
        "resolved_positive": 6,
        "resolved_negative": 5,
        "censored_incomplete_coverage": 1,
    }

    # Idempotent second pass -> 0 duplicate settlements
    settled2 = resolve_pending_challenges(
        db, now=float(t0 + 6010), independent_snapshots=snaps
    )
    assert settled2["settled"] == 0

    # Leaderboard & matched-case comparison
    lb = build_leaderboard(
        db, reference_model_id="tier1_persistence", min_sample_size=10
    )
    assert lb["primary_metric"] == "brier_score_and_clipped_log_loss"
    assert len(lb["models"]) == 3
    for m in lb["models"]:
        assert m["scored_n"] == 11
        assert m["brier_ci_95_cluster"]["clusters"] == 11
        assert m["brier_ci_95_cluster"]["ci_low"] is not None
        assert m["murphy_decomposition"]["n"] == 11
    assert len(lb["matched_vs_reference"]) == 2
    assert all(c["qualified_ranking"] is True for c in lb["matched_vs_reference"])
    db.close()


def test_murphy_brier_identity_and_cluster_bootstrap_and_unqualified_matched_pair():
    probs = [100_000, 150_000, 800_000, 850_000, 500_000, 520_000, 200_000, 900_000]
    ys = [0, 0, 1, 1, 0, 1, 0, 1]
    m = murphy_brier_decomposition(probs, ys, num_bins=5)
    reconstructed = (
        m["reliability"] - m["resolution"] + m["uncertainty"] + m["within_bin_residual"]
    )
    assert math.isclose(m["brier"], reconstructed, abs_tol=1e-5)

    ci = cluster_bootstrap_ci([("c1", 0.1), ("c1", 0.2), ("c2", 0.4), ("c3", 0.3)])
    assert ci["clusters"] == 3 and ci["ci_low"] <= ci["mean"] <= ci["ci_high"]

    # Matched-case comparison marks low-overlap or small-n pairs as unqualified
    rows_a = [
        {
            "challenge_id": f"c{i}",
            "cluster_id": f"m{i}",
            "probability_ppm": 200_000,
            "outcome": 0,
        }
        for i in range(5)
    ]
    rows_b = [
        {
            "challenge_id": f"c{i}",
            "cluster_id": f"m{i}",
            "probability_ppm": 800_000,
            "outcome": 0,
        }
        for i in range(5)
    ]
    cmp_small = compare_models_matched(
        rows_a, rows_b, model_a="a", model_b="b", min_sample_size=20
    )
    assert cmp_small["matched_n"] == 5
    assert cmp_small["qualified_ranking"] is False


def test_resolve_independent_challenge_lp_supply_change():
    ch = Challenge(
        challenge_id="a" * 32,
        origin_utc=1_800_000_060,
        horizon_hours=1,
        target="lp_supply_change",
    )
    snaps = [
        {
            "slot": 1_800_000_000,
            "pool": "pool-lp",
            "received": 1_799_999_900.0,
            "lp_supply": 1000,
        },
        {
            "slot": 1_800_000_900,
            "pool": "pool-lp",
            "received": 1_800_000_900.0,
            "lp_supply": 1000,
        },
        {
            "slot": 1_800_001_800,
            "pool": "pool-lp",
            "received": 1_800_001_800.0,
            "lp_supply": 750,
        },
    ]
    res = resolve_independent_challenge(ch, "pool-lp", snaps)
    assert res.status == "resolved_positive" and res.outcome == 1


# ---------------------------------------------------------------------------
# 2.5 Solana Cryptographic Attestations & Memo v2 Verification
# ---------------------------------------------------------------------------


def test_merkle_batch_proofs_tamper_detection_and_offline_solana_memo(tmp_path: Path):
    digests = [
        commitment(
            Challenge(
                challenge_id=f"{i:032x}",
                origin_utc=1_800_003_600,
                horizon_hours=1,
                target="quote_reserve_drop_50",
            ),
            revision="persistence/v1.0",
            probability_ppm=500_000,
            nonce_hex=f"{i:064x}",
            sequence=i + 1,
            decision_utc=1_800_003_500,
        )
        for i in range(5)
    ]
    batch = build_merkle_batch("indep-r1", digests, deadline_utc=1_800_003_599)
    assert batch.memo_payload == format_memo_payload(
        "indep-r1", 5, batch.root_hex, 1_800_003_599
    )
    assert batch.memo_payload.startswith("DR1|indep-r1|5|")

    # Every leaf verifies; tampered digest or root fails
    for d in batch.ordered_digests:
        proof = generate_merkle_proof(batch.ordered_digests, d)
        assert verify_merkle_proof(d, proof, batch.root_hex) is True
        assert verify_merkle_proof("ff" * 32, proof, batch.root_hex) is False
        assert verify_merkle_proof(d, proof, "00" * 32) is False

    # Offline Ed25519 Solana Memo v2 transaction builder + signature self-verification
    keypair = tmp_path / "devnet-key.json"
    built = build_signed_memo_tx_offline(batch.memo_payload, keypair)
    assert built["verifiedLocal"] is True
    assert built["txBytes"] > 100
    assert built["memo"] == batch.memo_payload

    # Refuses mainnet RPC submission
    with pytest.raises(PermissionError, match="Mainnet"):
        submit_devnet_memo(
            batch.memo_payload, keypair, rpc_url="https://api.mainnet-beta.solana.com"
        )

    # Finalized Memo RPC verification: valid, late blockTime, wrong memo, and tx error
    valid_rpc = {
        "slot": 420_000_000,
        "blockTime": 1_800_003_550,
        "meta": {"err": None},
        "transaction": {
            "message": {
                "instructions": [
                    {"programId": MEMO_PROGRAM_ID, "parsed": batch.memo_payload}
                ]
            }
        },
    }
    assert (
        verify_finalized_memo_transaction(
            valid_rpc, batch.memo_payload, earliest_origin_utc=1_800_003_600
        )["valid"]
        is True
    )

    late_rpc = {**valid_rpc, "blockTime": 1_800_003_600}
    assert (
        verify_finalized_memo_transaction(
            late_rpc, batch.memo_payload, earliest_origin_utc=1_800_003_600
        )["reason"]
        == "commitment_not_prior_to_origin"
    )

    err_rpc = {**valid_rpc, "meta": {"err": {"InstructionError": [0, "Custom"]}}}
    assert (
        verify_finalized_memo_transaction(
            err_rpc, batch.memo_payload, earliest_origin_utc=1_800_003_600
        )["reason"]
        == "transaction_execution_error"
    )


# ---------------------------------------------------------------------------
# 2.6 & 2.7 Independent Solana Mainnet PumpSwap Pilot
# ---------------------------------------------------------------------------


def test_pumpswap_decode_classify_and_isolated_pilot_cycle(tmp_path: Path):
    pool_addr = b58encode(bytes([0x77]) * 32)
    b64 = _make_pumpswap_pool_b64(lp_supply=555_000, quote_sol=True)
    decoded = decode_pumpswap_pool_account(pool_addr, b64)
    assert classify_quote_asset(decoded.quote_mint).asset_class == "native_wrapped_sol"
    assert decoded.lp_supply == 555_000
    assert decoded.pool_bump == 253

    # Inner CPI instruction classification
    tx = {
        "slot": 999,
        "blockTime": 1_800_000_000,
        "meta": {
            "err": None,
            "logMessages": ["Program log: Instruction: Buy"],
            "innerInstructions": [
                {
                    "index": 0,
                    "instructions": [
                        {"programId": PUMPSWAP_PROGRAM_ID, "accounts": [pool_addr]}
                    ],
                }
            ],
        },
        "transaction": {
            "message": {
                "accountKeys": [
                    {"pubkey": b58encode(bytes([0x88]) * 32), "signer": True}
                ],
                "instructions": [],
            }
        },
    }
    classified = classify_pumpswap_tx(tx)
    assert (
        classified is not None
        and classified["pool"] == pool_addr
        and classified["kind"] == "buy"
    )

    # Full mocked pilot cycle writes strictly independently_sourced_evidence into isolated DB
    def handler(req: httpx.Request) -> httpx.Response:
        body = json.loads(req.content)
        m = body["method"]
        if m == "getSignaturesForAddress":
            res = [{"signature": "sigA", "err": None, "slot": 999}]
        elif m == "getTransaction":
            res = tx
        elif m == "getMultipleAccounts":
            addrs, opts = body["params"]
            if opts.get("encoding") == "base64":
                res = {
                    "context": {"slot": 1000},
                    "value": [
                        {"owner": PUMPSWAP_PROGRAM_ID, "data": [b64, "base64"]}
                        for _ in addrs
                    ],
                }
            else:
                res = {
                    "context": {"slot": 1001},
                    "value": [
                        {
                            "data": {
                                "parsed": {
                                    "info": (
                                        {
                                            "decimals": 6,
                                            "supply": "1000000000",
                                            "mintAuthority": None,
                                            "freezeAuthority": None,
                                        }
                                        if len(addrs) == 1
                                        else {"tokenAmount": {"uiAmount": 42.5}}
                                    )
                                }
                            }
                        }
                        for _ in addrs
                    ],
                }
        else:
            res = None
        return httpx.Response(
            200, json={"jsonrpc": "2.0", "id": body["id"], "result": res}
        )

    db = connect_independent_db(tmp_path / "indep.sqlite")
    rpc = SolanaRpcClient(
        db,
        min_interval_s=0.0,
        max_calls_per_run=15,
        client=httpx.Client(transport=httpx.MockTransport(handler)),
    )
    summary = run_pumpswap_pilot_cycle(db, rpc, now=1_800_000_010.0)
    assert summary["provenance_tier"] == ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE
    assert summary["newly_discovered_pools"] == 1
    assert summary["snapshotted_pools"] == 1
    db.close()


# ---------------------------------------------------------------------------
# 2.8 The Daily Reckoning Publication Pipeline & Licensing Gates
# ---------------------------------------------------------------------------


def test_daily_reckoning_package_generation_and_licensing_guards(tmp_path: Path):
    distiller = PopulationEcologyDistiller(
        source_classification=ARTIFACT_RESTRICTED_DERIVATIVES
    )
    distiller.record_population_snapshot(
        monitored_pools=12,
        distinct_mints=11,
        state_counts={"emerging": 8, "liquidity_distressed": 4},
        pool_liquidities=[500.0 * (i + 1) for i in range(12)],
        ever_dormant_or_collapsed=2,
        revived_given_dormant=1,
    )
    artifact = distiller.emit_artifact(
        generated_at_utc="2026-12-01T22:00:00Z",
        start_utc="2026-12-01T20:00:00Z",
        end_utc="2026-12-01T22:00:00Z",
        provider_ids=["synthetic-generator"],
        synthetic=True,
    )
    assert artifact.classification == ARTIFACT_RESTRICTED_DERIVATIVES

    # Synthetic draft writes Markdown + JSON cleanly
    pkg = generate_daily_reckoning_package(
        edition_date_utc="2026-12-01",
        published_at_utc="2026-12-01T22:00:00Z",
        artifact=artifact,
        leaderboard=None,
        original_findings=["Synthetic cohort survival declined sharply in hour 1."],
        limitations=["Synthetic fixture only; not live market data."],
        synthetic_draft=True,
        output_dir=tmp_path / "editions",
    )
    assert Path(pkg["written_paths"]["markdown"]).exists()
    assert Path(pkg["written_paths"]["metadata_json"]).exists()
    assert "The Daily Reckoning" in pkg["markdown"]
    assert pkg["metadata"]["publication_gate"]["public_release_authorized"] is False

    # Non-synthetic licensed/restricted edition MUST fail closed without grant_reference
    with pytest.raises(PermissionError):
        generate_daily_reckoning_package(
            edition_date_utc="2026-12-01",
            published_at_utc="2026-12-01T22:00:00Z",
            artifact=artifact,
            leaderboard=None,
            original_findings=["Attempted release without written grant."],
            limitations=["Blocked."],
            synthetic_draft=False,
            grant_reference=None,
        )

    # Anti-circumvention guard rejects base58 Solana pool/mint addresses in findings
    with pytest.raises(PermissionError, match="Per-entity Solana addresses"):
        generate_daily_reckoning_package(
            edition_date_utc="2026-12-01",
            published_at_utc="2026-12-01T22:00:00Z",
            artifact=artifact,
            leaderboard=None,
            original_findings=[f"Pool {PUMPSWAP_PROGRAM_ID} dropped."],
            limitations=["Synthetic."],
            synthetic_draft=True,
        )


def test_competition_daily_budget_exhaustion_and_market_resolution(tmp_path: Path):
    db = connect_competition_db(tmp_path / "budget.sqlite")
    t0 = 1_800_000_000
    register_round(
        db,
        round_id="budget-r1",
        origin_utc=t0 + 60,
        horizon_hours=1,
        target="quote_reserve_drop_50",
        provenance_tier=ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE,
        subjects=[
            {
                "subject_id": "p1",
                "cluster_id": "m1",
                "features": {"quote_vault_amount": 50.0},
            },
            {
                "subject_id": "p2",
                "cluster_id": "m2",
                "features": {"quote_vault_amount": 60.0},
            },
        ],
        now=float(t0),
    )

    transport = httpx.MockTransport(
        lambda req: httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": '{"probability_ppm": 400000}'}}],
                "usage": {"prompt_tokens": 5000, "completion_tokens": 500},
            },
        )
    )
    stub_cred = "stub"
    ai = OpenAIAgentAdapter(
        "gpt-4o-mini",
        api_key=stub_cred,
        client=httpx.Client(transport=transport),
    )
    # Tight daily budget ($0.0005): first call costs ~$0.00105 -> second call must abstain due to budget
    res = run_competition_round(
        db,
        "budget-r1",
        [ai],
        decision_utc=t0 + 10,
        daily_budget_usd=0.0005,
        now=float(t0 + 10),
    )
    assert res["recorded"] == 1
    assert res["abstained"] == 1
    rows = db.execute(
        "SELECT probability_ppm, abstain_reason FROM forecast_records ORDER BY sequence"
    ).fetchall()
    assert rows[0]["probability_ppm"] == 400_000
    assert rows[1]["probability_ppm"] is None
    assert rows[1]["abstain_reason"] == "daily_inference_budget_exhausted"

    # Market resolution via ObservationRecord (synthetic licensed target, 1h horizon)
    register_round(
        db,
        round_id="mkt-r1",
        origin_utc=t0 + 60,
        horizon_hours=1,
        target="liquidity_drop_50",
        provenance_tier=ARTIFACT_LICENSED_OBSERVATIONS,
        subjects=[
            {
                "subject_id": "mp1",
                "cluster_id": "mm1",
                "features": {"log1p_liquidity": 9.0},
            }
        ],
        retention_hours=24,
        now=float(t0),
    )
    obs = [
        ObservationRecord(
            slot=t0,
            pool="mp1",
            source="synthetic",
            provider="synthetic",
            received=float(t0 - 120),
            request_id=1,
            schema_version="obs/1",
            liquidity=10_000.0,
            price=1.0,
            volume_h1=5000.0,
            buys_h1=12,
            sells_h1=8,
        ),
        ObservationRecord(
            slot=t0 + 900,
            pool="mp1",
            source="synthetic",
            provider="synthetic",
            received=float(t0 + 900),
            request_id=2,
            schema_version="obs/1",
            liquidity=4_000.0,
            price=0.4,
            volume_h1=1000.0,
            buys_h1=1,
            sells_h1=4,
        ),
    ]
    mkt_res = resolve_pending_challenges(
        db,
        now=float(t0 + 6000),
        market_observations=obs,
        licensed_retention_hours=24,
    )
    mkt_row = db.execute(
        """SELECT r.status, r.outcome FROM forecast_resolutions r
           JOIN forecast_challenges c ON c.challenge_id = r.challenge_id
           WHERE c.round_id = 'mkt-r1'"""
    ).fetchone()
    assert mkt_res["settled"] >= 1
    assert mkt_row["status"] == "resolved_positive" and mkt_row["outcome"] == 1
    db.close()
