"""Three-tier provider-independent forecasting engine (Baselines, Statistical Models, AI Agents).

Governance boundaries enforced in code:
  - No model may be fitted/trained on `licensed_observations` without explicit written
    `training_authorized=True` and a `grant_reference`.
  - No Tier 3 external AI provider may receive `licensed_observations` without explicit
    written `external_ai_transfer_authorized=True` and a `grant_reference`.
  - Synthetic and `independently_sourced_evidence` (direct Solana chain-native observations)
    are cleanly supported across all three tiers.
  - All probability outputs are strictly validated integer millionths [0, 1_000_000] or None
    (explicit abstention with reason).
"""

import hashlib
import json
import math
import os
import re
import time
from collections import defaultdict
from dataclasses import asdict, dataclass
from typing import Any, Protocol

import httpx

from .analytics import SurvivalSubject, age_conditioned_survival
from .governance import (
    ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE,
    ARTIFACT_LICENSED_OBSERVATIONS,
    ARTIFACT_RESTRICTED_DERIVATIVES,
)

EVIDENCE_SCHEMA_VERSION = "evidence/v1.0"
PROMPT_VERSION = "pos-prompt/v1.0"


@dataclass(frozen=True)
class EvidencePacket:
    """Identical frozen point-in-time evidence delivered to every competing forecaster."""

    schema_version: str
    challenge_id: str
    origin_utc: int
    cutoff_utc: int
    horizon_hours: int
    target: str
    provenance_tier: str
    feature_version: str
    stratum: str
    lifecycle_state: str
    features: dict[str, float | int | str | None]

    def canonical_json(self) -> str:
        return json.dumps(
            asdict(self), sort_keys=True, separators=(",", ":"), allow_nan=False
        )

    @property
    def evidence_hash(self) -> str:
        return hashlib.sha256(self.canonical_json().encode("utf-8")).hexdigest()


@dataclass(frozen=True)
class ForecastOutput:
    model_id: str
    model_revision: str
    tier: str
    is_trained: bool
    prompt_version: str | None
    inference_settings: dict[str, Any]
    probability_ppm: int | None
    abstain_reason: str | None = None
    latency_ms: float = 0.0
    input_tokens: int = 0
    output_tokens: int = 0
    cost_usd: float = 0.0

    def __post_init__(self):
        if self.probability_ppm is not None and (
            type(self.probability_ppm) is not int
            or not 0 <= self.probability_ppm <= 1_000_000
        ):
            raise ValueError(
                "probability_ppm must be an integer in [0, 1_000_000] or None"
            )


def validate_probability_ppm(value: Any) -> int | None:
    if value is None:
        return None
    if type(value) is not int:
        raise ValueError("Expected integer probability_ppm in [0, 1_000_000] or None")
    if 0 <= value <= 1_000_000:
        return value
    raise ValueError("Integer probability_ppm out of bounds")


def check_training_governance(
    provenance_tier: str,
    *,
    training_authorized: bool = False,
    grant_reference: str | None = None,
) -> None:
    if provenance_tier in {
        ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE,
        "synthetic",
        "synthetic_demo",
    }:
        return
    if provenance_tier not in {
        ARTIFACT_LICENSED_OBSERVATIONS,
        ARTIFACT_RESTRICTED_DERIVATIVES,
    }:
        raise PermissionError("Unapproved model input provenance")
    if not (training_authorized and grant_reference):
        raise PermissionError(
            "Model training on licensed_observations is forbidden without explicit "
            "training_authorized=True and a written grant_reference."
        )


def check_ai_transfer_governance(
    provenance_tier: str,
    *,
    external_ai_transfer_authorized: bool = False,
    grant_reference: str | None = None,
) -> None:
    if provenance_tier in {
        ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE,
        "synthetic",
        "synthetic_demo",
    }:
        return
    if provenance_tier not in {
        ARTIFACT_LICENSED_OBSERVATIONS,
        ARTIFACT_RESTRICTED_DERIVATIVES,
    }:
        raise PermissionError("Unapproved model input provenance")
    if not (external_ai_transfer_authorized and grant_reference):
        raise PermissionError(
            "Transmitting licensed_observations to external AI providers is forbidden "
            "without explicit external_ai_transfer_authorized=True and a written grant_reference."
        )


