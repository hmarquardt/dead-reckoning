"""Enforce and audit local/cloud retention across the five artifact classifications.

Five mandatory artifact classifications:
  1. licensed_observations          — raw/normalized provider market data (strict 6h/24h cache)
  2. restricted_derivatives         — statistical/streaming derivatives of licensed data
                                      (NOT automatically retainable via aggregation, anonymization,
                                      or non-reconstructability; requires explicit authorization)
  3. original_research              — original methodology, code, analytical commentary,
                                      model-authored forecast envelopes, and eligible dated
                                      research publications (e.g., The Daily Reckoning)
  4. independently_sourced_evidence — direct Solana chain-native RPC / protocol observations
                                      obtained independently of licensed market providers
  5. operational_metadata           — credit ledger, request counts, latency, lease state,
                                      schema versions, and health telemetry
"""

import time
from dataclasses import dataclass

from .store import PRIVATE, setting, utc

ARTIFACT_LICENSED_OBSERVATIONS = "licensed_observations"
ARTIFACT_RESTRICTED_DERIVATIVES = "restricted_derivatives"
ARTIFACT_ORIGINAL_RESEARCH = "original_research"
ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE = "independently_sourced_evidence"
ARTIFACT_OPERATIONAL_METADATA = "operational_metadata"

ARTIFACT_CLASSIFICATIONS = (
    ARTIFACT_LICENSED_OBSERVATIONS,
    ARTIFACT_RESTRICTED_DERIVATIVES,
    ARTIFACT_ORIGINAL_RESEARCH,
    ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE,
    ARTIFACT_OPERATIONAL_METADATA,
)

# Backwards-compatible provenance aliases
PROVENANCE_LICENSED_WORKING_CACHE = ARTIFACT_LICENSED_OBSERVATIONS
PROVENANCE_INDEPENDENT_ONCHAIN = ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE
PROVENANCE_ORIGINAL_RESEARCH_OUTPUT = ARTIFACT_ORIGINAL_RESEARCH


@dataclass(frozen=True)
class RetentionAuthorization:
    """Explicit retention and publication authorization bound to an artifact classification.

    Non-reconstructability, aggregation, anonymization, or mathematical transformation
    NEVER automatically grant retention permission for licensed_observations or
    restricted_derivatives beyond the active working-cache window.
    """

    classification: str
    authorized: bool
    authority_source: str
    max_retention_hours: int | None
    publication_authorized: bool = False
    onchain_commit_authorized: bool = False
    grant_reference: str | None = None

    def __post_init__(self):
        if self.classification not in ARTIFACT_CLASSIFICATIONS:
            raise ValueError(f"Unknown artifact classification: {self.classification}")
        if self.classification in (
            ARTIFACT_LICENSED_OBSERVATIONS,
            ARTIFACT_RESTRICTED_DERIVATIVES,
        ):
            if (
                self.max_retention_hours is None or self.max_retention_hours > 24
            ) and not (self.authorized and self.grant_reference):
                raise PermissionError(
                    f"{self.classification} cannot be retained beyond 24h without explicit "
                    "written grant_reference; aggregation/anonymization/non-reconstructability "
                    "does not grant retention rights."
                )
            if self.onchain_commit_authorized and not self.grant_reference:
                raise PermissionError(
                    f"{self.classification} cannot be committed onchain without explicit written grant_reference."
                )

    def assert_retention_allowed(self, requested_hours: int) -> None:
        if (
            self.max_retention_hours is not None
            and requested_hours > self.max_retention_hours
        ):
            raise PermissionError(
                f"Requested retention ({requested_hours}h) exceeds authorized limit "
                f"({self.max_retention_hours}h) for {self.classification} ({self.authority_source})."
            )
        if not self.authorized and requested_hours > 24:
            raise PermissionError(
                f"Longitudinal retention ({requested_hours}h) is not authorized for {self.classification}."
            )


