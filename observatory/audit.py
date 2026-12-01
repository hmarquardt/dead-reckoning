"""Sequential audit, one attempt per probe. Persist only schema and coverage summaries."""

import json
import time
from datetime import datetime

from .api import FetchError
from .ingest import ADDRESS, NET
from .store import PRIVATE, Budget, log, utc
from .stream import CHANNELS, listen


def span(rows, get):
    stamps = []
    for row in rows:
        v = get(row)
        if isinstance(v, str):
            v = datetime.fromisoformat(v).timestamp()
        if isinstance(v, (int, float)):
            stamps.append(v)
    return [utc(min(stamps)), utc(max(stamps))] if stamps else []


def shape(body):
    data = body.get("data")
    rows = data if isinstance(data, list) else [data] if isinstance(data, dict) else []
    first = rows[0] if rows else {}
    attr = first.get("attributes", {})
    info = {"top": sorted(body), "count": len(rows), "attributes": sorted(attr)}
    for key in ("ohlcv_list", "token_holders_list", "holders", "traders", "tokens"):
        if key in attr and isinstance(attr[key], list):
            vals = attr[key]
            info.update(items=len(vals), collection=key)
            if vals:
                info["item_shape"] = (
                    sorted(vals[0]) if isinstance(vals[0], dict) else len(vals[0])
                )
            if key in ("ohlcv_list", "token_holders_list"):
                info["time_range"] = span(vals, lambda x: x[0])
    if "block_timestamp" in attr:
        info["time_range"] = span(
            rows, lambda x: x["attributes"].get("block_timestamp")
        )
    return info


def audit(api):
    start = time.time()
    report = {"provider": api.provider, "started": utc(start), "probes": {}}
    probes = report["probes"]
    dest = PRIVATE / f"audit-{api.provider}.json"

    def probe(name, path, params=None):
        if api.provider == "public":
            time.sleep(13)
        try:
            request, received, body = api.fetch("audit_" + name, path, params, tries=1)
            probes[name] = dict(
                status=200, received=utc(received), request=request, **shape(body)
            )
            return body
        except (FetchError, Budget) as exc:
            probes[name] = {"status": str(exc)}
            return {}
        finally:
            dest.write_text(json.dumps(report, indent=2))

    def usage(tag):
        body = probe(tag, "/key")
        return {
            k: v
            for k, v in body.items()
            if k
            in {
                "plan",
                "rate_limit_request_per_minute",
                "monthly_call_credit",
                "current_remaining_monthly_calls",
                "current_total_monthly_calls",
                "api_key_current_total_monthly_calls",
            }
        }

    if api.provider == "pro":
        report["account_before"] = usage("usage_before")
        if report["account_before"].get("current_remaining_monthly_calls", 0) < 1200:
            raise SystemExit("Audit stopped at account headroom guard")
    pools = probe("new_1", NET + "/new_pools").get("data", [])
    second = probe("new_2", NET + "/new_pools", {"page": 2}).get("data", [])
    report["new_page_overlap"] = len(
        {x["id"] for x in pools} & {x["id"] for x in second}
    )
    trending = probe("trending", NET + "/trending_pools").get("data", [])
    filtered = probe(
        "quiet_filter",
        "/onchain/pools/megafilter",
        {
            "networks": "solana",
            "pool_created_hour_min": 168,
            "tx_count_duration": "24h",
            "tx_count_max": 0,
            "sort": "h24_tx_count_asc",
        },
    ).get("data", [])
    if filtered:
        quiet = filtered[0]["attributes"]["address"]
        probe("quiet_pool_lookup", NET + "/pools/" + quiet)
        probe("quiet_pool_trades", NET + "/pools/" + quiet + "/trades")
    # Select an established comparator for historical reach.
    stable = probe(
        "control_frame",
        NET + "/tokens/So11111111111111111111111111111111111111112/pools",
    ).get("data", [])
    candidates = stable or trending or pools
    if not candidates:
        raise SystemExit("No valid audit fixture; see private report")
    control = min(
        candidates, key=lambda x: x["attributes"].get("pool_created_at") or "9999"
    )
    pool = control["attributes"]["address"]
    mint = (trending or candidates)[0]["relationships"]["base_token"]["data"][
        "id"
    ].removeprefix("solana_")
    if not ADDRESS.fullmatch(pool) or not ADDRESS.fullmatch(mint):
        raise ValueError("Invalid fixture")
    pool_path, token_path = NET + "/pools/" + pool, NET + "/tokens/" + mint
    probe("pool_info", pool_path + "/info")
    probe("token_info", token_path + "/info")
    now = int(time.time()) - 60
    for days in (0, 30, 180, 365, 730):
        probe(
            f"ohlcv_{days}d",
            pool_path + "/ohlcv/day",
            {"before_timestamp": now - days * 86400, "limit": 3},
        )
    for days in (7, "max"):
        probe(f"holders_{days}", token_path + "/holders_chart", {"days": days})
    probe("top_holders", token_path + "/top_holders", {"holders": 3})
    probe("top_traders", token_path + "/top_traders", {"traders": 3})
    recent = probe("recent_trades", pool_path + "/trades").get("data", [])
    # Read-only public example address from the vendor's Solana traders documentation.
    wallet = recent[0]["attributes"].get("tx_from_address") if recent else None
    if not wallet or not ADDRESS.fullmatch(wallet):
        wallet = "9PHm2cYU8DhwBrbRsqqAjhW9uXVrNR1RaLsvo9oGVeaq"
    probe(
        "wallet_pnl",
        "/onchain/wallets/" + wallet + "/pnl",
        {"networks": "solana", "per_page": 1},
    )
    for days in (1, 30, 365):
        end = now - (days - 1) * 86400
        params = {"from": end - 86400, "to": end, "per_page": 2}
        body = probe(f"trades_{days}d", pool_path + "/trades/range", params)
        cursor = (body.get("meta") or {}).get("next_cursor")
        if days == 1 and cursor:
            page = probe(
                "trades_cursor",
                pool_path + "/trades/range",
                {**params, "cursor": cursor},
            )
            probes["trades_cursor"]["overlap"] = len(
                {x["id"] for x in body["data"]}
                & {x["id"] for x in page.get("data", [])}
            )
    for channel in CHANNELS:
        probes[channel] = listen(api, channel, pool, 8)
    if api.provider == "pro":
        report["account_after"] = usage("usage_after")
    report["finished"] = utc(time.time())
    dest.write_text(json.dumps(report, indent=2))
    log("audit_finished", provider=api.provider, probes=len(probes))


