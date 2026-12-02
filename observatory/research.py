"""Licensed statistical research activation (owner-approved interpretation).

Wires the *existing* components — logistic regression, EWMA trend, survival
hazard, stratified/unconditional base rates, lifecycle classification, Kaplan-
Meier estimators, cohort transition analytics and research distillation — onto
authorized CoinGecko observations, with the scientific safeguards that already
exist in the codebase:

  * strict point-in-time feature construction with a 20-minute receipt cutoff
    (``features.build_point_in_time_features``) — no look-ahead, no future rows;
  * outcome labels from ``forecast.resolve_challenge`` including its eligibility,
    coverage and right-censoring rules — censored rows never become negatives;
  * a **time-ordered split with an embargo** of at least the horizon plus
    settlement tolerance, so a training row's outcome window can never overlap
    the evaluation period;
  * cluster-level identity (base mint) preserved on every row so correlated
    observations are never counted as independent evidence;
  * minimum sample sizes and abstention preserved; evaluations use proper
    scoring rules only (Brier, clipped log loss) with cluster bootstrap CIs;
  * licensed and independently sourced populations stay strictly separate and
    are never pooled into one leaderboard.
"""

import hashlib
import sqlite3
import time
from dataclasses import asdict, dataclass, field

from .analytics import _build_first_event_subjects, ecology_report
from .distill import PopulationEcologyDistiller
from .evaluation import evaluate_model_rows
from .features import FEATURE_VERSION, build_point_in_time_features
from .forecast import RECEIPT_TOLERANCE_SECONDS, Challenge, resolve_challenge
from .governance import ARTIFACT_LICENSED_OBSERVATIONS, ARTIFACT_RESTRICTED_DERIVATIVES
from .identity import load_population_from_db
from .licensing import (
    OWNER_INTERPRETATION_REFERENCE,
    authorized_retention_hours,
    check_horizons_supported,
    licensing_state,
    research_artifact_authorization,
    research_enabled,
    retention_authorization,
    training_authorization,
)
from .lifecycle import LifecycleConfig
from .models import (
    EvidencePacket,
    EwmaTrendModel,
    LogisticRegressionModel,
    PersistenceBaseline,
    RuleBasedLiquidityActivityBaseline,
    StratifiedBaseRateBaseline,
    SurvivalHazardForecaster,
    UnconditionalBaseRateBaseline,
)
from .store import utc

RESEARCH_SCHEMA_VERSION = "licensed-research/v1.0"


class LicensingActivationRequired(PermissionError):
    """Raised when licensed research is requested while its gate is closed."""


@dataclass(frozen=True)
class LicensedResearchConfig:
    """Bounded research configuration (no live sampling changes)."""

    targets: tuple[str, ...] = (
        "liquidity_drop_50",
        "distress",
        "inactivity_persists",
    )
    horizons: tuple[int, ...] = (1, 6, 24, 72)
    origin_stride_hours: int = 4
    lookback_hours: int = 24
    min_train: int = 20
    min_eval: int = 20
    eval_fraction: float = 0.3
    min_sample_size: int = 20
    max_challenges: int = 4000

    def __post_init__(self):
        if not 0.1 <= self.eval_fraction <= 0.6:
            raise ValueError("eval_fraction must be within 0.1..0.6")
        if self.min_train < 10 or self.min_eval < 10:
            raise ValueError("Minimum sample sizes must be >= 10")
        if self.origin_stride_hours < 1:
            raise ValueError("origin_stride_hours must be >= 1")


@dataclass
class ResearchDataset:
    target: str
    horizon_hours: int
    retention_hours: int
    rows: list[dict] = field(default_factory=list)
    censored: int = 0
    ineligible: int = 0
    considered: int = 0

    @property
    def resolved(self) -> int:
        return len(self.rows)


def _challenge_id(pool: str, origin: int, target: str, horizon: int) -> str:
    material = f"licensed/{pool}/{origin}/{target}/{horizon}"
    return hashlib.sha256(material.encode("utf-8")).hexdigest()[:32]


def _stratum(liquidity: float | None) -> str:
    if liquidity is None:
        return "unknown"
    if liquidity < 1000:
        return "low"
    if liquidity < 10000:
        return "mid"
    return "high"


