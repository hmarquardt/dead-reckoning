#!/usr/bin/env python3
"""Regression tests for December 13 fail-closed evidence lock and schema checks."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import evidence_lock as el

VIDEO_ROOT = Path(__file__).resolve().parent.parent
REAL_CANONICAL = VIDEO_ROOT / "canonical-evidence-manifest.json"


def _sample_dec13_licensed_research() -> dict:
    return {
        "research_digest": {
            "edition_date_utc": "2026-12-13",
            "findings": [
                {
                    "id": "lifecycle-and-distress",
                    "headline": "23 of 63 monitored licensed pools (36.5%) are distressed or dormant",
                    "detail": "One classification per monitored pool in the working window yields 33 stable.",
                },
                {
                    "id": "independent-native-reserves",
                    "headline": "15 of 20 independent pools are reserve-immobile; median native quote ratio is 1",
                    "detail": "Across 71.75 h of post-unit-epoch finalized Solana snapshots, 15 of 20 pools recorded zero changes.",
                },
                {
                    "id": "independent-drawdowns-recoveries",
                    "headline": "Independent panel recorded 0 persistent >=50% collapse(s) and 0 recovery/recoveries to >=80%",
                    "detail": "Using each pool's own post-epoch baseline in raw quote units, 0 of 20 crossed below 50 percent during 71.75 h.",
                },
            ],
        }
    }


class EvidenceLockDec13RegressionTests(unittest.TestCase):
    def test_parses_actual_dec13_research_digest_findings_headline_schema(self) -> None:
        lr = _sample_dec13_licensed_research()
        findings = el.parse_research_digest_findings(lr)
        self.assertIn("independent-drawdowns-recoveries", findings)
        self.assertIn("independent-native-reserves", findings)
        rolling = el.extract_rolling_independent_metrics(findings)
        self.assertEqual(rolling["rolling_persistent_collapses"], 0)
        self.assertEqual(rolling["rolling_recoveries_80pct"], 0)
        self.assertEqual(rolling["rolling_immobile_pools"], 15)
        self.assertEqual(rolling["rolling_tracked_pools"], 20)

    def test_fails_closed_on_missing_malformed_or_legacy_findings_detail_schema(
        self,
    ) -> None:
        # 1. Legacy Dec 8 findings_detail-only payload MUST fail closed rather than falling back to 1/20
        legacy_payload = {
            "research_digest": {
                "findings_detail": [
                    {"title": "recorded 1 persistent >=50% collapse(s) and 0 recovery"}
                ]
            }
        }
        with self.assertRaises(ValueError):
            el.parse_research_digest_findings(legacy_payload)

        # 2. Missing independent-drawdowns-recoveries item
        incomplete_lr = _sample_dec13_licensed_research()
        incomplete_lr["research_digest"]["findings"] = [
            f
            for f in incomplete_lr["research_digest"]["findings"]
            if f["id"] != "independent-drawdowns-recoveries"
        ]
        parsed = el.parse_research_digest_findings(incomplete_lr)
        with self.assertRaises(ValueError):
            el.extract_rolling_independent_metrics(parsed)

        # 3. Malformed headline (missing numeric match)
        bad_headline = _sample_dec13_licensed_research()
        bad_headline["research_digest"]["findings"][2]["headline"] = (
            "Unparseable drawdown text"
        )
        with self.assertRaises(ValueError):
            el.extract_rolling_independent_metrics(
                el.parse_research_digest_findings(bad_headline)
            )

        # 4. Missing or mismatched canonical manifest cutoff fails closed
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp) / "missing.json"
            with self.assertRaises(ValueError):
                el.load_canonical_manifest(tmp_path)

            bad_canon = json.loads(REAL_CANONICAL.read_text(encoding="utf-8"))
            bad_canon["cutoff"]["cutoff_utc"] = "2026-12-08T19:15:48Z"
            tmp_path.write_text(json.dumps(bad_canon), encoding="utf-8")
            with self.assertRaises(ValueError):
                el.load_canonical_manifest(tmp_path)

    def test_separates_rolling_72h_versus_full_e1_population_metrics(self) -> None:
        canonical = el.load_canonical_manifest(REAL_CANONICAL)
        rolling = el.extract_rolling_independent_metrics(
            el.parse_research_digest_findings(_sample_dec13_licensed_research())
        )
        summary = el.build_population_summary(canonical, rolling)
        self.assertEqual(summary["rolling_dashboard_71_75h"]["persistent_collapses"], 0)
        self.assertEqual(summary["rolling_dashboard_71_75h"]["immobile_pools"], 15)
        self.assertEqual(summary["full_e1_10_82d"]["e1_drawdowns_50pct"], 3)
        self.assertEqual(summary["full_e1_10_82d"]["e1_recoveries_50pct"], 1)
        self.assertEqual(summary["full_e1_10_82d"]["e1_recoveries_80pct"], 0)
        self.assertEqual(summary["full_e1_10_82d"]["e1_immobile_full_span"], 3)
        self.assertEqual(summary["full_e1_10_82d"]["span_days"], 10.82)

    def test_distinguishes_drawdown_and_persistent_distress_cohorts(self) -> None:
        canonical = el.load_canonical_manifest(REAL_CANONICAL)
        rolling = el.extract_rolling_independent_metrics(
            el.parse_research_digest_findings(_sample_dec13_licensed_research())
        )
        summary = el.build_population_summary(canonical, rolling)
        cohorts = summary["distinct_cohorts"]
        self.assertEqual(cohorts["e1_drawdown_pools"], 3)
        self.assertEqual(cohorts["v3_distinct_collapsing_pools"], 2)
        self.assertEqual(cohorts["coingecko_non_repricing_windows"], 242)
        self.assertEqual(cohorts["coingecko_non_repricing_distinct_pools"], 140)
        self.assertEqual(
            cohorts["coingecko_non_repricing_2h_recoveries_distinct_pools"], 0
        )

    def test_matured_72h_round_counts_match_canonical_evidence(self) -> None:
        canonical = el.load_canonical_manifest(REAL_CANONICAL)
        rolling = el.extract_rolling_independent_metrics(
            el.parse_research_digest_findings(_sample_dec13_licensed_research())
        )
        summary = el.build_population_summary(canonical, rolling)
        self.assertEqual(summary["matured_72h_cohorts"]["rounds_72h_total"], 18)
        self.assertEqual(summary["matured_72h_cohorts"]["rounds_72h_matured"], 12)
        self.assertEqual(summary["matured_72h_cohorts"]["challenges_72h_matured"], 360)

    def test_canonical_evidence_cutoff_consistency_enforced_fail_closed(self) -> None:
        canonical = el.load_canonical_manifest(REAL_CANONICAL)
        canon_rec = canonical["verified_devnet_receipt_for_submission_and_video"]
        sig = canon_rec.get("tx_signature") or canon_rec.get("signature")
        with tempfile.TemporaryDirectory() as tmp:
            td = Path(tmp)
            canon_p = td / "canonical.json"
            lock_p = td / "lock.json"
            scenes_p = td / "scenes.json"
            cap_p = td / "capture.json"
            sm_p = td / "scene-manifest.json"

            canon_p.write_text(
                REAL_CANONICAL.read_text(encoding="utf-8"), encoding="utf-8"
            )
            lock_obj = {
                "canonical_cutoff_utc": el.EXPECTED_CUTOFF_UTC,
                "as_of_date": "2026-12-13",
                "snapshot": {"artifact_id": "independent-public-2026-12-13T15"},
                "rolling_vs_full_e1": {
                    "full_e1_10_82d": {"e1_drawdowns_50pct": 3},
                    "distinct_cohorts": {"v3_distinct_collapsing_pools": 2},
                    "matured_72h_cohorts": {"rounds_72h_matured": 12},
                },
                "verified_devnet_receipt": {
                    "signature": sig,
                    "round_id": "ai-1797165000-24h",
                    "headroom_seconds": 576,
                },
            }
            lock_p.write_text(json.dumps(lock_obj), encoding="utf-8")

            scenes_obj = {
                "evidence_lock_canonical_cutoff_utc": el.EXPECTED_CUTOFF_UTC,
                "evidence_lock_snapshot_id": "independent-public-2026-12-13T15",
                "evidence_lock_as_of_date": "2026-12-13",
                "scenes": [{"id": "scene-01", "narration": "Test narration."}],
            }
            scenes_p.write_text(json.dumps(scenes_obj), encoding="utf-8")
            sm_p.write_text(
                json.dumps({"scenes": scenes_obj["scenes"]}), encoding="utf-8"
            )

            cap_obj = {
                "canonical_cutoff_utc": el.EXPECTED_CUTOFF_UTC,
                "compliance": {"live_coingecko_dashboard_panels_excluded": True},
                "clips": [
                    {
                        "scene_id": "scene-04",
                        "rendered_five_model_check": {"passed": True, "model_count": 5},
                    },
                    {
                        "scene_id": "scene-05",
                        "verified_signature": sig,
                    },
                ],
            }
            cap_p.write_text(json.dumps(cap_obj), encoding="utf-8")

            # Clean pass on aligned artifacts
            self.assertEqual(
                el.check_consistency(lock_p, scenes_p, canon_p, cap_p, sm_p), 0
            )

            # Fail on missing/failed 5-model DOM check
            bad_cap = json.loads(json.dumps(cap_obj))
            bad_cap["clips"][0]["rendered_five_model_check"] = {
                "passed": False,
                "model_count": 1,
            }
            cap_p.write_text(json.dumps(bad_cap), encoding="utf-8")
            self.assertEqual(
                el.check_consistency(lock_p, scenes_p, canon_p, cap_p, sm_p), 1
            )

            # Restore cap and fail on cutoff drift
            cap_p.write_text(json.dumps(cap_obj), encoding="utf-8")
            bad_lock = json.loads(json.dumps(lock_obj))
            bad_lock["canonical_cutoff_utc"] = "2026-12-08T19:15:48Z"
            lock_p.write_text(json.dumps(bad_lock), encoding="utf-8")
            self.assertEqual(
                el.check_consistency(lock_p, scenes_p, canon_p, cap_p, sm_p), 1
            )


if __name__ == "__main__":
    unittest.main()