class Forecaster(Protocol):
    model_id: str
    model_revision: str
    tier: str
    is_trained: bool

    def predict(self, packet: EvidencePacket) -> ForecastOutput:
        """Produce a strictly validated probability_ppm or explicit abstention."""


def _clamp_ppm(p: float) -> int:
    return max(0, min(1_000_000, round(p * 1_000_000)))


def _sigmoid(z: float) -> float:
    if z >= 0:
        ez = math.exp(-min(z, 60.0))
        return 1.0 / (1.0 + ez)
    ez = math.exp(max(z, -60.0))
    return ez / (1.0 + ez)


# ---------------------------------------------------------------------------
# Tier 1: Baselines
# ---------------------------------------------------------------------------


class PersistenceBaseline:
    """Predicts current stress/inactivity/activity state persists across the horizon."""

    model_id = "tier1_persistence"
    model_revision = "persistence/v1.0"
    tier = "tier1_baseline"
    is_trained = False

    def predict(self, packet: EvidencePacket) -> ForecastOutput:
        t0 = time.monotonic()
        f = packet.features
        target = packet.target
        state = packet.lifecycle_state
        zero_streak = int(f.get("consecutive_zero_tx_slots") or 0)
        drawdown = f.get("liquidity_drawdown_6h")
        tx = f.get("tx_h1")

        if target in ("distress", "liquidity_drop_50", "quote_reserve_drop_50"):
            if state in ("contracting", "liquidity_distressed") or (
                isinstance(drawdown, (int, float)) and drawdown <= -0.30
            ):
                p = 0.70
            elif state in ("established", "expanding"):
                p = 0.15
            else:
                p = 0.35
        elif target in ("inactivity_persists",):
            p = 0.80 if zero_streak >= 2 or tx == 0 else 0.20
        elif target == "swap_activity_persists":
            swaps = int(f.get("recent_swaps") or 0)
            p = 0.80 if swaps > 0 else 0.15
        elif target == "revival":
            p = 0.10 if state in ("dormant", "operationally_collapsed") else 0.05
        elif target == "participation_up":
            ratio = f.get("tx_ratio_1h")
            p = 0.60 if isinstance(ratio, (int, float)) and ratio >= 1.5 else 0.20
        elif target == "participation_down":
            ratio = f.get("tx_ratio_1h")
            p = 0.65 if isinstance(ratio, (int, float)) and ratio <= 0.7 else 0.30
        elif target == "lp_supply_change":
            lp_chg = f.get("lp_supply_change_ratio_1h")
            p = (
                0.65
                if isinstance(lp_chg, (int, float)) and abs(lp_chg) > 0.01
                else 0.20
            )
        else:
            p = 0.50

        return ForecastOutput(
            model_id=self.model_id,
            model_revision=self.model_revision,
            tier=self.tier,
            is_trained=self.is_trained,
            prompt_version=None,
            inference_settings={"rule": "state_persistence"},
            probability_ppm=_clamp_ppm(p),
            latency_ms=round((time.monotonic() - t0) * 1000, 3),
        )


class UnconditionalBaseRateBaseline:
    """Empirical unconditional event prevalence fitted strictly on prior authorized outcomes."""

    model_id = "tier1_unconditional_base_rate"
    model_revision = "base-rate/v1.0"
    tier = "tier1_baseline"
    is_trained = True

    def __init__(self, laplace_alpha: float = 1.0):
        self.alpha = laplace_alpha
        self.rates: dict[tuple[str, int], float] = {}
        self.counts: dict[tuple[str, int], tuple[int, int]] = {}

    def fit(
        self,
        records: list[tuple[EvidencePacket, int]],
        *,
        training_authorized: bool = False,
        grant_reference: str | None = None,
    ) -> "UnconditionalBaseRateBaseline":
        pos: dict[tuple[str, int], int] = defaultdict(int)
        tot: dict[tuple[str, int], int] = defaultdict(int)
        for pkt, y in records:
            check_training_governance(
                pkt.provenance_tier,
                training_authorized=training_authorized,
                grant_reference=grant_reference,
            )
            key = (pkt.target, pkt.horizon_hours)
            pos[key] += int(y)
            tot[key] += 1
        for key, n in tot.items():
            k = pos[key]
            self.counts[key] = (k, n)
            self.rates[key] = (k + self.alpha) / (n + 2.0 * self.alpha)
        return self

    def predict(self, packet: EvidencePacket) -> ForecastOutput:
        t0 = time.monotonic()
        key = (packet.target, packet.horizon_hours)
        p = self.rates.get(key, 0.5)
        return ForecastOutput(
            model_id=self.model_id,
            model_revision=self.model_revision,
            tier=self.tier,
            is_trained=self.is_trained,
            prompt_version=None,
            inference_settings={
                "laplace_alpha": self.alpha,
                "train_counts": self.counts.get(key, (0, 0)),
            },
            probability_ppm=_clamp_ppm(p),
            latency_ms=round((time.monotonic() - t0) * 1000, 3),
        )


