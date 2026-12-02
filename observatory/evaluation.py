"""Correlated-observation forecast evaluation, Murphy Brier decomposition, and matched-case leaderboards.

Scientific safeguards:
  - Proper scoring rules only (Brier score, clipped log loss, Murphy reliability/resolution/uncertainty)
    — never raw classification accuracy as the primary ranking metric.
  - Cluster-level bootstrap confidence intervals (resampling by base_mint / cluster_id) to
    account for correlated pools and overlapping forecast horizons.
  - Matched-case pairwise comparisons over the exact intersection of resolved non-abstaining
    challenges so models with different coverage/populations are never blindly ranked.
  - Explicit minimum sample-size guards and economic efficiency metrics (latency, cost per
    forecast, cost per resolved forecast, incremental Brier skill per dollar).
"""

import math
import random
import sqlite3
from collections import defaultdict

from .analytics import wilson_interval
from .forecast import brier_score, clipped_log_loss


def murphy_brier_decomposition(
    probs_ppm: list[int], outcomes: list[int], num_bins: int = 10
) -> dict:
    """Exact Murphy (1973) decomposition: Brier = Reliability - Resolution + Uncertainty."""
    n = len(probs_ppm)
    if n == 0 or n != len(outcomes):
        return {
            "n": 0,
            "brier": None,
            "reliability": None,
            "resolution": None,
            "uncertainty": None,
            "bins": [],
        }

    # Group by discrete calibration bin so the exact identity holds using bin means
    bin_probs: list[list[float]] = [[] for _ in range(num_bins)]
    bin_ys: list[list[int]] = [[] for _ in range(num_bins)]
    for p_ppm, y in zip(probs_ppm, outcomes):
        p = p_ppm / 1_000_000
        idx = min(num_bins - 1, int(p * num_bins))
        bin_probs[idx].append(p)
        bin_ys[idx].append(y)

    o_bar = sum(outcomes) / n
    uncertainty = o_bar * (1.0 - o_bar)
    reliability = 0.0
    resolution = 0.0
    within_bin_var = 0.0
    bins_out = []

    for i in range(num_bins):
        nk = len(bin_probs[i])
        lo = round(i / num_bins, 2)
        hi = round((i + 1) / num_bins, 2)
        if nk == 0:
            bins_out.append({"bin": f"[{lo:.1f},{hi:.1f})", "n": 0})
            continue
        fk = sum(bin_probs[i]) / nk
        ok = sum(bin_ys[i]) / nk
        reliability += (nk / n) * ((fk - ok) ** 2)
        resolution += (nk / n) * ((ok - o_bar) ** 2)
        within_bin_var += (
            sum(
                (p - fk) * (p - fk - 2.0 * (y - ok))
                for p, y in zip(bin_probs[i], bin_ys[i])
            )
            / n
        )
        bins_out.append(
            {
                "bin": f"[{lo:.1f},{hi:.1f})",
                "n": nk,
                "mean_predicted": round(fk, 6),
                "empirical_rate": round(ok, 6),
                "ci": wilson_interval(sum(bin_ys[i]), nk),
            }
        )

    exact_brier = (
        sum(((p / 1_000_000) - y) ** 2 for p, y in zip(probs_ppm, outcomes)) / n
    )
    return {
        "n": n,
        "brier": round(exact_brier, 6),
        "reliability": round(reliability, 6),
        "resolution": round(resolution, 6),
        "uncertainty": round(uncertainty, 6),
        "within_bin_residual": round(within_bin_var, 6),
        "bins": bins_out,
    }


