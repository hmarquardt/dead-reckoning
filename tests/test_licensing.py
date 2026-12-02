"""Licensing activation regression suite (ticket #26850 owner interpretation).

Covers: determination & entitlement gates, entitlement expiry override and
renewal reference, longitudinal archive integrity/idempotency/restart recovery,
deletion dry-run and confirmed deletion, horizon activation, licensed research
model fitting with temporal separation, and fail-closed publication boundaries.
"""

import json
import re
import sqlite3
from pathlib import Path

import pytest

from observatory import licensing
from observatory.archive import (
    ArchiveConfig,
    ArchiveDisabled,
    connect_archive,
    flush,
    prune,
    purge,
    stats,
    verify,
)
from observatory.daily_reckoning import generate_daily_reckoning_package
from observatory.deletion import (
    CONFIRMATION_PHRASE,
    deletion_plan,
    execute_deletion,
    inventory,
)
from observatory.distill import ResearchArtifact
from observatory.forecast import HORIZONS, retention_resolvability
from observatory.governance import ARTIFACT_RESTRICTED_DERIVATIVES
from observatory.licensing import EntitlementExpired
from observatory.publish import (
    build_licensed_edition,
    build_licensed_preview,
    generate_live_public_bundle,
    validate_private_preview_artifact,
    validate_public_artifact,
    write_private_preview,
)
from observatory.research import (
    LicensedResearchConfig,
    LicensingActivationRequired,
    run_licensed_research,
    temporal_split,
)
from observatory.store import SLOT, connect

NOW = 1_796_200_000.0  # 2026-12-02T20:00:00Z (inside the entitlement window)
DAY = 86400


@pytest.fixture
def gates(monkeypatch):
    """Open archive/research/publication gates for the duration of a test."""
    monkeypatch.setenv("DR_HISTORICAL_ARCHIVE_ENABLED", "1")
    monkeypatch.setenv("DR_LICENSED_RESEARCH_ENABLED", "1")
    monkeypatch.setenv("DR_LICENSED_PUBLICATION_ENABLED", "1")
    monkeypatch.delenv("DR_ENTITLEMENT_EXPIRES_AT", raising=False)
    return monkeypatch


def _seed_store(path: Path, *, pools: int = 40, hours: int = 24) -> sqlite3.Connection:
    """Deterministic synthetic population used only for reproducible tests."""
    db = connect(path)
    start = int(NOW) - hours * 3600
    start -= start % SLOT
    slots = [start + i * SLOT for i in range(hours * 4)]
    with db:
        for i in range(pools):
            pool = f"TestPool{i:03d}".ljust(32, "A")[:32]
            base = f"Base{i:03d}".ljust(32, "B")[:32]
            first = slots[0]
            liquidity = 500.0 if i % 3 == 0 else 25_000.0
            db.execute(
                "INSERT OR REPLACE INTO pools VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                (
                    pool,
                    base,
                    "Quote".ljust(32, "C")[:32],
                    "pumpswap",
                    first - 900,
                    first,
                    "low" if liquidity < 1000 else "high",
                    first,
                    1,
                    1,
                    1,
                ),
            )
            for slot in slots:
                decay = 0.6 if (i % 3 == 0 and slot - first > 2 * 3600) else 1.0
                db.execute(
                    "INSERT OR REPLACE INTO observations VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                    (
                        slot,
                        pool,
                        "snapshot",
                        "pro",
                        float(slot),
                        slot,
                        1,
                        liquidity * decay,
                        1.0,
                        25.0 if i % 5 else 0.0,
                        2 if i % 5 else 0,
                        1 if i % 5 else 0,
                    ),
                )
    return db


