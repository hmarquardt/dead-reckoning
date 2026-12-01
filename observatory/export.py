"""Portable private Parquet partitions without a network-loaded DuckDB extension."""

import os

import duckdb

from .store import PRIVATE, log


def export(db):
    directory = PRIVATE / "parquet"
    directory.mkdir(mode=0o700, exist_ok=True)
    with duckdb.connect(":memory:") as analytics:
        analytics.execute("""CREATE TABLE observations (
            slot BIGINT,pool VARCHAR,source VARCHAR,provider VARCHAR,received DOUBLE,request BIGINT,
            schema_version INTEGER,liquidity DOUBLE,price DOUBLE,volume_h1 DOUBLE,
            buys_h1 BIGINT,sells_h1 BIGINT, base VARCHAR, quote VARCHAR, dex VARCHAR,
            pool_created_at DOUBLE,first_seen DOUBLE,stratum VARCHAR,enrollment_frame BIGINT,
            selected INTEGER,eligible_n INTEGER,pilot INTEGER)""")
        days = db.execute(
            "SELECT DISTINCT cast(received/86400 AS integer)*86400 FROM observations"
        )
        for (day,) in days:
            rows = db.execute(
                """SELECT o.*,p.base,p.quote,p.dex,p.created,p.first_seen,p.stratum,
                              p.frame,p.selected,p.eligible_n,p.pilot FROM observations o
                              LEFT JOIN pools p USING(pool) WHERE received>=? AND received<?
                              ORDER BY o.slot,o.pool,o.source""",
                (day, day + 86400),
            ).fetchall()
            analytics.execute("DELETE FROM observations")
            analytics.executemany(
                "INSERT INTO observations VALUES(" + ",".join(["?"] * 22) + ")", rows
            )
            temp = directory / f"{day}.partial"
            analytics.execute(
                "COPY observations TO ? (FORMAT parquet, COMPRESSION zstd)", [str(temp)]
            )
            os.replace(temp, directory / f"{day}.parquet")
            log("export", day=day, rows=len(rows))
