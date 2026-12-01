"""Local Phase 0 contracts. Synthetic tests exercise these without external model or RPC calls."""

import hashlib
import hmac
import json
import re
from dataclasses import asdict, dataclass
from typing import Protocol

DOMAIN = b"dead-reckoning/forecast/v1\x00"
TARGETS = {"distress", "active", "revival"}


@dataclass(frozen=True)
class Challenge:
    challenge_id: str
    origin_utc: int
    horizon_hours: int
    target: str

    @property
    def cutoff(self) -> int:
        return self.origin_utc - 120

    def __post_init__(self):
        if not re.fullmatch("[0-9a-f]{32}", self.challenge_id):
            raise ValueError("Challenge requires an independent 128-bit identifier")
        if type(self.origin_utc) is not int or not 0 < self.origin_utc < 2**53:
            raise ValueError("Origin must be an exact UTC epoch second")
        if (
            type(self.horizon_hours) is not int
            or self.horizon_hours not in (1, 6, 24, 72)
            or self.target not in TARGETS
        ):
            raise ValueError("Unknown forecast target or horizon")


@dataclass(frozen=True)
class PoolFeatures:
    received: float
    liquidity: float | None
    volume_h1: float | None
    buys_h1: int | None
    sells_h1: int | None


def as_of(db, pool, challenge):
    row = db.execute(
        """
        SELECT received,liquidity,volume_h1,buys_h1,sells_h1 FROM observations
        WHERE pool=? AND received BETWEEN ? AND ? AND schema_version=1
        ORDER BY slot DESC,(source='snapshot') DESC,received DESC LIMIT 1
        """,
        (pool, challenge.cutoff - 1200, challenge.cutoff),
    ).fetchone()
    return PoolFeatures(*row) if row else None


class ModelAdapter(Protocol):
    revision: str

    def predict(self, challenge: Challenge, features: PoolFeatures) -> int | None:
        """Return probability in millionths or abstain."""


def commitment(
    challenge: Challenge,
    revision: str,
    probability_ppm: int | None,
    nonce_hex: str,
    sequence: int,
    decision_utc: int,
) -> str:
    if not re.fullmatch(r"[A-Za-z0-9._/-]{1,100}", revision):
        raise ValueError("Invalid registered model revision")
    if probability_ppm is not None and (
        type(probability_ppm) is not int or not 0 <= probability_ppm <= 1_000_000
    ):
        raise ValueError("Probability must be integer millionths")
    if not re.fullmatch("[0-9a-f]{64}", nonce_hex):
        raise ValueError("Expected a 256-bit nonce encoded in lowercase hex")
    if type(sequence) is not int or not 0 <= sequence < 2**53:
        raise ValueError("Invalid sequence")
    if (
        type(decision_utc) is not int
        or not challenge.cutoff <= decision_utc < challenge.origin_utc
    ):
        raise ValueError("Decision outside pre-registered window")
    # This schema limits JCS values to ASCII identifiers, safe-range integers and null.
    # Fixed keys, no floats, Unicode normalization or implementation-specific whitespace.
    envelope = {
        **asdict(challenge),
        "schema": "forecast/1",
        "model": revision,
        "probability_ppm": probability_ppm,
        "nonce": nonce_hex,
        "sequence": sequence,
        "decision_utc": decision_utc,
    }
    canonical = json.dumps(
        envelope, sort_keys=True, separators=(",", ":"), allow_nan=False
    )
    return hashlib.sha256(DOMAIN + canonical.encode("ascii")).hexdigest()


def verify_reveal(
    expected_digest,
    challenge,
    revision,
    probability_ppm,
    nonce_hex,
    sequence,
    decision_utc,
):
    digest = commitment(
        challenge, revision, probability_ppm, nonce_hex, sequence, decision_utc
    )
    return hmac.compare_digest(digest, expected_digest)