def test_licensing_state_records_determination_and_preserved_restrictions():
    state = licensing.licensing_state(NOW)

    assert state["determination"]["ticket"] == "26850"
    assert state["determination"]["owner_interpretation"] is True
    assert state["determination"]["explicit_written_approval_claimed"] is False
    assert state["entitlement"]["expires_utc"] == "2027-01-01T00:00:00+00:00"
    assert state["entitlement"]["active"] is True

    flags = state["gates"]
    assert flags["raw_redistribution"] is False
    assert flags["llm_training"] is False
    assert flags["external_ai_transfer"] is False
    assert flags["permanent_onchain_commitment_of_licensed_data"] is False
    assert flags["live_ai_inference_spend"] is False
    assert flags["mainnet_expenditure"] is False

    # Default gates are closed: nothing activates without an explicit flag.
    assert flags["historical_archive"] is False
    assert flags["licensed_research"] is False
    assert flags["licensed_publication"] is False
    assert state["retention_hours_authorized"] == 24
    assert state["horizons_resolvable"] == {
        "1h": True,
        "6h": True,
        "24h": False,
        "72h": False,
    }


def test_entitlement_expiry_override_and_renewal_reference(monkeypatch):
    monkeypatch.setenv("DR_ENTITLEMENT_EXPIRES_AT", "2026-12-20T00:00:00Z")
    assert licensing.entitlement_expiry() == licensing.parse_utc("2026-12-20T00:00:00Z")
    assert licensing.is_entitlement_active(licensing.parse_utc("2026-12-19T23:59:00Z"))
    assert not licensing.is_entitlement_active(
        licensing.parse_utc("2026-12-20T00:00:01Z")
    )

    monkeypatch.setenv("DR_ENTITLEMENT_RENEWAL_REFERENCE", "renewal-2027-q1")
    state = licensing.licensing_state(licensing.parse_utc("2026-12-10T00:00:00Z"))
    assert state["entitlement"]["renewal_reference"] == "renewal-2027-q1"
    assert "renewal_note" in state["entitlement"]

    # A boundary at or before the determination date is a configuration error.
    monkeypatch.setenv("DR_ENTITLEMENT_EXPIRES_AT", "2026-11-01T00:00:00Z")
    with pytest.raises(ValueError, match="later than the licensing"):
        licensing.entitlement_expiry()
    # Timezone-naive values are rejected rather than silently assumed UTC.
    monkeypatch.setenv("DR_ENTITLEMENT_EXPIRES_AT", "2027-02-01T00:00:00")
    with pytest.raises(ValueError, match="naive"):
        licensing.entitlement_expiry()


def test_collection_is_suspended_after_expiry(monkeypatch):
    licensing.assert_collection_allowed(NOW)
    monkeypatch.setenv("DR_ENTITLEMENT_EXPIRES_AT", "2026-12-10T00:00:00Z")
    expired = licensing.parse_utc("2026-12-11T00:00:00Z")
    with pytest.raises(EntitlementExpired, match="suspended"):
        licensing.assert_collection_allowed(expired)
    # Gates cannot stay open by flag alone once the entitlement lapses.
    monkeypatch.setenv("DR_HISTORICAL_ARCHIVE_ENABLED", "1")
    monkeypatch.setenv("DR_LICENSED_RESEARCH_ENABLED", "1")
    monkeypatch.setenv("DR_LICENSED_PUBLICATION_ENABLED", "1")
    assert licensing.historical_archive_enabled(expired) is False
    assert licensing.research_enabled(expired) is False
    assert licensing.publication_enabled(expired) is False
    assert licensing.training_authorization(expired) == {
        "training_authorized": False,
        "grant_reference": None,
    }


def test_horizons_activate_only_when_retention_supports_full_resolution(gates):
    retention = licensing.authorized_retention_hours(NOW)
    assert retention >= 24 * 30
    assert licensing.check_horizons_supported(NOW) == {
        f"{h}h": retention_resolvability(h, retention_hours=retention)[0]
        for h in HORIZONS
    }
    assert all(licensing.check_horizons_supported(NOW).values())

    # Archive gate closed -> the conservative 24h bound returns and long
    # horizons are excluded again; scientific eligibility is never dropped.
    gates.setenv("DR_HISTORICAL_ARCHIVE_ENABLED", "0")
    assert licensing.authorized_retention_hours(NOW) == 24
    assert licensing.check_horizons_supported(NOW)["72h"] is False


