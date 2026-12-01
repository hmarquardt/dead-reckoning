"""Portable private Parquet partitions without a network-loaded DuckDB extension."""
import os

import duckdb

from .store import PRIVATE, log


def export(db):
    directory = PRIVATE / "parquet"
    directory.mkdir(mode=0o700,exist_ok=True)
    with duckdb.connect(":memory:") as analytics:
        analytics.execute("""CREATE TABLE observations (
            slot BIGINT,pool VARCHAR,source VARCHAR,provider VARCHAR,received DOUBLE,request BIGINT,
            schema_version INTEGER,liquidity DOUBLE,price DOUBLE,volume_h1 DOUBLE,
            buys_h1 BIGINT,sells_h1 BIGINT)""")
        days = db.execute("SELECT DISTINCT cast(received/86400 AS integer)*86400 FROM observations")
        for (day,) in days:
            rows = db.execute("SELECT * FROM observations WHERE received>=? AND received<? ORDER BY slot,pool,source",
                              (day,day+86400)).fetchall()
            analytics.execute("DELETE FROM observations")
            analytics.executemany("INSERT INTO observations VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",rows)
            temp = directory/f"{day}.partial"
            analytics.execute("COPY observations TO ? (FORMAT parquet, COMPRESSION zstd)",[str(temp)])
            os.replace(temp, directory/f"{day}.parquet")
            log("export",day=day,rows=len(rows))