class StratifiedBaseRateBaseline:
    """Stratum-conditioned empirical prevalence with shrinkage toward the global rate."""

    model_id = "tier1_stratified_base_rate"
    model_revision = "stratified-base-rate/v1.0"
    tier = "tier1_baseline"
    is_trained = True

    def __init__(self, prior_strength: float = 5.0):
        self.prior_strength = prior_strength
        self.global_rates: dict[tuple[str, int], float] = {}
        self.stratum_counts: dict[tuple[str, int, str], tuple[int, int]] = {}

    def fit(
        self,
        records: list[tuple[EvidencePacket, int]],
        *,
        training_authorized: bool = False,
        grant_reference: str | None = None,
    ) -> "StratifiedBaseRateBaseline":
        g_pos: dict[tuple[str, int], int] = defaultdict(int)
        g_tot: dict[tuple[str, int], int] = defaultdict(int)
        s_pos: dict[tuple[str, int, str], int] = defaultdict(int)
        s_tot: dict[tuple[str, int, str], int] = defaultdict(int)
        for pkt, y in records:
            check_training_governance(
                pkt.provenance_tier,
                training_authorized=training_authorized,
                grant_reference=grant_reference,
            )
            gk = (pkt.target, pkt.horizon_hours)
            sk = (pkt.target, pkt.horizon_hours, pkt.stratum)
            g_pos[gk] += int(y)
            g_tot[gk] += 1
            s_pos[sk] += int(y)
            s_tot[sk] += 1
        for gk, n in g_tot.items():
            self.global_rates[gk] = (g_pos[gk] + 1.0) / (n + 2.0)
        for sk, n in s_tot.items():
            self.stratum_counts[sk] = (s_pos[sk], n)
        return self

    def predict(self, packet: EvidencePacket) -> ForecastOutput:
        t0 = time.monotonic()
        gk = (packet.target, packet.horizon_hours)
        sk = (packet.target, packet.horizon_hours, packet.stratum)
        g_rate = self.global_rates.get(gk, 0.5)
        k, n = self.stratum_counts.get(sk, (0, 0))
        p = (k + self.prior_strength * g_rate) / (n + self.prior_strength)
        return ForecastOutput(
            model_id=self.model_id,
            model_revision=self.model_revision,
            tier=self.tier,
            is_trained=self.is_trained,
            prompt_version=None,
            inference_settings={
                "prior_strength": self.prior_strength,
                "stratum_counts": (k, n),
            },
            probability_ppm=_clamp_ppm(p),
            latency_ms=round((time.monotonic() - t0) * 1000, 3),
        )


