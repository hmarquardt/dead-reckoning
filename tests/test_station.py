from concurrent.futures import ThreadPoolExecutor

import duckdb
import httpx
import pytest

from observatory import api as transport
from observatory import export, store
from observatory.ingest import NET, ingest, parse, tick
from observatory.stream import persist

A, B, C = (s * 32 for s in "ABC")
NOW = 1800000000
SLOT = NOW // 900 * 900


def pool(address=A, liquidity="100", volume=None):
    def ref(id_):
        return {"data": {"id": id_}}

    return {
        "id": "solana_" + address,
        "type": "pool",
        "attributes": {
            "address": address,
            "pool_created_at": "2026-01-01T00:00:00Z",
            "reserve_in_usd": liquidity,
            "transactions": {"h1": {"buys": 0, "sells": 1}},
            "volume_usd": {"h1": volume},
        },
        "relationships": {
            "base_token": ref("solana_" + B),
            "quote_token": ref("solana_" + C),
            "dex": ref("dex"),
        },
    }


@pytest.fixture
def db(tmp_path, monkeypatch):
    monkeypatch.setattr(store, "PRIVATE", tmp_path)
    monkeypatch.setattr(export, "PRIVATE", tmp_path)
    monkeypatch.setenv("DR_PROVIDER", "public")
    monkeypatch.delenv("COINGECKO_API_KEY", raising=False)
    conn = store.connect(tmp_path / "test.db")
    yield conn
    conn.close()


def frame(db):
    rows = [pool(A, "0"), pool(B, "500"), pool(C, None)]
    ingest(db, SLOT, "discovery", "public", (1, NOW, {"data": rows + rows[:1]}))


def scalar(db, sql):
    return db.execute(sql).fetchone()[0]


def test_sampling_and_replay(db):
    frame(db)
    frame(db)
    assert scalar(db, "select count(*) from observations") == 3
    assert scalar(db, "select sum(selected) from pools") == 2
    assert scalar(db, "select eligible_n from pools where stratum='low'") == 2
    assert (
        scalar(db, "select count(*) from pools where stratum='unknown' and selected=1")
        == 1
    )
    assert scalar(db, "select count(*) from observations where volume_h1 is null") == 3


@pytest.mark.parametrize("bad", [-1, "NaN", float("inf"), {}, True])
def test_bad_schema(db, bad):
    rows = [pool(), pool(B, bad)]
    ingest(db, SLOT, "discovery", "pro", (1, NOW, {"data": rows}))
    assert scalar(db, "select invalid from checkpoints") == 1
    assert scalar(db, "select count(*) from observations") == 1


def test_identity_and_created_time():
    p = pool()
    p["id"] = "eth_" + A
    with pytest.raises(ValueError):
        parse(p, NOW)
    p = pool()
    p["attributes"]["pool_created_at"] = "2029-01-01T00:00:00Z"
    with pytest.raises(ValueError):
        parse(p, NOW)


def test_recovery_after_partial_write(db):
    db.execute("""CREATE TRIGGER crash BEFORE INSERT ON checkpoints BEGIN
                  SELECT raise(abort,'simulated crash'); END""")
    with pytest.raises(Exception, match="simulated crash"):
        frame(db)
    for table in ("pools", "raw", "observations", "checkpoints"):
        assert scalar(db, "select count(*) from " + table) == 0
    db.execute("DROP TRIGGER crash")
    frame(db)
    assert scalar(db, "select count(*) from observations") == 3


def test_restart_skips_success_and_retries_unfinished(db):
    class Mock:
        provider = "public"
        fail = True

        def __init__(self):
            self.db = db
            self.routes = []

        def fetch(self, route, path):
            self.routes.append(route)
            if route == "snapshot" and self.fail:
                raise transport.FetchError(503)
            return len(self.routes), NOW, {"data": [pool()]}

    api = Mock()
    assert not tick(api, NOW)
    api.fail = False
    assert tick(api, NOW)
    assert tick(api, NOW)
    assert api.routes == ["discovery", "snapshot", "snapshot"]
    assert scalar(db, "select count(*) from observations") == 2
    tick(api, NOW + 2700)
    assert scalar(db, "select count(*) from gaps where reason='missed_slots'") == 1


def test_missing_is_gap(db):
    frame(db)
    ingest(db, SLOT, "batch", "pro", (2, NOW, {"data": []}), {A})
    assert scalar(db, "select missing from checkpoints where task='batch'") == 1
    assert scalar(db, "select count(*) from observations where source='snapshot'") == 0