def build_dataset(
    *,
    pools,
    observations,
    target: str,
    horizon_hours: int,
    origins: list[int],
    retention_hours: int,
    max_challenges: int,
    lifecycle_config: LifecycleConfig | None = None,
) -> ResearchDataset:
    """Resolve pre-registered point-in-time challenges into labeled rows."""
    by_pool: dict[str, list] = {}
    for obs in observations:
        by_pool.setdefault(obs.pool, []).append(obs)
    pools_by_id = {p.pool: p for p in pools}
    dataset = ResearchDataset(
        target=target,
        horizon_hours=horizon_hours,
        retention_hours=retention_hours,
    )
    for origin in origins:
        for pool_id in sorted(by_pool):
            if dataset.considered >= max_challenges:
                return dataset
            pool_meta = pools_by_id.get(pool_id)
            if pool_meta is None:
                continue
            dataset.considered += 1
            challenge = Challenge(
                _challenge_id(pool_id, origin, target, horizon_hours),
                origin,
                horizon_hours,
                target,
            )
            pool_obs = by_pool[pool_id]
            resolution = resolve_challenge(
                challenge,
                pool_id,
                pool_obs,
                retention_hours=retention_hours,
                lifecycle_config=lifecycle_config,
            )
            if resolution.status == "ineligible_at_origin":
                dataset.ineligible += 1
                continue
            if resolution.outcome not in (0, 1):
                dataset.censored += 1
                continue
            features = build_point_in_time_features(
                pool_meta,
                pools,
                pool_obs,
                origin,
                lifecycle_config=lifecycle_config,
            )
            if features is None:
                dataset.ineligible += 1
                continue
            payload = asdict(features)
            packet = EvidencePacket(
                schema_version="evidence/v1.0",
                challenge_id=challenge.challenge_id,
                origin_utc=origin,
                cutoff_utc=challenge.cutoff,
                horizon_hours=horizon_hours,
                target=target,
                provenance_tier=ARTIFACT_LICENSED_OBSERVATIONS,
                feature_version=FEATURE_VERSION,
                stratum=_stratum(features.liquidity_usd),
                lifecycle_state=features.lifecycle_state,
                features={
                    key: value
                    for key, value in payload.items()
                    if isinstance(value, (int, float, str)) or value is None
                },
            )
            dataset.rows.append(
                {
                    "challenge_id": challenge.challenge_id,
                    "pool": pool_id,
                    "cluster_id": pool_meta.base_mint,
                    "stratum": packet.stratum,
                    "lifecycle_state": packet.lifecycle_state,
                    "origin_utc": origin,
                    "outcome": resolution.outcome,
                    "resolution_status": resolution.status,
                    "packet": packet,
                }
            )
    return dataset


def temporal_split(
    rows: list[dict],
    *,
    horizon_hours: int,
    eval_fraction: float,
    embargo_hours: int = 1,
) -> tuple[list[dict], list[dict], dict]:
    """Time-ordered split with an embargo so no evaluation window is in training."""
    ordered = sorted(rows, key=lambda r: (r["origin_utc"], r["challenge_id"]))
    if not ordered:
        return [], [], {"split_origin_utc": None, "embargo_hours": embargo_hours}
    cut = max(1, round(len(ordered) * (1.0 - eval_fraction)))
    cut = min(cut, len(ordered) - 1) if len(ordered) > 1 else cut
    split_origin = ordered[cut]["origin_utc"]
    margin = (horizon_hours + embargo_hours) * 3600 + RECEIPT_TOLERANCE_SECONDS
    train = [r for r in ordered if r["origin_utc"] + margin <= split_origin]
    evaluation = [r for r in ordered if r["origin_utc"] >= split_origin]
    if train and evaluation:
        latest_train = max(r["origin_utc"] for r in train)
        earliest_eval = min(r["origin_utc"] for r in evaluation)
        if latest_train + margin > earliest_eval:
            raise AssertionError("temporal split embargo violated")
    return (
        train,
        evaluation,
        {
            "split_origin_utc": split_origin,
            "embargo_hours": horizon_hours + embargo_hours,
            "embargo_seconds": margin,
            "train_n": len(train),
            "eval_n": len(evaluation),
        },
    )


