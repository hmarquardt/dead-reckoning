"""Private single-host transaction store. All numeric clocks are Unix UTC seconds."""

import json
import os
import sqlite3
import time
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PRIVATE = ROOT / ".private"
SLOT = 900
VERSION = 1


def utc(ts):
    return datetime.fromtimestamp(ts, UTC).isoformat()


def log(event, **fields):
    print(json.dumps(dict(at=utc(time.time()), event=event, **fields)), flush=True)


def setting(name, default, minimum, maximum):
    n = int(os.getenv("DR_" + name, default))
    if not minimum <= n <= maximum:
        raise ValueError(f"Invalid DR_{name}")
    return n


def connect(path=None):
    os.umask(0o077)
    if path is None:
        PRIVATE.mkdir(mode=0o700, exist_ok=True)
        path = PRIVATE / "station.sqlite"
    db = sqlite3.connect(path, timeout=30)
    db.row_factory = sqlite3.Row
    db.execute("pragma secure_delete=ON")
    db.execute("pragma journal_mode=WAL")
    version = db.execute("pragma user_version").fetchone()[0]
    if version not in (0, VERSION):
        raise ValueError("Unsupported database version")
    db.executescript("""
    CREATE TABLE IF NOT EXISTS cooldown(until REAL);
    CREATE TABLE IF NOT EXISTS health (name TEXT PRIMARY KEY, at REAL, value REAL);
    CREATE TABLE IF NOT EXISTS requests (
        id INTEGER PRIMARY KEY, at REAL NOT NULL, provider TEXT, route TEXT, credits INTEGER, status TEXT);
    CREATE INDEX IF NOT EXISTS requests_at ON requests(at);
    CREATE TABLE IF NOT EXISTS response_meta (
        request INTEGER PRIMARY KEY, received REAL, http_date TEXT, cache_age TEXT);
    CREATE TABLE IF NOT EXISTS raw (
        request INTEGER PRIMARY KEY, at REAL, body BLOB);
    CREATE TABLE IF NOT EXISTS checkpoints (
        slot INTEGER, task TEXT, received REAL, provider TEXT, request INTEGER,
        rows_ok INTEGER, invalid INTEGER, missing INTEGER, PRIMARY KEY(slot,task));
    CREATE TABLE IF NOT EXISTS pools (
        pool TEXT PRIMARY KEY, base TEXT, quote TEXT, dex TEXT, created REAL,
        first_seen REAL, stratum TEXT, frame INTEGER, selected INTEGER, eligible_n INTEGER,
        pilot INTEGER);
    CREATE TABLE IF NOT EXISTS observations (
        slot INTEGER, pool TEXT, source TEXT, provider TEXT, received REAL, request INTEGER,
        schema_version INTEGER, liquidity REAL, price REAL, volume_h1 REAL, buys_h1 INTEGER,
        sells_h1 INTEGER, PRIMARY KEY(slot,pool,source));
    CREATE TABLE IF NOT EXISTS gaps (
        slot INTEGER, scope TEXT, reason TEXT, until_slot INTEGER, PRIMARY KEY(slot,scope,reason));
    CREATE TABLE IF NOT EXISTS stream (
        fingerprint TEXT PRIMARY KEY, channel TEXT, pool TEXT, event_at REAL, received REAL,
        schema_version INTEGER, request INTEGER, payload TEXT);
    CREATE TABLE IF NOT EXISTS collector_lease (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        owner TEXT NOT NULL,
        fencing_token INTEGER NOT NULL,
        leased_at REAL NOT NULL,
        expires_at REAL NOT NULL,
        active_from_slot INTEGER NOT NULL,
        updated_at REAL NOT NULL);
    CREATE TABLE IF NOT EXISTS credit_reconciliation (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at REAL NOT NULL,
        provider TEXT NOT NULL,
        local_reserved_31d INTEGER NOT NULL,
        local_consumed_200 INTEGER NOT NULL,
        local_uncertain INTEGER NOT NULL,
        vendor_total_monthly INTEGER,
        vendor_key_monthly INTEGER,
        vendor_remaining_monthly INTEGER,
        delta_reserved_vs_vendor INTEGER,
        note TEXT);
    CREATE INDEX IF NOT EXISTS credit_reconciliation_at ON credit_reconciliation(at);
    PRAGMA user_version=1;
    """)
    return db


def lease_allows(db, owner, slot):
    """Check whether this collector owns the fencing lease for the given slot.

    An uninitialized lease table permits 'local-mac' for backwards compatibility;
    once a lease row exists, only the named owner at or after active_from_slot may collect.
    """
    row = db.execute(
        "SELECT owner, fencing_token, active_from_slot FROM collector_lease WHERE id=1"
    ).fetchone()
    if row is None:
        return owner == "local-mac", None
    return (row["owner"] == owner and slot >= row["active_from_slot"]), dict(row)