def test_credit_limits(db, monkeypatch):
    monkeypatch.setenv("DR_DAILY_CREDITS", "2")
    monkeypatch.setenv("DR_MONTHLY_CREDITS", "3")
    store.reserve(db, "r", "pro", 2, NOW)
    with pytest.raises(store.Budget):
        store.reserve(db, "r", "pro", 1, NOW)
    store.reserve(db, "r", "pro", 1, NOW + 86400)
    with pytest.raises(store.Budget):
        store.reserve(db, "r", "pro", 1, NOW + 2 * 86400)
    assert scalar(db, "select sum(credits) from requests") == 3


def test_concurrent_budget(db, tmp_path, monkeypatch):
    monkeypatch.setenv("DR_DAILY_CREDITS", "1")

    def spend(_):
        conn = store.connect(tmp_path / "test.db")
        try:
            store.reserve(conn, "request", "pro", now=NOW)
            return 1
        except store.Budget:
            return 0
        finally:
            conn.close()

    with ThreadPoolExecutor(2) as threads:
        assert sum(threads.map(spend, range(2))) == 1


def test_rate_window_persists(db, monkeypatch):
    monkeypatch.setenv("DR_PER_MINUTE", "1")
    store.reserve(db, "r", "pro", now=NOW)
    with pytest.raises(store.Pacing):
        store.reserve(db, "r", "pro", now=NOW + 59)
    store.reserve(db, "r", "pro", now=NOW + 60)


def test_retry_and_auth_isolation(db, monkeypatch):
    calls = []

    def server(req):
        calls.append(req)
        return httpx.Response(503 if len(calls) == 1 else 200, json={"data": []})

    monkeypatch.setenv("COINGECKO_API_KEY", "synthetic")
    api = transport.API(db)
    api.client.close()
    api.client = httpx.Client(transport=httpx.MockTransport(server))
    sleeps = []
    monkeypatch.setattr(transport.time, "sleep", sleeps.append)
    api.fetch("r", NET + "/new_pools")
    assert len(calls) == 2 and 1 <= sleeps[0] <= 2
    assert all("x-cg-pro-api-key" not in r.headers for r in calls)
    assert scalar(db, "select sum(credits) from requests") == 2


def test_retry_after(db):
    api = transport.API(db)
    api.client.close()
    api.client = httpx.Client(
        transport=httpx.MockTransport(
            lambda _: httpx.Response(429, headers={"Retry-After": "90"})
        )
    )
    with pytest.raises(transport.FetchError, match="429"):
        api.fetch("r", NET + "/new_pools")
    with pytest.raises(transport.FetchError, match="cooldown"):
        api.fetch("r", NET + "/new_pools")
    assert scalar(db, "select sum(credits) from requests") == 1


def test_stream_replay(db):
    msg = {"c": "G2", "n": "solana", "pa": A, "tx": "synthetic", "t": NOW * 1000}
    for _ in range(2):
        assert persist(db, 2, "OnchainTrade", A, msg, NOW)
    assert scalar(db, "select count(*) from stream") == 1
    assert not persist(db, 2, "OnchainPoolStats", A, msg, NOW)


def test_private_export_and_retention(db, tmp_path):
    frame(db)
    export.export(db)
    export.export(db)
    (path,) = (tmp_path / "parquet").glob("*.parquet")
    with duckdb.connect() as analytics:
        assert (
            analytics.execute(
                "select count(*) from read_parquet(?)", [str(path)]
            ).fetchone()[0]
            == 3
        )
    store.prune(db, NOW + 25 * 3600)
    assert not path.exists()
    for table in ("observations", "raw", "pools", "checkpoints"):
        assert scalar(db, "select count(*) from " + table) == 0


def test_scan_reports_rules_only():
    from ops.scan import findings

    fake = b"CG-" + b"x" * 26
    assert list(findings("example.py", fake)) == ["CoinGecko credential"]
    assert "private artifact path" in findings("example.parquet", b"demo")
    assert not list(findings(".env.example", b"COINGECKO_API_KEY=\nDR_PROVIDER=auto\n"))


def test_purge_preserves_meter(db, tmp_path, monkeypatch):
    from observatory import governance

    monkeypatch.setattr(governance, "PRIVATE", tmp_path)
    frame(db)
    store.reserve(db, "r", "pro", now=NOW)
    export.export(db)
    governance.erase_observations(db)
    assert scalar(db, "select count(*) from observations") == 0
    assert scalar(db, "select count(*) from requests") == 1
    assert not list((tmp_path / "parquet").glob("*"))


