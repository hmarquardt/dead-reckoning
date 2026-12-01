"""Controlled migration, canonical state verification, and lease fencing for SQLite <-> D1."""

import argparse
import hashlib
import json
import subprocess
import time
from pathlib import Path

from .store import PRIVATE, connect, set_lease, utc

# Deterministic table specs: (table_name, columns, order_by, identity_cols)
TABLES = [
    ("cooldown", ["until"], "until", ["until"]),
    ("health", ["name", "at", "value"], "name", ["name"]),
    (
        "requests",
        ["id", "at", "provider", "route", "credits", "status"],
        "id",
        ["id"],
    ),
    (
        "response_meta",
        ["request", "received", "http_date", "cache_age"],
        "request",
        ["request"],
    ),
    ("raw", ["request", "at", "body"], "request", ["request"]),
    (
        "checkpoints",
        [
            "slot",
            "task",
            "received",
            "provider",
            "request",
            "rows_ok",
            "invalid",
            "missing",
        ],
        "slot, task",
        ["slot", "task"],
    ),
    (
        "pools",
        [
            "pool",
            "base",
            "quote",
            "dex",
            "created",
            "first_seen",
            "stratum",
            "frame",
            "selected",
            "eligible_n",
            "pilot",
        ],
        "pool",
        ["pool"],
    ),
    (
        "observations",
        [
            "slot",
            "pool",
            "source",
            "provider",
            "received",
            "request",
            "schema_version",
            "liquidity",
            "price",
            "volume_h1",
            "buys_h1",
            "sells_h1",
        ],
        "slot, pool, source",
        ["slot", "pool", "source"],
    ),
    (
        "gaps",
        ["slot", "scope", "reason", "until_slot"],
        "slot, scope, reason",
        ["slot", "scope", "reason"],
    ),
    (
        "stream",
        [
            "fingerprint",
            "channel",
            "pool",
            "event_at",
            "received",
            "schema_version",
            "request",
            "payload",
        ],
        "fingerprint",
        ["fingerprint"],
    ),
    (
        "credit_reconciliation",
        [
            "id",
            "at",
            "provider",
            "local_reserved_31d",
            "local_consumed_200",
            "local_uncertain",
            "vendor_total_monthly",
            "vendor_key_monthly",
            "vendor_remaining_monthly",
            "delta_reserved_vs_vendor",
            "note",
        ],
        "id",
        ["id"],
    ),
]


def _normalize_cell(val):
    if isinstance(val, (bytes, bytearray, memoryview)):
        return "hex:" + bytes(val).hex()
    if isinstance(val, float):
        r = round(val, 6)
        if r.is_integer() and abs(r) < 2**53:
            # Normalize whole-number floats (e.g. 500000.0 vs 500000) across SQLite and D1 JSON.
            return int(r)
        return r
    return val


def _hash_rows(rows):
    lines = [
        json.dumps(
            [_normalize_cell(v) for v in row],
            separators=(",", ":"),
            ensure_ascii=True,
        )
        for row in rows
    ]
    return hashlib.sha256("\n".join(lines).encode("utf-8")).hexdigest()


def summarize_rows_by_table(fetch_table):
    """Build non-sensitive counts, identity-set hashes, and canonical row hashes."""
    summary = {"tables": {}, "selected_pools_hash": None, "selected_pools_count": 0}
    for name, cols, order_by, id_cols in TABLES:
        rows = fetch_table(name, cols, order_by)
        id_idx = [cols.index(c) for c in id_cols]
        id_rows = [[r[i] for i in id_idx] for r in rows]
        summary["tables"][name] = {
            "count": len(rows),
            "identity_hash": _hash_rows(id_rows),
            "content_hash": _hash_rows(rows),
        }
        if name == "pools":
            sel_idx = cols.index("selected")
            pool_idx = cols.index("pool")
            selected = [[r[pool_idx]] for r in rows if r[sel_idx] == 1]
            summary["selected_pools_count"] = len(selected)
            summary["selected_pools_hash"] = _hash_rows(selected)
        if name == "checkpoints":
            slot_i, task_i, prov_i, ok_i, inv_i, mis_i = (
                cols.index(k)
                for k in ("slot", "task", "provider", "rows_ok", "invalid", "missing")
            )
            summary["checkpoints"] = [
                {
                    "slot": r[slot_i],
                    "slot_utc": utc(r[slot_i]),
                    "task": r[task_i],
                    "provider": r[prov_i],
                    "rows_ok": r[ok_i],
                    "invalid": r[inv_i],
                    "missing": r[mis_i],
                }
                for r in rows
            ]
    return summary


def summarize_sqlite(db):
    def fetch(name, cols, order_by):
        col_sql = ", ".join(cols)
        return [
            tuple(r)
            for r in db.execute(f"SELECT {col_sql} FROM {name} ORDER BY {order_by}")
        ]

    return summarize_rows_by_table(fetch)


def _sql_literal(value):
    if value is None:
        return "NULL"
    if isinstance(value, (bytes, bytearray, memoryview)):
        return "X'" + bytes(value).hex() + "'"
    if isinstance(value, bool):
        return "1" if value else "0"
    if isinstance(value, (int, float)):
        return repr(value)
    return "'" + str(value).replace("'", "''") + "'"


