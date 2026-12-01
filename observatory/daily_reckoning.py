"""The Daily Reckoning — dated research publication pipeline with licensing & anti-circumvention gates."""

import json
import os
from dataclasses import asdict
from pathlib import Path

from .distill import (
    DailyReckoningEdition,
    ResearchArtifact,
    build_daily_reckoning_edition,
    render_daily_reckoning_markdown,
)
from .governance import (
    ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE,
    ARTIFACT_LICENSED_OBSERVATIONS,
    ARTIFACT_RESTRICTED_DERIVATIVES,
)
from .store import PRIVATE


def generate_daily_reckoning_package(
    *,
    edition_date_utc: str,
    published_at_utc: str,
    artifact: ResearchArtifact,
    leaderboard: dict | None,
    original_findings: list[str],
    limitations: list[str],
    synthetic_draft: bool = True,
    grant_reference: str | None = None,
    output_dir: Path | None = None,
) -> dict:
    """Build and optionally persist a private dated Daily Reckoning Markdown + JSON package.

    Enforces licensing gate:
      - Non-synthetic editions derived from licensed_observations or restricted_derivatives
        require an explicit written grant_reference (never bypasses deletion or licensing).
      - Synthetic drafts and independently_sourced_evidence editions are permitted for private
        development and validation.
    """
    if (
        not synthetic_draft
        and artifact.classification
        in (ARTIFACT_LICENSED_OBSERVATIONS, ARTIFACT_RESTRICTED_DERIVATIVES)
        and not grant_reference
    ):
        raise PermissionError(
            "Non-synthetic Daily Reckoning publication referencing licensed/restricted data "
            "requires explicit grant_reference confirming CoinGecko research-report eligibility."
        )

    findings = list(original_findings)
    if leaderboard and leaderboard.get("models"):
        top = leaderboard["models"][0]
        if top.get("brier_score") is not None:
            qual = "preliminary" if top.get("unstable") else "qualified"
            findings.append(
                f"Forecast benchmark ({qual}, n={top['scored_n']} resolved): "
                f"{top['model_id']} achieved Brier={top['brier_score']:.4f}, "
                f"log-loss={top['clipped_log_loss']:.4f}, abstention={top['abstention_rate']}."
            )

    edition: DailyReckoningEdition = build_daily_reckoning_edition(
        edition_date_utc=edition_date_utc,
        published_at_utc=published_at_utc,
        artifact=artifact,
        original_findings=findings,
        limitations=limitations,
        synthetic_draft=synthetic_draft,
        grant_reference=grant_reference,
    )
    markdown = render_daily_reckoning_markdown(edition)
    metadata = {
        "edition": asdict(edition),
        "source_artifact_id": artifact.artifact_id,
        "source_classification": artifact.classification,
        "leaderboard_summary": (
            {
                "primary_metric": leaderboard["primary_metric"],
                "reference_baseline": leaderboard["reference_baseline"],
                "models_evaluated": len(leaderboard["models"]),
                "matched_comparisons": len(leaderboard["matched_vs_reference"]),
            }
            if leaderboard
            else None
        ),
        "publication_gate": {
            "public_release_authorized": bool(grant_reference)
            or artifact.classification == ARTIFACT_INDEPENDENTLY_SOURCED_EVIDENCE,
            "synthetic_draft": synthetic_draft,
        },
    }

    written_paths = {}
    if output_dir is not None:
        os.umask(0o077)
        output_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
        md_path = output_dir / f"daily-reckoning-{edition_date_utc}.md"
        json_path = output_dir / f"daily-reckoning-{edition_date_utc}.json"
        md_path.write_text(markdown, encoding="utf-8")
        json_path.write_text(
            json.dumps(metadata, indent=2, sort_keys=True), encoding="utf-8"
        )
        written_paths = {"markdown": str(md_path), "metadata_json": str(json_path)}

    return {
        "edition": edition,
        "markdown": markdown,
        "metadata": metadata,
        "written_paths": written_paths,
    }


def default_private_editions_dir() -> Path:
    return PRIVATE / "editions"