def controls(api):
    """Fixed independent fixtures for depth and failed-project coverage."""
    if api.provider != "pro":
        raise SystemExit("Control audit requires the authenticated provider")
    api.check_headroom()
    old_pool = NET + "/pools/58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2"
    cash = NET + "/tokens/CASHVDm2wsJXfhj6VWxb7GiMdoLc17Du7paH4bNr5woT"
    checks = [
        ("new_page_11", NET + "/new_pools", {"page": 11}),
        (
            "megafilter_page_2",
            "/onchain/pools/megafilter",
            {"networks": "solana", "page": 2},
        ),
        ("cashio_metadata", cash + "/info", {}),
        ("cashio_pools", cash + "/pools", {}),
        (
            "legacy_2022",
            old_pool + "/ohlcv/day",
            {"limit": 3, "before_timestamp": 1672531199},
        ),
        (
            "legacy_2024",
            old_pool + "/ohlcv/day",
            {"limit": 3, "before_timestamp": 1735689599},
        ),
    ]
    report = {}
    for name, path, params in checks:
        try:
            _, at, body = api.fetch("control_" + name, path, params, tries=1)
            report[name] = dict(status=200, received=utc(at), **shape(body))
        except FetchError as exc:
            report[name] = {"status": str(exc)}
    (PRIVATE / "audit-controls.json").write_text(json.dumps(report, indent=2))
    depth_controls(api, old_pool)
    meter(api)


def meter(api):
    """Measure the immediate meter increment of two reads, then a REST request plus a read."""

    def reading():
        _, at, body = api.fetch("meter_read", "/key", tries=1)
        return {
            "received": utc(at),
            "account": body.get("current_total_monthly_calls"),
            "key": body.get("api_key_current_total_monthly_calls"),
            "remaining": body.get("current_remaining_monthly_calls"),
        }

    before, baseline = reading(), reading()
    api.fetch("meter_discovery", NET + "/new_pools", tries=1)
    after = reading()
    (PRIVATE / "audit-meter.json").write_text(
        json.dumps([before, baseline, after], indent=2)
    )


def depth_controls(api, old_pool):
    """Walk bounded pages on a fixed pool; record coverage, never the candle values."""
    pages = []
    prior = set()
    before = int(time.time())
    for page in range(1, 7):
        try:
            _, at, body = api.fetch(
                "control_ohlcv_walk",
                old_pool + "/ohlcv/day",
                {"before_timestamp": before, "limit": 180},
                tries=1,
            )
        except FetchError as exc:
            pages.append({"page": page, "status": str(exc)})
            break
        candles = body["data"]["attributes"]["ohlcv_list"]
        stamps = {row[0] for row in candles}
        pages.append(
            {
                "page": page,
                "status": 200,
                "received": utc(at),
                "count": len(candles),
                "time_range": span(candles, lambda x: x[0]),
                "overlap": len(stamps & prior),
            }
        )
        if not stamps or min(stamps) >= before:
            break
        before = min(stamps) - 1
        prior.update(stamps)
    wallet_pages = []
    wallet = "/onchain/wallets/9PHm2cYU8DhwBrbRsqqAjhW9uXVrNR1RaLsvo9oGVeaq/pnl"
    for page in (1, 2):
        try:
            _, _, body = api.fetch(
                "control_pnl_page",
                wallet,
                {"networks": "solana", "per_page": 1, "page": page},
                tries=1,
            )
            records = body["data"]["attributes"]["token_stats"]
            wallet_pages.append({"page": page, "status": 200, "items": len(records)})
        except FetchError as exc:
            wallet_pages.append({"page": page, "status": str(exc)})
    (PRIVATE / "audit-depth.json").write_text(
        json.dumps({"ohlcv": pages, "pnl": wallet_pages}, indent=2)
    )
