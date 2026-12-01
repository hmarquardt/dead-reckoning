import os
import random
import time
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime

import httpx

from .store import Pacing, log, reserve

EXPIRY = datetime(2027, 1, 1, tzinfo=UTC).timestamp()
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
        self.key = os.getenv("COINGECKO_API_KEY", "").strip()
        mode = os.getenv("DR_PROVIDER", "auto")
        if mode not in ("auto", "public", "pro") or mode == "pro" and not self.key:
            raise ValueError("Invalid provider or missing Analyst credential")
        self.provider = "pro" if mode != "public" and self.key and time.time() < EXPIRY else "public"
        self.client = httpx.Client(timeout=15, follow_redirects=False)

    def reservation(self, route, credits=1):
        while True:
            try:
                return reserve(self.db, route, self.provider, credits)
            except Pacing:
                time.sleep(1)

    def finish(self, request, status):
        with self.db:
            self.db.execute("UPDATE requests SET status=? WHERE id=?", (status,request))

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
            if self.provider == "pro":
                url = PRO + path
                headers = {"x-cg-pro-api-key": self.key}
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
            log("request", provider=self.provider, route=route, status=status, reservation=request)
            if status == 200:
                try:
                    body = response.json()
                    if not isinstance(body,dict):
                        raise ValueError
                except ValueError:
                    raise FetchError("invalid_json") from None
                return request, received, body
            retry = status == "transport" or status == 429 or isinstance(status,int) and status >= 500
            delay = retry_delay(wait, attempt)
            if not retry or attempt+1 == tries or delay > 60:
                if status == 429:
                    # Survive process exits and respect the provider's window across routes.
                    with self.db:
                        self.db.execute("CREATE TABLE IF NOT EXISTS cooldown(until REAL)")
                        self.db.execute("DELETE FROM cooldown")
                        self.db.execute("INSERT INTO cooldown VALUES(?)", (time.time()+delay,))
                raise FetchError(status)
            time.sleep(delay)