def cluster_bootstrap_ci(
    items: list[tuple[str, float]],
    *,
    n_boot: int = 400,
    seed: int = 20261201,
) -> dict:
    """Cluster-level bootstrap 95% CI resampling whole clusters (e.g. base_mint) with replacement."""
    if not items:
        return {"mean": None, "ci_low": None, "ci_high": None, "clusters": 0, "n": 0}
    by_cluster: dict[str, list[float]] = defaultdict(list)
    for cid, val in items:
        by_cluster[cid].append(val)
    clusters = sorted(by_cluster)
    k = len(clusters)
    point = sum(v for _, v in items) / len(items)
    if k < 2:
        return {
            "mean": round(point, 6),
            "ci_low": None,
            "ci_high": None,
            "clusters": k,
            "n": len(items),
        }

    rng = random.Random(seed)
    means = []
    for _ in range(n_boot):
        drawn = [by_cluster[clusters[rng.randrange(k)]] for _ in range(k)]
        flat = [v for grp in drawn for v in grp]
        means.append(sum(flat) / len(flat))
    means.sort()
    lo = means[int(0.025 * (n_boot - 1))]
    hi = means[int(0.975 * (n_boot - 1))]
    return {
        "mean": round(point, 6),
        "ci_low": round(lo, 6),
        "ci_high": round(hi, 6),
        "clusters": k,
        "n": len(items),
    }


def _percentile(sorted_vals: list[float], q: float) -> float | None:
    if not sorted_vals:
        return None
    idx = min(len(sorted_vals) - 1, max(0, round(q * (len(sorted_vals) - 1))))
    return round(sorted_vals[idx], 3)


def evaluate_model_rows(
    rows: list[dict],
    *,
    baseline_brier: float | None = None,
    baseline_log_loss: float | None = None,
    min_sample_size: int = 20,
) -> dict:
    """Evaluate one model's resolved and unresolved rows with cluster-bootstrap CIs and economics."""
    total_submitted = len(rows)
    abstained = sum(1 for r in rows if r["probability_ppm"] is None)
    resolved_non_abstain = [
        r for r in rows if r["probability_ppm"] is not None and r["outcome"] in (0, 1)
    ]
    resolved_any = [r for r in rows if r["outcome"] in (0, 1)]
    censored = sum(
        1 for r in rows if r["resolution_status"] == "censored_incomplete_coverage"
    )

    probs = [int(r["probability_ppm"]) for r in resolved_non_abstain]
    ys = [int(r["outcome"]) for r in resolved_non_abstain]
    bs = brier_score(probs, ys)
    ll = clipped_log_loss(probs, ys)
    murphy = murphy_brier_decomposition(probs, ys)

    brier_items = [
        (
            str(r["cluster_id"]),
            ((int(r["probability_ppm"]) / 1_000_000) - int(r["outcome"])) ** 2,
        )
        for r in resolved_non_abstain
    ]
    brier_ci = cluster_bootstrap_ci(brier_items)

    bss = (
        round(1.0 - (bs / baseline_brier), 6)
        if (bs is not None and baseline_brier is not None and baseline_brier > 0)
        else None
    )
    ll_skill = (
        round(1.0 - (ll / baseline_log_loss), 6)
        if (ll is not None and baseline_log_loss is not None and baseline_log_loss > 0)
        else None
    )

    latencies = sorted(float(r["latency_ms"]) for r in rows)
    total_cost = sum(float(r["cost_usd"] or 0.0) for r in rows)
    cost_per_fc = round(total_cost / total_submitted, 8) if total_submitted else 0.0
    cost_per_res = (
        round(total_cost / len(resolved_non_abstain), 8)
        if resolved_non_abstain
        else None
    )
    skill_per_dollar = (
        round(bss / total_cost, 4) if (bss is not None and total_cost > 0) else None
    )

    # Stratified breakdowns
    def _group_scores(field: str) -> dict:
        buckets: dict[str, list[dict]] = defaultdict(list)
        for r in resolved_non_abstain:
            buckets[str(r[field])].append(r)
        out = {}
        for k in sorted(buckets):
            ps = [int(x["probability_ppm"]) for x in buckets[k]]
            os_ = [int(x["outcome"]) for x in buckets[k]]
            out[k] = {
                "n": len(ps),
                "brier": brier_score(ps, os_),
                "log_loss": clipped_log_loss(ps, os_),
                "unstable": len(ps) < min_sample_size,
            }
        return out

    return {
        "submitted_n": total_submitted,
        "resolved_eligible_n": len(resolved_any),
        "scored_n": len(resolved_non_abstain),
        "abstained_n": abstained,
        "censored_n": censored,
        "abstention_rate": round(abstained / total_submitted, 4)
        if total_submitted
        else None,
        "coverage_on_resolved": round(len(resolved_non_abstain) / len(resolved_any), 4)
        if resolved_any
        else None,
        "brier_score": bs,
        "brier_ci_95_cluster": brier_ci,
        "clipped_log_loss": ll,
        "brier_skill_vs_baseline": bss,
        "log_loss_skill_vs_baseline": ll_skill,
        "murphy_decomposition": murphy,
        "unstable": brier_ci["clusters"] < min_sample_size or len(set(ys)) < 2,
        "economics": {
            "mean_latency_ms": round(sum(latencies) / len(latencies), 3)
            if latencies
            else None,
            "p95_latency_ms": _percentile(latencies, 0.95),
            "total_cost_usd": round(total_cost, 8),
            "cost_per_forecast_usd": cost_per_fc,
            "cost_per_resolved_forecast_usd": cost_per_res,
            "incremental_brier_skill_per_usd": skill_per_dollar,
        },
        "by_target": _group_scores("target"),
        "by_horizon": _group_scores("horizon_hours"),
        "by_lifecycle_state": _group_scores("lifecycle_state"),
        "by_stratum": _group_scores("stratum"),
    }


