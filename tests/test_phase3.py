"""Phase 3 test suite: fail-closed publication boundary, synthetic fixture math, AI cost reservation & parity."""

import copy
import json
from pathlib import Path

import httpx
import pytest

from observatory.competition import (
    connect_competition_db,
    register_round,
    run_competition_round,
)
from observatory.governance import (
    ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE,
    ARTIFACT_LICENSED_OBSERVATIONS,
    ARTIFACT_RESTRICTED_DERIVATIVES,
)
from observatory.models import (
    EVIDENCE_SCHEMA_VERSION,
    EvidencePacket,
    EwmaTrendModel,
    OpenAIAgentAdapter,
    PersistenceBaseline,
    RuleBasedLiquidityActivityBaseline,
)
from observatory.publish import (
    PublicationAuthorizationError,
    generate_live_public_bundle,
    generate_synthetic_demo_bundle,
    validate_public_artifact,
    write_public_bundles,
)


def test_publication_boundary_fails_closed_on_secrets_licensing_and_mixed_sources():
    live = generate_live_public_bundle(
        ingest_diag=None,
        forecast_diag=None,
        generated_at_utc="2026-12-01T23:00:00Z",
    )
    assert live["presentation_mode"] == "live_authorized"
    assert (
        live["panels"]["lifecycle_atlas"]["presentation_mode"] == "licensing_restricted"
    )
    assert (
        live["panels"]["proof_of_signal"]["presentation_mode"]
        == "temporarily_unavailable"
    )

    # 1. Credential / secret key anywhere -> reject
    bad_secret = copy.deepcopy(live)
    bad_secret["panels"]["observatory"]["dr_status_token"] = "must_fail"
    with pytest.raises(PublicationAuthorizationError, match="Forbidden private"):
        validate_public_artifact(bad_secret)

    # 2. Licensed observation class without written grant -> reject
    bad_lic = copy.deepcopy(live)
    bad_lic["evidence_classification"] = ARTIFACT_LICENSED_OBSERVATIONS
    with pytest.raises(PublicationAuthorizationError, match="grant_reference"):
        validate_public_artifact(bad_lic)

    # 3. Mixed-source artifact combining independent + restricted without grant -> reject
    bad_mixed = copy.deepcopy(live)
    bad_mixed["mixed_source_contributed"] = True
    bad_mixed["source_tiers"] = [
        ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE,
        ARTIFACT_RESTRICTED_DERIVATIVES,
    ]
    with pytest.raises(PublicationAuthorizationError, match="Mixed-source"):
        validate_public_artifact(bad_mixed)

    # 4. Panel attempting live_authorized on restricted_derivatives without grant -> reject
    bad_panel = copy.deepcopy(live)
    bad_panel["panels"]["lifecycle_atlas"]["presentation_mode"] = "live_authorized"
    bad_panel["panels"]["lifecycle_atlas"]["evidence_classification"] = (
        ARTIFACT_RESTRICTED_DERIVATIVES
    )
    with pytest.raises(PublicationAuthorizationError, match="live_authorized"):
        validate_public_artifact(bad_panel)


def test_synthetic_demo_bundle_math_accuracy_and_bundle_writer(tmp_path: Path):
    demo = generate_synthetic_demo_bundle(generated_at_utc="2026-12-01T23:00:00Z")
    assert demo["presentation_mode"] == "synthetic_demo"
    assert demo["synthetic"] is True

    # Real KM survival curves + monotonic non-increasing S(t)
    km_steps = demo["panels"]["lifecycle_atlas"]["survival_curves"]["all"]["steps"]
    assert len(km_steps) >= 5
    survs = [s["survival"] for s in km_steps]
    assert all(survs[i] >= survs[i + 1] - 1e-9 for i in range(len(survs) - 1))

    # Real Proof of Signal leaderboard with >= 20 resolved clusters
    lb = demo["panels"]["proof_of_signal"]["leaderboard"]
    assert lb["primary_metric"] == "brier_score_and_clipped_log_loss"
    assert len(lb["models"]) == 7
    assert all(m["scored_n"] == 40 for m in lb["models"])

    # Real Receipt Book proofs present
    receipts = demo["panels"]["receipt_book"]["commitments"]
    assert len(receipts) == 8
    assert all(len(r["merkle_root"]) == 64 for r in receipts)

    # Writer creates validated JSON files cleanly
    written = write_public_bundles(tmp_path)
    assert Path(written["live"]).exists() and Path(written["demo"]).exists()
    validate_public_artifact(json.loads(Path(written["live"]).read_text()))
    validate_public_artifact(json.loads(Path(written["demo"]).read_text()))


def test_ai_pre_request_worst_case_reservation_and_cumulative_cap(tmp_path: Path):
    db = connect_competition_db(tmp_path / "ai_caps.sqlite")
    t0 = 1_800_000_000
    register_round(
        db,
        round_id="ai-cap-r1",
        origin_utc=t0 + 60,
        horizon_hours=1,
        target="quote_reserve_drop_50",
        provenance_tier=ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE,
        subjects=[
            {
                "subject_id": f"p{i}",
                "cluster_id": f"m{i}",
                "features": {"quote_vault_amount": 40.0},
            }
            for i in range(3)
        ],
        now=float(t0),
    )

    calls = 0

    def handler(_req: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": '{"probability_ppm": 320000}'}}],
                "usage": {"prompt_tokens": 2000, "completion_tokens": 100},
            },
        )

    stub_cred = "stub"
    ai = OpenAIAgentAdapter(
        "gpt-4o-mini",
        api_key=stub_cred,
        client=httpx.Client(transport=httpx.MockTransport(handler)),
    )

    # Worst-case pre-reservation $0.005 + cumulative cap $0.006 -> only 1 call fits; 2nd & 3rd blocked BEFORE HTTP!
    res = run_competition_round(
        db,
        "ai-cap-r1",
        [ai],
        decision_utc=t0 + 10,
        daily_budget_usd=1.0,
        cumulative_budget_usd=0.0052,
        reserve_worst_case_usd=0.005,
        now=float(t0 + 10),
    )
    assert calls == 1
    assert res["recorded"] == 1
    assert res["budget_blocked"] == 2
    rows = db.execute(
        "SELECT probability_ppm, abstain_reason FROM forecast_records ORDER BY sequence"
    ).fetchall()
    assert rows[0]["probability_ppm"] == 320_000
    assert rows[1]["abstain_reason"] == "cumulative_inference_budget_exhausted"
    assert rows[2]["abstain_reason"] == "cumulative_inference_budget_exhausted"
    db.close()


def test_python_and_ts_independent_models_parity_vector():
    pkt = EvidencePacket(
        schema_version=EVIDENCE_SCHEMA_VERSION,
        challenge_id="a" * 32,
        origin_utc=1_800_003_600,
        cutoff_utc=1_800_003_480,
        horizon_hours=1,
        target="quote_reserve_drop_50",
        provenance_tier=ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE,
        feature_version="features/v1.0",
        stratum="low_native",
        lifecycle_state="independent_chain_native",
        features={
            "quote_vault_amount": 4.0,
            "liquidity_ratio_1h": 0.6,
            "liquidity_drawdown_6h": -0.4,
            "recent_swaps": 0,
        },
    )
    assert PersistenceBaseline().predict(pkt).probability_ppm == 700_000
    assert RuleBasedLiquidityActivityBaseline().predict(pkt).probability_ppm == 842_014
    assert EwmaTrendModel().predict(pkt).probability_ppm == 558_818