class RuleBasedLiquidityActivityBaseline:
    """Explicit predefined heuristic combining reserve level, drawdown, and activity."""

    model_id = "tier1_liquidity_activity_rules"
    model_revision = "rules/v1.0"
    tier = "tier1_baseline"
    is_trained = False

    def predict(self, packet: EvidencePacket) -> ForecastOutput:
        t0 = time.monotonic()
        f = packet.features
        liq = f.get("liquidity_usd")
        q_res = f.get("quote_vault_amount")
        draw = f.get("liquidity_drawdown_6h")
        zero_streak = int(f.get("consecutive_zero_tx_slots") or 0)
        cov = float(f.get("coverage_ratio_1h") or 1.0)

        risk_score = 0.0
        if isinstance(liq, (int, float)):
            if liq < 500:
                risk_score += 1.2
            elif liq < 2000:
                risk_score += 0.5
            elif liq >= 20000:
                risk_score -= 0.8
        elif isinstance(q_res, (int, float)):
            if q_res < 5.0:
                risk_score += 1.0
            elif q_res >= 100.0:
                risk_score -= 0.8

        if isinstance(draw, (int, float)) and draw <= -0.25:
            risk_score += 1.1
        if zero_streak >= 3:
            risk_score += 0.8
        if cov < 0.75:
            risk_score += 0.2

        horizon_adj = 0.25 * math.log1p(packet.horizon_hours)
        if packet.target in (
            "distress",
            "liquidity_drop_50",
            "quote_reserve_drop_50",
            "inactivity_persists",
            "participation_down",
        ):
            p = _sigmoid(risk_score + horizon_adj - 0.6)
        elif packet.target in ("revival", "participation_up", "swap_activity_persists"):
            p = _sigmoid(-risk_score - 0.4 + 0.15 * horizon_adj)
        else:
            p = _sigmoid(-risk_score)

        return ForecastOutput(
            model_id=self.model_id,
            model_revision=self.model_revision,
            tier=self.tier,
            is_trained=self.is_trained,
            prompt_version=None,
            inference_settings={"heuristic": "liquidity_drawdown_activity_v1"},
            probability_ppm=_clamp_ppm(p),
            latency_ms=round((time.monotonic() - t0) * 1000, 3),
        )


# ---------------------------------------------------------------------------
# Tier 2: Statistical Models
# ---------------------------------------------------------------------------

NUMERIC_FEATURE_KEYS = (
    "log1p_liquidity",
    "quote_vault_amount",
    "liquidity_ratio_1h",
    "liquidity_drawdown_6h",
    "tx_h1",
    "buy_ratio_1h",
    "consecutive_zero_tx_slots",
    "coverage_ratio_1h",
    "age_since_discovery_s",
    "recent_swaps",
)


class LogisticRegressionModel:
    """Pure-Python L2-regularized binary logistic regression over standardized PIT features."""

    model_id = "tier2_logistic_regression"
    model_revision = "logreg-l2/v1.0"
    tier = "tier2_statistical"
    is_trained = True

    def __init__(
        self,
        l2: float = 1.0,
        lr: float = 0.15,
        epochs: int = 250,
        feature_keys: tuple[str, ...] = NUMERIC_FEATURE_KEYS,
    ):
        self.l2 = l2
        self.lr = lr
        self.epochs = epochs
        self.feature_keys = feature_keys
        self.models: dict[tuple[str, int], dict[str, Any]] = {}

    def _extract(self, pkt: EvidencePacket) -> list[float]:
        out = []
        for k in self.feature_keys:
            v = pkt.features.get(k)
            if isinstance(v, (int, float)) and math.isfinite(float(v)):
                x = float(v)
                if k == "age_since_discovery_s" or k in (
                    "quote_vault_amount",
                    "tx_h1",
                    "recent_swaps",
                ):
                    x = math.log1p(max(0.0, x))
                out.append(x)
            else:
                out.append(0.0)
        return out

    def fit(
        self,
        records: list[tuple[EvidencePacket, int]],
        *,
        training_authorized: bool = False,
        grant_reference: str | None = None,
    ) -> "LogisticRegressionModel":
        by_key: dict[tuple[str, int], list[tuple[list[float], int]]] = defaultdict(list)
        for pkt, y in records:
            check_training_governance(
                pkt.provenance_tier,
                training_authorized=training_authorized,
                grant_reference=grant_reference,
            )
            by_key[(pkt.target, pkt.horizon_hours)].append((self._extract(pkt), int(y)))

        d = len(self.feature_keys)
        for key, samples in by_key.items():
            n = len(samples)
            if n < 4:
                continue
            means = [sum(x[j] for x, _ in samples) / n for j in range(d)]
            stds = [
                max(
                    1e-6,
                    math.sqrt(sum((x[j] - means[j]) ** 2 for x, _ in samples) / n),
                )
                for j in range(d)
            ]
            xs = [[(x[j] - means[j]) / stds[j] for j in range(d)] for x, _ in samples]
            ys = [y for _, y in samples]
            w = [0.0] * d
            b = 0.0
            for _ in range(self.epochs):
                grad_w = [0.0] * d
                grad_b = 0.0
                for x_row, y in zip(xs, ys):
                    z = b + sum(w[j] * x_row[j] for j in range(d))
                    err = _sigmoid(z) - y
                    grad_b += err
                    for j in range(d):
                        grad_w[j] += err * x_row[j]
                b -= self.lr * (grad_b / n)
                for j in range(d):
                    w[j] -= self.lr * ((grad_w[j] / n) + (self.l2 / n) * w[j])
            self.models[key] = {"means": means, "stds": stds, "w": w, "b": b, "n": n}
        return self

    def predict(self, packet: EvidencePacket) -> ForecastOutput:
        t0 = time.monotonic()
        key = (packet.target, packet.horizon_hours)
        params = self.models.get(key)
        if params is None:
            return ForecastOutput(
                model_id=self.model_id,
                model_revision=self.model_revision,
                tier=self.tier,
                is_trained=self.is_trained,
                prompt_version=None,
                inference_settings={"l2": self.l2, "fitted": False},
                probability_ppm=None,
                abstain_reason="insufficient_training_samples",
                latency_ms=round((time.monotonic() - t0) * 1000, 3),
            )
        raw = self._extract(packet)
        z = params["b"] + sum(
            params["w"][j] * ((raw[j] - params["means"][j]) / params["stds"][j])
            for j in range(len(self.feature_keys))
        )
        return ForecastOutput(
            model_id=self.model_id,
            model_revision=self.model_revision,
            tier=self.tier,
            is_trained=self.is_trained,
            prompt_version=None,
            inference_settings={"l2": self.l2, "train_n": params["n"]},
            probability_ppm=_clamp_ppm(_sigmoid(z)),
            latency_ms=round((time.monotonic() - t0) * 1000, 3),
        )