def test_nonpilot_sampling(db):
    from observatory.ingest import rank

    frame(db)
    block = SLOT // 900 // 16 + 1
    offset = int.from_bytes(rank(str(block))[:4], "big") % 16
    slot = (block * 16 + offset) * 900
    members = [pool("D" * 32, "0"), pool("E" * 32, "500"), pool("F" * 32, "1500")]
    ingest(db, slot, "discovery", "pro", (2, slot + 5, {"data": members}))
    assert scalar(db, "select sum(selected) from pools where pilot=0") == 2
    assert scalar(db, "select max(eligible_n) from pools where pilot=0") == 2


def test_expiry_once(db, tmp_path, monkeypatch):
    from observatory import governance

    monkeypatch.setattr(governance, "PRIVATE", tmp_path)
    frame(db)
    governance.expire_promotion(db, transport.EXPIRY - 1)
    assert scalar(db, "select count(*) from observations") == 3
    governance.expire_promotion(db, transport.EXPIRY)
    assert scalar(db, "select count(*) from observations") == 0
    frame(db)
    governance.expire_promotion(db, transport.EXPIRY + 1)
    assert scalar(db, "select count(*) from observations") == 3


def test_expired_promo_routes_to_demo(db, monkeypatch):
    monkeypatch.setattr(transport.time, "time", lambda: transport.EXPIRY + 1)
    monkeypatch.setenv("COINGECKO_API_KEY", "synthetic-pro")
    monkeypatch.setenv("COINGECKO_DEMO_API_KEY", "synthetic-demo")
    monkeypatch.setenv("DR_PROVIDER", "auto")
    api = transport.API(db)
    assert api.provider == "demo"
    calls = []

    def respond(req):
        calls.append(req)
        return httpx.Response(200, json={"data": []})

    api.client.close()
    api.client = httpx.Client(transport=httpx.MockTransport(respond))
    api.fetch("r", NET + "/new_pools")
    assert calls[0].url.host == "api.coingecko.com"
    assert calls[0].headers["x-cg-demo-api-key"] == "synthetic-demo"
    assert "x-cg-pro-api-key" not in calls[0].headers


def test_reopen_after_killed_writer(tmp_path):
    import subprocess
    import sys

    path = tmp_path / "crash.sqlite"
    # Exit inside an open SQL transaction, after a separately committed reservation.
    child = """
import os,sys
from observatory.store import connect,reserve
db=connect(sys.argv[1])
reserve(db,'snapshot','pro')
db.execute("INSERT INTO gaps VALUES(1,'test','partial',1)")
os._exit(19)
"""
    result = subprocess.run([sys.executable, "-c", child, str(path)], check=False)
    assert result.returncode == 19
    reopened = store.connect(path)
    assert scalar(reopened, "select count(*) from gaps") == 0
    assert scalar(reopened, "select sum(credits) from requests") == 1
    frame(reopened)
    reopened.close()
    reopened = store.connect(path)
    frame(reopened)
    assert scalar(reopened, "select count(*) from observations") == 3
    reopened.close()


def test_forecast_cutoff_and_reveal(db):
    from observatory.forecast import Challenge, as_of, commitment, verify_reveal

    frame(db)
    # A later receipt can belong to the same exchange sampling slot.
    ingest(db, SLOT, "batch", "pro", (2, NOW + 10, {"data": [pool(A, "987")]}), {A})
    challenge = Challenge("a" * 32, NOW + 125, 1, "distress")
    assert as_of(db, A, challenge).liquidity == 0
    assert as_of(db, A, Challenge("b" * 32, NOW + 119, 1, "distress")) is None
    args = (challenge, "baseline/1", 500000, "f" * 64, 1, NOW + 6)
    digest = commitment(*args)
    assert verify_reveal(digest, *args)
    assert not verify_reveal(
        digest, challenge, "baseline/1", 500001, "f" * 64, 1, NOW + 6
    )
    with pytest.raises(ValueError):
        commitment(challenge, "baseline/1", 500000, "f" * 64, 1, challenge.origin_utc)


def test_demo_allocation_counts_only_demo_within_shared_ceiling(db):
    store.reserve(db, "paid-audit", "pro", 400, NOW)
    store.reserve(db, "demo-window", "demo", 300, NOW)
    with pytest.raises(store.Budget, match="Demo allocation"):
        store.reserve(db, "demo-window", "demo", 1, NOW)
    with pytest.raises(ValueError):
        store.reserve(db, "demo-window", "demo", -1, NOW)


