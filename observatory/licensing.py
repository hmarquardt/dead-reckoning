"""CoinGecko licensing determination, entitlement expiry, and activation gates.

Determination of record: CoinGecko support ticket **#26850**, answered
2026-12-02.  Under applicable paid-plan terms the response establishes that:

  1. Private historical storage of licensed observations is permitted while API
     access remains active.
  2. The 24-hour *display-cache freshness* requirement is distinct from
     historical retention (it does not bound a private research archive).
  3. Conventional statistical survival and forecasting model fitting is
     permitted.
  4. Dated, attributed research reports containing original findings and
     limited market figures may be published and retained.
  5. Raw data redistribution remains prohibited.
  6. Stored licensed data is subject to deletion upon termination of access.

The project owner additionally authorised a **good-faith interpretation** that
the complimentary hackathon Analyst entitlement carries equivalent research
rights through 2026-12-31T23:59:59Z.  That is an owner-approved interpretation
for a time-limited, noncommercial hackathon project — it is *not* a statement
that every open licensing question has received explicit written approval.
See ``DATA_GOVERNANCE.md`` §0 for the recorded distinction.

Everything here is a *gate*: callers consult it instead of asserting their own
authority.  Nothing here grants raw redistribution, LLM training, external-AI
transfer, or permanent onchain commitments.
"""

import os
import time
from datetime import UTC, datetime

from .governance import (
    ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE,
    ARTIFACT_LICENSED_OBSERVATIONS,
    ARTIFACT_ORIGINAL_RESEARCH,
    ARTIFACT_RESTRICTED_DERIVATIVES,
    RetentionAuthorization,
    RetentionPolicy,
)
from .store import utc

LICENSING_TICKET = "26850"
LICENSING_ESTABLISHED_UTC = "2026-12-02"

#: Reference recorded on every artifact that relies on the owner-approved
#: interpretation.  Stable, auditable identifier — not a secret.
OWNER_INTERPRETATION_REFERENCE = (
    "coingecko-support-ticket-26850-owner-approved-interpretation"
)

#: Default entitlement boundary: 2027-01-01T00:00:00Z (exclusive), i.e. the end
#: of 2026-12-31 UTC.  Identical to the historical ``observatory.api.EXPIRY``
#: value, so no behaviour changes while this default holds.
DEFAULT_ENTITLEMENT_EXPIRY_UTC = "2027-01-01T00:00:00Z"

#: Start of the authorised longitudinal research/archive epoch.
DEFAULT_RESEARCH_EPOCH_UTC = "2026-12-02T00:00:00Z"

#: Hard ceiling on any derived artifact's claimed retention.
MAX_AUTHORIZED_RETENTION_HOURS = 24 * 366


class EntitlementExpired(PermissionError):
    """Raised when a licensed operation is attempted past the entitlement."""


#: Rights the written determination establishes (the owner interpretation
#: extends them to the complimentary hackathon entitlement).
GRANTED_RIGHTS: dict[str, str] = {
    "private_historical_storage": (
        "Private longitudinal storage of licensed observations is permitted "
        "during active API access (ticket #26850)."
    ),
    "display_cache_freshness_distinct_from_history": (
        "The 24h display-cache freshness rule is a presentation constraint, "
        "separate from permitted historical retention."
    ),
    "conventional_statistical_model_fitting": (
        "Conventional statistical survival and forecasting model fitting on "
        "authorised observations is permitted."
    ),
    "dated_attributed_research_publication": (
        "Dated, attributed research reports containing original findings and "
        "limited market figures may be published and retained."
    ),
}

#: Restrictions the determination does NOT lift.  Each entry corresponds to a
#: hard gate elsewhere in the codebase; this map is the auditable inventory.
PRESERVED_RESTRICTIONS: dict[str, str] = {
    "raw_data_redistribution": (
        "Raw data redistribution is prohibited: no public raw feeds, bulk "
        "downloads, or endpoints that permit reconstruction of source rows."
    ),
    "llm_training_on_licensed_observations": (
        "Training or fine-tuning any LLM on licensed observations is prohibited."
    ),
    "external_ai_transfer_of_licensed_evidence": (
        "Sending licensed evidence to external AI providers remains separately "
        "gated and stays disabled."
    ),
    "permanent_blockchain_commitment_of_licensed_data": (
        "Onchain commitments derived from licensed data remain separately gated; "
        "Devnet attestations of independent Solana evidence are unaffected."
    ),
    "live_ai_inference_spending": (
        "Live AI inference spending remains disabled (DR_AI_BUDGET_USD_DAY=0)."
    ),
    "mainnet_transaction_expenditure": (
        "Mainnet transaction expenditure remains prohibited."
    ),
    "deletion_on_termination": (
        "Stored licensed data must be deleted when access terminates; qualifying "
        "dated research publications are preserved."
    ),
}


