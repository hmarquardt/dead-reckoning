"""Enforce and audit local/cloud retention across provenance tiers."""

import time
from dataclasses import dataclass

from .store import PRIVATE, setting, utc

PROVENANCE_LICENSED_WORKING_CACHE = "licensed_working_cache"
PROVENANCE_INDEPENDENT_ONCHAIN = "independent_onchain"
PROVENANCE_ORIGINAL_RESEARCH_OUTPUT = "original_research_output"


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
