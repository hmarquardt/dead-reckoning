"""Private longitudinal archive of authorized CoinGecko observations.

Design contract (see ``DATA_GOVERNANCE.md`` §0–§3):

  * **D1 / ``station.sqlite`` remains the operational working store.**  Nothing
    here deletes or rewrites operational rows; the existing 6h raw / 24h
    normalized pruning continues unchanged.
  * **Only normalized rows are archived.**  Provider *raw response payloads*
    stay a short-lived display cache (``raw`` table, 6h) and are deliberately
    never copied into the archive, which minimises the licensed surface.
  * **Retention is the full authorized access window** (see
    ``licensing.authorized_retention_hours``), not an arbitrary 24h bound.
  * **Idempotent**: rows are keyed on their natural identity and inserted with
    ``INSERT OR IGNORE``; re-running a flush never duplicates data.
  * **Restart-safe**: a durable per-table watermark records the highest slot
    already swept, so an interrupted run resumes rather than restarting.
  * **Verifiable**: every partition carries a SHA-256 digest over its canonical
    JSONL projection, recomputable from the rows alone.
  * **Bounded**: chunks are limited per run and retention pruning is explicit.
"""

import hashlib
import json
import os
import sqlite3
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

from .licensing import (
    EntitlementExpired,
    authorized_retention_hours,
    historical_archive_enabled,
    is_entitlement_active,
    research_epoch_start,
)
from .store import PRIVATE, utc

ARCHIVE_PATH = PRIVATE / "archive.sqlite"
ARCHIVE_SCHEMA_VERSION = 1
DEFAULT_CHUNK_ROWS = 5000

ARCHIVE_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS archived_pools (
    pool TEXT PRIMARY KEY, base TEXT, quote TEXT, dex TEXT, created REAL,
    first_seen REAL, stratum TEXT, frame INTEGER, selected INTEGER,
    eligible_n INTEGER, pilot INTEGER, archived_at REAL);
CREATE INDEX IF NOT EXISTS archived_pools_frame ON archived_pools(first_seen);

CREATE TABLE IF NOT EXISTS archived_observations (
    slot INTEGER NOT NULL, pool TEXT NOT NULL, source TEXT NOT NULL,
    provider TEXT, received REAL, request INTEGER, schema_version INTEGER,
    liquidity REAL, price REAL, volume_h1 REAL, buys_h1 INTEGER,
    sells_h1 INTEGER, archived_at REAL,
    PRIMARY KEY (slot, pool, source));
CREATE INDEX IF NOT EXISTS archived_obs_received ON archived_observations(received);
CREATE INDEX IF NOT EXISTS archived_obs_pool ON archived_observations(pool);

CREATE TABLE IF NOT EXISTS archived_checkpoints (
    slot INTEGER NOT NULL, task TEXT NOT NULL, received REAL, provider TEXT,
    rows_ok INTEGER, invalid INTEGER, missing INTEGER, archived_at REAL,
    PRIMARY KEY (slot, task));

CREATE TABLE IF NOT EXISTS archived_gaps (
    slot INTEGER NOT NULL, scope TEXT NOT NULL, reason TEXT NOT NULL,
    until_slot INTEGER, archived_at REAL,
    PRIMARY KEY (slot, scope, reason));

CREATE TABLE IF NOT EXISTS archive_manifest (
    partition TEXT PRIMARY KEY, kind TEXT NOT NULL, first_slot INTEGER,
    last_slot INTEGER, row_count INTEGER NOT NULL, bytes INTEGER NOT NULL,
    sha256 TEXT NOT NULL, updated_at REAL NOT NULL);

CREATE TABLE IF NOT EXISTS archive_state (
    name TEXT PRIMARY KEY, value REAL NOT NULL, updated_at REAL NOT NULL);
