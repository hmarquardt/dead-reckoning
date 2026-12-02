"""Licensed-storage inventory and tested deletion workflow (dry-run by default).

Proportionate to a hackathon project: no compliance platform, just an explicit
inventory, an explicit plan with counts, a confirmation phrase, and a dry run.

Three buckets are always reported separately:
  * ``deleted_on_termination``      — licensed working cache + longitudinal archive
  * ``preserved_after_termination`` — qualifying dated research publications,
    project-authored methodology and independently sourced Solana evidence
  * ``retention_unresolved``        — artifacts whose post-termination retention
    rights remain unresolved; never auto-deleted, never auto-published
"""

import json
import time
from pathlib import Path

from .archive import ArchiveConfig
from .archive import purge as purge_archive
from .governance import erase_observations
from .store import PRIVATE, utc

CONFIRMATION_PHRASE = "DELETE-LICENSED-DATA"

#: Every location that can hold licensed observations or their derivatives.
STORAGE_LOCATIONS: tuple[dict[str, str], ...] = (
    {
        "location": "d1:dead-reckoning-ingest",
        "kind": "cloudflare_d1",
        "contents": "normalized observations, pools, raw cache, checkpoints, gaps",
        "deletion": "worker /licensing deletion workflow (dry-run first)",
        "time_travel": "30-day D1 Time Travel snapshots persist until db delete",
    },
    {
        "location": "r2:private licensed archive prefix",
        "kind": "cloudflare_r2",
        "contents": "archived normalized observation partitions + manifest",
        "deletion": "worker /licensing deletion workflow (dry-run first)",
        "time_travel": "no versioning by default; use lifecycle expiry, not copies",
    },
    {
        "location": "local:.private/station.sqlite",
        "kind": "local_sqlite",
        "contents": "operational working store (6h raw / 24h normalized)",
        "deletion": "observatory delete-licensed --confirm",
        "time_travel": "none; VACUUM after delete",
    },
    {
        "location": "local:.private/archive.sqlite",
        "kind": "local_sqlite",
        "contents": "longitudinal normalized archive + integrity manifest",
        "deletion": "observatory delete-licensed --confirm",
        "time_travel": "none; VACUUM after delete",
    },
    {
        "location": "local:.private/parquet + exports",
        "kind": "local_files",
        "contents": "partitioned exports derived from licensed observations",
        "deletion": "observatory delete-licensed --confirm",
        "time_travel": "excluded from Time Machine; verify operator backups",
    },
    {
        "location": "local:.private/editions",
        "kind": "local_files",
        "contents": "Daily Reckoning Markdown/JSON editions",
        "deletion": "preserved when published and attributed; see buckets",
        "time_travel": "excluded from Time Machine",
    },
    {
        "location": "d1:dead-reckoning-forecast",
        "kind": "cloudflare_d1",
        "contents": "independently sourced Solana evidence only",
        "deletion": "not applicable; no licensed data",
        "time_travel": "not applicable",
    },
)


def _editions(editions_dir: Path | None) -> list[dict[str, object]]:
    directory = editions_dir or PRIVATE / "editions"
    out: list[dict[str, object]] = []
    if not directory.exists():
        return out
    for path in sorted(directory.glob("daily-reckoning-*.json")):
        try:
            metadata = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            out.append({"path": str(path), "state": "retention_unresolved"})
            continue
        gate = metadata.get("publication_gate") or {}
        edition = metadata.get("edition") or {}
        synthetic = bool(gate.get("synthetic_draft", edition.get("synthetic_draft")))
        published = bool(gate.get("public_release_authorized"))
        out.append(
            {
                "path": str(path),
                "state": (
                    "preserved_after_termination"
                    if synthetic or published
                    else "retention_unresolved"
                ),
                "synthetic_draft": synthetic,
                "published": published,
                "classification": metadata.get("source_classification"),
                "edition_date_utc": edition.get("edition_date_utc"),
            }
        )
    return out


def _operational_counts(db) -> dict[str, int]:
    counts = {}
    for table in (
        "observations",
        "pools",
        "raw",
        "response_meta",
        "stream",
        "checkpoints",
        "gaps",
    ):
        try:
            counts[table] = int(
                db.execute(f"SELECT count(*) FROM {table}").fetchone()[0]
            )
        except Exception:  # noqa: BLE001 - table absent in reduced fixtures
            counts[table] = 0
    return counts


def _local_files() -> dict[str, int]:
    return {
        "parquet_partitions": len(list((PRIVATE / "parquet").glob("*.parquet"))),
        "migration_sql_dumps": len(list(PRIVATE.glob("*.sql"))),
        "audit_summaries": len(list(PRIVATE.glob("audit-*.json"))),
        "log_files": len(list(PRIVATE.glob("*.log"))),
    }


