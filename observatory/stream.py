"""Bounded samples of a single channel on a single pool. Never log handshake content."""

import hashlib
import json
import time

from websockets.exceptions import WebSocketException
from websockets.sync.client import connect

from .api import EXPIRY
from .ingest import gap
from .store import SLOT, VERSION, log, setting

CHANNELS = {"OnchainTrade": "G2", "OnchainPoolStats": "G5"}


def persist(db, request, channel, pool, msg, at):
    if (
        msg.get("c") != CHANNELS[channel]
        or msg.get("n") != "solana"
        or msg.get("pa") != pool
    ):
        return False
    is_trade = channel == "OnchainTrade"
    if is_trade and not isinstance(msg.get("tx"), str):
        return False
    if not is_trade and not isinstance(msg.get("h1"), dict):
        return False
    stamp = msg.get("t")
    if type(stamp) not in (int, float):
        return False
    event_at = stamp / 1000 if is_trade else stamp
    if not 0 < event_at <= at + 60:
        return False
    if setting("RAW_HOURS", 6, 0, 24) == 0:
        return True
    payload = json.dumps(msg, sort_keys=True, separators=(",", ":"), allow_nan=False)
    fingerprint = hashlib.sha256(payload.encode()).hexdigest()
    with db:
        db.execute(
            "INSERT OR IGNORE INTO stream VALUES(?,?,?,?,?,?,?,?)",
            (fingerprint, channel, pool, event_at, at, VERSION, request, payload),
        )
    return True


def listen(api, channel, pool, seconds):
    if api.provider != "pro" or time.time() + seconds + 10 >= EXPIRY:
        return {"status": "requires_pro"}
    request = api.reservation(channel, credits=32)
    identifier = json.dumps({"channel": channel})
    status, frames, events, confirmed = "timeout", 0, 0, False
    try:
        with connect(
            "wss://stream.coingecko.com/v1",
            additional_headers={"x-cg-pro-api-key": api.key},
            open_timeout=5,
            close_timeout=1,
            max_queue=4,
        ) as ws:
            deadline = time.monotonic() + seconds
            ws.send(json.dumps({"command": "subscribe", "identifier": identifier}))
            while frames < 24 and time.monotonic() < deadline:
                msg = json.loads(
                    ws.recv(timeout=max(0.01, deadline - time.monotonic()))
                )
                frames += 1
                if not isinstance(msg, dict):
                    continue
                if msg.get("type") == "confirm_subscription" and not confirmed:
                    confirmed = True
                    data = {
                        "action": "set_pools",
                        "network_id:pool_addresses": ["solana:" + pool],
                    }
                    ws.send(
                        json.dumps(
                            {
                                "command": "message",
                                "identifier": identifier,
                                "data": json.dumps(data),
                            }
                        )
                    )
                if msg.get("type") in ("reject_subscription", "disconnect") or msg.get(
                    "code", 0
                ) in (4000, 4001):
                    status = "rejected"
                    break
                if persist(api.db, request, channel, pool, msg, time.time()):
                    events += 1
                    if events >= 3:
                        break
    except TimeoutError:
        pass
    except (WebSocketException, OSError, ValueError) as exc:
        status = type(exc).__name__
    if events:
        status = "data"
    elif confirmed and status == "timeout":
        status = "confirmed_without_data"
    api.finish(request, status)
    log("stream", channel=channel, status=status, frames=frames, events=events)
    return {
        "status": status,
        "frames": frames,
        "events": events,
        "confirmed": confirmed,
    }


def scheduled(api, now):
    seconds = setting("WS_SECONDS", 6, 0, 10)
    if not seconds or api.provider != "pro":
        return
    pool = api.db.execute(
        "SELECT pool FROM pools WHERE selected=1 ORDER BY frame DESC,pool LIMIT 1"
    ).fetchone()
    if pool:
        slot = int(now) // 21600 * 21600
        for channel in CHANNELS:
            history = api.db.execute(
                "SELECT id,status,at FROM requests WHERE route=? AND at>=? ORDER BY at",
                (channel, slot),
            ).fetchall()
            if history:
                previous = history[-1]
                terminal = previous["status"] in (
                    "data",
                    "confirmed_without_data",
                    "rejected",
                    "InvalidStatus",
                )
                # Reproducible jitter survives a process restart.
                delay = 60 * 2 ** min(len(history) - 1, 2) + previous["id"] % 31
                if terminal or len(history) >= 3 or now - previous["at"] < delay:
                    continue
            result = listen(api, channel, pool[0], seconds)
            if result["status"] != "data":
                with api.db:
                    gap(api.db, int(now) // SLOT * SLOT, channel, result["status"])