def fit_models(
    train: list[dict],
    *,
    target: str,
    now: float | None = None,
) -> dict[str, object]:
    """Fit every conventional statistical model on the training fold only."""
    authorization = training_authorization(now)
    if not authorization.get("training_authorized"):
        raise LicensingActivationRequired(
            "Licensed statistical fitting is disabled; set "
            "DR_LICENSED_RESEARCH_ENABLED=1 while the entitlement is active."
        )
    train_pairs = [(r["packet"], int(r["outcome"])) for r in train]
    models: dict[str, object] = {
        "tier1_persistence": PersistenceBaseline(),
        "tier1_liquidity_activity_rules": RuleBasedLiquidityActivityBaseline(),
        "tier2_ewma_trend": EwmaTrendModel(),
        "tier1_unconditional_base_rate": UnconditionalBaseRateBaseline().fit(
            train_pairs, **authorization
        ),
        "tier1_stratified_base_rate": StratifiedBaseRateBaseline().fit(
            train_pairs, **authorization
        ),
        "tier2_logistic_regression": LogisticRegressionModel().fit(
            train_pairs, **authorization
        ),
    }
    if target == "distress":
        # Survival hazard uses cohort risk tables, not row labels; it abstains
        # whenever the risk set at the requested age is empty.
        models["tier2_survival_hazard"] = SurvivalHazardForecaster().fit(
            target,
            [],
            provenance_tier=ARTIFACT_LICENSED_OBSERVATIONS,
            **authorization,
        )
    return models


def _scored_rows(model, rows: list[dict]) -> list[dict]:
    out = []
    for row in rows:
        prediction = model.predict(row["packet"])
        out.append(
            {
                "challenge_id": row["challenge_id"],
                "cluster_id": row["cluster_id"],
                "target": row["packet"].target,
                "horizon_hours": row["packet"].horizon_hours,
                "lifecycle_state": row["lifecycle_state"],
                "stratum": row["stratum"],
                "probability_ppm": prediction.probability_ppm,
                "abstain_reason": prediction.abstain_reason,
                "latency_ms": prediction.latency_ms,
                "cost_usd": prediction.cost_usd,
                "resolution_status": row["resolution_status"],
                "outcome": row["outcome"],
            }
        )
    return out


def evaluate_models(
    models: dict[str, object],
    evaluation: list[dict],
    *,
    min_sample_size: int = 20,
) -> dict[str, object]:
    """Score models on the held-out fold only, using proper scoring rules."""
    baseline_rows = _scored_rows(models["tier1_unconditional_base_rate"], evaluation)
    baseline = evaluate_model_rows(baseline_rows, min_sample_size=min_sample_size)
    results = {}
    for model_id, model in models.items():
        rows = _scored_rows(model, evaluation)
        scored = evaluate_model_rows(
            rows,
            baseline_brier=baseline["brier_score"],
            baseline_log_loss=baseline["clipped_log_loss"],
            min_sample_size=min_sample_size,
        )
        results[model_id] = scored
    return {
        "reference_baseline": "tier1_unconditional_base_rate",
        "min_sample_size": min_sample_size,
        "models": results,
    }


def candidate_origins(
    observations,
    *,
    stride_hours: int,
    lookback_hours: int,
    max_origins: int = 512,
) -> list[int]:
    """Deterministic, evenly spaced decision origins from observed slots."""
    slots = sorted({int(o.slot) for o in observations})
    if not slots:
        return []
    first = slots[0] + lookback_hours * 3600
    stride = stride_hours * 3600
    origins = [s for s in slots if s >= first and (s - first) % stride == 0]
    return origins[-max_origins:]


def _distilled_artifact(
    pools,
    observations,
    ecology: dict,
    *,
    now: float,
    min_sample_size: int,
):
    """Build the streaming research artifact from population-level statistics."""
    config = LifecycleConfig()
    distiller = PopulationEcologyDistiller(
        source_classification=ARTIFACT_RESTRICTED_DERIVATIVES
    )
    for obs in observations:
        if obs.source.startswith("discovery"):
            distiller.ingest_discovery_point(
                slot=obs.slot,
                dex="unknown",
                liquidity_usd=obs.liquidity,
                age_seconds=None,
                cohort_id=f"frame-{obs.slot}",
            )
    for subject in _build_first_event_subjects(
        pools, observations, "liquidity_distressed", config
    ):
        distiller.distress_survival.record_subject_outcome(
            subject.entry_time, subject.exit_time, subject.event_observed
        )
    dormancy = ecology["dormancy_and_revival"]
    distiller.record_population_snapshot(
        monitored_pools=ecology["population"]["selected_pools"]
        or ecology["population"]["total_pools"],
        distinct_mints=ecology["population"]["distinct_base_mints"],
        state_counts=ecology["lifecycle_distribution"],
        pool_liquidities=[],
        ever_dormant_or_collapsed=dormancy["ever_dormant_or_collapsed"]["n"],
        revived_given_dormant=dormancy["revived_given_dormant"]["n"],
    )
    slots = [int(o.slot) for o in observations]
    return distiller.emit_artifact(
        generated_at_utc=utc(now),
        start_utc=utc(min(slots)),
        end_utc=utc(max(slots)),
        provider_ids=["coingecko-analyst", "geckoterminal"],
        synthetic=False,
        authorization=retention_authorization(ARTIFACT_RESTRICTED_DERIVATIVES, now),
        min_sample_size=min_sample_size,
    )