def default_authorization(
    classification: str,
    *,
    synthetic: bool = False,
    grant_reference: str | None = None,
    max_retention_hours: int | None = None,
) -> RetentionAuthorization:
    """Return conservative default RetentionAuthorization for a given artifact class."""
    if classification == ARTIFACT_LICENSED_OBSERVATIONS:
        if grant_reference:
            return RetentionAuthorization(
                classification=classification,
                authorized=True,
                authority_source=f"written_grant:{grant_reference}",
                max_retention_hours=max_retention_hours or 24 * 30,
                publication_authorized=False,
                onchain_commit_authorized=False,
                grant_reference=grant_reference,
            )
        return RetentionAuthorization(
            classification=classification,
            authorized=False,
            authority_source="coingecko_s6_working_cache_24h",
            max_retention_hours=min(max_retention_hours or 24, 24),
            publication_authorized=False,
            onchain_commit_authorized=False,
        )

    if classification == ARTIFACT_RESTRICTED_DERIVATIVES:
        if synthetic:
            return RetentionAuthorization(
                classification=classification,
                authorized=True,
                authority_source="synthetic_fixture_validation_only",
                max_retention_hours=max_retention_hours or 24,
                publication_authorized=False,
                onchain_commit_authorized=False,
                grant_reference="synthetic-test-only",
            )
        if grant_reference:
            return RetentionAuthorization(
                classification=classification,
                authorized=True,
                authority_source=f"written_grant:{grant_reference}",
                max_retention_hours=max_retention_hours or 24 * 30,
                publication_authorized=False,
                onchain_commit_authorized=False,
                grant_reference=grant_reference,
            )
        return RetentionAuthorization(
            classification=classification,
            authorized=False,
            authority_source="restricted_pending_coingecko_clarification",
            max_retention_hours=min(max_retention_hours or 24, 24),
            publication_authorized=False,
            onchain_commit_authorized=False,
        )

    if classification == ARTIFACT_ORIGINAL_RESEARCH:
        return RetentionAuthorization(
            classification=classification,
            authorized=True,
            authority_source=(
                "synthetic_fixture_validation_only"
                if synthetic
                else "project_authored_original_research"
            ),
            max_retention_hours=max_retention_hours,
            publication_authorized=bool(grant_reference) or synthetic,
            onchain_commit_authorized=False,
            grant_reference=grant_reference,
        )

    if classification == ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE:
        return RetentionAuthorization(
            classification=classification,
            authorized=True,
            authority_source="independent_solana_chain_provenance",
            max_retention_hours=max_retention_hours or 24 * 365,
            publication_authorized=True,
            onchain_commit_authorized=False,
        )

    if classification == ARTIFACT_OPERATIONAL_METADATA:
        return RetentionAuthorization(
            classification=classification,
            authorized=True,
            authority_source="project_operational_accounting",
            max_retention_hours=max_retention_hours or 24 * 32,
            publication_authorized=True,
            onchain_commit_authorized=False,
        )

    raise ValueError(f"Unknown artifact classification: {classification}")


@dataclass(frozen=True)
class RetentionPolicy:
    """Configurable retention bounds by provenance tier.

    Licensed working-cache limits remain strictly bounded to 6h raw / 24h normalized
    unless explicit written authorization (archive_authorized=True) is recorded.
    """

    raw_hours: int = 6
    data_hours: int = 24
    budget_ledger_days: int = 32
    archive_authorized: bool = False
    authorized_archive_days: int = 0
    independent_onchain_days: int = 365
    original_research_days: int = 365

    def __post_init__(self):
        if not 0 <= self.raw_hours <= 24:
            raise ValueError("raw_hours must be within 0..24")
        if self.data_hours < 1:
            raise ValueError("data_hours must be >= 1")
        if not self.archive_authorized and self.data_hours > 24:
            raise ValueError(
                "Licensed data_hours > 24 requires explicit written archive authorization"
            )
        if not self.archive_authorized and self.authorized_archive_days > 0:
            raise ValueError(
                "authorized_archive_days > 0 requires archive_authorized=True"
            )

    def max_horizon_hours_resolvable(self) -> int:
        """Maximum forecast horizon safely resolvable under currently permitted retention."""
        if self.archive_authorized and self.authorized_archive_days > 0:
            return self.authorized_archive_days * 24
        return self.data_hours


def erase_observations(db):
    with db:
        for table in (
            "observations",
            "pools",
            "raw",
            "response_meta",
            "stream",
            "checkpoints",
            "gaps",
            "health",
        ):
            db.execute(f"DELETE FROM {table}")
    db.execute("PRAGMA wal_checkpoint(truncate)")
    db.execute("VACUUM")
    db.execute("PRAGMA wal_checkpoint(truncate)")
    for logfile in PRIVATE.glob("*.log"):
        logfile.write_bytes(b"")
    for directory, pattern in [
        (PRIVATE, "audit-*.json"),
        (PRIVATE, "*.sql"),
        (PRIVATE / "parquet", "*.parquet"),
        (PRIVATE / "parquet", "*.partial"),
    ]:
        for file in directory.glob(pattern):
            file.unlink()