def test_archive_is_idempotent_verifiable_and_restart_safe(
    gates, tmp_path, monkeypatch
):
    monkeypatch.setenv("DR_ARCHIVE_MIN_AGE_HOURS", "0")
    store = _seed_store(tmp_path / "station.sqlite", pools=6, hours=6)
    archive_db = connect_archive(tmp_path / "archive.sqlite")
    config = ArchiveConfig.from_env(NOW)

    first = flush(store, archive_db, now=NOW, config=config)
    inserted = first["kinds"]["observations"]["inserted"]
    assert inserted > 0
    assert first["kinds"]["observations"]["partitions_sealed"] >= 1

    # Idempotent: a repeated flush over the same window inserts nothing new.
    second = flush(store, archive_db, now=NOW, config=config)
    assert second["kinds"]["observations"]["inserted"] == 0
    archived = archive_db.execute(
        "SELECT count(*) FROM archived_observations"
    ).fetchone()[0]
    assert archived == inserted

    # Manifest digests recompute exactly from the rows.
    report = verify(archive_db)
    assert report["ok"] is True
    assert report["partitions"] >= 1
    assert report["rows"] >= inserted

    # Restart recovery: the watermark is durable and tracks the highest slot.
    watermark = archive_db.execute(
        "SELECT value FROM archive_state WHERE name='watermark/observations'"
    ).fetchone()[0]
    assert (
        watermark
        == archive_db.execute("SELECT max(slot) FROM archived_observations").fetchone()[
            0
        ]
    )

    # Integrity verification detects any mutation of archived licensed values.
    with archive_db:
        archive_db.execute(
            "UPDATE archived_observations SET liquidity = liquidity + 1.0 "
            "WHERE rowid = (SELECT min(rowid) FROM archived_observations)"
        )
    broken = verify(archive_db)
    assert broken["ok"] is False
    assert broken["mismatches"][0]["partition"].startswith("observations/")

    growth = stats(archive_db)
    assert growth["rows"]["observations"] == inserted
    assert growth["total_rows"] >= inserted
    assert growth["retention_hours"] >= 24 * 30
    assert growth["storage_bytes"] > 0

    plan = prune(archive_db, now=NOW, retention_hours=24, dry_run=True)
    assert plan["dry_run"] is True
    assert (
        archive_db.execute("SELECT count(*) FROM archived_observations").fetchone()[0]
        == inserted
    )


def test_archive_refuses_when_gate_closed_or_entitlement_expired(tmp_path, monkeypatch):
    monkeypatch.delenv("DR_HISTORICAL_ARCHIVE_ENABLED", raising=False)
    store = _seed_store(tmp_path / "station.sqlite", pools=2, hours=2)
    archive_db = connect_archive(tmp_path / "archive.sqlite")
    with pytest.raises(ArchiveDisabled):
        flush(store, archive_db, now=NOW)
    monkeypatch.setenv("DR_HISTORICAL_ARCHIVE_ENABLED", "1")
    monkeypatch.setenv("DR_ENTITLEMENT_EXPIRES_AT", "2026-12-10T00:00:00Z")
    with pytest.raises(EntitlementExpired):
        flush(store, archive_db, now=licensing.parse_utc("2026-12-11T00:00:00Z"))


def _write_editions(editions: Path) -> None:
    editions.mkdir(parents=True, exist_ok=True)
    payloads = {
        "2026-12-01": {"synthetic": True, "published": False},
        "2026-12-02": {"synthetic": False, "published": True},
        "2026-12-03": {"synthetic": False, "published": False},
    }
    for date, flags in payloads.items():
        (editions / f"daily-reckoning-{date}.json").write_text(
            json.dumps(
                {
                    "edition": {
                        "edition_date_utc": date,
                        "synthetic_draft": flags["synthetic"],
                    },
                    "publication_gate": {
                        "synthetic_draft": flags["synthetic"],
                        "public_release_authorized": flags["published"],
                    },
                    "source_classification": "restricted_derivatives",
                }
            ),
            encoding="utf-8",
        )


