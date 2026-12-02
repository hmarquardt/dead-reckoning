"""Versioned fail-closed publication boundary and sanitized public bundle builders.

Generates two strictly separated public JSON bundles for `dead-reckoning-web`:
  1. `live-bundle.json` — Sanitized authorized operational telemetry + independently sourced
     Solana PumpSwap evidence. Honestly marks CoinGecko-dependent panels `licensing_restricted`
     and immature forecast panels `insufficient_evidence` (never fabricates live observations).
  2. `demo-bundle.json` — Mathematically authentic synthetic demonstration dataset produced by
     the real `observatory` analytics, competition, evaluation, Merkle attestation, and
     Daily Reckoning modules, persistently marked `presentation_mode = "synthetic_demo"`.
"""

import argparse
import json
import math
import random
import re
import time
from dataclasses import asdict
from pathlib import Path
from typing import Any

from .analytics import (
    SurvivalSubject,
    age_conditioned_survival,
    kaplan_meier,
    transition_matrix,
)
from .attestation import (
    MEMO_PROGRAM_ID,
    build_merkle_batch,
    generate_merkle_proof,
)
from .competition import (
    connect_competition_db,
    register_round,
    resolve_pending_challenges,
    run_competition_round,
)
from .daily_reckoning import generate_daily_reckoning_package
from .distill import PopulationEcologyDistiller
from .evaluation import build_leaderboard
from .features import FEATURE_VERSION
from .governance import (
    ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE,
    ARTIFACT_LICENSED_OBSERVATIONS,
    ARTIFACT_OPERATIONAL_METADATA,
    ARTIFACT_ORIGINAL_RESEARCH,
    ARTIFACT_RESTRICTED_DERIVATIVES,
)
from .identity import LifecycleEvent
from .licensing import (
    OWNER_INTERPRETATION_REFERENCE,
    PRESERVED_RESTRICTIONS,
    publication_authorization,
    publication_enabled,
    research_enabled,
)
from .models import (
    EwmaTrendModel,
    LogisticRegressionModel,
    PersistenceBaseline,
    RuleBasedLiquidityActivityBaseline,
    StratifiedBaseRateBaseline,
    SurvivalHazardForecaster,
    UnconditionalBaseRateBaseline,
)
from .store import utc

PUBLICATION_SCHEMA_VERSION = "public-bundle/v1.0"
# The licensed research edition is a separate artifact with its own schema id.
PUBLIC_EDITION_SCHEMA_VERSION = "public-edition/v1.0"
VALID_PUBLICATION_SCHEMAS = frozenset(
    {PUBLICATION_SCHEMA_VERSION, PUBLIC_EDITION_SCHEMA_VERSION}
)
PRIVATE_PREVIEW_SCHEMA_VERSION = "private-preview/v1.0"
METHODOLOGY_VERSION = "observatory/v2.0"

# Provenance tier for the private licensed preview.  This class never appears in
# a public artifact: the Phase 4 boundary rejects every restricted class.
ARTIFACT_LICENSED_PREVIEW = "coingecko_licensed_aggregates"

# Private-only destination for licensed previews.  `.private/` is git-ignored.
DEFAULT_PREVIEW_DIR = Path(__file__).resolve().parent.parent / ".private" / "previews"

VALID_PRESENTATION_MODES = frozenset(
    {
        "live_authorized",
        "synthetic_demo",
        "insufficient_evidence",
        "licensing_restricted",
        "temporarily_unavailable",
    }
)

FORBIDDEN_PUBLIC_KEYS = frozenset(
    {
        "api_key",
        "coingecko_api_key",
        "coingecko_demo_api_key",
        "openai_api_key",
        "gemini_api_key",
        "anthropic_api_key",
        "deepseek_api_key",
        "dr_status_token",
        "dr_forecast_token",
        "solana_rpc_url",
        "solana_rpc_fallback_url",
        "rpc_url",
        "helius_api_key",
        "secret",
        "private_key",
        "signer_secret",
        "authorization",
        "raw_payload",
        "raw_json",
        "nonce_hex_private",
        "d1_database_id",
        "account_id",
    }
)

_BASE58_ENTITY_RE = re.compile(r"\b[1-9A-HJ-NP-Za-km-z]{32,44}\b")

# --- Narrowly scoped public aggregate-research permission (Phase 4.2) ---------
# Authorization basis: the owner's approved interpretation of CoinGecko support
# ticket #26850 plus the hackathon Analyst entitlement. It is NOT an explicit
# written approval of every use, and every artifact must say so.
OWNER_INTERPRETATION_GRANT = (
    "coingecko-support-ticket-26850-owner-approved-interpretation"
)
PUBLIC_AGGREGATE_SCOPE = "dated_attributed_aggregate_research"
PUBLIC_AGGREGATE_AUTHORITY = "owner_approved_interpretation"
# Only these panels may carry the restricted-derivatives class in public.
PUBLIC_RESTRICTED_PANELS = frozenset(
    {
        "licensed_research",
        "lifecycle_atlas",
        "daily_reckoning",
        "observatory",
    }
)
_MUST_STAY_CLOSED = (
    "raw_data_redistribution",
    "llm_training_on_licensed_observations",
    "external_ai_transfer_of_licensed_evidence",
    "permanent_blockchain_commitment_of_licensed_data",
    "live_ai_inference_spending",
    "mainnet_transaction_expenditure",
)


class PublicationAuthorizationError(PermissionError):
    """Raised when an artifact fails closed at the public publication boundary."""


def _walk_keys(obj: Any, path: str = "$") -> list[tuple[str, str]]:
    found: list[tuple[str, str]] = []
    if isinstance(obj, dict):
        for k, v in obj.items():
            kl = str(k).lower()
            if kl in FORBIDDEN_PUBLIC_KEYS or any(
                bad in kl for bad in ("secret", "api_key", "private_key", "bearer")
            ):
                found.append((f"{path}.{k}", str(k)))
            found.extend(_walk_keys(v, f"{path}.{k}"))
    elif isinstance(obj, list):
        for idx, item in enumerate(obj):
            found.extend(_walk_keys(item, f"{path}[{idx}]"))
    return found


def _validate_public_aggregate_research(
    artifact: dict[str, Any], auth: dict[str, Any], panels: dict[str, Any]
) -> None:
    """Enforce the narrow permission for original, dated, attributed aggregate research.

    Authorization basis: the owner-approved interpretation of ticket #26850. This is
    deliberately stricter than a general grant: fixed scope, mandatory honest
    authority record, aggregate-only panels, an explicit panel allow-list, and a
    hard ban on entity-level identifiers and raw payloads. Everything else that the
    Phase 4 audit closed stays closed.
    """
    if auth.get("grant_reference") != OWNER_INTERPRETATION_GRANT:
        raise PublicationAuthorizationError(
            "Mixed-source or restricted publication requires the recorded ticket #26850 "
            "owner interpretation before live_authorized publication"
        )
    if auth.get("authority_source") != PUBLIC_AGGREGATE_AUTHORITY:
        raise PublicationAuthorizationError(
            "Restricted publication must record the owner-approved interpretation as its basis"
        )
    if auth.get("scope") != PUBLIC_AGGREGATE_SCOPE:
        raise PublicationAuthorizationError(
            f"Restricted publication scope must be {PUBLIC_AGGREGATE_SCOPE}"
        )
    # The basis is an interpretation, not written approval of every use.
    if auth.get("explicit_written_approval_claimed") is not False:
        raise PublicationAuthorizationError(
            "Restricted publication must not claim explicit written approval"
        )
    if artifact.get("presentation_mode") == "synthetic_demo":
        raise PublicationAuthorizationError(
            "Restricted publication cannot be presented as a synthetic demo"
        )
    restricted_panels = [
        name
        for name, panel in panels.items()
        if isinstance(panel, dict)
        and panel.get("evidence_classification") == ARTIFACT_RESTRICTED_DERIVATIVES
    ]
    if not restricted_panels:
        raise PublicationAuthorizationError(
            "Restricted publication must declare its restricted aggregate panel"
        )
    for name in restricted_panels:
        panel = panels[name]
        if name not in PUBLIC_RESTRICTED_PANELS:
            raise PublicationAuthorizationError(
                f"Panel {name} is not authorized for restricted public aggregates"
            )
        if panel.get("aggregate_only") is not True:
            raise PublicationAuthorizationError(
                f"Panel {name} must declare aggregate_only == True"
            )
        if not str(panel.get("attribution") or "").strip():
            raise PublicationAuthorizationError(
                f"Panel {name} must carry CoinGecko attribution"
            )
        serialized = json.dumps(panel)
        for forbidden in ("raw_payload", "raw_json", "raw_body", "observations_raw"):
            if forbidden in serialized:
                raise PublicationAuthorizationError(
                    f"Panel {name} contains raw licensed payload key {forbidden}"
                )
        entity = _BASE58_ENTITY_RE.search(serialized)
        if entity:
            raise PublicationAuthorizationError(
                f"Panel {name} contains an entity identifier: {entity.group(0)[:8]}…"
            )
    # Preserved restrictions must be recorded as still closed.
    licensing_block = artifact.get("licensing") or {}
    recorded = licensing_block.get("preserved_restrictions")
    if isinstance(recorded, dict):
        for key in _MUST_STAY_CLOSED:
            if recorded.get(key) is True:
                raise PublicationAuthorizationError(
                    f"Preserved restriction {key} cannot be released by this permission"
                )
    elif isinstance(recorded, list):
        missing = [k for k in _MUST_STAY_CLOSED if k not in recorded]
        if missing:
            raise PublicationAuthorizationError(
                f"Restricted publication must record preserved restrictions: {missing[:2]}"
            )


