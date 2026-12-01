"""Streaming statistical distillation subsystem, versioned research artifacts, and The Daily Reckoning.

Governance invariant:
  - Streaming distillation minimizes operational dependence on permanent per-entity storage
    by maintaining online sufficient statistics (Welford moments, histograms, cohort survival
    risk tables, lifecycle transition matrices, and incremental forecast calibration).
  - HOWEVER, statistical aggregation, anonymization, or mathematical non-reconstructability
    NEVER automatically authorizes retaining derivatives of licensed provider data beyond
    the permitted retention window. Every emitted artifact carries an explicit
    RetentionAuthorization bound to one of the five artifact classifications.
  - Workflows derived from licensed sources are developed and validated exclusively on
    synthetic fixtures until written CoinGecko clarification is received.
"""

import hashlib
import json
import math
import re
from collections import Counter, defaultdict
from dataclasses import asdict, dataclass, field

from .analytics import Z_95, concentration_metrics, wilson_interval
from .features import FEATURE_VERSION
from .governance import (
    ARTIFACT_ORIGINAL_RESEARCH,
    ARTIFACT_RESTRICTED_DERIVATIVES,
    RetentionAuthorization,
    default_authorization,
)
from .lifecycle import LIFECYCLE_VERSION

RESEARCH_ARTIFACT_SCHEMA = "research-artifact/v1.0"
DAILY_RECKONING_SCHEMA = "daily-reckoning/v1.0"
METHODOLOGY_VERSION = "observational-protocol/v1.1"

DEFAULT_LIQUIDITY_EDGES = (0.0, 100.0, 1000.0, 10000.0, 100000.0, 1000000.0)
DEFAULT_AGE_EDGES = (0.0, 60.0, 300.0, 900.0, 3600.0, 21600.0, 86400.0)
BASE58_ADDRESS_RE = re.compile(r"\b[1-9A-HJ-NP-Za-km-z]{32,44}\b")


@dataclass
class RunningDistribution:
    """Welford online moments + fixed-bin histogram with exact associative merge."""

    edges: tuple[float, ...] = DEFAULT_LIQUIDITY_EDGES
    count: int = 0
    mean: float = 0.0
    m2: float = 0.0
    min_val: float | None = None
    max_val: float | None = None
    missing_count: int = 0
    bins: list[int] = field(default_factory=list)

    def __post_init__(self):
        expected_bins = (
            len(self.edges) + 1
        )  # (-inf, e0), [e0, e1), ..., [e_{k-1}, +inf)
        if not self.bins:
            self.bins = [0] * expected_bins
        elif len(self.bins) != expected_bins:
            raise ValueError("Histogram bin count must equal len(edges) + 1")

    def update(self, value: float | None) -> None:
        if value is None:
            self.missing_count += 1
            return
        x = float(value)
        if not math.isfinite(x):
            raise ValueError("Non-finite observation")
        self.count += 1
        delta = x - self.mean
        self.mean += delta / self.count
        delta2 = x - self.mean
        self.m2 += delta * delta2
        self.min_val = x if self.min_val is None else min(self.min_val, x)
        self.max_val = x if self.max_val is None else max(self.max_val, x)

        idx = 0
        while idx < len(self.edges) and x >= self.edges[idx]:
            idx += 1
        self.bins[idx] += 1

    def merge(self, other: "RunningDistribution") -> "RunningDistribution":
        """Combine two RunningDistributions via Chan's parallel variance formula."""
        if self.edges != other.edges:
            raise ValueError(
                "Cannot merge RunningDistributions with different bin edges"
            )
        merged_bins = [a + b for a, b in zip(self.bins, other.bins)]
        merged_missing = self.missing_count + other.missing_count
        if self.count == 0:
            return RunningDistribution(
                edges=other.edges,
                count=other.count,
                mean=other.mean,
                m2=other.m2,
                min_val=other.min_val,
                max_val=other.max_val,
                missing_count=merged_missing,
                bins=merged_bins,
            )
        if other.count == 0:
            return RunningDistribution(
                edges=self.edges,
                count=self.count,
                mean=self.mean,
                m2=self.m2,
                min_val=self.min_val,
                max_val=self.max_val,
                missing_count=merged_missing,
                bins=merged_bins,
            )
        n_a, n_b = self.count, other.count
        n = n_a + n_b
        delta = other.mean - self.mean
        mean = self.mean + delta * (n_b / n)
        m2 = self.m2 + other.m2 + (delta * delta) * (n_a * n_b / n)
        return RunningDistribution(
            edges=self.edges,
            count=n,
            mean=mean,
            m2=m2,
            min_val=min(self.min_val, other.min_val),  # type: ignore[arg-type]
            max_val=max(self.max_val, other.max_val),  # type: ignore[arg-type]
            missing_count=merged_missing,
            bins=merged_bins,
        )

    @property
    def variance(self) -> float | None:
        return (self.m2 / (self.count - 1)) if self.count > 1 else None

    @property
    def std(self) -> float | None:
        var = self.variance
        return math.sqrt(var) if var is not None else None

    def summary(self) -> dict:
        labels = [f"<{self.edges[0]:g}"]
        for i in range(len(self.edges) - 1):
            labels.append(f"[{self.edges[i]:g},{self.edges[i + 1]:g})")
        labels.append(f">={self.edges[-1]:g}")
        return {
            "count": self.count,
            "missing_count": self.missing_count,
            "mean": round(self.mean, 6) if self.count else None,
            "std": round(self.std, 6) if self.std is not None else None,
            "min": round(self.min_val, 6) if self.min_val is not None else None,
            "max": round(self.max_val, 6) if self.max_val is not None else None,
            "histogram": dict(zip(labels, self.bins)),
        }