def compare_models_matched(
    rows_a: list[dict],
    rows_b: list[dict],
    *,
    model_a: str,
    model_b: str,
    min_sample_size: int = 20,
) -> dict:
    """Matched-case pairwise comparison strictly over common resolved non-abstaining challenges."""
    map_a = {
        r["challenge_id"]: r
        for r in rows_a
        if r["probability_ppm"] is not None and r["outcome"] in (0, 1)
    }
    map_b = {
        r["challenge_id"]: r
        for r in rows_b
        if r["probability_ppm"] is not None and r["outcome"] in (0, 1)
    }
    common_ids = sorted(set(map_a) & set(map_b))
    union_n = len(set(map_a) | set(map_b))
    overlap_ratio = round(len(common_ids) / union_n, 4) if union_n else 0.0

    brier_diffs = []
    ll_diffs = []
    eps = 1e-6
    for cid in common_ids:
        ra, rb = map_a[cid], map_b[cid]
        y = int(ra["outcome"])
        pa = int(ra["probability_ppm"]) / 1_000_000
        pb = int(rb["probability_ppm"]) / 1_000_000
        # Negative delta means model_a has LOWER (better) loss than model_b
        brier_diffs.append((str(ra["cluster_id"]), (pa - y) ** 2 - (pb - y) ** 2))
        pa_c = max(eps, min(1.0 - eps, pa))
        pb_c = max(eps, min(1.0 - eps, pb))
        lla = -(y * math.log(pa_c) + (1 - y) * math.log(1.0 - pa_c))
        llb = -(y * math.log(pb_c) + (1 - y) * math.log(1.0 - pb_c))
        ll_diffs.append((str(ra["cluster_id"]), lla - llb))

    cost_a = sum(float(map_a[c].get("cost_usd") or 0.0) for c in common_ids)
    cost_b = sum(float(map_b[c].get("cost_usd") or 0.0) for c in common_ids)
    brier_delta_ci = cluster_bootstrap_ci(brier_diffs)
    ll_delta_ci = cluster_bootstrap_ci(ll_diffs)

    qualified = (
        len(common_ids) >= min_sample_size
        and overlap_ratio >= 0.80
        and brier_delta_ci["clusters"] >= min_sample_size
        and {map_a[c]["outcome"] for c in common_ids} == {0, 1}
    )
    return {
        "model_a": model_a,
        "model_b": model_b,
        "matched_n": len(common_ids),
        "model_a_total_scored": len(map_a),
        "model_b_total_scored": len(map_b),
        "population_overlap_ratio": overlap_ratio,
        "qualified_ranking": qualified,
        "brier_delta_a_minus_b": brier_delta_ci,
        "log_loss_delta_a_minus_b": ll_delta_ci,
        "incremental_cost_a_minus_b_usd": round(cost_a - cost_b, 8),
        "note": (
            "Negative delta favors model_a (lower loss). "
            + (
                "Qualified matched-case comparison."
                if qualified
                else "Unqualified: insufficient matched sample size or materially different coverage populations."
            )
        ),
    }