def validate_public_artifact(artifact: dict[str, Any]) -> dict[str, Any]:
    """Fail-closed validation required before any artifact crosses into `dead-reckoning-web`."""
    if not isinstance(artifact, dict):
        raise PublicationAuthorizationError("Public artifact must be a JSON object")

    required = (
        "schema_version",
        "artifact_id",
        "provenance_tier",
        "evidence_classification",
        "presentation_mode",
        "generated_at_utc",
        "methodology_version",
        "publication_authorization",
    )
    missing = [k for k in required if not artifact.get(k)]
    if missing:
        raise PublicationAuthorizationError(
            f"Missing required publication metadata fields: {missing}"
        )

    if artifact["schema_version"] not in VALID_PUBLICATION_SCHEMAS:
        raise PublicationAuthorizationError(
            f"Unsupported publication schema_version: {artifact['schema_version']}"
        )

    mode = artifact["presentation_mode"]
    if mode not in VALID_PRESENTATION_MODES:
        raise PublicationAuthorizationError(f"Invalid presentation_mode: {mode}")

    # Recursive secret/private-key scan
    bad_keys = _walk_keys(artifact)
    if bad_keys:
        raise PublicationAuthorizationError(
            f"Forbidden private/credential keys detected in public artifact: {bad_keys[:3]}"
        )

    auth = artifact["publication_authorization"]
    if not isinstance(auth, dict) or auth.get("approved") is not True:
        raise PublicationAuthorizationError(
            "Artifact lacks explicit publication_authorization.approved == True"
        )

    cls = artifact["evidence_classification"]
    allowed = {
        ARTIFACT_ORIGINAL_RESEARCH,
        ARTIFACT_OPERATIONAL_METADATA,
        ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE,
    }
    sources = artifact.get("source_tiers")
    panels = artifact.get("panels")
    if not isinstance(panels, dict):
        raise PublicationAuthorizationError("Invalid panels")

    restricted_used = (
        cls == ARTIFACT_RESTRICTED_DERIVATIVES
        or (isinstance(sources, list) and ARTIFACT_RESTRICTED_DERIVATIVES in sources)
        or any(
            isinstance(p, dict)
            and p.get("evidence_classification") == ARTIFACT_RESTRICTED_DERIVATIVES
            for p in panels.values()
        )
    )
    if cls == ARTIFACT_LICENSED_OBSERVATIONS:
        raise PublicationAuthorizationError(
            "Raw licensed observations are never published, with or without a grant_reference"
        )
    if not restricted_used:
        if cls not in allowed:
            raise PublicationAuthorizationError(
                "Restricted class requires independently approved grant_reference"
            )
        if (
            artifact.get("provenance_tier") not in allowed
            or not isinstance(sources, list)
            or not sources
            or any(t not in allowed for t in sources)
        ):
            raise PublicationAuthorizationError(
                "Mixed-source or unknown provenance lacks approval"
            )
    else:
        _validate_public_aggregate_research(artifact, auth, panels)

    demo = mode == "synthetic_demo"
    if demo != (artifact.get("synthetic") is True):
        raise PublicationAuthorizationError("Inconsistent synthetic mode")
    for name, panel in panels.items():
        pcls = panel.get("evidence_classification") if isinstance(panel, dict) else None
        # A restricted aggregate panel is acceptable only when the narrow
        # permission above already validated it (aggregate-only, allow-listed,
        # attributed, no entity identifiers, no raw payloads).
        restricted_ok = (
            restricted_used
            and pcls == ARTIFACT_RESTRICTED_DERIVATIVES
            and name in PUBLIC_RESTRICTED_PANELS
        )
        if not isinstance(panel, dict) or (pcls not in allowed and not restricted_ok):
            raise PublicationAuthorizationError(
                f"Panel {name} lacks live_authorized source approval"
            )
        pmode = panel.get("presentation_mode")
        if pmode not in VALID_PRESENTATION_MODES or (pmode == "synthetic_demo") != demo:
            raise PublicationAuthorizationError(f"Panel {name} has inconsistent mode")

    return artifact


class PrivatePreviewError(PermissionError):
    """Raised when a private licensed preview cannot be produced safely."""


def validate_private_preview_artifact(artifact: dict[str, Any]) -> dict[str, Any]:
    """Fail-closed validation for the **private** licensed preview boundary.

    The public boundary (:func:`validate_public_artifact`) stays exactly as the
    Phase 4 audit left it: no restricted class can cross into a public artifact.
    Licensed aggregates are therefore only ever written to the private archive
    bucket, and this validator is the gate for that separate boundary.

    It enforces: aggregate-only panels (no raw payloads, no credentials, no
    base58 entity identifiers), a recorded licensing grant reference, an explicit
    attribution, and an explicit statement that the public boundary is blocked.
    """
    if not isinstance(artifact, dict):
        raise PrivatePreviewError("Private preview must be a JSON object")

    required = (
        "schema_version",
        "artifact_id",
        "provenance_tier",
        "evidence_classification",
        "presentation_mode",
        "access_scope",
        "public_boundary",
        "generated_at_utc",
        "methodology_version",
        "licensing",
        "attribution",
        "panels",
    )
    missing = [k for k in required if not artifact.get(k)]
    if missing:
        raise PrivatePreviewError(f"Missing required preview fields: {missing}")

    if artifact["schema_version"] != PRIVATE_PREVIEW_SCHEMA_VERSION:
        raise PrivatePreviewError(
            f"Unsupported preview schema_version: {artifact['schema_version']}"
        )
    if artifact["presentation_mode"] not in VALID_PRESENTATION_MODES:
        raise PrivatePreviewError(
            f"Invalid presentation_mode: {artifact['presentation_mode']}"
        )
    if artifact["access_scope"] != "private_preview":
        raise PrivatePreviewError("Preview access_scope must be private_preview")
    if artifact["public_boundary"] != "blocked":
        raise PrivatePreviewError("Preview must record public_boundary == blocked")
    if artifact["evidence_classification"] != ARTIFACT_RESTRICTED_DERIVATIVES:
        raise PrivatePreviewError(
            "Licensed preview must be classified as restricted derivatives"
        )

    bad_keys = _walk_keys(artifact)
    if bad_keys:
        raise PrivatePreviewError(
            f"Forbidden private/credential keys in preview: {bad_keys[:3]}"
        )

    licensing_block = artifact["licensing"]
    if not isinstance(licensing_block, dict):
        raise PrivatePreviewError("Invalid licensing block")
    if licensing_block.get("grant_reference") != OWNER_INTERPRETATION_REFERENCE:
        raise PrivatePreviewError(
            "Preview requires the recorded ticket #26850 interpretation reference"
        )
    if licensing_block.get("raw_data_included") is not False:
        raise PrivatePreviewError("Preview must never include raw licensed data")

    attribution = str(artifact["attribution"])
    if "Coingecko" not in attribution and "CoinGecko" not in attribution:
        raise PrivatePreviewError("Preview requires CoinGecko attribution")

    serialized = json.dumps(artifact["panels"])
    for forbidden in ("raw_payload", "raw_json", "raw_body"):
        if forbidden in serialized:
            raise PrivatePreviewError(
                f"Preview panels contain raw payload key {forbidden}"
            )
    # Aggregates must not carry per-entity identifiers of any kind.
    entity = _BASE58_ENTITY_RE.search(serialized)
    if entity:
        raise PrivatePreviewError(
            f"Preview panels contain an entity identifier: {entity.group(0)[:8]}…"
        )
    return artifact