def expire_promotion(db, now):
    from .api import EXPIRY

    if (
        now < EXPIRY
        or db.execute("SELECT 1 FROM health WHERE name='promotion_closed'").fetchone()
    ):
        return
    # On the first post-promotion tick, start a fresh collection epoch even if
    # a Demo key exists. All private mixed-source exports share the same fate.
    erase_observations(db)
    with db:
        db.execute("INSERT INTO health VALUES('promotion_closed',?,1)", (now,))


def audit_retention(db, now=None, policy: RetentionPolicy | None = None):
    """Audit SQLite tables, Parquet exports, audit JSON, logs, and migration SQL artifacts."""
    now = time.time() if now is None else now
    if policy is None:
        raw_h = setting("RAW_HOURS", 6, 0, 24)
        data_h = setting("DATA_HOURS", 24, 1, 24 * 365)
        policy = RetentionPolicy(
            raw_hours=raw_h,
            data_hours=data_h,
            archive_authorized=data_h > 24,
            authorized_archive_days=(data_h // 24) if data_h > 24 else 0,
        )

    raw_cut = now - policy.raw_hours * 3600
    data_cut = now - policy.data_hours * 3600
    findings = []
    table_ages = {}

    checks = [
        ("raw", "at", raw_cut, policy.raw_hours),
        ("stream", "received", min(now, max(data_cut, raw_cut)), policy.raw_hours),
        ("observations", "received", data_cut, policy.data_hours),
        ("pools", "first_seen", data_cut, policy.data_hours),
        ("checkpoints", "received", data_cut, policy.data_hours),
        ("gaps", "slot", data_cut, policy.data_hours),
    ]
    for table, col, limit, max_hours in checks:
        row = db.execute(
            f"SELECT count(*) AS n, min({col}) AS oldest, "
            f"sum(CASE WHEN {col} < ? THEN 1 ELSE 0 END) AS expired FROM {table}",
            (limit,),
        ).fetchone()
        expired = row["expired"] or 0
        oldest = row["oldest"]
        table_ages[table] = {
            "count": row["n"],
            "oldest_utc": utc(oldest) if oldest else None,
            "expired_rows": expired,
            "max_hours": max_hours,
        }
        if expired > 0:
            findings.append(
                f"{table}: {expired} row(s) older than {max_hours}h retention bound"
            )

    artifacts = {"parquet": [], "sql_dumps": [], "audit_json": [], "logs": []}
    if (PRIVATE / "parquet").exists():
        for p in sorted((PRIVATE / "parquet").glob("*.parquet")):
            expired = int(p.stem) < data_cut
            artifacts["parquet"].append(
                {"name": p.name, "bytes": p.stat().st_size, "expired": expired}
            )
            if expired:
                findings.append(
                    f"parquet/{p.name}: partition predates {policy.data_hours}h window"
                )
    if PRIVATE.exists():
        for p in sorted(PRIVATE.glob("*.sql")):
            expired = p.stat().st_mtime < raw_cut
            artifacts["sql_dumps"].append(
                {"name": p.name, "bytes": p.stat().st_size, "expired": expired}
            )
            findings.append(
                f"{p.name}: leftover migration SQL dump present on local disk"
            )
        for p in sorted(PRIVATE.glob("audit-*.json")):
            expired = p.stat().st_mtime < data_cut
            artifacts["audit_json"].append(
                {"name": p.name, "bytes": p.stat().st_size, "expired": expired}
            )
            if expired:
                findings.append(f"{p.name}: audit summary older than retention bound")
        for p in sorted(PRIVATE.glob("*.log")):
            artifacts["logs"].append({"name": p.name, "bytes": p.stat().st_size})

    return {
        "at": utc(now),
        "compliant": len(findings) == 0,
        "policy": {
            "raw_hours": policy.raw_hours,
            "data_hours": policy.data_hours,
            "archive_authorized": policy.archive_authorized,
            "max_horizon_hours_resolvable": policy.max_horizon_hours_resolvable(),
        },
        "tables": table_ages,
        "artifacts": artifacts,
        "findings": findings,
    }