def build_leaderboard(
    db: sqlite3.Connection,
    *,
    reference_model_id: str = "tier1_unconditional_base_rate",
    min_sample_size: int = 20,
) -> dict:
    """Build a scientifically qualified leaderboard from competition SQLite tables."""
    raw_rows = [
        dict(r)
        for r in db.execute(
            """
            SELECT
                fr.challenge_id, fr.model_id, fr.model_revision, fr.tier, fr.is_trained,
                fr.probability_ppm, fr.abstain_reason, fr.latency_ms, fr.cost_usd,
                fc.cluster_id, fc.stratum, fc.lifecycle_state, fc.target, fc.horizon_hours,
                fc.provenance_tier,
                res.status AS resolution_status, res.outcome
            FROM forecast_records fr
            JOIN forecast_challenges fc ON fc.challenge_id = fr.challenge_id
            LEFT JOIN forecast_resolutions res ON res.challenge_id = fr.challenge_id
            ORDER BY fr.model_id, fr.challenge_id
            """
        )
    ]

    by_model: dict[str, list[dict]] = defaultdict(list)
    for r in raw_rows:
        by_model[r["model_id"]].append(r)

    ref_rows = by_model.get(reference_model_id, [])
    ref_scored = {
        r["challenge_id"]
        for r in ref_rows
        if r["outcome"] in (0, 1) and r["probability_ppm"] is not None
    }
    ref_eval = evaluate_model_rows(ref_rows, min_sample_size=min_sample_size)

    entries = []
    for mid in sorted(by_model):
        rows = by_model[mid]
        scored = {
            r["challenge_id"]
            for r in rows
            if r["outcome"] in (0, 1) and r["probability_ppm"] is not None
        }
        equal_cases = scored == ref_scored
        ev = evaluate_model_rows(
            rows,
            baseline_brier=ref_eval["brier_score"] if equal_cases else None,
            baseline_log_loss=ref_eval["clipped_log_loss"] if equal_cases else None,
            min_sample_size=min_sample_size,
        )
        entries.append(
            {
                "model_id": mid,
                "model_revision": rows[0]["model_revision"],
                "tier": rows[0]["tier"],
                "is_trained": bool(rows[0]["is_trained"]),
                **ev,
            }
        )

    # Sort qualified models by Brier score (ascending), unqualified below
    entries.sort(
        key=lambda e: (
            e["unstable"],
            e["brier_score"] if e["brier_score"] is not None else 999.0,
        )
    )

    pairwise = []
    if reference_model_id in by_model:
        for mid in sorted(by_model):
            if mid != reference_model_id:
                pairwise.append(
                    compare_models_matched(
                        by_model[mid],
                        by_model[reference_model_id],
                        model_a=mid,
                        model_b=reference_model_id,
                        min_sample_size=min_sample_size,
                    )
                )

    return {
        "primary_metric": "brier_score_and_clipped_log_loss",
        "reference_baseline": reference_model_id,
        "min_sample_size": min_sample_size,
        "models": entries,
        "matched_vs_reference": pairwise,
    }
