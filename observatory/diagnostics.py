"""Private internal analytical & diagnostic CLI for inspecting ecology, coverage, and governance."""

import argparse
import json
import os
from pathlib import Path

import httpx

from .analytics import ecology_report
from .governance import audit_retention
from .identity import load_population_from_db
from .lifecycle import classify_all_pools
from .sampling import audit_sampling, capacity_scenarios, reconcile_credits
from .store import PRIVATE, connect


def build_local_diagnostics(db, min_sample_size: int = 10) -> dict:
    pools, observations, cohorts = load_population_from_db(db)
    selected = [p for p in pools if p.first_admitted_at is not None]
    latest_states, _ = classify_all_pools(
        [p.pool for p in (selected or pools)], observations
    )
    return {
        "source": "local_sqlite",
        "retention_audit": audit_retention(db),
        "sampling_audit": audit_sampling(db),
        "credit_reconciliation": reconcile_credits(db),
        "capacity_scenarios": capacity_scenarios(),
        "ecology": ecology_report(
            pools, observations, cohorts, min_sample_size=min_sample_size
        ),
        "monitored_lifecycle_explanations": [
            {
                "stratum": next(
                    (c.stratum for c in cohorts if c.pool == snap.pool), "unknown"
                ),
                "state": snap.state,
                "flags": list(snap.flags),
                "coverage_ratio_6h": snap.coverage_ratio_6h,
                "explanation": snap.explanation,
            }
            for snap in latest_states.values()
        ],
    }


def fetch_remote_diagnostics(
    base_url: str, token_path: Path, endpoint: str = "/diagnostics"
) -> dict:
    token = token_path.read_text(encoding="utf-8").strip()
    resp = httpx.get(
        base_url.rstrip("/") + endpoint,
        headers={"Authorization": f"Bearer {token}"},
        timeout=20,
    )
    resp.raise_for_status()
    return resp.json()


def _default_ingest_url() -> str:
    env_url = os.getenv("DR_INGEST_WORKER_URL", "").strip()
    if env_url:
        return env_url.rstrip("/")
    ep_file = PRIVATE / "worker-endpoints.json"
    if ep_file.exists():
        data = json.loads(ep_file.read_text(encoding="utf-8"))
        if data.get("ingest_url"):
            return str(data["ingest_url"]).rstrip("/")
    return ""


def main():
    p = argparse.ArgumentParser(
        description="Private Dead Reckoning diagnostic and market ecology inspector"
    )
    p.add_argument(
        "mode",
        choices=["local", "remote-health", "remote-diagnostics", "capacity"],
        default="local",
        nargs="?",
    )
    p.add_argument(
        "--url",
        default=_default_ingest_url(),
    )
    p.add_argument(
        "--token-file",
        default=str(PRIVATE / "worker-status.token"),
    )
    args = p.parse_args()

    if args.mode == "capacity":
        print(json.dumps(capacity_scenarios(), indent=2))
        return
    if args.mode == "remote-health":
        print(
            json.dumps(
                fetch_remote_diagnostics(args.url, Path(args.token_file), "/health"),
                indent=2,
            )
        )
        return
    if args.mode == "remote-diagnostics":
        print(
            json.dumps(
                fetch_remote_diagnostics(
                    args.url, Path(args.token_file), "/diagnostics"
                ),
                indent=2,
            )
        )
        return

    db = connect()
    try:
        print(json.dumps(build_local_diagnostics(db), indent=2))
    finally:
        db.close()


if __name__ == "__main__":
    main()