def run_licensed_research(
    source: sqlite3.Connection,
    *,
    now: float | None = None,
    config: LicensedResearchConfig | None = None,
    pools_table: str = "pools",
    observations_table: str = "observations",
) -> dict[str, object]:
    """Execute the licensed research pipeline against one normalized store."""
    now = time.time() if now is None else now
    config = config or LicensedResearchConfig()
    if not research_enabled(now):
        raise LicensingActivationRequired(
            "Licensed research is disabled (DR_LICENSED_RESEARCH_ENABLED=0) or "
            "the CoinGecko entitlement has expired."
        )
    retention_hours = authorized_retention_hours(now)
    supported = check_horizons_supported(now)
    horizons = [h for h in config.horizons if supported.get(f"{h}h", False)]
    pools, observations, cohorts = load_population_from_db(
        source, pools_table=pools_table, observations_table=observations_table
    )
    origins = candidate_origins(
        observations,
        stride_hours=config.origin_stride_hours,
        lookback_hours=config.lookback_hours,
    )
    results: dict[str, object] = {}
    for target in config.targets:
        for horizon in horizons:
            dataset = build_dataset(
                pools=pools,
                observations=observations,
                target=target,
                horizon_hours=horizon,
                origins=origins,
                retention_hours=retention_hours,
                max_challenges=config.max_challenges,
            )
            train, evaluation, split = temporal_split(
                dataset.rows,
                horizon_hours=horizon,
                eval_fraction=config.eval_fraction,
            )
            entry: dict[str, object] = {
                "target": target,
                "horizon_hours": horizon,
                "dataset": {
                    "considered": dataset.considered,
                    "resolved": dataset.resolved,
                    "censored": dataset.censored,
                    "ineligible": dataset.ineligible,
                    "clusters": len({r["cluster_id"] for r in dataset.rows}),
                },
                "split": split,
                "eligible": False,
                "reason": "insufficient_samples",
            }
            if len(train) >= config.min_train and len(evaluation) >= config.min_eval:
                models = fit_models(train, target=target, now=now)
                entry["eligible"] = True
                entry.pop("reason")
                entry["evaluation"] = evaluate_models(
                    models,
                    evaluation,
                    min_sample_size=config.min_sample_size,
                )
            results[f"{target}/{horizon}h"] = entry

    ecology = (
        ecology_report(
            pools, observations, cohorts, min_sample_size=config.min_sample_size
        )
        if pools and observations
        else None
    )
    artifact = (
        _distilled_artifact(
            pools,
            observations,
            ecology,
            now=now,
            min_sample_size=config.min_sample_size,
        )
        if ecology is not None
        else None
    )
    return {
        "schema_version": RESEARCH_SCHEMA_VERSION,
        "generated_at_utc": utc(now),
        "provenance_tier": ARTIFACT_LICENSED_OBSERVATIONS,
        "provenance": {
            "licensed_rows": len(observations),
            "independent_rows": 0,
            "mixed_source": False,
            "note": (
                "Licensed and independently sourced populations are evaluated "
                "separately and never pooled into one leaderboard."
            ),
            "training_authorization": training_authorization(now),
            "grant_reference": OWNER_INTERPRETATION_REFERENCE,
        },
        "licensing": licensing_state(now),
        "retention_hours": retention_hours,
        "horizons_supported": supported,
        "population": {
            "pools": len(pools),
            "observations": len(observations),
            "cohorts": len(cohorts),
            "origins": len(origins),
            "distinct_base_mints": len({p.base_mint for p in pools}),
        },
        "targets": results,
        "ecology": ecology,
        "research_artifact": asdict(artifact) if artifact is not None else None,
        "publication_authorization": research_artifact_authorization(now),
        "limitations": [
            (
                "Cohorts derive from a bounded CoinGecko new-pool discovery frame "
                "and are not representative of all Solana tokens."
            ),
            (
                "Correlated pools sharing a base mint are clustered, never treated "
                "as independent evidence."
            ),
            "Censored horizons are reported, never counted as negative outcomes.",
            (
                "Training/evaluation separation uses an embargo of the horizon "
                "plus settlement tolerance; historical forecasts are never revised."
            ),
        ],
    }