class EwmaTrendModel:
    """Exponentially weighted reserve & activity trend forecaster."""

    model_id = "tier2_ewma_trend"
    model_revision = "ewma-trend/v1.0"
    tier = "tier2_statistical"
    is_trained = False

    def __init__(self, alpha: float = 0.4):
        self.alpha = alpha

    def predict(self, packet: EvidencePacket) -> ForecastOutput:
        t0 = time.monotonic()
        f = packet.features
        r1 = f.get("liquidity_ratio_1h")
        r6 = f.get("liquidity_ratio_6h")
        tx_r = f.get("tx_ratio_1h")

        # Blend short-term and medium-term log-ratios with EWMA weight alpha
        lr1 = (
            math.log(max(0.05, float(r1)))
            if isinstance(r1, (int, float)) and r1 > 0
            else 0.0
        )
        lr6 = (
            math.log(max(0.05, float(r6)))
            if isinstance(r6, (int, float)) and r6 > 0
            else lr1
        )
        ltx = (
            math.log(max(0.05, float(tx_r)))
            if isinstance(tx_r, (int, float)) and tx_r > 0
            else 0.0
        )

        reserve_trend = self.alpha * lr1 + (1.0 - self.alpha) * lr6
        combined_trend = 0.7 * reserve_trend + 0.3 * ltx

        if packet.target in (
            "distress",
            "liquidity_drop_50",
            "quote_reserve_drop_50",
            "inactivity_persists",
            "participation_down",
        ):
            p = _sigmoid(-1.5 * combined_trend - 0.3)
        else:
            p = _sigmoid(1.5 * combined_trend - 0.3)

        return ForecastOutput(
            model_id=self.model_id,
            model_revision=self.model_revision,
            tier=self.tier,
            is_trained=self.is_trained,
            prompt_version=None,
            inference_settings={"alpha": self.alpha},
            probability_ppm=_clamp_ppm(p),
            latency_ms=round((time.monotonic() - t0) * 1000, 3),
        )