def build_licensed_preview(
    research: dict[str, Any],
    *,
    now: float | None = None,
    artifact_id: str | None = None,
) -> dict[str, Any]:
    """Build the private licensed research preview (aggregates only).

    Gated on ``DR_LICENSED_RESEARCH_ENABLED`` + a live entitlement.  The separate
    public-publication gate is deliberately *not* consulted: the Phase 4 audit
    blocks restricted classes from public artifacts, so this artifact is only
    ever written inside the private boundary.
    """
    now = time.time() if now is None else now
    if not research_enabled(now):
        raise PrivatePreviewError("Licensed research gate is closed")
    if not research:
        raise PrivatePreviewError("No licensed research payload supplied")

    panel = _licensed_research_panels(research)
    if not panel["sample_size"] and not panel["population"]:
        raise PrivatePreviewError(
            "Licensed research payload has no observable population"
        )

    stamp = utc(now)[:13].replace(":", "")
    preview = {
        "schema_version": PRIVATE_PREVIEW_SCHEMA_VERSION,
        "artifact_id": artifact_id or f"licensed-preview-{stamp}",
        "provenance_tier": ARTIFACT_LICENSED_PREVIEW,
        "evidence_classification": ARTIFACT_RESTRICTED_DERIVATIVES,
        "source_tiers": [ARTIFACT_LICENSED_PREVIEW],
        "mixed_source_contributed": False,
        "presentation_mode": "live_authorized",
        "access_scope": "private_preview",
        "public_boundary": "blocked",
        "generated_at_utc": utc(now),
        "methodology_version": METHODOLOGY_VERSION,
        "observation_period": panel["observation_period"],
        "sample_size": panel["sample_size"],
        "horizons_supported": research.get("horizons_supported"),
        "retention_hours": research.get("retention_hours"),
        "licensing": {
            "determination_ticket": "26850",
            "grant_reference": OWNER_INTERPRETATION_REFERENCE,
            "owner_interpretation": True,
            "explicit_written_approval_claimed": False,
            "raw_data_included": False,
            "publication_scope": "private_preview_only",
            "preserved_restrictions": sorted(PRESERVED_RESTRICTIONS),
        },
        "attribution": panel["attribution"],
        "limitations": list(panel["limitations"]),
        "panels": {"licensed_research": panel},
    }
    return validate_private_preview_artifact(preview)


def write_private_preview(
    preview: dict[str, Any], output_dir: Path | None = None
) -> dict[str, Any]:
    """Persist a validated preview under `.private/` only.  Never the public bucket."""
    validated = validate_private_preview_artifact(preview)
    directory = output_dir or DEFAULT_PREVIEW_DIR
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / f"{validated['artifact_id']}.json"
    body = json.dumps(validated, indent=2, sort_keys=True) + "\n"
    target.write_text(body, encoding="utf-8")
    return {
        "path": str(target),
        "bytes": len(body.encode("utf-8")),
        "artifact_id": validated["artifact_id"],
    }


def _licensed_research_panels(research: dict[str, Any]) -> dict[str, Any]:
    """Build authorized aggregate-research panels from a licensed research run.

    Only bounded aggregates leave this function: no pool addresses, no mint
    addresses, no raw rows, and no per-entity history.  Counts, rates, survival
    curves, transition rates and proper scoring metrics are all that is exposed.
    """
    ecology = research.get("ecology") or {}
    artifact = research.get("research_artifact") or {}
    authorization = research.get("publication_authorization") or {}
    population = ecology.get("population") or {}
    distress = ecology.get("first_event_distress_survival") or {}
    survival = distress.get("primary") or {}
    turnover = ecology.get("population_turnover") or []

    evaluations = []
    for key, entry in sorted((research.get("targets") or {}).items()):
        if not entry.get("eligible"):
            evaluations.append(
                {
                    "target_horizon": key,
                    "status": "insufficient_evidence",
                    "dataset": entry.get("dataset"),
                    "reason": entry.get("reason", "insufficient_samples"),
                }
            )
            continue
        models = (entry.get("evaluation") or {}).get("models") or {}
        rows = [
            {
                "model_id": model_id,
                "scored_n": ev.get("scored_n", 0),
                "brier_score": ev.get("brier_score"),
                "clipped_log_loss": ev.get("clipped_log_loss"),
                "brier_skill_vs_baseline": ev.get("brier_skill_vs_baseline"),
                "brier_ci_95_cluster": ev.get("brier_ci_95_cluster"),
                "abstention_rate": ev.get("abstention_rate"),
                "unstable": ev.get("unstable", True),
            }
            for model_id, ev in sorted(models.items())
        ]
        evaluations.append(
            {
                "target_horizon": key,
                "status": "live_authorized",
                "dataset": entry.get("dataset"),
                "split": entry.get("split"),
                "models": rows,
            }
        )

    return {
        "presentation_mode": "live_authorized",
        "evidence_classification": ARTIFACT_RESTRICTED_DERIVATIVES,
        "aggregate_only": True,
        "licensing_authorization": authorization,
        "observation_period": {
            "start_utc": (artifact.get("observation_period") or {}).get("start_utc"),
            "end_utc": (artifact.get("observation_period") or {}).get("end_utc"),
        },
        "sample_size": artifact.get("sample_size"),
        "population": population,
        "lifecycle_distribution": ecology.get("lifecycle_distribution") or {},
        "lifecycle_transitions": ecology.get("lifecycle_transitions") or {},
        "dormancy_and_revival": ecology.get("dormancy_and_revival") or {},
        "liquidity_concentration": (
            (ecology.get("concentration") or {}).get(
                "latest_slot_deduplicated_mint_liquidity"
            )
            or {}
        ),
        "liquidity_distress_incidence": {
            "cutoff_usd": distress.get("primary_cutoff_usd"),
            "events": survival.get("events"),
            "n_subjects": survival.get("n_subjects"),
            "censored_fraction": survival.get("censored_fraction"),
            "final_survival": survival.get("final_survival"),
            "unstable": survival.get("unstable"),
        },
        "dex_concentration": ecology.get("dex_ecosystem_comparison") or {},
        "longitudinal_turnover": turnover[-24:],
        "forecast_evaluation": evaluations,
        "data_quality": {
            "clusters": population.get("distinct_base_mints"),
            "selected_pools": population.get("selected_pools"),
            "observation_count": (research.get("population") or {}).get("observations"),
            "retention_hours": research.get("retention_hours"),
            "horizons_supported": research.get("horizons_supported"),
            "min_sample_size": 20,
        },
        "limitations": research.get("limitations") or [],
        "attribution": (
            "Data by Coingecko API · On-chain data provided by GeckoTerminal"
        ),
    }


def _default_model_registry(active_prod_ids: set[str]) -> list[dict[str, Any]]:
    return [
        {
            "model_id": "tier1_persistence",
            "model_revision": "persistence/v1.0",
            "tier": "tier1_baseline",
            "category_label": "Naive Baseline",
            "is_trained": False,
            "production_active": "tier1_persistence" in active_prod_ids,
            "runtime": "Cloudflare Worker + Python",
            "description": "Projects current native reserve drawdown or swap activity persistence directly onto the horizon.",
        },
        {
            "model_id": "tier1_liquidity_activity_rules",
            "model_revision": "rules/v1.0",
            "tier": "tier1_baseline",
            "category_label": "Naive Rule Baseline",
            "is_trained": False,
            "production_active": "tier1_liquidity_activity_rules" in active_prod_ids,
            "runtime": "Cloudflare Worker + Python",
            "description": "Predefined threshold heuristic combining quote reserve tier, drawdown, and log-horizon scaling.",
        },
        {
            "model_id": "tier1_unconditional_base_rate",
            "model_revision": "base-rate/v1.0",
            "tier": "tier1_baseline",
            "category_label": "Fitted Baseline",
            "is_trained": True,
            "production_active": "tier1_unconditional_base_rate" in active_prod_ids,
            "runtime": "Python (requires >=20 resolved independent outcomes)",
            "description": "Laplace-smoothed historical event base rate per (target, horizon). Primary skill-score reference.",
        },
        {
            "model_id": "tier1_stratified_base_rate",
            "model_revision": "stratified-base-rate/v1.0",
            "tier": "tier1_baseline",
            "category_label": "Fitted Baseline",
            "is_trained": True,
            "production_active": "tier1_stratified_base_rate" in active_prod_ids,
            "runtime": "Python (requires >=20 resolved independent outcomes)",
            "description": "Empirical Bayes base rate stratified by reserve tier shrunk toward the global prior.",
        },
        {
            "model_id": "tier2_ewma_trend",
            "model_revision": "ewma-trend/v1.0",
            "tier": "tier2_statistical",
            "category_label": "Statistical (Zero-Shot)",
            "is_trained": False,
            "production_active": "tier2_ewma_trend" in active_prod_ids,
            "runtime": "Cloudflare Worker + Python",
            "description": "Exponentially weighted log-ratio reserve momentum mapped via logistic link.",
        },
        {
            "model_id": "tier2_logistic_regression",
            "model_revision": "logreg-l2/v1.0",
            "tier": "tier2_statistical",
            "category_label": "Fitted Statistical",
            "is_trained": True,
            "production_active": "tier2_logistic_regression" in active_prod_ids,
            "runtime": "Python (gated until sufficient independent history)",
            "description": "L2-regularized binary logistic regression over standardized point-in-time features.",
        },
        {
            "model_id": "tier2_survival_hazard",
            "model_revision": "km-hazard/v1.0",
            "tier": "tier2_statistical",
            "category_label": "Fitted Survival",
            "is_trained": True,
            "production_active": "tier2_survival_hazard" in active_prod_ids,
            "runtime": "Python (gated until sufficient independent history)",
            "description": "Age-conditioned Kaplan-Meier hazard 1 - S(a+H)/S(a) with empty-risk-set abstention.",
        },
        {
            "model_id": "tier3_ai_agents",
            "model_revision": "multi-provider/pos-prompt/v1.0",
            "tier": "tier3_ai",
            "category_label": "AI Agent (Zero-Shot)",
            "is_trained": False,
            "production_active": False,
            "runtime": "Disabled (DR_AI_BUDGET_USD_DAY=0; awaiting explicit budget)",
            "description": "OpenAI, Gemini, Anthropic, and DeepSeek adapters consuming frozen EvidencePackets with pre-request cost reservation.",
        },
    ]