def inventory(
    *,
    db=None,
    archive_db=None,
    editions_dir: Path | None = None,
) -> dict[str, object]:
    """Count every licensed storage location without deleting anything."""
    operational = _operational_counts(db) if db is not None else {}
    archive_counts: dict[str, int] = {}
    if archive_db is not None:
        for table in (
            "archived_observations",
            "archived_pools",
            "archived_checkpoints",
            "archived_gaps",
        ):
            archive_counts[table] = int(
                archive_db.execute(f"SELECT count(*) FROM {table}").fetchone()[0]
            )
    editions = _editions(editions_dir)
    return {
        "operational_store": {"rows": operational, "total": sum(operational.values())},
        "longitudinal_archive": {
            "rows": archive_counts,
            "total": sum(archive_counts.values()),
            "path": str(ArchiveConfig.from_env().path),
        },
        "local_files": _local_files(),
        "editions": {
            "total": len(editions),
            "preserved": sum(
                1 for e in editions if e["state"] == "preserved_after_termination"
            ),
            "retention_unresolved": sum(
                1 for e in editions if e["state"] == "retention_unresolved"
            ),
        },
        "locations": list(STORAGE_LOCATIONS),
    }


def deletion_plan(
    *,
    db=None,
    archive_db=None,
    editions_dir: Path | None = None,
    now: float | None = None,
    expired: bool | None = None,
) -> dict[str, object]:
    """Dry run: exact deletion counts, affected locations and preserved artifacts."""
    now = time.time() if now is None else now
    inv = inventory(db=db, archive_db=archive_db, editions_dir=editions_dir)
    editions = _editions(editions_dir)
    from .licensing import entitlement_expiry

    entitled = now < entitlement_expiry() if expired is None else not expired
    return {
        "at": utc(now),
        "dry_run": True,
        "entitlement_active": entitled,
        "confirmation_required": CONFIRMATION_PHRASE,
        "buckets": {
            "deleted_on_termination": {
                "locations": [
                    "d1:dead-reckoning-ingest",
                    "r2:private licensed archive prefix",
                    "local:.private/station.sqlite",
                    "local:.private/archive.sqlite",
                    "local:.private/parquet + exports",
                ],
                "counts": {
                    "operational_rows": inv["operational_store"]["total"],
                    "archive_rows": inv["longitudinal_archive"]["total"],
                    "local_files": inv["local_files"],
                },
            },
            "preserved_after_termination": {
                "artifacts": [
                    e for e in editions if e["state"] == "preserved_after_termination"
                ],
                "also_preserved": [
                    "dated attributed research publications (Daily Reckoning)",
                    "project-authored methodology, code and documentation",
                    "independently sourced Solana chain evidence",
                    "32-day operational credit/budget ledger",
                ],
            },
            "retention_unresolved": {
                "artifacts": [
                    e for e in editions if e["state"] == "retention_unresolved"
                ],
                "policy": (
                    "Listed only. Not deleted and not published until the owner "
                    "records an explicit retention decision."
                ),
            },
        },
        "cloudflare": {
            "requires_operator": True,
            "reason": (
                "Python holds no Cloudflare credentials; D1/R2 deletion runs "
                "through the Worker with a bearer token and the same dry run."
            ),
            "steps": [
                "GET /licensing?dry_run=1 on dead-reckoning-ingest",
                "POST /licensing with X-Confirm-Delete: DELETE-LICENSED-DATA",
                "wrangler d1 delete dead-reckoning-ingest (clears Time Travel)",
                "wrangler r2 object delete --prefix or bucket lifecycle expiry",
            ],
        },
        "backup_limitations": [
            (
                "Cloudflare D1 Time Travel retains 30 days of recoverable "
                "snapshots; deleting rows does not delete those snapshots — the "
                "database must be deleted to clear them."
            ),
            (
                "R2 versioning is not enabled for the licensed archive; if it is "
                "ever enabled, delete all noncurrent versions as well."
            ),
            (
                "Local Time Machine exclusions cover .env and .private/; verify any "
                "third-party backup tool separately before claiming deletion."
            ),
        ],
        "inventory": inv,
    }


def execute_deletion(
    *,
    confirm: str,
    db=None,
    archive_db=None,
    now: float | None = None,
) -> dict[str, object]:
    """Delete licensed local storage after an explicit confirmation phrase.

    Never touches preserved publications or ``retention_unresolved`` artifacts.
    Cloudflare storage is deleted through the Worker workflow, never here.
    """
    if confirm != CONFIRMATION_PHRASE:
        raise PermissionError(
            f"Deletion requires the exact confirmation phrase {CONFIRMATION_PHRASE!r}"
        )
    now = time.time() if now is None else now
    result: dict[str, object] = {"at": utc(now), "deleted": {}, "preserved": {}}
    if archive_db is not None:
        result["deleted"]["archive_rows"] = purge_archive(archive_db)
    if db is not None:
        # Also removes local parquet partitions, migration SQL dumps and audit
        # summaries, then VACUUMs so deleted licensed rows are not recoverable.
        erase_observations(db)
        result["deleted"]["operational_tables"] = [
            "observations",
            "pools",
            "raw",
            "response_meta",
            "stream",
            "checkpoints",
            "gaps",
        ]
        result["deleted"]["local_exports_removed"] = True
    editions = _editions(None)
    result["preserved"]["editions"] = [
        e for e in editions if e["state"] == "preserved_after_termination"
    ]
    result["retention_unresolved"] = [
        e for e in editions if e["state"] == "retention_unresolved"
    ]
    result["cloudflare_required"] = True
    return result