class OnlineSurvivalRiskTable:
    """Cohort-level streaming survival risk table without storing per-entity histories.

    Tracks discrete event-time sufficient statistics: (n_risk, events, censored) at each
    distinct time point, supporting both standard and delayed-entry increments.
    """

    def __init__(self):
        self._entries: Counter[float] = Counter()
        self._events: Counter[float] = Counter()
        self._censored: Counter[float] = Counter()
        self._total_subjects: int = 0

    def record_subject_outcome(
        self, entry_time: float, exit_time: float, event_observed: bool
    ) -> None:
        """Distill a single completed/censored subject into population-level counts only."""
        if exit_time <= entry_time:
            return
        self._total_subjects += 1
        self._entries[float(entry_time)] += 1
        if event_observed:
            self._events[float(exit_time)] += 1
        else:
            self._censored[float(exit_time)] += 1

    def estimate(self, min_sample_size: int = 10, z: float = Z_95) -> dict:
        all_times = sorted(set(self._entries) | set(self._events) | set(self._censored))
        event_times = sorted(t for t, d in self._events.items() if d > 0)
        surv = 1.0
        gw_sum = 0.0
        steps = []

        for t in event_times:
            # Left-truncated risk set from aggregate entry/exit counters only:
            # entered strictly before t minus exited strictly before t
            entered = sum(c for et, c in self._entries.items() if et < t)
            exited_before = sum(c for xt, c in self._events.items() if xt < t) + sum(
                c for xt, c in self._censored.items() if xt < t
            )
            n_risk = entered - exited_before
            d = self._events[t]
            c_at_t = self._censored.get(t, 0)
            if n_risk <= 0 or d <= 0:
                continue
            surv *= 1.0 - (d / n_risk)
            if n_risk > d:
                gw_sum += d / (n_risk * (n_risk - d))
                se = surv * math.sqrt(gw_sum)
            else:
                se = 0.0
            if 0.0 < surv < 1.0 and gw_sum > 0.0:
                se_ll = math.sqrt(gw_sum) / abs(math.log(surv))
                ci_low = surv ** math.exp(z * se_ll)
                ci_high = surv ** math.exp(-z * se_ll)
            elif surv == 1.0:
                ci_low, ci_high = 1.0, 1.0
            else:
                ci_low, ci_high = 0.0, 0.0
            steps.append(
                {
                    "time": t,
                    "n_risk": n_risk,
                    "events": d,
                    "censored_at_t": c_at_t,
                    "survival": round(surv, 6),
                    "se_greenwood": round(se, 6),
                    "ci_low": round(max(0.0, min(1.0, ci_low)), 6),
                    "ci_high": round(max(0.0, min(1.0, ci_high)), 6),
                    "unstable": n_risk < min_sample_size,
                }
            )

        total_events = sum(self._events.values())
        total_censored = sum(self._censored.values())
        return {
            "n_subjects": self._total_subjects,
            "events": total_events,
            "censored": total_censored,
            "censored_fraction": round(total_censored / self._total_subjects, 4)
            if self._total_subjects
            else None,
            "min_sample_size": min_sample_size,
            "unstable": self._total_subjects < min_sample_size,
            "final_survival": steps[-1]["survival"]
            if steps
            else (1.0 if self._total_subjects else None),
            "time_points_tracked": len(all_times),
            "steps": steps,
        }


