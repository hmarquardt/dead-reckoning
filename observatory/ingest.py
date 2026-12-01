import hashlib
import json
import math
import re
import time
import zlib
from collections import defaultdict
from datetime import datetime

from .api import FetchError
from .store import SLOT, VERSION, Budget, log, setting

NET = "/onchain/networks/solana"
ADDRESS = re.compile(r"[1-9A-HJ-NP-Za-km-z]{32,44}\Z")


def numeric(value):
    if value is None:
        return None
    if isinstance(value, bool):
        raise TypeError
    n = float(value)
    if not math.isfinite(n) or n < 0:
        raise ValueError
    return n


def parse(row, received):
    attr, rel = row["attributes"], row["relationships"]
    pool = attr["address"]
    ids = [rel[k]["data"]["id"] for k in ("base_token", "quote_token")]
    if (
        row["type"] != "pool"
        or row["id"] != "solana_" + pool
        or not ADDRESS.fullmatch(pool)
        or any(not x.startswith("solana_") or not ADDRESS.fullmatch(x[7:]) for x in ids)
    ):
        raise ValueError
    created = attr.get("pool_created_at")
    if created:
        dt = datetime.fromisoformat(created)
        if dt.tzinfo is None or dt.timestamp() > received + 60:
            raise ValueError
        created = dt.timestamp()
    liquidity = numeric(attr["reserve_in_usd"])
    stratum = (
        "unknown"
        if liquidity is None
        else "low"
        if liquidity < 1000
        else "mid"
        if liquidity < 10000
        else "high"
    )
    trades = (attr.get("transactions") or {}).get("h1") or {}
    counts = [trades.get(k) for k in ("buys", "sells")]
    if any(x is not None and (type(x) is not int or x < 0) for x in counts):
        raise ValueError
    metrics = (
        liquidity,
        numeric(attr.get("base_token_price_usd")),
        numeric((attr.get("volume_usd") or {}).get("h1")),
        *counts,
    )
    identity = (pool, ids[0][7:], ids[1][7:], rel["dex"]["data"]["id"], created)
    return identity, stratum, metrics


def rank(value):
    return hashlib.sha256(("DR-frame-v1/" + value).encode()).digest()


def gap(db, slot, scope, reason, end=None):
    db.execute(
        "INSERT OR IGNORE INTO gaps VALUES(?,?,?,?)",
        (slot, scope, str(reason), end or slot),
    )