def test_deletion_plan_counts_locations_and_preserves_publications(
    gates, tmp_path, monkeypatch
):
    import observatory.deletion as deletion_module

    private = tmp_path / ".private"
    editions = private / "editions"
    _write_editions(editions)
    monkeypatch.setattr(deletion_module, "PRIVATE", private)
    monkeypatch.setenv("DR_ARCHIVE_MIN_AGE_HOURS", "0")

    store = _seed_store(tmp_path / "station.sqlite", pools=3, hours=2)
    archive_db = connect_archive(tmp_path / "archive.sqlite")
    flush(store, archive_db, now=NOW, config=ArchiveConfig.from_env(NOW))

    inv = inventory(db=store, archive_db=archive_db, editions_dir=editions)
    assert inv["operational_store"]["total"] > 0
    assert inv["longitudinal_archive"]["total"] > 0
    assert inv["editions"]["preserved"] == 2
    assert inv["editions"]["retention_unresolved"] == 1
    assert any(loc["kind"] == "cloudflare_r2" for loc in inv["locations"])

    plan = deletion_plan(db=store, archive_db=archive_db, editions_dir=editions)
    assert plan["dry_run"] is True
    assert plan["confirmation_required"] == CONFIRMATION_PHRASE
    deleted = plan["buckets"]["deleted_on_termination"]["counts"]
    assert deleted["archive_rows"] > 0
    assert deleted["operational_rows"] > 0
    unresolved = plan["buckets"]["retention_unresolved"]["artifacts"]
    assert [a["edition_date_utc"] for a in unresolved] == ["2026-12-03"]
    assert any("Time Travel" in line for line in plan["backup_limitations"])
    assert plan["cloudflare"]["requires_operator"] is True

    # A wrong phrase deletes nothing at all.
    with pytest.raises(PermissionError, match="confirmation phrase"):
        execute_deletion(confirm="nope", db=store, archive_db=archive_db)
    assert (
        archive_db.execute("SELECT count(*) FROM archived_observations").fetchone()[0]
        > 0
    )

    result = execute_deletion(
        confirm=CONFIRMATION_PHRASE, db=store, archive_db=archive_db
    )
    assert result["deleted"]["operational_tables"]
    assert (
        archive_db.execute("SELECT count(*) FROM archived_observations").fetchone()[0]
        == 0
    )
    assert store.execute("SELECT count(*) FROM observations").fetchone()[0] == 0
    # Qualifying dated publications and unresolved artifacts survive deletion.
    assert (editions / "daily-reckoning-2026-12-01.json").exists()
    assert (editions / "daily-reckoning-2026-12-02.json").exists()
    assert (editions / "daily-reckoning-2026-12-03.json").exists()
    assert purge(archive_db)["observations"] == 0


def _research_config(**overrides):
    defaults = {
        "targets": ("liquidity_drop_50",),
        "horizons": (1, 6),
        "origin_stride_hours": 4,
        "lookback_hours": 2,
        "min_train": 20,
        "min_eval": 10,
        "min_sample_size": 10,
    }
    defaults.update(overrides)
    return LicensedResearchConfig(**defaults)


def test_research_is_blocked_while_the_gate_is_closed(tmp_path, monkeypatch):
    monkeypatch.delenv("DR_LICENSED_RESEARCH_ENABLED", raising=False)
    store = _seed_store(tmp_path / "station.sqlite", pools=3, hours=2)
    with pytest.raises(LicensingActivationRequired):
        run_licensed_research(store, now=NOW, config=_research_config())


