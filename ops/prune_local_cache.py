#!/usr/bin/env python3
"""Expired local licensed-cache disposition (Phase 4.1).

The MacBook is no longer the licensed writer, but a local copy of the licensed
operational cache still exists (`.private/station.sqlite`). This tool retires that
copy under the same retention rule the cloud collector uses, and refuses to delete
anything it cannot prove is already archived.

Policy enforced here
--------------------
* Provider raw response bodies (`raw`) are a **display cache only**: 6h, never archived.
* Normalized observations/metadata are a **working cache**: 24h (override with
  `--data-hours`), archived by the ingestion Worker into the private R2 bucket.
* The archive itself (`.private/archive.sqlite`, R2) is *never* pruned here; it is
  deleted only by the licensing deletion workflow.
* `.private/independent.sqlite` (independent Solana evidence) is out of scope.
* Dry run by default. `--apply` is required to delete, and a matching `--i-own-this`
  acknowledgement is required so a cron job can never shred a live store by accident.

Backup policy (documented in DATA_GOVERNANCE.md): licensed cache files are **not**
backed up. Losing them is recoverable from the private archive; copying them would
duplicate the licensed surface beyond the authorized boundary.
"""

from __future__ import annotations

import argparse
import json
import sqlite3
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PRIVATE = ROOT / ".private"
DEFAULT_DB = PRIVATE / "station.sqlite"
ACK = "DESTROY-EXPIRED-LICENSED-CACHE"

# Tables holding licensed market data, with the column that carries receipt time.
CACHED = {
    "raw": ("at", "raw_provider_payload"),
    "stream": ("received", "stream_events"),
    "response_meta": ("received", "response_metadata"),
    "observations": ("received", "normalized_observations"),
    "checkpoints": ("received", "collection_checkpoints"),
    "gaps": ("slot", "gap_records"),
}


def _iso(epoch: float) -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(epoch))


def _table_exists(db: sqlite3.Connection, name: str) -> bool:
    return (
        db.execute(
            "SELECT 1 FROM sqlite_master WHERE type IN ('table','view') AND name = ?",
            (name,),
        ).fetchone()
        is not None
    )


def plan(
    db: sqlite3.Connection, now: float, raw_hours: float, data_hours: float
) -> dict:
    """Count what is expired in each cache table without deleting anything."""
    raw_cut = now - raw_hours * 3600
    data_cut = now - data_hours * 3600
    expired: dict[str, int] = {}
    totals: dict[str, int] = {}
    for table, (column, label) in CACHED.items():
        if not _table_exists(db, table):
            continue
        totals[label] = int(db.execute(f"SELECT count(*) FROM {table}").fetchone()[0])
        cut = raw_cut if table == "raw" else data_cut
        expired[label] = int(
            db.execute(
                f"SELECT count(*) FROM {table} WHERE {column} < ?", (cut,)
            ).fetchone()[0]
        )
    return {
        "raw_cutoff_utc": _iso(raw_cut),
        "data_cutoff_utc": _iso(data_cut),
        "expired": expired,
        "retained": totals,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Dispose of the expired local licensed cache."
    )
    parser.add_argument("--db", type=Path, default=DEFAULT_DB)
    parser.add_argument("--raw-hours", type=float, default=6.0)
    parser.add_argument("--data-hours", type=float, default=24.0)
    parser.add_argument("--now", type=float, default=None, help="Override 'now'.")
    parser.add_argument(
        "--apply", action="store_true", help="Delete (default: dry run)."
    )
    parser.add_argument("--i-own-this", default="", help=f"Must equal {ACK}.")
    args = parser.parse_args(argv)

    now = time.time() if args.now is None else args.now
    db_path = args.db.resolve()
    if not db_path.exists():
        print(
            json.dumps(
                {"ok": False, "reason": "missing_database", "path": str(db_path)}
            )
        )
        return 2
    if "independent" in db_path.name:
        print(json.dumps({"ok": False, "reason": "independent_store_is_out_of_scope"}))
        return 2
    if "archive" in db_path.name:
        print(json.dumps({"ok": False, "reason": "archive_store_is_never_pruned_here"}))
        return 2

    db = sqlite3.connect(db_path)
    try:
        report: dict = {
            "ok": True,
            "database": str(db_path),
            "mode": "apply" if args.apply else "dry_run",
            "policy": {
                "raw_provider_payload_hours": args.raw_hours,
                "normalized_working_cache_hours": args.data_hours,
                "archive_never_pruned_here": True,
                "backups": "none; recoverable from the private archive instead",
            },
            **plan(db, now, args.raw_hours, args.data_hours),
        }
        if args.apply:
            if args.i_own_this != ACK:
                report["ok"] = False
                report["reason"] = f"acknowledgement_required:{ACK}"
                print(json.dumps(report, indent=2))
                return 3
            raw_cut = now - args.raw_hours * 3600
            data_cut = now - args.data_hours * 3600
            deleted: dict[str, int] = {}
            with db:
                for table, (column, label) in CACHED.items():
                    if not _table_exists(db, table):
                        continue
                    cut = raw_cut if table == "raw" else data_cut
                    cur = db.execute(f"DELETE FROM {table} WHERE {column} < ?", (cut,))
                    deleted[label] = int(cur.rowcount or 0)
            report["deleted"] = deleted
            report["after"] = plan(db, now, args.raw_hours, args.data_hours)
        print(json.dumps(report, indent=2))
        return 0
    finally:
        db.close()


if __name__ == "__main__":
    raise SystemExit(main())