class OnlineTransitionAccumulator:
    """Streaming lifecycle transition count matrix without per-entity history retention."""

    def __init__(self):
        self._counts: dict[str, Counter[str]] = defaultdict(Counter)

    def record(self, from_state: str, to_state: str) -> None:
        self._counts[from_state][to_state] += 1

    def summary(self, min_row_n: int = 10) -> dict:
        rows = {}
        total = 0
        for src in sorted(self._counts):
            row_n = sum(self._counts[src].values())
            total += row_n
            rows[src] = {
                "row_total": row_n,
                "unstable": row_n < min_row_n,
                "transitions": {
                    dst: wilson_interval(cnt, row_n)
                    for dst, cnt in sorted(self._counts[src].items())
                },
            }
        return {"total_transitions": total, "min_row_n": min_row_n, "rows": rows}


class OnlineForecastCalibration:
    """Incremental proper scoring (Brier, clipped log loss) and 10-bin calibration histogram."""

    def __init__(self, num_bins: int = 10, eps: float = 1e-6):
        self.num_bins = num_bins
        self.eps = eps
        self.resolved_count = 0
        self.abstained_count = 0
        self.censored_count = 0
        self.brier_sum = 0.0
        self.log_loss_sum = 0.0
        self.bin_counts = [0] * num_bins
        self.bin_prob_sums = [0.0] * num_bins
        self.bin_outcome_sums = [0] * num_bins

    def record_resolved(self, probability_ppm: int, outcome: int) -> None:
        if not 0 <= probability_ppm <= 1_000_000:
            raise ValueError("probability_ppm must be in [0, 1_000_000]")
        if outcome not in (0, 1):
            raise ValueError("outcome must be 0 or 1")
        p = probability_ppm / 1_000_000
        p_clip = max(self.eps, min(1.0 - self.eps, p))
        self.resolved_count += 1
        self.brier_sum += (p - outcome) ** 2
        self.log_loss_sum += -(
            outcome * math.log(p_clip) + (1 - outcome) * math.log(1.0 - p_clip)
        )
        b = min(self.num_bins - 1, int(p * self.num_bins))
        self.bin_counts[b] += 1
        self.bin_prob_sums[b] += p
        self.bin_outcome_sums[b] += outcome

    def record_abstention(self) -> None:
        self.abstained_count += 1

    def record_censored(self) -> None:
        self.censored_count += 1

    def summary(self, min_sample_size: int = 10) -> dict:
        total_eligible = self.resolved_count + self.abstained_count
        bins = []
        ece = 0.0
        for i in range(self.num_bins):
            cnt = self.bin_counts[i]
            lo = round(i / self.num_bins, 2)
            hi = round((i + 1) / self.num_bins, 2)
            if cnt > 0:
                avg_p = self.bin_prob_sums[i] / cnt
                emp_y = self.bin_outcome_sums[i] / cnt
                ece += (cnt / self.resolved_count) * abs(avg_p - emp_y)
                bins.append(
                    {
                        "bin": f"[{lo:.1f},{hi:.1f})",
                        "n": cnt,
                        "mean_predicted": round(avg_p, 6),
                        "empirical_rate": round(emp_y, 6),
                        "ci": wilson_interval(self.bin_outcome_sums[i], cnt),
                    }
                )
            else:
                bins.append({"bin": f"[{lo:.1f},{hi:.1f})", "n": 0})
        return {
            "resolved_n": self.resolved_count,
            "abstained_n": self.abstained_count,
            "censored_n": self.censored_count,
            "coverage_rate": round(self.resolved_count / total_eligible, 4)
            if total_eligible
            else None,
            "brier_score": round(self.brier_sum / self.resolved_count, 6)
            if self.resolved_count
            else None,
            "clipped_log_loss": round(self.log_loss_sum / self.resolved_count, 6)
            if self.resolved_count
            else None,
            "expected_calibration_error": round(ece, 6)
            if self.resolved_count
            else None,
            "unstable": self.resolved_count < min_sample_size,
            "calibration_bins": bins,
        }