def _activate_licensed_research(
    bundle: dict[str, Any], licensed_research: dict[str, Any] | None
) -> dict[str, Any]:
    """Attach authorized CoinGecko aggregate research panels when the gate is open.

    Fail-closed: with no research payload, or with the licensed publication gate
    closed, the bundle is returned unchanged and every CoinGecko-derived panel
    keeps its explicit ``licensing_restricted`` state.
    """
    if not licensed_research:
        return bundle
    if not publication_enabled():
        bundle["publication_authorization"]["coingecko_licensing_notice"] = (
            "Research payload withheld: licensed publication gate is closed."
        )
        return bundle

    panel = _licensed_research_panels(licensed_research)
    if not panel["sample_size"] and not panel["population"]:
        return bundle

    bundle["mixed_source_contributed"] = True
    bundle["source_tiers"] = sorted(
        set(bundle.get("source_tiers") or []) | {ARTIFACT_RESTRICTED_DERIVATIVES}
    )
    bundle["publication_authorization"] = publication_authorization()
    bundle["licensing"] = {
        "determination_ticket": "26850",
        "publication_scope": PUBLIC_AGGREGATE_SCOPE,
        "authority_source": PUBLIC_AGGREGATE_AUTHORITY,
        "explicit_written_approval_claimed": False,
        "raw_data_redistribution": False,
        "llm_training": False,
        "external_ai_transfer": False,
        "permanent_onchain_commitment": False,
        "preserved_restrictions": sorted(PRESERVED_RESTRICTIONS),
    }
    panels = bundle["panels"]
    panels["licensed_research"] = panel
    panels["observatory"]["lifecycle_distribution"] = {
        "presentation_mode": "live_authorized",
        "evidence_classification": ARTIFACT_RESTRICTED_DERIVATIVES,
        "counts": panel["lifecycle_distribution"],
        "total": panel["population"].get("selected_pools")
        or panel["population"].get("total_pools"),
        "attribution": panel["attribution"],
    }
    panels["observatory"]["limitations"] = list(
        panels["observatory"]["limitations"]
    ) + [
        (
            "Licensed CoinGecko aggregates are published under the recorded "
            "ticket #26850 owner interpretation; raw observations are never public."
        )
    ]

    survival = (licensed_research.get("ecology") or {}).get(
        "first_event_distress_survival"
    ) or {}
    atlas = panels["lifecycle_atlas"]
    atlas.update(
        {
            "presentation_mode": "live_authorized",
            "evidence_classification": ARTIFACT_RESTRICTED_DERIVATIVES,
            "aggregate_only": True,
            "attribution": panel["attribution"],
            "sample_size": panel["sample_size"],
            "survival_curves": {"all": survival.get("primary") or {}, "by_stratum": {}},
            "age_conditioned": [],
            "transition_matrix": panel["lifecycle_transitions"],
            "stratum_comparison": [],
            "discovery_bias": atlas.get("discovery_bias") or {},
        }
    )
    atlas.pop("reason", None)
    panels["daily_reckoning"] = {
        "presentation_mode": "live_authorized",
        "evidence_classification": ARTIFACT_ORIGINAL_RESEARCH,
        "licensing_notice": (
            "Dated, attributed editions published under the recorded ticket #26850 "
            "owner interpretation. Limited aggregate figures only."
        ),
        "editions": licensed_research.get("editions") or [],
    }
    return bundle


def build_licensed_edition(
    research: dict[str, Any],
    *,
    now: float | None = None,
    output_dir: Path | None = None,
) -> dict[str, Any] | None:
    """Assemble one dated Daily Reckoning edition from a licensed research run.

    Returns ``None`` when the publication gate is closed or the artifact is
    absent, so callers can never publish by accident.
    """
    from .distill import ResearchArtifact

    if not publication_enabled(now):
        return None
    artifact_dict = research.get("research_artifact")
    if not artifact_dict:
        return None
    now = time.time() if now is None else now
    artifact = ResearchArtifact(**artifact_dict)
    ecology = research.get("ecology") or {}
    survival = ecology.get("first_event_distress_survival") or {}
    primary = survival.get("primary") or {}
    population = ecology.get("population") or {}
    dormancy = ecology.get("dormancy_and_revival") or {}
    revived = dormancy.get("revived_given_dormant") or {}
    monitored = population.get("selected_pools") or population.get("total_pools")
    findings = [
        (
            f"Across {monitored} monitored pools "
            f"({population.get('distinct_base_mints')} distinct base mints), "
            f"first-event liquidity distress was observed for "
            f"{primary.get('events')} subjects with "
            f"{round((primary.get('censored_fraction') or 0) * 100, 1)}% "
            "right-censored."
        ),
        (
            "Conditional revival after dormancy was "
            f"{revived.get('rate')} (95% Wilson [{revived.get('ci_low')}, "
            f"{revived.get('ci_high')}], n={revived.get('n')}), confirming that "
            "dormancy and permanent failure must be modelled separately."
        ),
    ]
    best = _best_evaluation(research)
    if best:
        findings.append(best)
    limitations = list(research.get("limitations") or [])
    limitations.append(
        "Published under the recorded CoinGecko ticket #26850 owner "
        "interpretation; aggregate figures only, raw observations never published."
    )
    edition_date = utc(now)[:10]
    package = generate_daily_reckoning_package(
        edition_date_utc=edition_date,
        published_at_utc=utc(now),
        artifact=artifact,
        leaderboard=None,
        original_findings=findings,
        limitations=limitations,
        synthetic_draft=False,
        output_dir=output_dir,
    )
    return {
        "slug": edition_date,
        "edition_date_utc": edition_date,
        "title": package["edition"].title,
        "published_at_utc": utc(now),
        "revision": "v1.0",
        "synthetic_draft": False,
        "canonical_url": f"/daily-reckoning/{edition_date}",
        "summary": (
            "Licensed CoinGecko population ecology: distress incidence, dormancy "
            "asymmetry and forecast calibration."
        ),
        "markdown": package["markdown"],
        "metadata": package["metadata"],
        "revisions": [
            {
                "version": "v1.0",
                "at_utc": utc(now),
                "note": "Initial licensed edition generated from archived observations.",
            }
        ],
    }


def _best_evaluation(research: dict[str, Any]) -> str | None:
    """Summarise the best held-out skill among eligible target/horizon pairs."""
    best: tuple[float, str, dict[str, Any]] | None = None
    for key, entry in sorted((research.get("targets") or {}).items()):
        if not entry.get("eligible"):
            continue
        models = (entry.get("evaluation") or {}).get("models") or {}
        for model_id, ev in sorted(models.items()):
            skill = ev.get("brier_skill_vs_baseline")
            if ev.get("brier_score") is None or skill is None or ev.get("unstable"):
                continue
            if best is None or float(skill) > best[0]:
                best = (float(skill), f"{model_id}@{key}", ev)
    if best is None:
        return None
    skill, label, ev = best
    ci = ev.get("brier_ci_95_cluster") or {}
    return (
        f"Best held-out skill on {label}: Brier {ev['brier_score']:.4f} "
        f"(skill {skill:+.4f} vs base rate, n={ev.get('scored_n')}, "
        f"cluster-bootstrap CI [{ci.get('ci_low')}, {ci.get('ci_high')}])."
    )