class SurvivalHazardForecaster:
    """Survival-curve hazard forecaster using age-conditioned KM 1 - S(a+H)/S(a)."""

    model_id = "tier2_survival_hazard"
    model_revision = "km-hazard/v1.0"
    tier = "tier2_statistical"
    is_trained = True

    def __init__(self, min_risk_n: int = 5):
        self.min_risk_n = min_risk_n
        self.subjects_by_target: dict[str, list[SurvivalSubject]] = {}

    def fit(
        self,
        target: str,
        subjects: list[SurvivalSubject],
        *,
        provenance_tier: str,
        training_authorized: bool = False,
        grant_reference: str | None = None,
    ) -> "SurvivalHazardForecaster":
        check_training_governance(
            provenance_tier,
            training_authorized=training_authorized,
            grant_reference=grant_reference,
        )
        self.subjects_by_target[target] = list(subjects)
        return self

    def predict(self, packet: EvidencePacket) -> ForecastOutput:
        t0 = time.monotonic()
        subjects = self.subjects_by_target.get(packet.target)
        if not subjects:
            return ForecastOutput(
                model_id=self.model_id,
                model_revision=self.model_revision,
                tier=self.tier,
                is_trained=self.is_trained,
                prompt_version=None,
                inference_settings={"fitted": False},
                probability_ppm=None,
                abstain_reason="no_survival_curve_fitted",
                latency_ms=round((time.monotonic() - t0) * 1000, 3),
            )
        age_s = float(packet.features.get("age_since_discovery_s") or 0.0)
        horizon_s = float(packet.horizon_hours * 3600)
        cond = age_conditioned_survival(
            subjects,
            current_age=age_s,
            horizon=horizon_s,
            min_sample_size=self.min_risk_n,
        )
        if cond["conditional_survival"] is None or cond["n_at_risk_at_age"] == 0:
            return ForecastOutput(
                model_id=self.model_id,
                model_revision=self.model_revision,
                tier=self.tier,
                is_trained=self.is_trained,
                prompt_version=None,
                inference_settings={"n_at_risk": cond["n_at_risk_at_age"]},
                probability_ppm=None,
                abstain_reason="empty_risk_set_at_age",
                latency_ms=round((time.monotonic() - t0) * 1000, 3),
            )
        # Event probability = 1 - P(T > a + H | T > a)
        event_prob = 1.0 - float(cond["conditional_survival"])
        return ForecastOutput(
            model_id=self.model_id,
            model_revision=self.model_revision,
            tier=self.tier,
            is_trained=self.is_trained,
            prompt_version=None,
            inference_settings={
                "n_at_risk_at_age": cond["n_at_risk_at_age"],
                "unstable": cond["unstable"],
            },
            probability_ppm=_clamp_ppm(event_prob),
            latency_ms=round((time.monotonic() - t0) * 1000, 3),
        )


# ---------------------------------------------------------------------------
# Tier 3: AI Agent Adapters (Provider-Agnostic HTTP JSON)
# ---------------------------------------------------------------------------

AI_PROVIDER_ENV_VARS: dict[str, str] = {
    "openai": "OPENAI_API_KEY",
    "gemini": "GEMINI_API_KEY",
    "anthropic": "ANTHROPIC_API_KEY",
    "deepseek": "DEEPSEEK_API_KEY",
}


def discover_available_ai_providers() -> dict[str, dict[str, Any]]:
    """Detect configured AI API credentials by env-var presence ONLY (never expose values)."""
    out = {}
    for name, env_var in AI_PROVIDER_ENV_VARS.items():
        configured = bool(os.getenv(env_var, "").strip())
        out[name] = {
            "env_var": env_var,
            "configured": configured,
            "note": (
                "API key present in process environment; verify funded API balance separately "
                "(interactive coding subscriptions do not grant API inference credits)."
                if configured
                else "Not configured in environment."
            ),
        }
    return out


def build_forecast_prompt(packet: EvidencePacket) -> str:
    return (
        f"You are a calibrated quantitative market-ecology forecaster ({PROMPT_VERSION}).\n"
        "Using ONLY the frozen point-in-time JSON evidence below, estimate the probability "
        "that the specified target event occurs within the specified horizon.\n"
        "Return ONLY valid JSON with keys: "
        '{"probability_ppm": <integer 0..1000000 or null to abstain>, "abstain_reason": <string or null>}.\n'
        "Do not fabricate external data. If evidence is insufficient, return probability_ppm: null.\n"
        f"Evidence:\n{packet.canonical_json()}"
    )