@dataclass(frozen=True)
class ResearchArtifact:
    """Versioned, governance-tagged population research artifact (zero per-entity histories)."""

    schema_version: str
    artifact_id: str
    generated_at_utc: str
    classification: str
    retention_authorization: dict
    methodology_version: str
    lifecycle_rule_version: str
    feature_version: str
    provenance: dict
    observation_period: dict
    sample_size: dict
    uncertainty: dict
    population_metrics: dict
    contains_per_entity_history: bool = False

    def to_json(self) -> str:
        return json.dumps(asdict(self), indent=2, sort_keys=True)


class PopulationEcologyDistiller:
    """Streams population-level sufficient statistics without persisting per-entity histories."""

    def __init__(self, source_classification: str = ARTIFACT_RESTRICTED_DERIVATIVES):
        self.source_classification = source_classification
        self.liquidity_dist = RunningDistribution(DEFAULT_LIQUIDITY_EDGES)
        self.age_dist = RunningDistribution(DEFAULT_AGE_EDGES)
        self.distress_survival = OnlineSurvivalRiskTable()
        self.transitions = OnlineTransitionAccumulator()
        self.calibration = OnlineForecastCalibration()
        self.state_counts: Counter[str] = Counter()
        self.dex_counts: Counter[str] = Counter()
        self.slots_seen: set[int] = set()
        self.cohorts_seen: set[str] = set()
        self._latest_pool_liqs: list[float] = []
        self._monitored_n = 0
        self._distinct_mints_n = 0
        self._distressed_n = 0
        self._collapsed_n = 0
        self._dormant_n = 0
        self._revived_n = 0

    def ingest_discovery_point(
        self,
        slot: int,
        dex: str,
        liquidity_usd: float | None,
        age_seconds: float | None,
        cohort_id: str,
    ) -> None:
        self.slots_seen.add(slot)
        self.cohorts_seen.add(cohort_id)
        self.dex_counts[dex] += 1
        self.liquidity_dist.update(liquidity_usd)
        self.age_dist.update(age_seconds)

    def record_population_snapshot(
        self,
        *,
        monitored_pools: int,
        distinct_mints: int,
        state_counts: dict[str, int],
        pool_liquidities: list[float],
        ever_dormant_or_collapsed: int,
        revived_given_dormant: int,
    ) -> None:
        self._monitored_n = monitored_pools
        self._distinct_mints_n = distinct_mints
        self.state_counts = Counter(state_counts)
        self._latest_pool_liqs = [
            v for v in pool_liquidities if v is not None and v >= 0
        ]
        self._distressed_n = state_counts.get("liquidity_distressed", 0)
        self._collapsed_n = state_counts.get("operationally_collapsed", 0)
        self._dormant_n = ever_dormant_or_collapsed
        self._revived_n = revived_given_dormant

    def emit_artifact(
        self,
        *,
        generated_at_utc: str,
        start_utc: str,
        end_utc: str,
        provider_ids: list[str],
        synthetic: bool,
        authorization: RetentionAuthorization | None = None,
        min_sample_size: int = 10,
    ) -> ResearchArtifact:
        auth = authorization or default_authorization(
            self.source_classification, synthetic=synthetic
        )
        surv = self.distress_survival.estimate(min_sample_size=min_sample_size)
        trans = self.transitions.summary(min_row_n=min_sample_size)
        cal = self.calibration.summary(min_sample_size=min_sample_size)
        conc = concentration_metrics(self._latest_pool_liqs)
        distress_ci = wilson_interval(self._distressed_n, self._monitored_n)
        mortality_ci = wilson_interval(self._collapsed_n, self._monitored_n)
        revival_ci = wilson_interval(self._revived_n, self._dormant_n)

        metrics = {
            "liquidity_distribution": self.liquidity_dist.summary(),
            "age_at_discovery_distribution": self.age_dist.summary(),
            "dex_counts": dict(self.dex_counts),
            "lifecycle_state_counts": dict(sorted(self.state_counts.items())),
            "distress_survival_risk_table": surv,
            "lifecycle_transition_matrix": trans,
            "forecast_calibration": cal,
            "concentration": conc,
            "rates": {
                "distress_prevalence": distress_ci,
                "operational_collapse_prevalence": mortality_ci,
                "revival_given_dormant": revival_ci,
            },
        }
        digest = hashlib.sha256(
            json.dumps(
                {"period": [start_utc, end_utc], "metrics": metrics},
                sort_keys=True,
                separators=(",", ":"),
            ).encode("utf-8")
        ).hexdigest()[:16]

        return ResearchArtifact(
            schema_version=RESEARCH_ARTIFACT_SCHEMA,
            artifact_id=f"dr-art-{digest}",
            generated_at_utc=generated_at_utc,
            classification=auth.classification,
            retention_authorization=asdict(auth),
            methodology_version=METHODOLOGY_VERSION,
            lifecycle_rule_version=LIFECYCLE_VERSION,
            feature_version=FEATURE_VERSION,
            provenance={
                "provider_ids": sorted(provider_ids),
                "synthetic": synthetic,
                "per_entity_histories_retained": False,
            },
            observation_period={
                "start_utc": start_utc,
                "end_utc": end_utc,
                "slots_covered": len(self.slots_seen),
            },
            sample_size={
                "cohorts": len(self.cohorts_seen),
                "monitored_pools": self._monitored_n,
                "distinct_mints": self._distinct_mints_n,
                "min_sample_size": min_sample_size,
                "unstable": self._monitored_n < min_sample_size,
            },
            uncertainty={
                "survival_unstable": surv["unstable"],
                "calibration_unstable": cal["unstable"],
                "censoring_fraction": surv["censored_fraction"],
                "distress_ci_95": [distress_ci["ci_low"], distress_ci["ci_high"]],
                "revival_ci_95": [revival_ci["ci_low"], revival_ci["ci_high"]],
            },
            population_metrics=metrics,
            contains_per_entity_history=False,
        )