def test_depth_controls_backward_pagination_and_pnl(tmp_path, monkeypatch):
    import json

    from observatory import audit

    monkeypatch.setattr(audit, "PRIVATE", tmp_path)
    monkeypatch.setattr(audit.time, "time", lambda: NOW)
    calls = []

    class MockAPI:
        def fetch(self, route, path, params=None, tries=1):
            calls.append((route, path, params))
            if route == "control_ohlcv_walk":
                if len(calls) == 1:
                    candles = [[NOW - 86400, 1, 2, 1, 2, 10], [NOW, 2, 3, 2, 3, 20]]
                elif len(calls) == 2:
                    candles = [[NOW - 2 * 86400, 1, 2, 1, 2, 10]]
                else:
                    candles = []
                return (
                    len(calls),
                    NOW,
                    {"data": {"attributes": {"ohlcv_list": candles}}},
                )
            return len(calls), NOW, {"data": {"attributes": {"token_stats": [{}]}}}

    audit.depth_controls(MockAPI(), NET + "/pools/" + A)
    report = json.loads((tmp_path / "audit-depth.json").read_text())
    assert [p["count"] for p in report["ohlcv"]] == [2, 1, 0]
    assert all(p["overlap"] == 0 for p in report["ohlcv"])
    assert calls[1][2]["before_timestamp"] == NOW - 86400 - 1
    assert calls[2][2]["before_timestamp"] == NOW - 2 * 86400 - 1
    assert report["pnl"] == [
        {"page": 1, "status": 200, "items": 1},
        {"page": 2, "status": 200, "items": 1},
    ]


def test_cross_language_parity_fixtures():
    import json
    from pathlib import Path

    from observatory.ingest import rank

    fixture = json.loads(
        (Path(__file__).parent / "parity_fixtures.json").read_text(encoding="utf-8")
    )
    for key, expected_hex in fixture["rank_vectors"].items():
        assert rank(key).hex() == expected_hex
    for item in fixture["lotteries"]:
        block = item["block"]
        assert int.from_bytes(rank(str(block))[:4], "big") % 16 == item["offset"]
        assert (
            2 + int.from_bytes(rank(f"page/{block}")[:4], "big") % 9
            == item["supplemental_page"]
        )
    for entry in fixture["valid_pools"]:
        ident, strat, met = parse(entry["row"], fixture["now"])
        exp = entry["expected"]
        assert ident == (
            exp["identity"]["pool"],
            exp["identity"]["base"],
            exp["identity"]["quote"],
            exp["identity"]["dex"],
            exp["identity"]["created"],
        )
        assert strat == exp["stratum"]
        assert met == (
            exp["metrics"]["liquidity"],
            exp["metrics"]["price"],
            exp["metrics"]["volume_h1"],
            exp["metrics"]["buys_h1"],
            exp["metrics"]["sells_h1"],
        )
    for bad in fixture["invalid_pools"]:
        with pytest.raises((KeyError, TypeError, ValueError, AttributeError)):
            parse(bad, fixture["now"])
    sw = fixture["stratum_winner"]
    assert min(sw["members"], key=lambda p: rank(f"{sw['slot']}/{p}")) == sw["winner"]
    bt = fixture["batch_task"]
    assert "batch-" + rank(",".join(bt["pools"])).hex()[:16] == bt["task"]


def test_lease_fencing_and_migration_roundtrip(db, tmp_path):
    from observatory import migrate

    # Uninitialized lease allows local-mac, denies cloudflare-worker.
    assert store.lease_allows(db, "local-mac", SLOT)[0] is True
    assert store.lease_allows(db, "cloudflare-worker", SLOT)[0] is False

    frame(db)
    store.reserve(db, "discovery", "pro", 1, NOW)
    store.record_credit_reconciliation(db, NOW, "pro", 10, 10, 499990, "test")

    # Transfer lease to cloudflare-worker at next slot.
    tok = store.set_lease(db, "cloudflare-worker", SLOT + 900, now=NOW)
    assert tok == 1
    assert store.lease_allows(db, "local-mac", SLOT)[0] is False
    assert store.lease_allows(db, "cloudflare-worker", SLOT)[0] is False
    assert store.lease_allows(db, "cloudflare-worker", SLOT + 900)[0] is True

    # Export SQL and replay into a fresh SQLite DB using D1 migration schema.
    sql_path = tmp_path / "export.sql"
    migrate.export_d1_sql(db, sql_path, "cloudflare-worker", SLOT + 900, 2, now=NOW)

    import sqlite3

    target = sqlite3.connect(tmp_path / "target.sqlite")
    target.executescript(
        (store.ROOT / "worker/migrations/0001_init.sql").read_text(encoding="utf-8")
    )
    target.executescript(sql_path.read_text(encoding="utf-8"))
    target.row_factory = sqlite3.Row
    try:
        mismatches = migrate.compare_summaries(
            migrate.summarize_sqlite(db), migrate.summarize_sqlite(target)
        )
        assert mismatches == []
    finally:
        target.close()