def test_licensed_research_fits_models_with_temporal_separation(gates, tmp_path):
    store = _seed_store(tmp_path / "station.sqlite", pools=40, hours=24)
    result = run_licensed_research(store, now=NOW, config=_research_config())

    assert result["schema_version"] == "licensed-research/v1.0"
    assert result["provenance_tier"] == "licensed_observations"
    assert result["provenance"]["mixed_source"] is False
    assert result["provenance"]["independent_rows"] == 0
    assert result["provenance"]["training_authorization"] == {
        "training_authorized": True,
        "grant_reference": "coingecko-support-ticket-26850-owner-approved-interpretation",
    }
    assert result["retention_hours"] >= 24 * 30
    assert result["population"]["distinct_base_mints"] > 0

    entry = result["targets"]["liquidity_drop_50/1h"]
    assert entry["dataset"]["resolved"] > 0
    assert entry["dataset"]["clusters"] <= result["population"]["pools"]
    split = entry["split"]
    assert split["eval_n"] > 0
    assert split["embargo_hours"] == 2  # horizon + settlement margin
    assert entry["eligible"] is True
    models = entry["evaluation"]["models"]
    assert "tier2_logistic_regression" in models
    assert "tier1_stratified_base_rate" in models
    for evaluation in models.values():
        assert (
            evaluation["brier_score"] is None or 0.0 <= evaluation["brier_score"] <= 1.0
        )
        assert evaluation["murphy_decomposition"]["n"] >= 0

    # 72h is not requested here; requesting it with 24h of observations yields an
    # honest insufficient-evidence result rather than fabricated labels.
    short = run_licensed_research(
        _seed_store(tmp_path / "short.sqlite", pools=6, hours=6),
        now=NOW,
        config=_research_config(horizons=(72,)),
    )
    assert short["targets"]["liquidity_drop_50/72h"]["eligible"] is False
    assert short["targets"]["liquidity_drop_50/72h"]["reason"] == "insufficient_samples"


def test_temporal_split_enforces_embargo_and_never_leaks():
    rows = [
        {"origin_utc": 1000 + i * 3600, "challenge_id": f"{i:032x}"} for i in range(40)
    ]
    train, evaluation, meta = temporal_split(
        rows, horizon_hours=6, eval_fraction=0.3, embargo_hours=1
    )
    assert train and evaluation
    assert max(r["origin_utc"] for r in train) + 7 * 3600 <= min(
        r["origin_utc"] for r in evaluation
    )
    assert meta["embargo_hours"] == 7
    assert len(train) + len(evaluation) <= len(rows)