@dataclass(frozen=True)
class AttributedMarketFigure:
    """Single bounded, attributed aggregate figure eligible for narrative research reporting."""

    label: str
    value: str
    denominator: str
    uncertainty: str
    source_attribution: str


@dataclass(frozen=True)
class DailyReckoningEdition:
    """The Daily Reckoning — dated original research publication with strict anti-circumvention guards."""

    schema_version: str
    edition_date_utc: str  # YYYY-MM-DD
    published_at_utc: str
    issue_id: str
    classification: str
    retention_authorization: dict
    methodology_version: str
    observation_period_utc: tuple[str, str]
    title: str
    original_findings: tuple[str, ...]
    limited_attributed_figures: tuple[AttributedMarketFigure, ...]
    limitations_and_censoring: tuple[str, ...]
    attribution_notice: str
    synthetic_draft: bool = True

    def __post_init__(self):
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", self.edition_date_utc):
            raise ValueError("edition_date_utc must be YYYY-MM-DD")
        if self.classification != ARTIFACT_ORIGINAL_RESEARCH:
            raise ValueError(
                "The Daily Reckoning must be classified as original_research"
            )
        if not self.original_findings:
            raise ValueError(
                "A research publication must contain original analytical findings"
            )
        # Anti-circumvention guard: cap limited figures and forbid base58 entity addresses
        if len(self.limited_attributed_figures) > 12:
            raise PermissionError(
                "Too many figures (>12); research reports must not replicate bulk datasets "
                "or circumvent retention/deletion obligations."
            )
        for text in self.original_findings + self.limitations_and_censoring:
            if BASE58_ADDRESS_RE.search(text):
                raise PermissionError(
                    "Per-entity Solana addresses are forbidden in The Daily Reckoning editions."
                )
        for fig in self.limited_attributed_figures:
            if BASE58_ADDRESS_RE.search(fig.label) or BASE58_ADDRESS_RE.search(
                fig.value
            ):
                raise PermissionError(
                    "Per-entity Solana addresses are forbidden in attributed market figures."
                )