def parse_ai_probability_response(text: str) -> tuple[int | None, str | None]:
    """Strictly extract JSON probability_ppm from an LLM response; reject invalid outputs."""
    match = re.search(r"\{.*\}", text, flags=re.DOTALL)
    if not match:
        return None, "malformed_json_output"
    try:
        data = json.loads(match.group(0))
    except json.JSONDecodeError:
        return None, "invalid_json_output"
    if not isinstance(data, dict) or "probability_ppm" not in data:
        return None, "missing_probability_ppm"
    raw = data["probability_ppm"]
    if raw is None:
        return None, str(data.get("abstain_reason") or "model_abstained")
    try:
        return validate_probability_ppm(raw), None
    except ValueError:
        return None, "out_of_range_probability"


class BaseAIAgentAdapter:
    tier = "tier3_ai"
    is_trained = False
    provider_name: str = ""
    env_var: str = ""
    input_usd_per_1m: float = 0.0
    output_usd_per_1m: float = 0.0

    def __init__(
        self,
        model_name: str,
        *,
        api_key: str | None = None,
        temperature: float = 0.0,
        timeout_s: float = 20.0,
        max_cost_usd_per_call: float = 0.05,
        external_ai_transfer_authorized: bool = False,
        grant_reference: str | None = None,
        client: httpx.Client | None = None,
    ):
        self.model_name = model_name
        self.model_id = f"tier3_{self.provider_name}_{model_name}"
        self.model_revision = f"{self.provider_name}/{model_name}/{PROMPT_VERSION}"
        self._api_key = (
            api_key if api_key is not None else os.getenv(self.env_var, "").strip()
        )
        self.temperature = temperature
        self.timeout_s = timeout_s
        self.max_cost_usd_per_call = max_cost_usd_per_call
        self.external_ai_transfer_authorized = external_ai_transfer_authorized
        self.grant_reference = grant_reference
        self._client = client

    def _call_provider(self, client: httpx.Client, prompt: str) -> tuple[str, int, int]:
        raise NotImplementedError

    def predict(self, packet: EvidencePacket) -> ForecastOutput:
        check_ai_transfer_governance(
            packet.provenance_tier,
            external_ai_transfer_authorized=self.external_ai_transfer_authorized,
            grant_reference=self.grant_reference,
        )
        t0 = time.monotonic()
        settings = {
            "provider": self.provider_name,
            "model": self.model_name,
            "temperature": self.temperature,
            "timeout_s": self.timeout_s,
        }
        if not self._api_key:
            return ForecastOutput(
                model_id=self.model_id,
                model_revision=self.model_revision,
                tier=self.tier,
                is_trained=self.is_trained,
                prompt_version=PROMPT_VERSION,
                inference_settings=settings,
                probability_ppm=None,
                abstain_reason=f"missing_{self.env_var}",
                latency_ms=round((time.monotonic() - t0) * 1000, 3),
            )

        prompt = build_forecast_prompt(packet)
        owns_client = self._client is None
        client = self._client or httpx.Client(timeout=self.timeout_s)
        try:
            text, in_tok, out_tok = self._call_provider(client, prompt)
            cost = (
                in_tok * self.input_usd_per_1m + out_tok * self.output_usd_per_1m
            ) / 1_000_000
            prob, reason = parse_ai_probability_response(text)
            return ForecastOutput(
                model_id=self.model_id,
                model_revision=self.model_revision,
                tier=self.tier,
                is_trained=self.is_trained,
                prompt_version=PROMPT_VERSION,
                inference_settings=settings,
                probability_ppm=prob,
                abstain_reason=reason,
                latency_ms=round((time.monotonic() - t0) * 1000, 3),
                input_tokens=in_tok,
                output_tokens=out_tok,
                cost_usd=round(cost, 8),
            )
        except httpx.HTTPError as exc:
            return ForecastOutput(
                model_id=self.model_id,
                model_revision=self.model_revision,
                tier=self.tier,
                is_trained=self.is_trained,
                prompt_version=PROMPT_VERSION,
                inference_settings=settings,
                probability_ppm=None,
                abstain_reason=f"provider_http_error:{type(exc).__name__}",
                latency_ms=round((time.monotonic() - t0) * 1000, 3),
            )
        except Exception as exc:  # noqa: BLE001
            return ForecastOutput(
                model_id=self.model_id,
                model_revision=self.model_revision,
                tier=self.tier,
                is_trained=self.is_trained,
                prompt_version=PROMPT_VERSION,
                inference_settings=settings,
                probability_ppm=None,
                abstain_reason=f"provider_error:{type(exc).__name__}",
                latency_ms=round((time.monotonic() - t0) * 1000, 3),
            )
        finally:
            if owns_client:
                client.close()


