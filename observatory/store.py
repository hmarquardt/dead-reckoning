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
    PRAGMA user_version=1;
    """)
    return db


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
    for part in (PRIVATE / "parquet").glob("*.parquet"):
        if int(part.stem) < cut:
            part.unlink()
