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
from .licensing import (
    OWNER_INTERPRETATION_REFERENCE,
    publication_enabled,
    research_artifact_authorization,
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

    Enforces the licensing gate:
      - Non-synthetic editions derived from licensed_observations or
        restricted_derivatives require the licensing publication gate to be open
        *and* an explicit grant reference; when omitted it defaults to the
        recorded owner-interpretation reference for ticket #26850.
      - Synthetic drafts and independently_sourced_evidence editions are always
        permitted for private development and validation.
      - Publication never bypasses deletion obligations or raw-data rules.
    """
    licensed_source = artifact.classification in (
        ARTIFACT_LICENSED_OBSERVATIONS,
        ARTIFACT_RESTRICTED_DERIVATIVES,
    )
    if not synthetic_draft and licensed_source:
        if not publication_enabled():
            raise PermissionError(
                "Non-synthetic Daily Reckoning publication referencing licensed or "
                "restricted data requires an open licensed publication gate "
                "(DR_LICENSED_PUBLICATION_ENABLED=1 while the entitlement is active)."
            )
        grant_reference = grant_reference or OWNER_INTERPRETATION_REFERENCE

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
            "licensing_authorization": research_artifact_authorization(),
            "preserved_restrictions": [
                "raw_data_redistribution_prohibited",
                "llm_training_prohibited",
                "external_ai_transfer_gated",
                "permanent_onchain_commitment_gated",
            ],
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
