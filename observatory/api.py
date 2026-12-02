import os
import random
import time
from email.utils import parsedate_to_datetime

import httpx

from .licensing import entitlement_expiry
from .store import (
    Budget,
    Pacing,
    log,
    record_credit_reconciliation,
    reserve,
    setting,
)

#: Entitlement boundary (exclusive).  Resolved once at import from
#: ``licensing.entitlement_expiry()`` so ``DR_ENTITLEMENT_EXPIRES_AT`` overrides
#: the default while the exported name stays backwards compatible.
EXPIRY = entitlement_expiry()
PRO = "https://pro-api.coingecko.com/api/v3"
PUBLIC = "https://api.geckoterminal.com/api/v2"


class FetchError(Exception):
    def __init__(self, status):
        super().__init__(str(status))
        self.status = status


def retry_delay(value, attempt):
    try:
        delay = float(value)
    except (TypeError, ValueError):
        try:
            delay = parsedate_to_datetime(value).timestamp() - time.time()
        except (TypeError, ValueError, OverflowError):
            delay = 0
    return max(delay, 2**attempt + random.random())


class API:
    def __init__(self, db):
        self.db = db
        self.demo_key = os.getenv("COINGECKO_DEMO_API_KEY", "").strip()
        self.key = os.getenv("COINGECKO_API_KEY", "").strip()
        mode = os.getenv("DR_PROVIDER", "auto")
        if (
            mode not in ("auto", "public", "pro", "demo")
            or mode == "pro"
            and not self.key
            or mode == "demo"
            and not self.demo_key
        ):
            raise ValueError("Invalid provider or missing Analyst credential")
        self.provider = (
            "pro"
            if mode != "public" and self.key and time.time() < EXPIRY
            else "public"
        )
        if mode == "demo" or (
            mode == "auto" and self.provider == "public" and self.demo_key
        ):
            self.provider = "demo"
        self.client = httpx.Client(timeout=15, follow_redirects=False)

    def reservation(self, route, credits=1):
        while True:
            try:
                return reserve(self.db, route, self.provider, credits)
            except Pacing:
                time.sleep(1)

    def finish(self, request, status):
        with self.db:
            self.db.execute(
                "UPDATE requests SET status=? WHERE id=?", (status, request)
            )

    def check_headroom(self):
        now = time.time()
        entry = self.db.execute(
            "SELECT at,value FROM health WHERE name='account_remaining'"
        ).fetchone()
        if not entry or entry[0] < now - 3600:
            _, received, body = self.fetch("usage", "/key", tries=1)
            remaining = body.get("current_remaining_monthly_calls")
            if type(remaining) not in (int, float) or remaining < 0:
                raise Budget("Account meter unavailable")
            with self.db:
                self.db.execute(
                    "INSERT OR REPLACE INTO health VALUES('account_remaining',?,?)",
                    (received, remaining),
                )
            total = body.get("current_total_monthly_calls")
            key_total = body.get("api_key_current_total_monthly_calls")
            record_credit_reconciliation(
                self.db,
                received,
                self.provider,
                int(total) if type(total) in (int, float) else None,
                int(key_total) if type(key_total) in (int, float) else None,
                int(remaining),
                "hourly_headroom_check",
            )
            entry = received, remaining
        daily_limit = setting("DAILY_CREDITS", 1200, 0, 1000000)
        if entry[1] < max(1200, daily_limit * 2):
            raise Budget("Account headroom guard")

    def fetch(self, route, path, params=None, tries=3, credits=1):
        if self.provider == "public" and not path.startswith("/onchain/"):
            raise FetchError("requires_pro")
        for attempt in range(tries):
            cooldown = self.db.execute("SELECT max(until) FROM cooldown").fetchone()[0]
            if cooldown and time.time() < cooldown:
                raise FetchError("provider_cooldown")
            if self.provider == "pro" and time.time() >= EXPIRY:
                raise FetchError("entitlement_expired")
            request = self.reservation(route, credits)
            if self.provider == "pro" and time.time() >= EXPIRY:
                self.finish(request, "expired_before_send")
                raise FetchError("entitlement_expired")
            if self.provider == "pro":
                url = PRO + path
                headers = {"x-cg-pro-api-key": self.key}
            elif self.provider == "demo":
                url = "https://api.coingecko.com/api/v3" + path
                headers = {"x-cg-demo-api-key": self.demo_key}
            else:
                url = PUBLIC + path.removeprefix("/onchain")
                headers = {}
            wait = None
            try:
                response = self.client.get(url, params=params, headers=headers)
                status = response.status_code
                wait = response.headers.get("retry-after")
            except httpx.RequestError:
                status = "transport"
            received = time.time()
            self.finish(request, status)
            log(
                "request",
                provider=self.provider,
                route=route,
                status=status,
                reservation=request,
            )
            if status == 200:
                with self.db:
                    self.db.execute(
                        "INSERT INTO response_meta VALUES(?,?,?,?)",
                        (
                            request,
                            received,
                            response.headers.get("date"),
                            response.headers.get("age"),
                        ),
                    )
                try:
                    body = response.json()
                except ValueError:
                    raise FetchError("invalid_json") from None
                if not isinstance(body, dict):
                    raise FetchError("invalid_json")
                return request, received, body
            retry = (
                status == "transport"
                or status == 429
                or isinstance(status, int)
                and status >= 500
            )
            delay = retry_delay(wait, attempt)
            if status == 429:
                with self.db:
                    self.db.execute(
                        "DELETE FROM cooldown WHERE until<=?", (time.time(),)
                    )
                    self.db.execute(
                        "INSERT INTO cooldown VALUES(?)", (time.time() + delay,)
                    )
            if not retry or attempt + 1 == tries or delay > 60:
                raise FetchError(status)
            time.sleep(delay)