"""

#: Archive tables with their natural ordering and partition timestamp column.
ARCHIVE_KINDS: dict[str, tuple[str, str, str]] = {
    "observations": ("archived_observations", "slot", "slot"),
    "pools": ("archived_pools", "first_seen", "first_seen"),
    "checkpoints": ("archived_checkpoints", "slot", "slot"),
    "gaps": ("archived_gaps", "slot", "slot"),
}


class ArchiveDisabled(PermissionError):
    """Raised when the historical archive is used while its gate is closed."""


@dataclass(frozen=True)
class ArchiveConfig:
    """Environment-derived archive configuration."""

    enabled: bool
    path: Path
    retention_hours: int
    min_age_hours: float
    chunk_rows: int
    research_epoch_start: float

    @classmethod
    def from_env(cls, now: float | None = None) -> "ArchiveConfig":
        enabled = historical_archive_enabled(now)
        min_age = float(os.getenv("DR_ARCHIVE_MIN_AGE_HOURS", "1").strip() or 1)
        if not 0 <= min_age <= 24:
            raise ValueError("DR_ARCHIVE_MIN_AGE_HOURS must be within 0..24")
        chunk = int(os.getenv("DR_ARCHIVE_CHUNK_ROWS", str(DEFAULT_CHUNK_ROWS)))
        if not 100 <= chunk <= 50000:
            raise ValueError("DR_ARCHIVE_CHUNK_ROWS must be within 100..50000")
        path = Path(os.getenv("DR_ARCHIVE_PATH", str(ARCHIVE_PATH)))
        return cls(
            enabled=enabled,
            path=path,
            retention_hours=authorized_retention_hours(now),
            min_age_hours=min_age,
            chunk_rows=chunk,
            research_epoch_start=research_epoch_start(),
        )


def _day(value: float) -> str:
    return datetime.fromtimestamp(int(value), UTC).strftime("%Y-%m-%d")


def partition_id(kind: str, value: float) -> str:
    """Stable partition identifier: ``<kind>/YYYY-MM-DD`` (UTC)."""
    if kind not in ARCHIVE_KINDS:
        raise ValueError(f"Unknown archive kind: {kind}")
    return f"{kind}/{_day(value)}"


def connect_archive(path: Path | str | None = None) -> sqlite3.Connection:
    """Open (or create) the private archive database with strict permissions."""
    config = ArchiveConfig.from_env()
    os.umask(0o077)
    target = Path(path) if path is not None else config.path
    target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    db = sqlite3.connect(target, timeout=30)
    db.row_factory = sqlite3.Row
    db.execute("pragma secure_delete=ON")
    db.execute("pragma journal_mode=WAL")
    db.executescript(ARCHIVE_SCHEMA_SQL)
    db.execute(f"pragma user_version={ARCHIVE_SCHEMA_VERSION}")
    return db


def _rows(db: sqlite3.Connection, kind: str, day: str) -> list[list]:
    """Canonical projection of one partition (deterministic order)."""
    table, _, column = ARCHIVE_KINDS[kind]
    start = datetime.fromisoformat(day + "T00:00:00+00:00").timestamp()
    sql = (
        f"SELECT * FROM {table} WHERE {column} >= ? AND {column} < ? "
        f"ORDER BY {column}, {_tiebreak(kind)}"
    )
    return [
        [row[c] for c in dict(row) if c != "archived_at"]
        for row in db.execute(sql, (start, start + 86400))
    ]


def _tiebreak(kind: str) -> str:
    return {
        "observations": "pool, source",
        "pools": "pool",
        "checkpoints": "task",
        "gaps": "scope, reason",
    }[kind]


def digests(db: sqlite3.Connection, partition: str) -> dict[str, object]:
    """Recompute row count, byte length and SHA-256 for a partition.

    The digest is taken over the canonical JSONL projection of the partition's
    rows in deterministic order.  Recomputation from the rows alone detects
    truncation, reordering, duplication and mutation; only the hex digest is
    persisted, never the projection itself.
    """
    kind, _, day = _require_partition(partition)
    rows = _rows(db, kind, day)
    payload = "\n".join(
        json.dumps(r, separators=(",", ":"), sort_keys=True) for r in rows
    )
    if payload:
        payload += "\n"
    encoded = payload.encode("utf-8")
    return {
        "row_count": len(rows),
        "bytes": len(encoded),
        "sha256": hashlib.sha256(encoded).hexdigest(),
    }


def _require_partition(partition: str) -> tuple[str, str, str]:
    parts = partition.split("/")
    if len(parts) != 2 or parts[0] not in ARCHIVE_KINDS:
        raise ValueError(f"Malformed archive partition: {partition!r}")
    datetime.fromisoformat(parts[1] + "T00:00:00+00:00")
    return parts[0], parts[1], parts[1]


def seal_partition(
    db: sqlite3.Connection, partition: str, *, now: float | None = None
) -> dict[str, object]:
    """Recompute and persist the manifest record for a partition (idempotent)."""
    now = datetime.now(UTC).timestamp() if now is None else now
    kind, _, day = _require_partition(partition)
    digest = digests(db, partition)
    bounds = db.execute(
        f"SELECT min({ARCHIVE_KINDS[kind][2]}) AS lo, "
        f"max({ARCHIVE_KINDS[kind][2]}) AS hi FROM {ARCHIVE_KINDS[kind][0]} "
        f"WHERE {ARCHIVE_KINDS[kind][2]} >= ? AND {ARCHIVE_KINDS[kind][2]} < ?",
        (
            datetime.fromisoformat(day + "T00:00:00+00:00").timestamp(),
            datetime.fromisoformat(day + "T00:00:00+00:00").timestamp() + 86400,
        ),
    ).fetchone()
    with db:
        db.execute(
            """
            INSERT INTO archive_manifest
                (partition, kind, first_slot, last_slot, row_count, bytes,
                 sha256, updated_at)
            VALUES (?,?,?,?,?,?,?,?)
            ON CONFLICT(partition) DO UPDATE SET
                first_slot=excluded.first_slot, last_slot=excluded.last_slot,
                row_count=excluded.row_count, bytes=excluded.bytes,
                sha256=excluded.sha256, updated_at=excluded.updated_at
            """,
            (
                partition,
                kind,
                bounds["lo"],
                bounds["hi"],
                digest["row_count"],
                digest["bytes"],
                digest["sha256"],
                now,
            ),
        )
    return {"partition": partition, **digest}


def watermark(db: sqlite3.Connection, kind: str) -> float | None:
    """Highest slot already swept for ``kind`` (restart recovery)."""
    row = db.execute(
        "SELECT value FROM archive_state WHERE name=?", (f"watermark/{kind}",)
    ).fetchone()
    return None if row is None else float(row["value"])


def _set_watermark(db: sqlite3.Connection, kind: str, value: float, now: float):
    with db:
        db.execute(
            """
            INSERT INTO archive_state (name, value, updated_at) VALUES (?,?,?)
            ON CONFLICT(name) DO UPDATE SET
                value=excluded.value, updated_at=excluded.updated_at
            """,
            (f"watermark/{kind}", value, now),
        )


_SEARCH_SQL = {
    "observations": (
        "SELECT slot, pool, source, provider, received, request, schema_version, "
        "liquidity, price, volume_h1, buys_h1, sells_h1 FROM observations "
        "WHERE received >= ? AND received <= ? AND slot >= ? "
        "ORDER BY slot, pool, source LIMIT ?"
    ),
    "pools": (
        "SELECT pool, base, quote, dex, created, first_seen, stratum, frame, "
        "selected, eligible_n, pilot FROM pools "
        "WHERE first_seen >= ? AND first_seen <= ? LIMIT ?"
    ),
    "checkpoints": (
        "SELECT slot, task, received, provider, rows_ok, invalid, missing "
        "FROM checkpoints WHERE received >= ? AND received <= ? AND slot >= ? "
        "ORDER BY slot, task LIMIT ?"
    ),
    "gaps": (
        "SELECT slot, scope, reason, until_slot FROM gaps "
        "WHERE slot >= ? AND slot <= ? ORDER BY slot, scope, reason LIMIT ?"
    ),
}

_INSERT_SQL = {
    "observations": (
        "INSERT OR IGNORE INTO archived_observations (slot, pool, source, "
        "provider, received, request, schema_version, liquidity, price, "
        "volume_h1, buys_h1, sells_h1, archived_at) "
        "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)"
    ),
    "pools": (
        "INSERT OR IGNORE INTO archived_pools (pool, base, quote, dex, created, "
        "first_seen, stratum, frame, selected, eligible_n, pilot, archived_at) "
        "VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"
    ),
    "checkpoints": (
        "INSERT OR IGNORE INTO archived_checkpoints (slot, task, received, "
        "provider, rows_ok, invalid, missing, archived_at) VALUES (?,?,?,?,?,?,?,?)"
    ),
    "gaps": (
        "INSERT OR IGNORE INTO archived_gaps (slot, scope, reason, until_slot, "
        "archived_at) VALUES (?,?,?,?,?)"
    ),
}


def flush(
    source: sqlite3.Connection,
    archive_db: sqlite3.Connection,
    *,
    now: float | None = None,
    config: ArchiveConfig | None = None,
    kinds: tuple[str, ...] = ("observations", "checkpoints", "gaps", "pools"),
) -> dict[str, object]:
    """Copy authorized normalized rows from the working store into the archive.

    The working store is only read.  ``min_age_hours`` keeps the most recent
    window exclusively in the operational cache; ordering plus ``INSERT OR
    IGNORE`` makes repeated or interrupted runs idempotent, and the per-kind
    watermark lets a restarted process resume from the last swept slot.
    """
    now = datetime.now(UTC).timestamp() if now is None else now
    if not is_entitlement_active(now):
        raise EntitlementExpired(
            "Licensed archive flush refused: the CoinGecko entitlement has expired."
        )
    config = config or ArchiveConfig.from_env(now)
    if not config.enabled:
        raise ArchiveDisabled(
            "Historical archive is disabled (DR_HISTORICAL_ARCHIVE_ENABLED=0); "
            "enable it explicitly while the entitlement is active."
        )
    if not is_entitlement_active(now):
        raise EntitlementExpired("Licensed archive flush refused after expiry.")

    cut = now - config.min_age_hours * 3600
    lower = max(config.research_epoch_start, now - config.retention_hours * 3600)
    summary: dict[str, object] = {"at": utc(now), "kinds": {}}
    for kind in kinds:
        if kind not in _SEARCH_SQL:
            raise ValueError(f"Unsupported archive kind: {kind}")
        mark = watermark(archive_db, kind)
        floor = max(lower, mark) if mark is not None else lower
        sql = _SEARCH_SQL[kind]
        if kind in ("pools", "gaps"):
            params: tuple = (floor, cut, config.chunk_rows)
        else:
            params = (floor, cut, floor, config.chunk_rows)
        rows = source.execute(sql, params).fetchall()
        inserted = 0
        highest = mark
        touched: set[str] = set()
        with archive_db:
            for row in rows:
                values = list(dict(row).values())
                cur = archive_db.execute(_INSERT_SQL[kind], (*values, now))
                inserted += max(0, cur.rowcount)
                stamp = float(values[0]) if kind != "pools" else float(values[5])
                highest = stamp if highest is None else max(highest, stamp)
                touched.add(partition_id(kind, stamp))
        sealed = [seal_partition(archive_db, p, now=now) for p in sorted(touched)]
        if highest is not None:
            _set_watermark(archive_db, kind, highest, now)
        summary["kinds"][kind] = {
            "scanned": len(rows),
            "inserted": inserted,
            "partitions_sealed": len(sealed),
            "watermark_slot": highest,
        }
    return summary


def verify(archive_db: sqlite3.Connection) -> dict[str, object]:
    """Recompute every manifest digest and report any integrity failure."""
    manifest = list(
        archive_db.execute("SELECT * FROM archive_manifest ORDER BY partition")
    )
    mismatches: list[dict[str, object]] = []
    for record in manifest:
        observed = digests(archive_db, record["partition"])
        if (
            observed["sha256"] != record["sha256"]
            or observed["row_count"] != record["row_count"]
        ):
            mismatches.append(
                {
                    "partition": record["partition"],
                    "expected_sha256": record["sha256"],
                    "observed_sha256": observed["sha256"],
                    "expected_rows": record["row_count"],
                    "observed_rows": observed["row_count"],
                }
            )
    return {
        "partitions": len(manifest),
        "verified": len(manifest) - len(mismatches),
        "ok": not mismatches,
        "mismatches": mismatches,
        "rows": sum(int(r["row_count"]) for r in manifest),
        "bytes": sum(int(r["bytes"]) for r in manifest),
    }


def stats(
    archive_db: sqlite3.Connection, now: float | None = None
) -> dict[str, object]:
    """Bounded-growth and retention accounting for the private archive."""
    now = datetime.now(UTC).timestamp() if now is None else now
    counts = {
        kind: archive_db.execute(f"SELECT count(*) FROM {table}").fetchone()[0]
        for kind, (table, _, _) in ARCHIVE_KINDS.items()
    }
    bounds = {}
    for kind, (table, _, column) in ARCHIVE_KINDS.items():
        row = archive_db.execute(
            f"SELECT min({column}) AS lo, max({column}) AS hi FROM {table}"
        ).fetchone()
        bounds[kind] = {
            "oldest_utc": utc(row["lo"]) if row["lo"] is not None else None,
            "newest_utc": utc(row["hi"]) if row["hi"] is not None else None,
        }
    page_count = archive_db.execute("pragma page_count").fetchone()[0]
    page_size = archive_db.execute("pragma page_size").fetchone()[0]
    retention_hours = authorized_retention_hours(now)
    return {
        "at": utc(now),
        "rows": counts,
        "total_rows": sum(counts.values()),
        "bounds": bounds,
        "storage_bytes": int(page_count) * int(page_size),
        "retention_hours": retention_hours,
        "retention_expires_utc": utc(now + retention_hours * 3600)
        if is_entitlement_active(now)
        else utc(now),
        "partitions": archive_db.execute(
            "SELECT count(*) FROM archive_manifest"
        ).fetchone()[0],
        "watermarks": {kind: watermark(archive_db, kind) for kind in ARCHIVE_KINDS},
    }


def prune(
    archive_db: sqlite3.Connection,
    *,
    now: float | None = None,
    retention_hours: int | None = None,
    dry_run: bool = True,
) -> dict[str, object]:
    """Remove archive rows outside the authorised retention window."""
    now = datetime.now(UTC).timestamp() if now is None else now
    hours = (
        authorized_retention_hours(now) if retention_hours is None else retention_hours
    )
    cut = now - hours * 3600
    cut_day = _day(cut)
    counts = {}
    for kind, (table, _, column) in ARCHIVE_KINDS.items():
        counts[kind] = archive_db.execute(
            f"SELECT count(*) FROM {table} WHERE {column} < ?", (cut,)
        ).fetchone()[0]
    plan = {
        "at": utc(now),
        "cutoff_utc": utc(cut),
        "retention_hours": hours,
        "dry_run": dry_run,
        "rows": counts,
        "total_rows": sum(counts.values()),
        "partitions": [
            r["partition"]
            for r in archive_db.execute(
                "SELECT partition FROM archive_manifest WHERE partition < ?",
                (f"zzz/{cut_day}",),
            )
        ],
    }
    if dry_run:
        return plan
    with archive_db:
        for kind, (table, _, column) in ARCHIVE_KINDS.items():
            archive_db.execute(f"DELETE FROM {table} WHERE {column} < ?", (cut,))
        for record in plan["partitions"]:
            archive_db.execute(
                "DELETE FROM archive_manifest WHERE partition=?", (record,)
            )
    archive_db.execute("pragma wal_checkpoint(truncate)")
    return plan


def purge(archive_db: sqlite3.Connection) -> dict[str, int]:
    """Delete every archived licensed row and manifest entry (termination path)."""
    counts = {}
    with archive_db:
        for kind, (table, _, _) in ARCHIVE_KINDS.items():
            counts[kind] = archive_db.execute(
                f"SELECT count(*) FROM {table}"
            ).fetchone()[0]
            archive_db.execute(f"DELETE FROM {table}")
        archive_db.execute("DELETE FROM archive_manifest")
        archive_db.execute("DELETE FROM archive_state")
    archive_db.execute("pragma wal_checkpoint(truncate)")
    archive_db.execute("VACUUM")
    archive_db.execute("pragma wal_checkpoint(truncate)")
    return counts