def set_lease(db, owner, active_from_slot, now=None, fencing_token=None, ttl=0):
    now = time.time() if now is None else now
    with db:
        cur = db.execute(
            "SELECT fencing_token FROM collector_lease WHERE id=1"
        ).fetchone()
        token = (
            fencing_token
            if fencing_token is not None
            else ((cur["fencing_token"] + 1) if cur else 1)
        )
        db.execute(
            """
            INSERT INTO collector_lease
                (id, owner, fencing_token, leased_at, expires_at, active_from_slot, updated_at)
            VALUES (1, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                owner=excluded.owner,
                fencing_token=excluded.fencing_token,
                leased_at=excluded.leased_at,
                expires_at=excluded.expires_at,
                active_from_slot=excluded.active_from_slot,
                updated_at=excluded.updated_at
            """,
            (owner, token, now, now + ttl, active_from_slot, now),
        )
    return token


def record_credit_reconciliation(
    db,
    now,
    provider,
    vendor_total=None,
    vendor_key=None,
    vendor_remaining=None,
    note="headroom_check",
):
    cutoff = now - 31 * 86400
    row = db.execute(
        """
        SELECT
            coalesce(sum(credits), 0) AS reserved_31d,
            coalesce(sum(CASE WHEN status='200' THEN credits ELSE 0 END), 0) AS consumed_200,
            coalesce(sum(CASE WHEN status IN ('reserved','transport','expired_before_send') THEN credits ELSE 0 END), 0) AS uncertain
        FROM requests WHERE at>? AND provider=?
        """,
        (cutoff, provider),
    ).fetchone()
    reserved = row["reserved_31d"]
    consumed = row["consumed_200"]
    uncertain = row["uncertain"]
    delta = (reserved - vendor_total) if vendor_total is not None else None
    with db:
        db.execute(
            """
            INSERT INTO credit_reconciliation
                (at, provider, local_reserved_31d, local_consumed_200, local_uncertain,
                 vendor_total_monthly, vendor_key_monthly, vendor_remaining_monthly,
                 delta_reserved_vs_vendor, note)
            VALUES (?,?,?,?,?,?,?,?,?,?)
            """,
            (
                now,
                provider,
                reserved,
                consumed,
                uncertain,
                vendor_total,
                vendor_key,
                vendor_remaining,
                delta,
                note,
            ),
        )


class Budget(Exception):
    pass


class Pacing(Exception):
    pass


def reserve(db, route, provider, credits=1, now=None):
    if type(credits) is not int or credits <= 0:
        raise ValueError("Expected a positive credit reservation")
    now = time.time() if now is None else now
    midnight = int(now // 86400) * 86400
    # A rolling 31-day ceiling also covers non-calendar billing resets.
    daily = setting("DAILY_CREDITS", 1200, 0, 1000000)
    monthly = setting("MONTHLY_CREDITS", 30000, 0, 1000000)
    rpm = setting("PER_MINUTE", 10, 1, 30)
    with db:
        db.execute("begin immediate")
        used, today, recent, demo_month, demo_today = db.execute(
            """
            SELECT coalesce(sum(credits),0),coalesce(sum(credits) FILTER(WHERE at>=?),0),
                   count(*) FILTER(WHERE at>?),
                   coalesce(sum(credits) FILTER(WHERE provider='demo'),0),
                   coalesce(sum(credits) FILTER(WHERE provider='demo' AND at>=?),0)
            FROM requests WHERE at>?
        """,
            (midnight, now - 60, midnight, now - 31 * 86400),
        ).fetchone()
        if used + credits > monthly or today + credits > daily:
            raise Budget("Local allocation exhausted")
        if provider == "demo" and (
            demo_today + credits > 300 or demo_month + credits > 8000
        ):
            raise Budget("Demo allocation exhausted")
        if recent >= rpm:
            raise Pacing("Local minute limit")
        return db.execute(
            "INSERT INTO requests(at,provider,route,credits,status) VALUES(?,?,?,?,?)",
            (now, provider, route, credits, "reserved"),
        ).lastrowid


def prune(db, now):
    raw_cut = now - setting("RAW_HOURS", 6, 0, 24) * 3600
    cut = now - setting("DATA_HOURS", 24, 1, 24 * 365) * 3600
    with db:
        for table, column, limit in [
            ("raw", "at", raw_cut),
            ("stream", "received", min(now, max(cut, raw_cut))),
            ("response_meta", "received", cut),
            ("observations", "received", cut),
            ("pools", "first_seen", cut),
            ("checkpoints", "received", cut),
            ("gaps", "slot", cut),
            ("requests", "at", now - 32 * 86400),
            ("credit_reconciliation", "at", now - 32 * 86400),
        ]:
            db.execute(f"DELETE FROM {table} WHERE {column} < ?", (limit,))
    db.execute("pragma wal_checkpoint(truncate)")
    # Exports are daily partitions named for their earliest possible timestamp.
    for tmp in (PRIVATE / "parquet").glob("*.partial"):
        tmp.unlink()
    for logfile in PRIVATE.glob("*.log"):
        if logfile.stat().st_size > 2_000_000:
            logfile.write_bytes(b"")
    for audit in PRIVATE.glob("audit-*.json"):
        if audit.stat().st_mtime < cut:
            audit.unlink()
    for sql_dump in PRIVATE.glob("*.sql"):
        if sql_dump.stat().st_mtime < raw_cut:
            sql_dump.unlink()
    for part in (PRIVATE / "parquet").glob("*.parquet"):
        if int(part.stem) < cut:
            part.unlink()
