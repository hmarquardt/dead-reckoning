"""Direct Solana mainnet PumpSwap AMM independent observation pipeline.

Provenance:
  - Strictly `independently_sourced_evidence` obtained directly from finalized Solana JSON-RPC
    with ZERO dependency on CoinGecko pool/token lists or USD valuations.
  - Native token vault reserves (e.g., wSOL / base tokens) are NEVER described as USD liquidity
    without an independently authorized valuation source.
  - Stored in physically isolated `.private/independent.sqlite` separate from licensed CoinGecko state.
"""

import argparse
import base64
import json
import os
import sqlite3
import struct
import time
from dataclasses import dataclass
from pathlib import Path

import httpx

from .governance import ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE
from .identity import classify_quote_asset
from .store import PRIVATE, SLOT, utc

PUMPSWAP_PROGRAM_ID = "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA"
PUMPSWAP_POOL_DISCRIMINATOR = bytes.fromhex("f19a6d0411b16dbc")
SOLANA_MAINNET_RPC = "https://api.mainnet-beta.solana.com"

_B58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"


def b58encode(data: bytes) -> str:
    n = int.from_bytes(data, "big")
    out = []
    while n > 0:
        n, r = divmod(n, 58)
        out.append(_B58_ALPHABET[r])
    for byte in data:
        if byte == 0:
            out.append("1")
        else:
            break
    return "".join(reversed(out))


@dataclass(frozen=True)
class PumpSwapPoolAccount:
    pool: str
    pool_bump: int
    index: int
    creator: str
    base_mint: str
    quote_mint: str
    lp_mint: str
    base_vault: str
    quote_vault: str
    lp_supply: int


def decode_pumpswap_pool_account(
    pool_address: str, base64_data: str
) -> PumpSwapPoolAccount:
    """Decode finalized PumpSwap Anchor Pool binary account (>=211 bytes)."""
    raw = base64.b64decode(base64_data)
    if len(raw) < 211:
        raise ValueError(f"PumpSwap Pool account too short: {len(raw)} bytes")
    if raw[:8] != PUMPSWAP_POOL_DISCRIMINATOR:
        raise ValueError(f"Unexpected PumpSwap discriminator: {raw[:8].hex()}")
    pool_bump = raw[8]
    index = struct.unpack_from("<H", raw, 9)[0]
    creator = b58encode(raw[11:43])
    base_mint = b58encode(raw[43:75])
    quote_mint = b58encode(raw[75:107])
    lp_mint = b58encode(raw[107:139])
    base_vault = b58encode(raw[139:171])
    quote_vault = b58encode(raw[171:203])
    lp_supply = struct.unpack_from("<Q", raw, 203)[0]
    return PumpSwapPoolAccount(
        pool=pool_address,
        pool_bump=pool_bump,
        index=index,
        creator=creator,
        base_mint=base_mint,
        quote_mint=quote_mint,
        lp_mint=lp_mint,
        base_vault=base_vault,
        quote_vault=quote_vault,
        lp_supply=lp_supply,
    )


def classify_pumpswap_tx(tx_result: dict) -> dict | None:
    """Extract pool pubkey, instruction kind, signer wallet, and slot/blockTime from finalized jsonParsed tx."""
    if not tx_result:
        return None
    meta = tx_result.get("meta") or {}
    if meta.get("err") is not None:
        return None
    msg = (tx_result.get("transaction") or {}).get("message") or {}
    instructions = list(msg.get("instructions") or [])
    for inner in meta.get("innerInstructions") or []:
        instructions.extend(inner.get("instructions") or [])
    pool_addr = None
    for ix in instructions:
        if ix.get("programId") == PUMPSWAP_PROGRAM_ID and ix.get("accounts"):
            pool_addr = ix["accounts"][0]
            break
    if not pool_addr:
        return None

    logs = meta.get("logMessages") or []
    kind = "other"
    for line in logs:
        if "Instruction: CreatePool" in line:
            kind = "create_pool"
            break
        if "Instruction: Buy" in line:
            kind = "buy"
            break
        if "Instruction: Sell" in line:
            kind = "sell"
            break
        if "Instruction: Deposit" in line:
            kind = "deposit"
            break
        if "Instruction: Withdraw" in line:
            kind = "withdraw"
            break

    signers = [
        k["pubkey"]
        for k in (msg.get("accountKeys") or [])
        if isinstance(k, dict) and k.get("signer")
    ]
    return {
        "pool": pool_addr,
        "kind": kind,
        "slot": int(tx_result["slot"]),
        "block_time": tx_result.get("blockTime"),
        "signer": signers[0] if signers else None,
    }