def export_d1_sql(
    db,
    out_path: Path,
    owner: str,
    active_from_slot: int,
    fencing_token: int,
    now: float | None = None,
):
    """Export all SQLite operational tables to a deterministic idempotent D1 SQL file."""
    now = time.time() if now is None else now
    db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    lines = [
        "-- Dead Reckoning D1 state transfer generated at " + utc(now),
        f"-- Authoritative owner: {owner}, active_from_slot: {active_from_slot} ({utc(active_from_slot)}), fencing_token: {fencing_token}",
    ]
    for name, cols, order_by, _ in TABLES:
        col_sql = ", ".join(cols)
        rows = db.execute(
            f"SELECT {col_sql} FROM {name} ORDER BY {order_by}"
        ).fetchall()
        for row in rows:
            vals = ", ".join(_sql_literal(v) for v in row)
            lines.append(f"INSERT OR REPLACE INTO {name} ({col_sql}) VALUES ({vals});")

    lines.append(
        "INSERT OR REPLACE INTO collector_lease "
        "(id, owner, fencing_token, leased_at, expires_at, active_from_slot, updated_at) "
        f"VALUES (1, {_sql_literal(owner)}, {int(fencing_token)}, {now!r}, {now!r}, {int(active_from_slot)}, {now!r});"
    )
    out_path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    out_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return len(lines)


def _wrangler_query_json(d1_name: str, sql: str, remote: bool = True):
    cmd = [
        "npx",
        "--no-install",
        "wrangler",
        "d1",
        "execute",
        d1_name,
        "--remote" if remote else "--local",
        "--json",
        "--command",
        sql,
    ]
    proc = subprocess.run(
        cmd,
        cwd=str(Path(__file__).resolve().parents[1] / "worker"),
        capture_output=True,
        text=True,
        check=True,
    )
    parsed = json.loads(proc.stdout)
    return parsed[0]["results"]


def summarize_d1(d1_name: str, remote: bool = True):
    def fetch(name, cols, order_by):
        col_sql = ", ".join(
            f"hex({c}) AS {c}" if (name == "raw" and c == "body") else c for c in cols
        )
        rows = _wrangler_query_json(
            d1_name, f"SELECT {col_sql} FROM {name} ORDER BY {order_by}", remote=remote
        )
        out = []
        for r in rows:
            vals = []
            for c in cols:
                v = r.get(c)
                if name == "raw" and c == "body" and isinstance(v, str):
                    v = bytes.fromhex(v)
                vals.append(v)
            out.append(tuple(vals))
        return out

    return summarize_rows_by_table(fetch)


def compare_summaries(local_summary, d1_summary):
    mismatches = []
    for name, _, _, _ in TABLES:
        loc = local_summary["tables"][name]
        rem = d1_summary["tables"][name]
        if loc != rem:
            mismatches.append({"table": name, "local": loc, "d1": rem})
    if local_summary["selected_pools_hash"] != d1_summary["selected_pools_hash"]:
        mismatches.append(
            {
                "field": "selected_pools_hash",
                "local": local_summary["selected_pools_hash"],
                "d1": d1_summary["selected_pools_hash"],
            }
        )
    if local_summary.get("checkpoints") != d1_summary.get("checkpoints"):
        mismatches.append({"field": "checkpoints"})
    return mismatches


def main():
    p = argparse.ArgumentParser(
        description="Dead Reckoning SQLite <-> D1 migration tool"
    )
    sub = p.add_subparsers(dest="cmd", required=True)

    sub.add_parser("verify-local")

    exp = sub.add_parser("export-sql")
    exp.add_argument("--out", default=str(PRIVATE / "d1-migration.sql"))
    exp.add_argument("--owner", required=True)
    exp.add_argument("--active-from-slot", type=int, required=True)
    exp.add_argument("--fencing-token", type=int, default=2)

    ver = sub.add_parser("verify-d1")
    ver.add_argument("--db", default="dead-reckoning-ingest")
    ver.add_argument("--local", action="store_true")

    fence = sub.add_parser("set-local-lease")
    fence.add_argument("--owner", required=True)
    fence.add_argument("--active-from-slot", type=int, required=True)
    fence.add_argument("--fencing-token", type=int, default=None)

    args = p.parse_args()
    db = connect()
    try:
        if args.cmd == "verify-local":
            print(json.dumps(summarize_sqlite(db), indent=2))
        elif args.cmd == "export-sql":
            n = export_d1_sql(
                db,
                Path(args.out),
                owner=args.owner,
                active_from_slot=args.active_from_slot,
                fencing_token=args.fencing_token,
            )
            print(
                json.dumps(
                    {
                        "event": "d1_sql_exported",
                        "lines": n,
                        "owner": args.owner,
                        "active_from_slot": args.active_from_slot,
                        "active_from_slot_utc": utc(args.active_from_slot),
                        "fencing_token": args.fencing_token,
                    }
                )
            )
        elif args.cmd == "verify-d1":
            loc = summarize_sqlite(db)
            rem = summarize_d1(args.db, remote=not args.local)
            mismatches = compare_summaries(loc, rem)
            print(
                json.dumps(
                    {
                        "match": len(mismatches) == 0,
                        "mismatches": mismatches,
                        "local_tables": loc["tables"],
                        "d1_tables": rem["tables"],
                        "selected_pools_count": rem["selected_pools_count"],
                        "selected_pools_hash": rem["selected_pools_hash"],
                    },
                    indent=2,
                )
            )
            if mismatches:
                raise SystemExit(1)
        elif args.cmd == "set-local-lease":
            token = set_lease(
                db,
                owner=args.owner,
                active_from_slot=args.active_from_slot,
                fencing_token=args.fencing_token,
            )
            print(
                json.dumps(
                    {
                        "event": "local_lease_updated",
                        "owner": args.owner,
                        "fencing_token": token,
                        "active_from_slot": args.active_from_slot,
                        "active_from_slot_utc": utc(args.active_from_slot),
                    }
                )
            )
    finally:
        db.close()


if __name__ == "__main__":
    main()