def _env_flag(name: str, default: str = "0") -> bool:
    return os.getenv(name, default).strip() == "1"


def parse_utc(value: str) -> float:
    """Parse a strict timezone-aware ISO-8601 timestamp into epoch seconds."""
    raw = value.strip()
    if raw.endswith("Z"):
        raw = raw[:-1] + "+00:00"
    dt = datetime.fromisoformat(raw)
    if dt.tzinfo is None:
        raise ValueError(f"Timezone-naive timestamp rejected: {value!r}")
    return dt.astimezone(UTC).timestamp()


def entitlement_expiry() -> float:
    """Effective entitlement boundary (exclusive) in epoch seconds.

    ``DR_ENTITLEMENT_EXPIRES_AT`` allows an earlier *or* later boundary so an
    actual grant can be honoured verbatim and a renewal recorded without a code
    change.  A value at or before the determination date is rejected as a
    configuration error rather than silently obeyed.
    """
    raw = os.getenv("DR_ENTITLEMENT_EXPIRES_AT", "").strip()
    value = parse_utc(raw) if raw else parse_utc(DEFAULT_ENTITLEMENT_EXPIRY_UTC)
    floor = parse_utc(LICENSING_ESTABLISHED_UTC + "T00:00:00Z")
    if value <= floor:
        raise ValueError(
            "DR_ENTITLEMENT_EXPIRES_AT must be later than the licensing "
            f"determination date ({LICENSING_ESTABLISHED_UTC})"
        )
    return value


def renewal_reference() -> str:
    """Operator-supplied reference for a renewed entitlement, if any."""
    return os.getenv("DR_ENTITLEMENT_RENEWAL_REFERENCE", "").strip()


def research_epoch_start() -> float:
    """Start of the authorised longitudinal research window."""
    raw = os.getenv("DR_LICENSING_EPOCH_START", "").strip()
    return parse_utc(raw) if raw else parse_utc(DEFAULT_RESEARCH_EPOCH_UTC)


def is_entitlement_active(now: float | None = None) -> bool:
    now = time.time() if now is None else now
    return now < entitlement_expiry()


def assert_collection_allowed(now: float | None = None) -> None:
    """Fail closed when licensed collection is attempted past the entitlement."""
    now = time.time() if now is None else now
    if not is_entitlement_active(now):
        raise EntitlementExpired(
            "CoinGecko entitlement expired at "
            f"{utc(entitlement_expiry())}; licensed collection is suspended."
        )


def historical_archive_enabled(now: float | None = None) -> bool:
    """Private longitudinal archive gate (default off; needs live entitlement)."""
    return _env_flag("DR_HISTORICAL_ARCHIVE_ENABLED") and is_entitlement_active(now)


def research_enabled(now: float | None = None) -> bool:
    """Conventional statistical fitting gate (default off)."""
    return _env_flag("DR_LICENSED_RESEARCH_ENABLED") and is_entitlement_active(now)


def publication_enabled(now: float | None = None) -> bool:
    """Dated attributed research publication gate (default off)."""
    return _env_flag("DR_LICENSED_PUBLICATION_ENABLED") and is_entitlement_active(now)


def authorized_retention_hours(now: float | None = None) -> int:
    """Hours of licensed retention authorised under the current entitlement.

    Returns the full authorised access window (research epoch start -> expiry),
    never the 24h display-cache window and never more than one year.  When the
    archive gate is closed the conservative 24h working-cache bound applies.
    """
    now = time.time() if now is None else now
    if not historical_archive_enabled(now):
        return 24
    hours = round((entitlement_expiry() - research_epoch_start()) / 3600)
    return max(24, min(MAX_AUTHORIZED_RETENTION_HOURS, hours))