INDEPENDENT_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS indep_pools (
    pool TEXT PRIMARY KEY,
    protocol TEXT NOT NULL,
    base_mint TEXT NOT NULL,
    quote_mint TEXT NOT NULL,
    quote_asset_class TEXT NOT NULL,
    lp_mint TEXT NOT NULL,
    base_vault TEXT NOT NULL,
    quote_vault TEXT NOT NULL,
    creator TEXT NOT NULL,
    first_discovered_at REAL NOT NULL,
    discovery_slot INTEGER NOT NULL,
    mint_decimals INTEGER,
    mint_supply_raw TEXT,
    mint_authority_active INTEGER,
    freeze_authority_active INTEGER,
    provenance_tier TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS indep_snapshots (
    slot INTEGER NOT NULL,
    pool TEXT NOT NULL,
    received REAL NOT NULL,
    finalized_slot INTEGER NOT NULL,
    base_vault_amount REAL,
    quote_vault_amount REAL,
    lp_supply INTEGER,
    swap_count INTEGER NOT NULL DEFAULT 0,
    deposit_count INTEGER NOT NULL DEFAULT 0,
    withdraw_count INTEGER NOT NULL DEFAULT 0,
    unique_signers INTEGER NOT NULL DEFAULT 0,
    provenance_tier TEXT NOT NULL,
    PRIMARY KEY (slot, pool)
);

CREATE TABLE IF NOT EXISTS indep_rpc_ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at REAL NOT NULL,
    rpc_host TEXT NOT NULL,
    method TEXT NOT NULL,
    status TEXT NOT NULL,
    latency_ms REAL NOT NULL
);
"""


def connect_independent_db(path: Path | str | None = None) -> sqlite3.Connection:
    os.umask(0o077)
    if path is None:
        PRIVATE.mkdir(mode=0o700, exist_ok=True)
        path = PRIVATE / "independent.sqlite"
    db = sqlite3.connect(path, timeout=30)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA secure_delete=ON")
    db.execute("PRAGMA journal_mode=WAL")
    db.executescript(INDEPENDENT_SCHEMA_SQL)
    return db


class SolanaRpcClient:
    """Paced, bounded Solana JSON-RPC client with call ledger and zero paid dependencies."""

    def __init__(
        self,
        db: sqlite3.Connection,
        rpc_url: str = SOLANA_MAINNET_RPC,
        *,
        min_interval_s: float = 0.35,
        max_calls_per_run: int = 20,
        client: httpx.Client | None = None,
    ):
        self.db = db
        self.rpc_url = rpc_url
        self.min_interval_s = min_interval_s
        self.max_calls_per_run = max_calls_per_run
        self._calls = 0
        self._last_call = 0.0
        self._owns_client = client is None
        self._client = client or httpx.Client(timeout=15.0)

    def close(self) -> None:
        if self._owns_client:
            self._client.close()

    def call(self, method: str, params: list) -> dict:
        if self._calls >= self.max_calls_per_run:
            raise RuntimeError(
                f"RPC call budget exceeded ({self.max_calls_per_run} calls/run)"
            )
        gap = self.min_interval_s - (time.monotonic() - self._last_call)
        if gap > 0:
            time.sleep(gap)
        self._calls += 1
        t0 = time.monotonic()
        status = "transport"
        try:
            resp = self._client.post(
                self.rpc_url,
                headers={"User-Agent": "DeadReckoningObservatory/1.0"},
                json={
                    "jsonrpc": "2.0",
                    "id": self._calls,
                    "method": method,
                    "params": params,
                },
            )
            status = str(resp.status_code)
            resp.raise_for_status()
            body = resp.json()
            if body.get("error"):
                status = f"rpc_err:{body['error'].get('code')}"
                raise RuntimeError(str(body["error"]))
            return body
        finally:
            self._last_call = time.monotonic()
            dt_ms = round((self._last_call - t0) * 1000, 2)
            with self.db:
                self.db.execute(
                    "INSERT INTO indep_rpc_ledger (at, rpc_host, method, status, latency_ms) VALUES (?,?,?,?,?)",
                    (time.time(), self.rpc_url, method, status, dt_ms),
                )


def run_pumpswap_pilot_cycle(
    db: sqlite3.Connection,
    rpc: SolanaRpcClient,
    *,
    sig_limit: int = 8,
    max_new_pools: int = 5,
    now: float | None = None,
) -> dict:
    """Independently discover PumpSwap pools from finalized mainnet txs and snapshot native vaults."""
    now = time.time() if now is None else now
    slot_bucket = int(now) // SLOT * SLOT

    sig_resp = rpc.call(
        "getSignaturesForAddress",
        [PUMPSWAP_PROGRAM_ID, {"limit": sig_limit, "commitment": "finalized"}],
    )
    sigs = [s for s in (sig_resp.get("result") or []) if s.get("err") is None]

    # Collect pool candidates and per-pool activity from finalized transactions
    activity: dict[str, dict] = {}
    for s in sigs[: min(len(sigs), 6)]:
        try:
            tx_resp = rpc.call(
                "getTransaction",
                [
                    s["signature"],
                    {
                        "encoding": "jsonParsed",
                        "maxSupportedTransactionVersion": 1,
                        "commitment": "finalized",
                    },
                ],
            )
        except RuntimeError:
            break
        parsed = classify_pumpswap_tx(tx_resp.get("result"))
        if not parsed:
            continue
        p = parsed["pool"]
        rec = activity.setdefault(
            p, {"swaps": 0, "deposits": 0, "withdraws": 0, "signers": set()}
        )
        if parsed["kind"] in ("buy", "sell"):
            rec["swaps"] += 1
        elif parsed["kind"] == "deposit":
            rec["deposits"] += 1
        elif parsed["kind"] == "withdraw":
            rec["withdraws"] += 1
        if parsed["signer"]:
            rec["signers"].add(parsed["signer"])

    existing = {r["pool"] for r in db.execute("SELECT pool FROM indep_pools")}
    new_candidates = [p for p in activity if p not in existing][:max_new_pools]

    discovered = 0
    if new_candidates:
        acc_resp = rpc.call(
            "getMultipleAccounts",
            [new_candidates, {"encoding": "base64", "commitment": "finalized"}],
        )
        ctx_slot = int(acc_resp["result"]["context"]["slot"])
        vals = acc_resp["result"]["value"] or []
        decoded_pools: list[PumpSwapPoolAccount] = []
        for addr, val in zip(new_candidates, vals):
            if not val or val.get("owner") != PUMPSWAP_PROGRAM_ID:
                continue
            try:
                decoded_pools.append(decode_pumpswap_pool_account(addr, val["data"][0]))
            except (ValueError, KeyError, TypeError):
                continue

        # Fetch SPL mint accounts in one batched call
        if decoded_pools:
            mint_addrs = [p.base_mint for p in decoded_pools]
            m_resp = rpc.call(
                "getMultipleAccounts",
                [mint_addrs, {"encoding": "jsonParsed", "commitment": "finalized"}],
            )
            m_vals = m_resp["result"]["value"] or []
            with db:
                for p_acc, m_val in zip(decoded_pools, m_vals):
                    m_info = (
                        ((m_val or {}).get("data") or {}).get("parsed") or {}
                    ).get("info") or {}
                    q_cls = classify_quote_asset(p_acc.quote_mint).asset_class
                    db.execute(
                        """
                        INSERT OR IGNORE INTO indep_pools
                            (pool, protocol, base_mint, quote_mint, quote_asset_class,
                             lp_mint, base_vault, quote_vault, creator, first_discovered_at,
                             discovery_slot, mint_decimals, mint_supply_raw,
                             mint_authority_active, freeze_authority_active, provenance_tier)
                        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                        """,
                        (
                            p_acc.pool,
                            "pumpswap",
                            p_acc.base_mint,
                            p_acc.quote_mint,
                            q_cls,
                            p_acc.lp_mint,
                            p_acc.base_vault,
                            p_acc.quote_vault,
                            p_acc.creator,
                            now,
                            ctx_slot,
                            m_info.get("decimals"),
                            m_info.get("supply"),
                            None
                            if "mintAuthority" not in m_info
                            else int(m_info["mintAuthority"] is not None),
                            None
                            if "freezeAuthority" not in m_info
                            else int(m_info["freezeAuthority"] is not None),
                            ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE,
                        ),
                    )
                    discovered += 1

    # Snapshot all tracked independent pools (up to 10 in one batched RPC round)
    tracked = list(
        db.execute(
            "SELECT * FROM indep_pools ORDER BY first_discovered_at DESC LIMIT 10"
        )
    )
    snapshotted = 0
    if tracked:
        pool_addrs = [r["pool"] for r in tracked]
        vault_addrs = []
        for r in tracked:
            vault_addrs.append(r["base_vault"])
            vault_addrs.append(r["quote_vault"])

        p_resp = rpc.call(
            "getMultipleAccounts",
            [pool_addrs, {"encoding": "base64", "commitment": "finalized"}],
        )
        v_resp = rpc.call(
            "getMultipleAccounts",
            [vault_addrs, {"encoding": "jsonParsed", "commitment": "finalized"}],
        )
        fin_slot = int(v_resp["result"]["context"]["slot"])
        p_vals = p_resp["result"]["value"] or []
        v_vals = v_resp["result"]["value"] or []
        recv = time.time()

        with db:
            for idx, r in enumerate(tracked):
                lp_sup = None
                if idx < len(p_vals) and p_vals[idx]:
                    try:
                        lp_sup = decode_pumpswap_pool_account(
                            r["pool"], p_vals[idx]["data"][0]
                        ).lp_supply
                    except (ValueError, KeyError, TypeError):
                        lp_sup = None

                bv = v_vals[2 * idx] if 2 * idx < len(v_vals) else None
                qv = v_vals[2 * idx + 1] if 2 * idx + 1 < len(v_vals) else None
                b_amt = (
                    (((bv or {}).get("data") or {}).get("parsed") or {})
                    .get("info", {})
                    .get("tokenAmount", {})
                    .get("uiAmount")
                )
                q_amt = (
                    (((qv or {}).get("data") or {}).get("parsed") or {})
                    .get("info", {})
                    .get("tokenAmount", {})
                    .get("uiAmount")
                )
                act = activity.get(r["pool"], {})
                db.execute(
                    """
                    INSERT OR REPLACE INTO indep_snapshots
                        (slot, pool, received, finalized_slot, base_vault_amount,
                         quote_vault_amount, lp_supply, swap_count, deposit_count,
                         withdraw_count, unique_signers, provenance_tier)
                    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
                    """,
                    (
                        slot_bucket,
                        r["pool"],
                        recv,
                        fin_slot,
                        b_amt,
                        q_amt,
                        lp_sup,
                        int(act.get("swaps", 0)),
                        int(act.get("deposits", 0)),
                        int(act.get("withdraws", 0)),
                        len(act.get("signers", set())),
                        ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE,
                    ),
                )
                snapshotted += 1

    return {
        "at": utc(now),
        "slot": slot_bucket,
        "protocol": "pumpswap",
        "provenance_tier": ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE,
        "rpc_calls_used": rpc._calls,
        "newly_discovered_pools": discovered,
        "snapshotted_pools": snapshotted,
        "total_independent_pools": db.execute(
            "SELECT count(*) FROM indep_pools"
        ).fetchone()[0],
        "total_independent_snapshots": db.execute(
            "SELECT count(*) FROM indep_snapshots"
        ).fetchone()[0],
    }


def main():
    p = argparse.ArgumentParser(
        description="Direct Solana PumpSwap independent observation pilot"
    )
    p.add_argument("command", choices=["run", "status"], default="status", nargs="?")
    p.add_argument("--rpc", default=SOLANA_MAINNET_RPC)
    args = p.parse_args()
    db = connect_independent_db()
    try:
        if args.command == "status":
            print(
                json.dumps(
                    {
                        "pools": db.execute(
                            "SELECT count(*) FROM indep_pools"
                        ).fetchone()[0],
                        "snapshots": db.execute(
                            "SELECT count(*) FROM indep_snapshots"
                        ).fetchone()[0],
                        "rpc_calls": db.execute(
                            "SELECT count(*) FROM indep_rpc_ledger"
                        ).fetchone()[0],
                        "quote_classes": {
                            r["quote_asset_class"]: r["n"]
                            for r in db.execute(
                                "SELECT quote_asset_class, count(*) AS n FROM indep_pools GROUP BY quote_asset_class"
                            )
                        },
                    },
                    indent=2,
                )
            )
            return
        rpc = SolanaRpcClient(db, rpc_url=args.rpc)
        try:
            print(json.dumps(run_pumpswap_pilot_cycle(db, rpc), indent=2))
        finally:
            rpc.close()
    finally:
        db.close()


if __name__ == "__main__":
    main()
