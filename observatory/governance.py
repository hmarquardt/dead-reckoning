"""Enforce local retention across the database, audit summaries and private exports."""

from .store import PRIVATE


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