def ingest(db, slot, task, provider, result, expected=None):
    request, received, body = result
    rows = body.get("data")
    if not isinstance(rows, list):
        raise FetchError("missing_data_array")
    source = task if expected is None else "snapshot"
    parsed, invalid = {}, 0
    for row in rows:
        try:
            identity, stratum, values = parse(row, received)
            if expected is not None and identity[0] not in expected:
                raise ValueError
            parsed[identity[0]] = identity, stratum, values
        except (KeyError, TypeError, ValueError, AttributeError, OverflowError):
            invalid += 1
    if rows and not parsed:
        raise FetchError("invalid_pool_schema")
    with db:
        if db.execute(
            "SELECT 1 FROM checkpoints WHERE slot=? AND task=?", (slot, task)
        ).fetchone():
            return
        if setting("RAW_HOURS", 6, 0, 24):
            db.execute(
                "INSERT INTO raw VALUES(?,?,?)",
                (request, received, zlib.compress(json.dumps(body).encode())),
            )
        groups = defaultdict(list)
        for pool, (identity, stratum, values) in parsed.items():
            if (
                expected is None
                and not db.execute(
                    "SELECT 1 FROM pools WHERE pool=?", (pool,)
                ).fetchone()
            ):
                groups[stratum].append(identity)
            db.execute(
                "INSERT INTO observations VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING",
                (slot, pool, source, provider, received, request, VERSION, *values),
            )
        block, offset = divmod(slot // SLOT, 16)
        pilot = not db.execute(
            "SELECT 1 FROM checkpoints WHERE task='discovery' LIMIT 1"
        ).fetchone()
        sample = pilot or offset == int.from_bytes(rank(str(block))[:4], "big") % 16
        quota = setting("STRATUM_QUOTA", 1, 1, 4)
        max_monitored = setting("MAX_MONITORED_POOLS", 100, 1, 500)
        active_selected = (
            db.execute(
                "SELECT count(*) FROM pools WHERE selected=1 AND first_seen>=?",
                (slot - 96 * 3600,),
            ).fetchone()[0]
            or 0
        )
        remaining_slots = max(0, max_monitored - active_selected)
        for stratum in sorted(groups):
            members = groups[stratum]
            ranked = sorted(members, key=lambda x: rank(f"{slot}/{x[0]}"))
            winners = set()
            if sample and remaining_slots > 0:
                take = min(quota, len(ranked), remaining_slots)
                winners = {m[0] for m in ranked[:take]}
                remaining_slots -= len(winners)
            for identity in members:
                db.execute(
                    "INSERT INTO pools VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                    (
                        *identity,
                        received,
                        stratum,
                        slot,
                        int(identity[0] in winners),
                        len(members),
                        int(pilot),
                    ),
                )
        if task == "discovery":
            db.execute(
                "INSERT OR REPLACE INTO health VALUES('discovery',?,?)",
                (received, slot),
            )
        missing = set(expected or ()) - parsed.keys()
        for pool in missing:
            gap(db, slot, pool, "omitted_from_batch")
        if invalid or not rows:
            gap(db, slot, task, "invalid_rows" if invalid else "empty_response")
        db.execute(
            "INSERT INTO checkpoints VALUES(?,?,?,?,?,?,?,?)",
            (
                slot,
                task,
                received,
                provider,
                request,
                len(parsed),
                invalid,
                len(missing),
            ),
        )
    log(
        "checkpoint",
        task=task,
        slot=slot,
        rows=len(parsed),
        invalid=invalid,
        missing=len(missing),
    )


def tick(api, now=None):
    db = api.db
    now = time.time() if now is None else now
    slot = int(now) // SLOT * SLOT
    last = db.execute(
        "SELECT max(value) FROM health WHERE name='discovery'"
    ).fetchone()[0]
    if last is not None and slot - last > SLOT:
        with db:
            gap(db, last + SLOT, "station", "missed_slots", slot - SLOT)
    completed = {
        r[0] for r in db.execute("SELECT task FROM checkpoints WHERE slot=?", (slot,))
    }
    healthy = True

    def collect(task, path, expected=None, params=None):
        nonlocal healthy
        if task in completed:
            return
        try:
            route = "discovery" if expected is None else "snapshot"
            result = (
                api.fetch(route, path, params) if params else api.fetch(route, path)
            )
            ingest(db, slot, task, api.provider, result, expected)
        except (FetchError, Budget) as exc:
            healthy = False
            with db:
                gap(db, slot, task, str(exc))
            log("gap", task=task, reason=str(exc))

    collect("discovery", NET + "/new_pools")
    block, offset = divmod(slot // SLOT, 16)
    if (
        api.provider == "pro"
        and offset == int.from_bytes(rank(str(block))[:4], "big") % 16
    ):
        page = 2 + int.from_bytes(rank(f"page/{block}")[:4], "big") % 9
        collect(f"discovery-page-{page}", NET + "/new_pools", params={"page": page})
    pools = [
        r[0]
        for r in db.execute(
            """
        SELECT pool FROM pools WHERE selected=1 AND first_seen>=? AND frame<=? ORDER BY pool
    """,
            (slot - 96 * 3600, slot),
        )
    ]
    for i in range(0, len(pools), 20):
        batch = pools[i : i + 20]
        # Key identifies membership even when retrying a partially completed slot.
        task = "batch-" + rank(",".join(batch)).hex()[:16]
        collect(task, NET + "/pools/multi/" + ",".join(batch), set(batch))
    return healthy