def test_publication_stays_fail_closed_then_publishes_authorized_aggregates(
    gates, tmp_path, monkeypatch
):
    store = _seed_store(tmp_path / "station.sqlite", pools=40, hours=24)
    research = run_licensed_research(store, now=NOW, config=_research_config())

    # Gate closed: identical to today's behaviour, nothing licensed is exposed.
    monkeypatch.setenv("DR_LICENSED_PUBLICATION_ENABLED", "0")
    closed = generate_live_public_bundle(
        ingest_diag=None, forecast_diag=None, licensed_research=research
    )
    assert "licensed_research" not in closed["panels"]
    assert closed["panels"]["lifecycle_atlas"]["presentation_mode"] == (
        "licensing_restricted"
    )
    assert closed["panels"]["daily_reckoning"]["editions"] == []
    assert closed["mixed_source_contributed"] is False
    assert (
        "Research payload withheld"
        in closed["publication_authorization"]["coingecko_licensing_notice"]
    )

    # Gate open: the owner-approved interpretation now permits *limited* public
    # aggregate research. The narrow permission is what makes this pass, and the
    # artifact must record the real basis of authorization.
    monkeypatch.setenv("DR_LICENSED_PUBLICATION_ENABLED", "1")
    live = generate_live_public_bundle(
        ingest_diag=None, forecast_diag=None, licensed_research=research
    )
    validate_public_artifact(live)

    panel = live["panels"]["licensed_research"]
    assert panel["presentation_mode"] == "live_authorized"
    assert panel["evidence_classification"] == ARTIFACT_RESTRICTED_DERIVATIVES
    assert panel["aggregate_only"] is True
    assert panel["attribution"].startswith("Data by Coingecko API")
    assert panel["forecast_evaluation"]

    assert live["mixed_source_contributed"] is True
    assert ARTIFACT_RESTRICTED_DERIVATIVES in live["source_tiers"]
    auth = live["publication_authorization"]
    assert auth["grant_reference"] == licensing.OWNER_INTERPRETATION_REFERENCE
    assert auth["scope"] == "dated_attributed_aggregate_research"
    assert auth["authority_source"] == "owner_approved_interpretation"
    # Honest record: this is an interpretation, not written approval of every use.
    assert auth["explicit_written_approval_claimed"] is False

    # No raw payloads, no credentials, no per-entity identifiers may appear.
    serialized = json.dumps(live)
    assert "raw_payload" not in serialized
    assert "raw_json" not in serialized
    assert "TestPool" not in serialized
    assert not re.search(r"\b[1-9A-HJ-NP-Za-km-z]{32,44}\b", json.dumps(panel))

    # The private preview boundary is unchanged and still available.
    preview = build_licensed_preview(research, now=NOW)
    assert preview["access_scope"] == "private_preview"
    assert preview["public_boundary"] == "blocked"
    assert preview["licensing"]["raw_data_included"] is False
    assert preview["panels"]["licensed_research"]["forecast_evaluation"]


def test_narrow_public_permission_still_fails_closed_on_abuse(
    gates, tmp_path, monkeypatch
):
    """The Phase 4.2 permission is narrow: every escalation must still be refused."""
    store = _seed_store(tmp_path / "station.sqlite", pools=20, hours=24)
    research = run_licensed_research(store, now=NOW, config=_research_config())
    monkeypatch.setenv("DR_LICENSED_PUBLICATION_ENABLED", "1")
    live = generate_live_public_bundle(
        ingest_diag=None, forecast_diag=None, licensed_research=research
    )

    # 1. A different (self-issued) grant reference is not accepted.
    wrong_grant = json.loads(json.dumps(live))
    wrong_grant["publication_authorization"]["grant_reference"] = "self-issued"
    with pytest.raises(PermissionError, match="owner interpretation"):
        validate_public_artifact(wrong_grant)

    # 2. Claiming explicit written approval is a misrepresentation -> refuse.
    overclaim = json.loads(json.dumps(live))
    overclaim["publication_authorization"]["explicit_written_approval_claimed"] = True
    with pytest.raises(PermissionError, match="written approval"):
        validate_public_artifact(overclaim)

    # 3. Any other scope is refused.
    wrong_scope = json.loads(json.dumps(live))
    wrong_scope["publication_authorization"]["scope"] = "bulk_redistribution"
    with pytest.raises(PermissionError, match="scope"):
        validate_public_artifact(wrong_scope)

    # 4. A restricted panel must declare aggregate_only.
    not_aggregate = json.loads(json.dumps(live))
    not_aggregate["panels"]["licensed_research"]["aggregate_only"] = False
    with pytest.raises(PermissionError, match="aggregate_only"):
        validate_public_artifact(not_aggregate)

    # 5. Entity-level licensed records inside the panel are refused.
    leaky = json.loads(json.dumps(live))
    leaky["panels"]["licensed_research"]["population"]["example_pool"] = (
        "So11111111111111111111111111111111111111112"
    )
    with pytest.raises(PermissionError, match="entity identifier"):
        validate_public_artifact(leaky)

    # 6. Raw payload keys inside the panel are refused.
    raw = json.loads(json.dumps(live))
    raw["panels"]["licensed_research"]["raw_payload"] = []
    with pytest.raises(PermissionError, match="raw_payload"):
        validate_public_artifact(raw)

    # 7. Raw licensed observations are never publishable, grant or not.
    raw_observations = json.loads(json.dumps(live))
    raw_observations["evidence_classification"] = "licensed_observations"
    with pytest.raises(PermissionError, match="grant_reference"):
        validate_public_artifact(raw_observations)

    # 8. Releasing a preserved restriction through this permission is refused.
    released = json.loads(json.dumps(live))
    released["licensing"]["preserved_restrictions"] = [
        k
        for k in released["licensing"]["preserved_restrictions"]
        if k != "external_ai_transfer_of_licensed_evidence"
    ]
    with pytest.raises(PermissionError, match="preserved restrictions"):
        validate_public_artifact(released)