def build_daily_reckoning_edition(
    *,
    edition_date_utc: str,
    published_at_utc: str,
    artifact: ResearchArtifact,
    original_findings: list[str],
    limitations: list[str],
    synthetic_draft: bool = True,
    grant_reference: str | None = None,
) -> DailyReckoningEdition:
    """Assemble a clearly dated Daily Reckoning edition with limited attributed figures."""
    auth = default_authorization(
        ARTIFACT_ORIGINAL_RESEARCH,
        synthetic=synthetic_draft,
        grant_reference=grant_reference,
    )
    pm = artifact.population_metrics
    ss = artifact.sample_size
    surv = pm["distress_survival_risk_table"]
    rates = pm["rates"]
    conc = pm["concentration"]

    figures = [
        AttributedMarketFigure(
            label="Monitored cohort size",
            value=f"{ss['monitored_pools']} pools ({ss['distinct_mints']} distinct mints)",
            denominator=f"{ss['cohorts']} cohort frame(s)",
            uncertainty="preliminary (<10)" if ss["unstable"] else "n >= 10",
            source_attribution="Data by Coingecko API / GeckoTerminal",
        ),
        AttributedMarketFigure(
            label="Liquidity distress prevalence",
            value=(
                f"{rates['distress_prevalence']['rate'] * 100:.1f}%"
                if rates["distress_prevalence"]["rate"] is not None
                else "n/a"
            ),
            denominator=f"n={rates['distress_prevalence']['n']}",
            uncertainty=(
                f"95% Wilson [{rates['distress_prevalence']['ci_low']}, "
                f"{rates['distress_prevalence']['ci_high']}]"
            ),
            source_attribution="Data by Coingecko API / GeckoTerminal",
        ),
        AttributedMarketFigure(
            label="First-event distress survival (end of window)",
            value=(
                f"{surv['final_survival'] * 100:.1f}%"
                if surv["final_survival"] is not None
                else "n/a"
            ),
            denominator=f"n={surv['n_subjects']} ({surv['censored']} right-censored)",
            uncertainty="preliminary" if surv["unstable"] else "Greenwood/log-log",
            source_attribution="Data by Coingecko API / GeckoTerminal",
        ),
        AttributedMarketFigure(
            label="Liquidity concentration (HHI / Gini)",
            value=f"HHI={conc['hhi']}, Gini={conc['gini']}",
            denominator=f"n={conc['n']} pools with known reserve",
            uncertainty="point-in-time cross-section",
            source_attribution="Data by Coingecko API / GeckoTerminal",
        ),
    ]

    return DailyReckoningEdition(
        schema_version=DAILY_RECKONING_SCHEMA,
        edition_date_utc=edition_date_utc,
        published_at_utc=published_at_utc,
        issue_id=f"daily-reckoning-{edition_date_utc}",
        classification=ARTIFACT_ORIGINAL_RESEARCH,
        retention_authorization=asdict(auth),
        methodology_version=artifact.methodology_version,
        observation_period_utc=(
            artifact.observation_period["start_utc"],
            artifact.observation_period["end_utc"],
        ),
        title=f"The Daily Reckoning — {edition_date_utc} UTC",
        original_findings=tuple(original_findings),
        limited_attributed_figures=tuple(figures),
        limitations_and_censoring=tuple(limitations),
        attribution_notice=(
            "Data by Coingecko API. Powered by Coingecko (https://www.coingecko.com/en/api) "
            "· On-chain data provided by GeckoTerminal (https://www.geckoterminal.com)"
        ),
        synthetic_draft=synthetic_draft,
    )


def render_daily_reckoning_markdown(edition: DailyReckoningEdition) -> str:
    """Render a dated Daily Reckoning research publication to Markdown."""
    draft_banner = (
        "> **SYNTHETIC VALIDATION DRAFT** — Generated from synthetic fixtures only.\n\n"
        if edition.synthetic_draft
        else ""
    )
    lines = [
        f"# {edition.title}",
        "",
        draft_banner.rstrip(),
        f"- **Issue ID:** `{edition.issue_id}` (`{edition.schema_version}`)",
        f"- **Published (UTC):** `{edition.published_at_utc}`",
        f"- **Observation Period (UTC):** `{edition.observation_period_utc[0]}` to `{edition.observation_period_utc[1]}`",
        f"- **Methodology:** `{edition.methodology_version}`",
        f"- **Artifact Classification:** `{edition.classification}`",
        "",
        "## Original analytical findings",
        "",
    ]
    for finding in edition.original_findings:
        lines.append(f"- {finding}")
    lines.extend(
        [
            "",
            "## Limited attributed market figures",
            "",
            "| Indicator | Figure | Denominator | Uncertainty | Attribution |",
            "|---|---|---|---|---|",
        ]
    )
    for fig in edition.limited_attributed_figures:
        lines.append(
            f"| {fig.label} | {fig.value} | {fig.denominator} | {fig.uncertainty} | {fig.source_attribution} |"
        )
    lines.extend(["", "## Limitations, missingness, and censoring", ""])
    for lim in edition.limitations_and_censoring:
        lines.append(f"- {lim}")
    lines.extend(["", "---", "", edition.attribution_notice, ""])
    return "\n".join(line for line in lines if line is not None)