def authorized_archive_days(now: float | None = None) -> int:
    hours = authorized_retention_hours(now)
    return max(0, -(-hours // 24)) if hours > 24 else 0


def retention_policy(now: float | None = None) -> RetentionPolicy:
    """Governance ``RetentionPolicy`` reflecting the active determination."""
    now = time.time() if now is None else now
    archive = historical_archive_enabled(now)
    return RetentionPolicy(
        raw_hours=6,
        data_hours=24,
        budget_ledger_days=32,
        archive_authorized=archive,
        authorized_archive_days=authorized_archive_days(now),
    )


def check_horizons_supported(now: float | None = None) -> dict[str, bool]:
    """Map every registered horizon to whether retention can resolve it."""
    from .forecast import HORIZONS, retention_resolvability

    retention_hours = authorized_retention_hours(now)
    return {
        f"{h}h": retention_resolvability(h, retention_hours=retention_hours)[0]
        for h in HORIZONS
    }


def training_authorization(now: float | None = None) -> dict[str, object]:
    """Keyword arguments for ``models.check_training_governance`` call sites."""
    if not research_enabled(now):
        return {"training_authorized": False, "grant_reference": None}
    return {
        "training_authorized": True,
        "grant_reference": OWNER_INTERPRETATION_REFERENCE,
    }


def publication_authorization(now: float | None = None) -> dict[str, object]:
    """Public-bundle ``publication_authorization`` block for licensed research."""
    if not publication_enabled(now):
        return {
            "approved": False,
            "scope": "licensed_research_publication_disabled",
            "grant_reference": None,
            "coingecko_licensing_status": "activation_gate_closed",
        }
    return {
        "approved": True,
        "scope": "dated_attributed_aggregate_research",
        "grant_reference": OWNER_INTERPRETATION_REFERENCE,
        "coingecko_licensing_status": "ticket_26850_owner_interpretation",
        # Accurate basis of record: the owner's good-faith interpretation of the
        # applicable research terms. This is deliberately NOT recorded as explicit
        # written approval of every use.
        "authority_source": "owner_approved_interpretation",
        "explicit_written_approval_claimed": False,
        "preserved_restrictions": sorted(PRESERVED_RESTRICTIONS),
    }


def retention_authorization(
    classification: str, now: float | None = None
) -> RetentionAuthorization:
    """Explicit ``RetentionAuthorization`` for licensed observations/derivatives."""
    if classification not in (
        ARTIFACT_LICENSED_OBSERVATIONS,
        ARTIFACT_RESTRICTED_DERIVATIVES,
    ):
        raise ValueError(f"Unsupported licensed classification: {classification}")
    active = historical_archive_enabled(now)
    return RetentionAuthorization(
        classification=classification,
        authorized=active,
        authority_source=(
            "ticket_26850_longitudinal_research_retention"
            if active
            else "coingecko_s6_working_cache_24h"
        ),
        max_retention_hours=authorized_retention_hours(now) if active else 24,
        publication_authorized=False,
        onchain_commit_authorized=False,
        grant_reference=OWNER_INTERPRETATION_REFERENCE if active else None,
    )


def research_artifact_authorization(now: float | None = None) -> dict[str, object]:
    """Authorization block for a dated, attributed research publication."""
    if not publication_enabled(now):
        return {
            "approved": False,
            "scope": "licensed_research_publication_disabled",
            "grant_reference": None,
        }
    return {
        "approved": True,
        "scope": "dated_attributed_research_report",
        "grant_reference": OWNER_INTERPRETATION_REFERENCE,
        "classification": ARTIFACT_ORIGINAL_RESEARCH,
        "derived_from": [ARTIFACT_RESTRICTED_DERIVATIVES],
        "limitations": [
            "Limited aggregate figures only; no raw observations are published.",
            "Figures remain subject to deletion of the underlying licensed store.",
        ],
    }


def independent_evidence_authorization() -> dict[str, object]:
    """Independent Solana evidence continues under its existing permissions."""
    return {
        "approved": True,
        "scope": "independent_solana_chain_evidence",
        "grant_reference": None,
        "classification": ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE,
        "note": "Unaffected by CoinGecko licensing; governed independently.",
    }


def licensing_state(now: float | None = None) -> dict[str, object]:
    """Complete, auditable licensing/entitlement state for operators and reports."""
    now = time.time() if now is None else now
    expiry = entitlement_expiry()
    state: dict[str, object] = {
        "determination": {
            "ticket": LICENSING_TICKET,
            "established_utc": LICENSING_ESTABLISHED_UTC,
            "reference": OWNER_INTERPRETATION_REFERENCE,
            "owner_interpretation": True,
            "owner_interpretation_scope": (
                "time_limited_noncommercial_hackathon_entitlement"
            ),
            "explicit_written_approval_claimed": False,
        },
        "entitlement": {
            "expires_utc": utc(expiry),
            "active": now < expiry,
            "research_epoch_start_utc": utc(research_epoch_start()),
            "hours_remaining": max(0, int((expiry - now) // 3600)),
            "renewal_reference": renewal_reference() or None,
        },
        "gates": {
            "licensed_collection": now < expiry,
            "historical_archive": historical_archive_enabled(now),
            "licensed_research": research_enabled(now),
            "licensed_publication": publication_enabled(now),
            "external_ai_transfer": False,
            "llm_training": False,
            "raw_redistribution": False,
            "permanent_onchain_commitment_of_licensed_data": False,
            "live_ai_inference_spend": False,
            "mainnet_expenditure": False,
        },
        "retention_hours_authorized": authorized_retention_hours(now),
        "horizons_resolvable": check_horizons_supported(now),
        "granted_rights": GRANTED_RIGHTS,
        "preserved_restrictions": PRESERVED_RESTRICTIONS,
    }
    if renewal_reference():
        entitlement = state["entitlement"]
        assert isinstance(entitlement, dict)
        entitlement["renewal_note"] = (
            "Renewal recorded; extend DR_ENTITLEMENT_EXPIRES_AT to the new "
            "granted boundary before it elapses."
        )
    return state
