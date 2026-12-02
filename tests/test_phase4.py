import math

import pytest

from observatory.analytics import (
    SurvivalSubject,
    age_conditioned_survival,
    kaplan_meier,
)
from observatory.evaluation import compare_models_matched, murphy_brier_decomposition
from observatory.forecast import clipped_log_loss
from observatory.models import check_ai_transfer_governance, check_training_governance


def test_tied_exit_delayed_entry_greenwood_and_support():
    subjects = [
        SurvivalSubject("a", 0, 2, True),
        SurvivalSubject("b", 0, 2, False),
        SurvivalSubject("c", 0, 5, False),
        SurvivalSubject("d", 2, 5, True),
    ]
    first, second = kaplan_meier(subjects)["steps"]
    assert (first["n_risk"], second["n_risk"]) == (3, 2)
    assert first["survival"] == pytest.approx(2 / 3, abs=1e-6)
    assert first["se_greenwood"] == pytest.approx(math.sqrt(2 / 27), abs=1e-6)
    assert (first["ci_low"], first["ci_high"]) == pytest.approx(
        (0.05407343, 0.94520639), abs=1e-6
    )
    assert second["survival"] == pytest.approx(1 / 3, abs=1e-6)
    assert age_conditioned_survival(subjects, 3, 8)["conditional_survival"] is None


def test_calibration_residual_and_one_cluster_guard():
    probs, outcomes = [110000, 190000], [0, 1]
    dec = murphy_brier_decomposition(probs, outcomes)
    assert dec["brier"] == pytest.approx((0.11**2 + 0.81**2) / 2)
    assert dec["within_bin_residual"] == pytest.approx(-0.0384)
    assert clipped_log_loss(probs, outcomes) == pytest.approx(
        -math.log(0.89 * 0.19) / 2, abs=1e-6
    )
    rows = [
        {
            "challenge_id": str(i),
            "cluster_id": "one",
            "probability_ppm": probs[i % 2],
            "outcome": i % 2,
        }
        for i in range(30)
    ]
    assert not compare_models_matched(rows, rows, model_a="a", model_b="b")[
        "qualified_ranking"
    ]


@pytest.mark.parametrize("provenance", ["restricted_derivatives", "unknown"])
def test_derivative_and_unknown_inputs_require_authorization(provenance):
    for gate in (check_training_governance, check_ai_transfer_governance):
        with pytest.raises(PermissionError):
            gate(provenance)
