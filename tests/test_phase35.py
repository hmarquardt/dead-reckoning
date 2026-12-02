"""Phase 3.5 regression suite: RPC secret governance, publication isolation and cross-language boundary."""

import json
import re
from pathlib import Path

import pytest

from observatory.publish import (
    PUBLICATION_SCHEMA_VERSION,
    PublicationAuthorizationError,
    validate_public_artifact,
)

ROOT = Path(__file__).resolve().parent.parent


def _load_jsonc(path: Path) -> dict:
    text = re.sub(
        r"^\s*//.*$", "", path.read_text(encoding="utf-8"), flags=re.MULTILINE
    )
    return json.loads(text)


def test_forecast_worker_template_never_carries_a_plaintext_rpc_url():
    config = _load_jsonc(ROOT / "forecast-worker" / "wrangler.jsonc")
    variables = config.get("vars", {})

    # The authenticated provider URL must never be a deployment-template variable…
    assert "SOLANA_RPC_URL" not in variables
    assert "SOLANA_RPC_FALLBACK_URL" not in variables
    # …and no blocked/public endpoint may be shipped as a default.
    serialized = json.dumps(config)
    assert "solana-rpc.publicnode.com" not in serialized
    assert "api.mainnet-beta.solana.com" not in serialized
    assert "helius" not in serialized.lower()

    # Provider governance controls are pinned conservatively.
    assert variables["DR_ALLOW_PUBLIC_RPC_FALLBACK"] == "0"
    assert int(variables["DR_RPC_DAILY_CREDITS"]) <= 5_000
    assert int(variables["DR_RPC_MONTHLY_CREDITS"]) <= 100_000
    assert int(variables["DR_RPC_CREDITS_PER_TICK"]) >= 1
    assert int(variables["DR_RPC_MAX_CALLS_PER_SECOND"]) <= 10
    assert int(variables["DR_RPC_ENDPOINT_COOLDOWN_S"]) >= 300
    # Phase 5: paid inference is authorized within an explicit, bounded daily cap
    # ($1.00/day, $10.00 cumulative) enforced in integer micro-USD with a kill
    # switch. No mainnet spending and no licensed-data on-chain commitment.
    assert float(variables["DR_AI_BUDGET_USD_DAY"]) <= 1.0
    assert variables["DR_AI_KILL_SWITCH"] == "0"
    assert variables["DR_ALLOW_LICENSED_FORECASTING"] == "0"

    # Publication writes only to the dedicated bucket.
    buckets = {b["binding"]: b["bucket_name"] for b in config.get("r2_buckets", [])}
    assert buckets == {"PUBLICATION_R2": "dead-reckoning-publication"}


def test_public_worker_has_no_private_database_or_bucket_bindings():
    config = _load_jsonc(ROOT / "web" / "wrangler.jsonc")
    assert "d1_databases" not in config
    # Phase 4.1: the public Worker holds no R2 binding at all. It reads the published
    # artifact over HTTPS from the bucket's public origin, so write/delete/list access
    # is impossible at the infrastructure level rather than by convention.
    assert "r2_buckets" not in config
    assert config["vars"]["PUBLICATION_ORIGIN"].startswith("https://")
    assert int(config["vars"]["PUBLICATION_MAX_AGE_S"]) > 0
    variables = config.get("vars", {})
    assert not [
        k
        for k in variables
        if "COINGECKO" in k
        or "AI_" in k
        or "TOKEN" in k
        and k != "PUBLIC_ANALYTICS_BEACON_TOKEN"
    ]


def test_published_artifact_from_the_worker_passes_the_python_boundary():
    artifact = json.loads(
        (ROOT / "tests" / "fixtures" / "phase35_published_artifact.json").read_text(
            encoding="utf-8"
        )
    )
    validated = validate_public_artifact(artifact)
    assert validated["schema_version"] == PUBLICATION_SCHEMA_VERSION
    assert validated["evidence_classification"] == "independently_sourced_evidence"
    assert validated["mixed_source_contributed"] is False
    assert validated["publication_authorization"]["approved"] is True
    receipt = validated["panels"]["receipt_book"]["commitments"][0]
    assert receipt["cluster"] == "devnet"
    assert len(receipt["merkle_root"]) == 64
    # Only public on-chain identifiers (signature, slot, block_time, memo, root) are exposed.
    assert validated["panels"]["observatory"]["independent_pools"] == 5

    tainted = json.loads(json.dumps(artifact))
    tainted["system_health"]["solana_rpc_url"] = "leak"
    with pytest.raises(PublicationAuthorizationError, match="Forbidden private"):
        validate_public_artifact(tainted)

    licensed = json.loads(json.dumps(artifact))
    licensed["evidence_classification"] = "licensed_observations"
    with pytest.raises(PublicationAuthorizationError, match="grant_reference"):
        validate_public_artifact(licensed)


def test_secret_scanner_flags_authenticated_solana_provider_urls():
    import importlib.util

    spec = importlib.util.spec_from_file_location("dr_scan", ROOT / "ops" / "scan.py")
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)

    # Assembled by concatenation so this test file does not itself trip the scanner.
    leak = (
        b"SOLANA_RPC_URL=https://mainnet.helius"
        + b"-rpc.com/?api-"
        + b"key=0123456789abcdef"
    )
    found = list(module.findings("forecast-worker/wrangler.jsonc", leak))
    assert "solana provider rpc url" in found

    clean = b'{"binding": "PUBLICATION_R2"}'
    assert list(module.findings("web/wrangler.jsonc", clean)) == []
