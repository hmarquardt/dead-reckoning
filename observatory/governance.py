"""Enforce local retention across the database, audit summaries and private exports."""
from .store import PRIVATE


def erase_observations(db):
    with db:
        for table in ("observations","pools","raw","stream","checkpoints","gaps","health"):
            db.execute(f"DELETE FROM {table}")
    db.execute("PRAGMA wal_checkpoint(truncate)")
    db.execute("VACUUM")
    db.execute("PRAGMA wal_checkpoint(truncate)")
    for directory,pattern in [(PRIVATE,"audit-*.json"),(PRIVATE/"parquet","*.parquet"),
                              (PRIVATE/"parquet","*.partial")]:
        for file in directory.glob(pattern):
            file.unlink()