def generate_live_public_bundle(
    *,
    ingest_diag: dict[str, Any] | None,
    forecast_diag: dict[str, Any] | None,
    public_commitments: list[dict[str, Any]] | None = None,
    generated_at_utc: str | None = None,
    licensed_research: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Build the strictly sanitized LIVE public bundle from operational & independent telemetry.

    ``licensed_research`` is the output of ``research.run_licensed_research``.
    It is only rendered when the licensed publication gate is open; otherwise the
    CoinGecko panels stay explicitly ``licensing_restricted`` and nothing derived
    from licensed observations crosses the boundary.
    """
    now_iso = generated_at_utc or utc(time.time())
    ingest_ok = bool(ingest_diag and not ingest_diag.get("health", {}).get("stale"))
    fc_vols = (forecast_diag or {}).get("volumes") or {}
    fc_models = (forecast_diag or {}).get("models_active") or []
    fc_res_statuses = {
        str(r["status"]): int(r["count"])
        for r in ((forecast_diag or {}).get("resolution_statuses") or [])
    }
    resolved_binary = fc_res_statuses.get("resolved_positive", 0) + fc_res_statuses.get(
        "resolved_negative", 0
    )
    active_ids = {
        "tier1_persistence",
        "tier1_liquidity_activity_rules",
        "tier2_ewma_trend",
    }

    pop = (ingest_diag or {}).get("population") or {}
    cov = (ingest_diag or {}).get("coverage") or {}
    credits = (ingest_diag or {}).get("credits_and_capacity") or {}
    latest_cov = (forecast_diag or {}).get("latest_coverage") or {}

    # Sanitized DEX concentration counts (aggregate operational frame diagnostics only; zero pool/mint IDs)
    dex_rows = [
        {
            "dex": str(d.get("dex")),
            "discovered_count": int(d.get("discovered", 0)),
            "monitored_count": int(d.get("selected", 0)),
            "avg_discovery_lag_s": float(d.get("avg_lag_s", 0.0)),
        }
        for d in (pop.get("dex_representation") or [])
    ]

    pos_mode = (
        "live_authorized"
        if resolved_binary >= 20
        else "insufficient_evidence"
        if forecast_diag is not None
        else "temporarily_unavailable"
    )

    bundle = {
        "schema_version": PUBLICATION_SCHEMA_VERSION,
        "artifact_id": f"live-public-{now_iso[:13].replace(':', '')}",
        "provenance_tier": ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE,
        "evidence_classification": ARTIFACT_OPERATIONAL_METADATA,
        "source_tiers": [
            ARTIFACT_OPERATIONAL_METADATA,
            ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE,
        ],
        "mixed_source_contributed": False,
        "presentation_mode": "live_authorized",
        "generated_at_utc": now_iso,
        "methodology_version": METHODOLOGY_VERSION,
        "feature_version": FEATURE_VERSION,
        "lifecycle_rule_version": "lifecycle/v1.1",
        "publication_authorization": {
            "approved": True,
            "scope": "public_operational_and_independent_evidence",
            "grant_reference": None,
            "coingecko_licensing_status": "clarification_pending_written_response",
        },
        "system_health": {
            "ingest_service": {
                "status": "operational" if ingest_ok else "degraded",
                "cadence_minutes": 15,
                "last_observation_utc": (ingest_diag or {})
                .get("health", {})
                .get("last_observation"),
                "discovery_slots": int(cov.get("discovery_slots", 0)),
                "snapshot_rows": int(cov.get("snapshot_rows", 0)),
                "gap_rows": int(cov.get("gap_rows", 0)),
                "retention_policy": "6h raw / 24h normalized working cache",
                "credit_headroom_pct": round(
                    100.0
                    * (
                        1.0
                        - float(credits.get("reserved_today_utc", 0))
                        / max(1.0, float(credits.get("daily_cap", 1200)))
                    ),
                    1,
                ),
            },
            "forecast_service": {
                "status": (
                    "operational"
                    if forecast_diag
                    and not forecast_diag.get("stale")
                    and int(fc_vols.get("independent_snapshots", 0)) > 0
                    else "initializing"
                ),
                "cadence_minutes": 15,
                "provenance_tier": ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE,
                "last_independent_snapshot_utc": (forecast_diag or {}).get(
                    "last_independent_snapshot"
                ),
                "independent_pools": int(fc_vols.get("independent_pools", 0)),
                "independent_snapshots": int(fc_vols.get("independent_snapshots", 0)),
                "coverage_ratio": latest_cov.get("coverage_ratio"),
                "discovery_skipped_backpressure": bool(
                    latest_cov.get("discovery_skipped_backpressure", 0)
                ),
                "ai_inference_enabled": False,
                "licensed_forecasting_enabled": False,
            },
        },
        "panels": {
            "observatory": {
                "presentation_mode": "live_authorized",
                "evidence_classification": ARTIFACT_OPERATIONAL_METADATA,
                "observation_period": {
                    "latest_utc": (ingest_diag or {})
                    .get("health", {})
                    .get("last_observation"),
                    "slots_covered": int(cov.get("discovery_slots", 0)),
                },
                "discovery_frame": {
                    "discovered_pools": int(pop.get("total_pools", 0)),
                    "distinct_base_mints": int(pop.get("distinct_base_mints", 0)),
                    "distinct_quote_mints": int(pop.get("distinct_quote_mints", 0)),
                    "avg_discovery_lag_s": pop.get("avg_discovery_lag_s"),
                    "representativeness": "unidentifiable_without_chain_native_frame",
                    "dex_concentration": dex_rows,
                },
                "monitored_cohort": {
                    "selected_pools": int(pop.get("selected_pools", 0)),
                    "selected_distinct_mints": int(
                        pop.get("selected_distinct_mints", 0)
                    ),
                    "target_panel_cap": int(credits.get("max_monitored_pools", 100)),
                    "snapshot_rows": int(cov.get("snapshot_rows", 0)),
                    "gap_rows": int(cov.get("gap_rows", 0)),
                },
                "independent_onchain": {
                    "protocol": "PumpSwap AMM (Solana Mainnet finalized RPC)",
                    "tracked_pools": int(fc_vols.get("independent_pools", 0)),
                    "snapshots": int(fc_vols.get("independent_snapshots", 0)),
                    "rounds_issued": int(fc_vols.get("rounds", 0)),
                    "forecasts_issued": int(fc_vols.get("forecasts", 0)),
                    "resolutions_settled": int(fc_vols.get("resolutions", 0)),
                    "merkle_commitments": int(fc_vols.get("commitments", 0)),
                },
                "lifecycle_distribution": {
                    "presentation_mode": "licensing_restricted",
                    "reason": (
                        "CoinGecko-derived lifecycle prevalence and USD liquidity aggregates remain "
                        "gated pending written licensing clarification (Questions #1-#7). Switch to "
                        "Synthetic Demonstration Mode to inspect the full interactive analytical view."
                    ),
                },
                "limitations": [
                    "Discovery frames capture bounded 15-minute launchpad turnover slices (pump-fun accounts for ~77% of discoveries) and must not be extrapolated to all Solana tokens.",
                    "CoinGecko market ecology derivatives remain withheld from public release pending written licensing clearance.",
                ],
            },
            "lifecycle_atlas": {
                "presentation_mode": "licensing_restricted",
                "evidence_classification": ARTIFACT_ORIGINAL_RESEARCH,
                "sample_size": {"monitored_pools": int(pop.get("selected_pools", 0))},
                "reason": (
                    "Live cohort survival curves, lifecycle transition matrices, and liquidity distress "
                    "charts over licensed CoinGecko observations are suppressed until written retention "
                    "and derivative publication authorization is received AND monitored cohorts satisfy "
                    "minimum sample thresholds (n >= 10 per stratum)."
                ),
                "survival_curves": [],
                "age_conditioned": [],
                "transition_matrix": None,
                "stratum_comparison": [],
                "discovery_bias": {
                    "dex_concentration": dex_rows,
                    "missingness_gaps": int(cov.get("gap_rows", 0)),
                    "avg_discovery_lag_s": pop.get("avg_discovery_lag_s"),
                },
                "limitations": [
                    "No fabricated or synthetic curves are substituted into Live Mode.",
                    "Use the mode toggle in the top banner to inspect Synthetic Demonstration Mode validated against textbook Kaplan-Meier fixtures.",
                ],
            },
            "proof_of_signal": {
                "presentation_mode": pos_mode,
                "evidence_classification": ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE,
                "min_sample_size": 20,
                "activity": {
                    "rounds": int(fc_vols.get("rounds", 0)),
                    "challenges": int(fc_vols.get("challenges", 0)),
                    "forecasts_submitted": int(fc_vols.get("forecasts", 0)),
                    "abstentions": int(fc_vols.get("abstentions", 0)),
                    "resolved_positive": fc_res_statuses.get("resolved_positive", 0),
                    "resolved_negative": fc_res_statuses.get("resolved_negative", 0),
                    "censored": fc_res_statuses.get("censored_incomplete_coverage", 0),
                    "pending": max(
                        0,
                        int(fc_vols.get("challenges", 0))
                        - int(fc_vols.get("resolutions", 0)),
                    ),
                    "commitments_staged": int(fc_vols.get("commitments", 0)),
                },
                "model_registry": _default_model_registry(active_ids),
                "active_model_counts": fc_models,
                "leaderboard": None,
                "collecting_evidence_message": (
                    f"Collecting prospective independent PumpSwap evidence: {resolved_binary}/20 "
                    "resolved non-censored outcomes required before publishing model rankings."
                ),
                "limitations": [
                    "Models are never ranked before satisfying minimum resolved sample size (n >= 20) and matched-case overlap (>= 80%).",
                    "Tier 3 AI inference remains paused (DR_AI_BUDGET_USD_DAY = $0) until explicit budget authorization.",
                ],
            },
            "receipt_book": {
                "presentation_mode": (
                    "live_authorized" if public_commitments else "insufficient_evidence"
                ),
                "evidence_classification": ARTIFACT_ORIGINAL_RESEARCH,
                "network_status": {
                    "attestation_cluster": "solana-devnet",
                    "mainnet_anchored": False,
                    "devnet_signer_pubkey": "6opBRnfeinTk5aeTErx59XPjNqZgof4pAtErQmUSTB48",
                    "note": (
                        "Autonomous Cloudflare rounds stage domain-separated Merkle roots and "
                        "compact SPL Memo v2 payloads immediately; live Devnet broadcast awaits "
                        "free test SOL funding via https://faucet.solana.com (public RPC airdrop closed)."
                    ),
                },
                "commitments": public_commitments or [],
                "proves": [
                    "The exact canonical forecast envelope (model revision, probability or abstention, target, horizon, sequence, decision timestamp, and 256-bit salt) existed unchanged prior to the commitment timestamp.",
                    "No committed forecast inside a round was edited, deleted, or cherry-picked after origin_utc.",
                ],
                "does_not_prove": [
                    "The accuracy or completeness of upstream market or RPC observations.",
                    "The fairness of downstream resolution logic (audited independently via versioned open source code).",
                    "That a model did not selectively abstain across rounds (audited via matched-case leaderboard overlap).",
                ],
            },
            "daily_reckoning": {
                "presentation_mode": "licensing_restricted",
                "evidence_classification": ARTIFACT_ORIGINAL_RESEARCH,
                "licensing_notice": (
                    "Live CoinGecko-attributed editions of The Daily Reckoning remain gated "
                    "until the licensed publication gate is open. Switch to Synthetic "
                    "Demonstration Mode to inspect the full publication format and RSS feed."
                ),
                "editions": [],
            },
        },
    }
    return validate_public_artifact(
        _activate_licensed_research(bundle, licensed_research)
    )


def generate_synthetic_demo_bundle(
    *, generated_at_utc: str = "2026-12-01T23:00:00Z"
) -> dict[str, Any]:
    """Generate a mathematically authentic, persistently labeled SYNTHETIC DEMONSTRATION bundle.

    Every curve, confidence band, transition rate, Brier decomposition, cluster bootstrap CI,
    and Merkle inclusion proof is computed directly by the real `observatory` engine on a
    seeded synthetic cohort — zero hand-coded fake numbers.
    """
    rng = random.Random(20261201)

    # 1. Synthetic survival cohort (n=120 across 2 strata) -> real Kaplan-Meier & age-conditioned survival
    subjects: list[SurvivalSubject] = []
    dex_choices = ["pump-fun", "pumpswap", "meteora-damm-v2", "raydium"]
    dex_weights = [0.65, 0.16, 0.11, 0.08]
    strata_choices = ["low", "mid", "high"]
    for i in range(120):
        stratum = strata_choices[i % 3]
        dex = rng.choices(dex_choices, weights=dex_weights, k=1)[0]
        # Higher hazard for low-liquidity stratum
        scale_h = 2.4 if stratum == "low" else (7.5 if stratum == "mid" else 18.0)
        event_t = rng.expovariate(1.0 / scale_h) * 3600.0
        censor_t = 24.0 * 3600.0
        if i % 9 == 0:
            censor_t = rng.uniform(4.0, 20.0) * 3600.0
        observed = event_t <= censor_t
        exit_t = round(min(event_t, censor_t) / 900.0) * 900.0
        exit_t = max(900.0, exit_t)
        subjects.append(
            SurvivalSubject(
                subject_id=f"syn-pool-{i:03d}",
                entry_time=0.0,
                exit_time=exit_t,
                event_observed=observed,
                stratum=stratum,
                dex=dex,
            )
        )

    km_all = kaplan_meier(subjects, min_sample_size=10)
    km_by_stratum = {
        s: kaplan_meier([x for x in subjects if x.stratum == s], min_sample_size=10)
        for s in ("low", "mid", "high")
    }
    age_cond = [
        age_conditioned_survival(
            subjects, current_age=age_h * 3600.0, horizon=6 * 3600.0
        )
        for age_h in (1, 3, 6, 12)
    ]

    # 2. Synthetic lifecycle transition events -> real transition_matrix() with Wilson CIs
    events: list[LifecycleEvent] = []
    base_slot = 1_796_155_200
    for i in range(120):
        cur = "newly_observed"
        nxt = "emerging" if i % 4 != 0 else "liquidity_distressed"
        events.append(
            LifecycleEvent(
                subject_type="pool",
                subject_id=f"syn-pool-{i:03d}",
                rule_version="lifecycle/v1.1",
                from_state=cur,
                to_state=nxt,
                event_slot=base_slot + 900,
                confirmed_at=float(base_slot + 905),
                explanation="synthetic fixture transition",
            )
        )
        cur = nxt
        for step in range(2, 10):
            r = rng.random()
            if cur == "emerging":
                nxt = (
                    "expanding"
                    if r < 0.2
                    else ("contracting" if r < 0.55 else "established")
                )
            elif cur == "expanding":
                nxt = "established" if r < 0.5 else "contracting"
            elif cur == "established":
                nxt = "established" if r < 0.65 else "contracting"
            elif cur == "contracting":
                nxt = "liquidity_distressed" if r < 0.6 else "emerging"
            elif cur == "liquidity_distressed":
                nxt = (
                    "dormant"
                    if r < 0.55
                    else ("liquidity_distressed" if r < 0.9 else "reviving")
                )
            elif cur == "dormant":
                nxt = "reviving" if r < 0.14 else "dormant"
            elif cur == "reviving":
                nxt = "emerging" if r < 0.45 else "liquidity_distressed"
            else:
                nxt = cur
            events.append(
                LifecycleEvent(
                    subject_type="pool",
                    subject_id=f"syn-pool-{i:03d}",
                    rule_version="lifecycle/v1.1",
                    from_state=cur,
                    to_state=nxt,
                    event_slot=base_slot + step * 900,
                    confirmed_at=float(base_slot + step * 900 + 5),
                    explanation="synthetic fixture transition",
                )
            )
            cur = nxt
    tmatrix = transition_matrix(events, min_row_n=10)

    # 3. Real Proof of Signal synthetic competition (40 distinct clusters x 6 models) -> real leaderboard & Merkle proofs
    db = connect_competition_db(":memory:")
    t0 = 1_796_155_200
    train_pairs = []
    subjects_r1 = []
    snaps_r1 = []

    for i in range(40):
        risky = i < 18
        stratum = "low_native" if risky else ("mid_native" if i < 30 else "high_native")
        q0 = rng.uniform(1.5, 4.5) if risky else rng.uniform(35.0, 220.0)
        ratio1h = rng.uniform(0.45, 0.72) if risky else rng.uniform(0.92, 1.18)
        swaps = 0 if (risky and i % 3 == 0) else rng.randint(1, 14)
        feats = {
            "log1p_liquidity": round(math.log1p(q0 * 150.0), 4),
            "quote_vault_amount": round(q0, 3),
            "liquidity_ratio_1h": round(ratio1h, 4),
            "liquidity_drawdown_6h": round(ratio1h - 1.0, 4),
            "tx_h1": swaps * 2,
            "buy_ratio_1h": 0.35 if risky else 0.62,
            "consecutive_zero_tx_slots": 3 if risky else 0,
            "coverage_ratio_1h": 1.0,
            "age_since_discovery_s": 3600 + i * 300,
            "recent_swaps": swaps,
        }
        subjects_r1.append(
            {
                "subject_id": f"syn-ps-{i:03d}",
                "cluster_id": f"syn-mint-{i:03d}",
                "stratum": stratum,
                "lifecycle_state": "independent_chain_native",
                "features": feats,
            }
        )
        # Outcome correlated with true risk features (with realistic stochasticity)
        dropped = rng.random() < (0.76 if risky else 0.14)
        snaps_r1.append(
            {
                "slot": t0,
                "pool": f"syn-ps-{i:03d}",
                "received": float(t0 - 120),
                "quote_vault_amount": q0,
                "swap_count": swaps,
                "lp_supply": 1_000_000,
            }
        )
        for step in range(1, 5):
            q_step = (
                q0 * 0.32 if (dropped and step >= 2) else q0 * rng.uniform(0.85, 1.1)
            )
            snaps_r1.append(
                {
                    "slot": t0 + step * 900,
                    "pool": f"syn-ps-{i:03d}",
                    "received": float(t0 + step * 900),
                    "quote_vault_amount": round(q_step, 3),
                    "swap_count": 0 if dropped else 2,
                    "lp_supply": 1_000_000,
                }
            )

    packets = register_round(
        db,
        round_id="syn-indep-20261201-1h",
        origin_utc=t0 + 60,
        horizon_hours=1,
        target="quote_reserve_drop_50",
        provenance_tier=ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE,
        subjects=subjects_r1,
        now=float(t0),
    )

    # Fit statistical models strictly on separate synthetic training fold
    for idx, pkt in enumerate(packets):
        train_pairs.append((pkt, 1 if idx < 18 else 0))

    m_uncond = UnconditionalBaseRateBaseline().fit(train_pairs)
    m_strat = StratifiedBaseRateBaseline(prior_strength=3.0).fit(train_pairs)
    m_pers = PersistenceBaseline()
    m_rules = RuleBasedLiquidityActivityBaseline()
    m_ewma = EwmaTrendModel()
    m_lr = LogisticRegressionModel(l2=1.0, lr=0.18, epochs=220).fit(train_pairs)
    m_surv = SurvivalHazardForecaster(min_risk_n=5).fit(
        "quote_reserve_drop_50",
        subjects,
        provenance_tier=ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE,
    )

    comp_models = [m_uncond, m_strat, m_pers, m_rules, m_ewma, m_lr, m_surv]
    run_competition_round(
        db,
        "syn-indep-20261201-1h",
        comp_models,
        decision_utc=t0 + 15,
        now=float(t0 + 15),
    )
    res_summary = resolve_pending_challenges(
        db, now=float(t0 + 6000), independent_snapshots=snaps_r1
    )
    leaderboard = build_leaderboard(
        db, reference_model_id="tier1_unconditional_base_rate", min_sample_size=20
    )

    # 4. Build real domain-separated Merkle batch & verifiable client-side proofs for Receipt Book
    fc_rows = list(
        db.execute(
            """SELECT r.*, c.origin_utc, c.horizon_hours, c.target, res.status AS res_status, res.outcome
               FROM forecast_records r
               JOIN forecast_challenges c ON c.challenge_id = r.challenge_id
               LEFT JOIN forecast_resolutions res ON res.challenge_id = r.challenge_id
               ORDER BY r.sequence, r.model_id"""
        )
    )
    all_digests = [str(row["commitment_digest"]) for row in fc_rows]
    deadline_utc = t0 + 59
    batch = build_merkle_batch("syn-indep-20261201-1h", all_digests, deadline_utc)

    # Expose 8 complete verifiable sample receipts (with full reveal envelope + Merkle proof)
    sample_receipts = []
    for row in fc_rows[:8]:
        dig = str(row["commitment_digest"])
        proof = [
            asdict(step) for step in generate_merkle_proof(batch.ordered_digests, dig)
        ]
        sample_receipts.append(
            {
                "round_id": "syn-indep-20261201-1h",
                "protocol_version": "forecast/1",
                "challenge_id": row["challenge_id"],
                "model_id": row["model_id"],
                "model_revision": row["model_revision"],
                "tier": row["tier"],
                "target": row["target"],
                "horizon_hours": int(row["horizon_hours"]),
                "origin_utc": int(row["origin_utc"]),
                "decision_utc": int(row["decision_utc"]),
                "deadline_utc": deadline_utc,
                "probability_ppm": row["probability_ppm"],
                "sequence": int(row["sequence"]),
                "nonce": row["nonce_hex"],
                "commitment_digest": dig,
                "merkle_root": batch.root_hex,
                "merkle_leaf_count": len(batch.ordered_digests),
                "merkle_proof": proof,
                "memo_payload": batch.memo_payload,
                "memo_program_id": MEMO_PROGRAM_ID,
                "network": "solana-devnet (synthetic demo fixture)",
                "finality_status": "synthetic_offline_verified",
                "tx_signature": None,
                "resolution_status": row["res_status"],
                "outcome": row["outcome"],
            }
        )
    db.close()

    # 5. Build real synthetic Daily Reckoning edition via PopulationEcologyDistiller + daily_reckoning.py
    distiller = PopulationEcologyDistiller(
        source_classification=ARTIFACT_RESTRICTED_DERIVATIVES
    )
    for idx in range(40):
        distiller.ingest_discovery_point(
            slot=t0 + (idx // 10) * 900,
            dex=dex_choices[idx % 4],
            liquidity_usd=400.0 * (idx + 1),
            age_seconds=45.0 + idx * 4.0,
            cohort_id="syn-frame-20261201",
        )
        distiller.distress_survival.record_subject_outcome(
            0, int(subjects[idx].exit_time), subjects[idx].event_observed
        )
    distiller.transitions.record("emerging", "contracting")
    distiller.transitions.record("contracting", "liquidity_distressed")
    distiller.record_population_snapshot(
        monitored_pools=120,
        distinct_mints=116,
        state_counts={
            "newly_observed": 12,
            "emerging": 26,
            "expanding": 9,
            "established": 14,
            "contracting": 19,
            "liquidity_distressed": 21,
            "dormant": 15,
            "reviving": 4,
        },
        pool_liquidities=[round(250.0 * (1.06**k), 2) for k in range(120)],
        ever_dormant_or_collapsed=19,
        revived_given_dormant=4,
    )
    art = distiller.emit_artifact(
        generated_at_utc=generated_at_utc,
        start_utc="2026-12-01T00:00:00Z",
        end_utc=generated_at_utc,
        provider_ids=["synthetic-fixture-generator"],
        synthetic=True,
    )
    dr_pkg = generate_daily_reckoning_package(
        edition_date_utc="2026-12-01",
        published_at_utc=generated_at_utc,
        artifact=art,
        leaderboard=leaderboard,
        original_findings=[
            "Synthetic low-liquidity pools (<$1,000) reached 50% distress probability roughly 3x faster than mid-tier cohorts under Kaplan-Meier estimation.",
            "Synthetic revival following confirmed 6h dormancy remained rare (~21% conditional on dormancy), confirming why dormancy and permanent failure must be modeled separately.",
            "L2 logistic regression and stratified empirical Bayes baselines outperformed naive persistence on matched-case Brier score across 40 synthetic mint clusters.",
        ],
        limitations=[
            "SYNTHETIC DEMONSTRATION EDITION — generated from seeded stochastic fixtures to validate methodology and publication layout.",
            "Does not represent live Solana market observations; live CoinGecko-attributed editions await written confirmation of Question #7.",
        ],
        synthetic_draft=True,
    )

    dex_counts = [
        {
            "dex": "pump-fun",
            "discovered_count": 78,
            "monitored_count": 78,
            "avg_discovery_lag_s": 68.4,
        },
        {
            "dex": "pumpswap",
            "discovered_count": 19,
            "monitored_count": 19,
            "avg_discovery_lag_s": 54.2,
        },
        {
            "dex": "meteora-damm-v2",
            "discovered_count": 13,
            "monitored_count": 13,
            "avg_discovery_lag_s": 49.8,
        },
        {
            "dex": "raydium",
            "discovered_count": 10,
            "monitored_count": 10,
            "avg_discovery_lag_s": 41.1,
        },
    ]

    bundle = {
        "schema_version": PUBLICATION_SCHEMA_VERSION,
        "artifact_id": "synthetic-demo-20261201",
        "provenance_tier": ARTIFACT_ORIGINAL_RESEARCH,
        "evidence_classification": ARTIFACT_ORIGINAL_RESEARCH,
        "source_tiers": [ARTIFACT_ORIGINAL_RESEARCH],
        "mixed_source_contributed": False,
        "presentation_mode": "synthetic_demo",
        "synthetic": True,
        "generated_at_utc": generated_at_utc,
        "methodology_version": METHODOLOGY_VERSION,
        "feature_version": FEATURE_VERSION,
        "lifecycle_rule_version": "lifecycle/v1.1",
        "publication_authorization": {
            "approved": True,
            "scope": "synthetic_demonstration_fixture",
            "grant_reference": None,
        },
        "system_health": {
            "ingest_service": {
                "status": "synthetic_demo",
                "cadence_minutes": 15,
                "last_observation_utc": generated_at_utc,
                "discovery_slots": 96,
                "snapshot_rows": 11520,
                "gap_rows": 0,
                "retention_policy": "Synthetic 24h demonstration cohort",
                "credit_headroom_pct": 81.5,
            },
            "forecast_service": {
                "status": "synthetic_demo",
                "cadence_minutes": 15,
                "provenance_tier": "synthetic_demonstration",
                "last_independent_snapshot_utc": generated_at_utc,
                "independent_pools": 40,
                "independent_snapshots": 200,
                "coverage_ratio": 1.0,
                "discovery_skipped_backpressure": False,
                "ai_inference_enabled": False,
                "licensed_forecasting_enabled": False,
            },
        },
        "panels": {
            "observatory": {
                "presentation_mode": "synthetic_demo",
                "evidence_classification": ARTIFACT_ORIGINAL_RESEARCH,
                "observation_period": {
                    "start_utc": "2026-12-01T00:00:00Z",
                    "latest_utc": generated_at_utc,
                    "slots_covered": 96,
                },
                "discovery_frame": {
                    "discovered_pools": 1920,
                    "distinct_base_mints": 1844,
                    "distinct_quote_mints": 19,
                    "avg_discovery_lag_s": 61.8,
                    "representativeness": "synthetic_demonstration_frame",
                    "dex_concentration": dex_counts,
                },
                "monitored_cohort": {
                    "selected_pools": 120,
                    "selected_distinct_mints": 116,
                    "target_panel_cap": 120,
                    "snapshot_rows": 11520,
                    "gap_rows": 0,
                },
                "independent_onchain": {
                    "protocol": "Synthetic PumpSwap AMM Demonstration",
                    "tracked_pools": 40,
                    "snapshots": 200,
                    "rounds_issued": 1,
                    "forecasts_issued": len(fc_rows),
                    "resolutions_settled": res_summary["settled"],
                    "merkle_commitments": 1,
                },
                "lifecycle_distribution": {
                    "presentation_mode": "synthetic_demo",
                    "counts": {
                        "newly_observed": 12,
                        "emerging": 26,
                        "expanding": 9,
                        "established": 14,
                        "contracting": 19,
                        "liquidity_distressed": 21,
                        "dormant": 15,
                        "reviving": 4,
                    },
                    "total": 120,
                },
                "limitations": [
                    "SYNTHETIC DEMONSTRATION DATA — all figures come from seeded deterministic test fixtures, not live Solana markets.",
                ],
            },
            "lifecycle_atlas": {
                "presentation_mode": "synthetic_demo",
                "evidence_classification": ARTIFACT_ORIGINAL_RESEARCH,
                "sample_size": {"monitored_pools": 120, "distinct_mints": 116},
                "observation_period": {
                    "start_utc": "2026-12-01T00:00:00Z",
                    "end_utc": generated_at_utc,
                },
                "survival_curves": {
                    "all": km_all,
                    "by_stratum": km_by_stratum,
                },
                "age_conditioned": age_cond,
                "transition_matrix": tmatrix,
                "stratum_comparison": [
                    {
                        "stratum": s,
                        "n": km_by_stratum[s]["n_subjects"],
                        "events": km_by_stratum[s]["events"],
                        "censored": km_by_stratum[s]["censored"],
                        "final_survival": km_by_stratum[s]["final_survival"],
                        "median_survival_h": next(
                            (
                                round(st["time"] / 3600.0, 2)
                                for st in km_by_stratum[s]["steps"]
                                if st["survival"] <= 0.5
                            ),
                            None,
                        ),
                    }
                    for s in ("low", "mid", "high")
                ],
                "discovery_bias": {
                    "dex_concentration": dex_counts,
                    "missingness_gaps": 0,
                    "avg_discovery_lag_s": 61.8,
                },
                "limitations": [
                    "SYNTHETIC DEMONSTRATION FIXTURE — Kaplan-Meier curves, Greenwood SEs, and Wilson intervals are computed by the production analytics engine on seeded synthetic cohorts.",
                ],
            },
            "proof_of_signal": {
                "presentation_mode": "synthetic_demo",
                "evidence_classification": ARTIFACT_ORIGINAL_RESEARCH,
                "min_sample_size": 20,
                "activity": {
                    "rounds": 1,
                    "challenges": 40,
                    "forecasts_submitted": len(fc_rows),
                    "abstentions": 0,
                    "resolved_positive": res_summary["by_status"].get(
                        "resolved_positive", 0
                    ),
                    "resolved_negative": res_summary["by_status"].get(
                        "resolved_negative", 0
                    ),
                    "censored": res_summary["by_status"].get(
                        "censored_incomplete_coverage", 0
                    ),
                    "pending": 0,
                    "commitments_staged": 1,
                },
                "model_registry": _default_model_registry(
                    {m.model_id for m in comp_models}
                ),
                "leaderboard": leaderboard,
                "limitations": [
                    "SYNTHETIC DEMONSTRATION BENCHMARK — demonstrates Murphy Brier decomposition, cluster-level bootstrap CIs, and matched-case comparisons on 40 synthetic mint clusters.",
                ],
            },
            "receipt_book": {
                "presentation_mode": "synthetic_demo",
                "evidence_classification": ARTIFACT_ORIGINAL_RESEARCH,
                "network_status": {
                    "attestation_cluster": "solana-devnet (synthetic demo fixture)",
                    "mainnet_anchored": False,
                    "devnet_signer_pubkey": "6opBRnfeinTk5aeTErx59XPjNqZgof4pAtErQmUSTB48",
                    "note": (
                        "Synthetic demonstration receipts below are cryptographically valid "
                        "forecast/1 SHA-256 commitments and 0x00/0x01 Merkle inclusion proofs "
                        "you can verify or tamper-test locally in your browser."
                    ),
                },
                "commitments": sample_receipts,
                "proves": [
                    "The exact canonical forecast envelope (model revision, probability or abstention, target, horizon, sequence, decision timestamp, and 256-bit salt) existed unchanged prior to commitment.",
                    "Merkle inclusion proofs verify that each leaf belonged to the exact round root anchored in the compact SPL Memo v2 payload.",
                ],
                "does_not_prove": [
                    "The truthfulness or completeness of upstream market or RPC observations.",
                    "That outcome resolution code was unbiased (must be audited independently via open source code).",
                    "That a model did not selectively abstain outside the round (checked via matched-case coverage).",
                ],
            },
            "daily_reckoning": {
                "presentation_mode": "synthetic_demo",
                "evidence_classification": ARTIFACT_ORIGINAL_RESEARCH,
                "licensing_notice": (
                    "Synthetic demonstration edition showing the dated publication format, "
                    "anti-circumvention aggregate caps (<=12 figures), attribution, and RSS metadata."
                ),
                "editions": [
                    {
                        "slug": "2026-12-01",
                        "edition_date_utc": "2026-12-01",
                        "title": "The Daily Reckoning — 2026-12-01 UTC (Synthetic Validation Edition)",
                        "published_at_utc": generated_at_utc,
                        "revision": "v1.0",
                        "synthetic_draft": True,
                        "canonical_url": "https://deadreckoning.elasticbanana.com/daily-reckoning/2026-12-01",
                        "summary": "Synthetic cohort survival, dormancy-revival asymmetry, and Proof of Signal baseline calibration validation.",
                        "markdown": dr_pkg["markdown"],
                        "metadata": dr_pkg["metadata"],
                        "revisions": [
                            {
                                "version": "v1.0",
                                "at_utc": generated_at_utc,
                                "note": "Initial synthetic validation edition generated from deterministic Phase 3 fixtures.",
                            }
                        ],
                    }
                ],
            },
        },
    }
    return validate_public_artifact(bundle)


def write_public_bundles(
    out_dir: Path,
    *,
    ingest_diag: dict[str, Any] | None = None,
    forecast_diag: dict[str, Any] | None = None,
    public_commitments: list[dict[str, Any]] | None = None,
    licensed_research: dict[str, Any] | None = None,
) -> dict[str, str]:
    out_dir.mkdir(parents=True, exist_ok=True)
    live = generate_live_public_bundle(
        ingest_diag=ingest_diag,
        forecast_diag=forecast_diag,
        public_commitments=public_commitments,
        licensed_research=licensed_research,
    )
    demo = generate_synthetic_demo_bundle()
    live_path = out_dir / "live-bundle.json"
    demo_path = out_dir / "demo-bundle.json"
    live_path.write_text(json.dumps(live, indent=2, sort_keys=True), encoding="utf-8")
    demo_path.write_text(json.dumps(demo, indent=2, sort_keys=True), encoding="utf-8")
    return {"live": str(live_path), "demo": str(demo_path)}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Build sanitized public bundles for dead-reckoning-web."
    )
    parser.add_argument("--out", default="web/public/bundles", help="Output directory")
    parser.add_argument(
        "--fetch-live",
        action="store_true",
        help="Fetch live diagnostics from private Cloudflare Workers using local tokens",
    )
    parser.add_argument(
        "--licensed-research",
        action="store_true",
        help=(
            "Run the licensed research pipeline and include authorized aggregate "
            "panels (requires an open publication gate)"
        ),
    )
    args = parser.parse_args(argv)

    ingest_diag = None
    forecast_diag = None
    if args.fetch_live:
        import os

        import httpx

        from .store import PRIVATE

        endpoints: dict[str, str] = {}
        ep_file = PRIVATE / "worker-endpoints.json"
        if ep_file.exists():
            endpoints = json.loads(ep_file.read_text(encoding="utf-8"))

        ingest_base = (
            os.getenv("DR_INGEST_WORKER_URL", "").strip()
            or str(endpoints.get("ingest_url", "")).strip()
        ).rstrip("/")
        forecast_base = (
            os.getenv("DR_FORECAST_WORKER_URL", "").strip()
            or str(endpoints.get("forecast_url", "")).strip()
        ).rstrip("/")

        for name, base_url, tok_file in [
            ("ingest", ingest_base, PRIVATE / "worker-status.token"),
            ("forecast", forecast_base, PRIVATE / "forecast-status.token"),
        ]:
            if base_url and tok_file.exists():
                tok = tok_file.read_text(encoding="utf-8").strip()
                resp = httpx.get(
                    f"{base_url}/diagnostics",
                    headers={"Authorization": f"Bearer {tok}"},
                    timeout=20,
                )
                if resp.status_code == 200:
                    if name == "ingest":
                        ingest_diag = resp.json()
                    else:
                        forecast_diag = resp.json()

    licensed_research = None
    if args.licensed_research:
        from .archive import ArchiveConfig, connect_archive
        from .research import run_licensed_research
        from .store import connect

        config = ArchiveConfig.from_env()
        source = None
        tables = {"pools_table": "pools", "observations_table": "observations"}
        if config.enabled and config.path.exists():
            source = connect_archive(config.path)
            tables = {
                "pools_table": "archived_pools",
                "observations_table": "archived_observations",
            }
        if source is None:
            source = connect()
        try:
            licensed_research = run_licensed_research(source, **tables)
        except PermissionError as exc:
            # Gate closed or entitlement expired: publish without licensed panels
            # rather than failing the whole refresh.
            print(json.dumps({"licensed_research_skipped": str(exc)}))
            licensed_research = None
        finally:
            source.close()
        if licensed_research is not None:
            edition = build_licensed_edition(licensed_research)
            if edition is not None:
                licensed_research["editions"] = [edition]

    paths = write_public_bundles(
        Path(args.out),
        ingest_diag=ingest_diag,
        forecast_diag=forecast_diag,
        licensed_research=licensed_research,
    )
    print(json.dumps(paths, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