def test_licensed_edition_requires_an_open_publication_gate(
    gates, tmp_path, monkeypatch
):
    store = _seed_store(tmp_path / "station.sqlite", pools=20, hours=24)
    research = run_licensed_research(store, now=NOW, config=_research_config())

    monkeypatch.setenv("DR_LICENSED_PUBLICATION_ENABLED", "0")
    assert build_licensed_edition(research, now=NOW) is None
    artifact = ResearchArtifact(**research["research_artifact"])
    with pytest.raises(PermissionError, match="publication gate"):
        generate_daily_reckoning_package(
            edition_date_utc="2026-12-02",
            published_at_utc="2026-12-02T23:00:00Z",
            artifact=artifact,
            leaderboard=None,
            original_findings=["finding"],
            limitations=["limitation"],
            synthetic_draft=False,
        )

    monkeypatch.setenv("DR_LICENSED_PUBLICATION_ENABLED", "1")
    edition = build_licensed_edition(
        research, now=NOW, output_dir=tmp_path / "editions"
    )
    assert edition is not None
    assert edition["synthetic_draft"] is False
    assert edition["edition_date_utc"] == "2026-12-02"
    assert "Data by Coingecko API" in edition["markdown"]
    gate = edition["metadata"]["publication_gate"]
    assert gate["public_release_authorized"] is True
    assert gate["licensing_authorization"]["grant_reference"] == (
        licensing.OWNER_INTERPRETATION_REFERENCE
    )
    assert (tmp_path / "editions" / "daily-reckoning-2026-12-02.md").exists()


def test_private_preview_boundary_rejects_tampering_and_entity_identifiers(
    gates, tmp_path
):
    store = _seed_store(tmp_path / "station.sqlite", pools=24, hours=24)
    research = run_licensed_research(store, now=NOW, config=_research_config())
    preview = build_licensed_preview(research, now=NOW)

    # A preview that claims to be public is refused outright.
    tampered = json.loads(json.dumps(preview))
    tampered["public_boundary"] = "open"
    with pytest.raises(PermissionError, match="public_boundary"):
        validate_private_preview_artifact(tampered)

    # A per-entity identifier inside an aggregate panel is refused.
    leaky = json.loads(json.dumps(preview))
    leaky["panels"]["licensed_research"]["population"]["example_pool"] = (
        "So11111111111111111111111111111111111111112"
    )
    with pytest.raises(PermissionError, match="entity identifier"):
        validate_private_preview_artifact(leaky)

    # A raw payload key is refused even in the private boundary.
    raw = json.loads(json.dumps(preview))
    raw["panels"]["licensed_research"]["raw_payload"] = []
    with pytest.raises(PermissionError, match="raw_payload"):
        validate_private_preview_artifact(raw)

    # The written artifact lives under an explicit private directory only.
    written = write_private_preview(preview, tmp_path / "previews")
    assert written["path"].startswith(str(tmp_path / "previews"))
    assert Path(written["path"]).exists()

    # With the research gate closed the private preview cannot be produced at all.
    gates.setenv("DR_LICENSED_RESEARCH_ENABLED", "0")
    with pytest.raises(PermissionError, match="research gate"):
        build_licensed_preview(research, now=NOW)