class OpenAIAgentAdapter(BaseAIAgentAdapter):
    provider_name = "openai"
    env_var = "OPENAI_API_KEY"
    input_usd_per_1m = 0.15
    output_usd_per_1m = 0.60

    def _call_provider(self, client: httpx.Client, prompt: str) -> tuple[str, int, int]:
        resp = client.post(
            "https://api.openai.com/v1/chat/completions",
            headers={"Authorization": f"Bearer {self._api_key}"},
            json={
                "model": self.model_name,
                "temperature": self.temperature,
                "response_format": {"type": "json_object"},
                "messages": [{"role": "user", "content": prompt}],
            },
        )
        resp.raise_for_status()
        body = resp.json()
        text = body["choices"][0]["message"]["content"]
        usage = body.get("usage") or {}
        return (
            text,
            int(usage.get("prompt_tokens", 0)),
            int(usage.get("completion_tokens", 0)),
        )


class DeepSeekAgentAdapter(BaseAIAgentAdapter):
    provider_name = "deepseek"
    env_var = "DEEPSEEK_API_KEY"
    input_usd_per_1m = 0.27
    output_usd_per_1m = 1.10

    def _call_provider(self, client: httpx.Client, prompt: str) -> tuple[str, int, int]:
        resp = client.post(
            "https://api.deepseek.com/chat/completions",
            headers={"Authorization": f"Bearer {self._api_key}"},
            json={
                "model": self.model_name,
                "temperature": self.temperature,
                "response_format": {"type": "json_object"},
                "messages": [{"role": "user", "content": prompt}],
            },
        )
        resp.raise_for_status()
        body = resp.json()
        text = body["choices"][0]["message"]["content"]
        usage = body.get("usage") or {}
        return (
            text,
            int(usage.get("prompt_tokens", 0)),
            int(usage.get("completion_tokens", 0)),
        )


class GeminiAgentAdapter(BaseAIAgentAdapter):
    provider_name = "gemini"
    env_var = "GEMINI_API_KEY"
    input_usd_per_1m = 0.10
    output_usd_per_1m = 0.40

    def _call_provider(self, client: httpx.Client, prompt: str) -> tuple[str, int, int]:
        resp = client.post(
            f"https://generativelanguage.googleapis.com/v1beta/models/{self.model_name}:generateContent",
            headers={"x-goog-api-key": self._api_key},
            json={
                "contents": [{"parts": [{"text": prompt}]}],
                "generationConfig": {
                    "temperature": self.temperature,
                    "responseMimeType": "application/json",
                },
            },
        )
        resp.raise_for_status()
        body = resp.json()
        text = body["candidates"][0]["content"]["parts"][0]["text"]
        usage = body.get("usageMetadata") or {}
        return (
            text,
            int(usage.get("promptTokenCount", 0)),
            int(usage.get("candidatesTokenCount", 0)),
        )


class AnthropicAgentAdapter(BaseAIAgentAdapter):
    provider_name = "anthropic"
    env_var = "ANTHROPIC_API_KEY"
    input_usd_per_1m = 0.80
    output_usd_per_1m = 4.00

    def _call_provider(self, client: httpx.Client, prompt: str) -> tuple[str, int, int]:
        resp = client.post(
            "https://api.anthropic.com/v1/messages",
            headers={
                "x-api-key": self._api_key,
                "anthropic-version": "2023-06-01",
            },
            json={
                "model": self.model_name,
                "max_tokens": 128,
                "temperature": self.temperature,
                "messages": [{"role": "user", "content": prompt}],
            },
        )
        resp.raise_for_status()
        body = resp.json()
        text = body["content"][0]["text"]
        usage = body.get("usage") or {}
        return (
            text,
            int(usage.get("input_tokens", 0)),
            int(usage.get("output_tokens", 0)),
        )
