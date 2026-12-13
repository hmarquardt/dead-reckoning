#!/usr/bin/env python3
"""Unit tests for the closed-loop narration verification system."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
import wave
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import master_audio
import narration_verifier as nv
import tts_engine

SCENES_PATH = Path(__file__).resolve().parent.parent / "scenes.json"


def _write_dummy_wav(path: Path, seconds: float = 4.0) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    n_frames = int(48000 * seconds)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(48000)
        wf.writeframes(b"\x00\x00" * n_frames)


class NarrationVerifierTests(unittest.TestCase):
    def test_harmless_numeric_and_date_formatting_passes(self) -> None:
        canonical = (
            "As of December eighth, over two thousand pools entered the twenty-four-hour "
            "discovery frame with zero gaps; inside the smaller monitored cohort of sixty pools, "
            "sixty-three percent are stable and twenty-three percent are dormant or distressed."
        )
        whisper = (
            "As of December 8, over 2,000 pools entered the 24-hour "
            "discovery frame with 0 gaps. Inside the smaller monitored cohort of 60 pools, "
            "63% are stable and 23% are dormant or distressed."
        )
        res = nv.verify_transcript(canonical, whisper, duration_s=18.0)
        self.assertTrue(
            res["passed"], f"Expected pass, got failures: {res['failure_reasons']}"
        )
        self.assertEqual(res["wer"], 0.0)
        self.assertTrue(res["numerical_findings"]["passed"])

    def test_dec_13_and_14_numeric_formatting_passes(self) -> None:
        canonical = (
            "In the Receipt Book, inspect this December fourteenth twenty-four-hour AI batch "
            "of three hundred forty-five forecasts on Solana Explorer."
        )
        whisper = (
            "In the Receipt Book, inspect this December 14th 24-hour AI batch "
            "of 345 forecasts on Solana Explorer."
        )
        res = nv.verify_transcript(canonical, whisper, duration_s=9.0)
        self.assertTrue(
            res["passed"], f"Expected pass, got failures: {res['failure_reasons']}"
        )
        self.assertEqual(res["numerical_findings"]["expected"], ["14", "24", "345"])

    def test_rejects_token_to_taken_pronunciation_error(self) -> None:
        canonical = (
            "Dead Reckoning is live at deadreckoning dot elasticbanana dot com, "
            "with open-source code on GitHub. Every token has a life expectancy. "
            "Every prediction has a receipt."
        )
        whisper = (
            "Dead Reckoning is live at deadreckoning.elasticbanana.com, "
            "with open-source code on GitHub. Every taken has a life expectancy. "
            "Every prediction has a receipt."
        )
        res = nv.verify_transcript(canonical, whisper, duration_s=11.0)
        self.assertFalse(res["passed"])
        self.assertFalse(res["closing_tagline"]["passed"])
        self.assertTrue(
            any("token" in e and "taken" in e for e in res["consequential_errors"])
        )

    def test_rejects_truncated_closing_tagline(self) -> None:
        canonical = (
            "Dead Reckoning is live at deadreckoning dot elasticbanana dot com, "
            "with open-source code on GitHub. Every token has a life expectancy. "
            "Every prediction has a receipt."
        )
        whisper = (
            "Dead Reckoning is live at deadreckoning.elasticbanana.com, "
            "with open-source code on GitHub. Every token has a life expectancy."
        )
        res = nv.verify_transcript(canonical, whisper, duration_s=9.0)
        self.assertFalse(res["passed"])
        self.assertFalse(res["closing_tagline"]["passed"])
        self.assertTrue(len(res["omissions"]) > 0)

    def test_rejects_conversational_preamble(self) -> None:
        canonical = "Every token has a life expectancy. Every prediction has a receipt."
        whisper = (
            "All right, let me read that aloud for you now. "
            "Every token has a life expectancy. Every prediction has a receipt."
        )
        res = nv.verify_transcript(canonical, whisper, duration_s=6.0)
        self.assertFalse(res["passed"])
        self.assertTrue(len(res["unauthorized_commentary"]) > 0)
        self.assertTrue(len(res["insertions"]) > 0)

    def test_rejects_plural_singular_and_article_omission(self) -> None:
        canonical = (
            "In the December eighth data, one of twenty independent pools saw a fifty-percent "
            "quote-reserve drawdown with zero recoveries so far."
        )
        whisper = (
            "In the December 8th data, 1 of 20 independent pools saw 50% "
            "quote reserve drawdown with zero recovery so far."
        )
        res = nv.verify_transcript(canonical, whisper, duration_s=10.0)
        self.assertFalse(res["passed"])
        self.assertIn("a", res["omissions"])
        self.assertIn("recoveries -> recovery", res["substitutions"])

    def test_rejects_wrong_numerical_finding(self) -> None:
        canonical = "Inside the smaller monitored cohort of sixty pools, sixty-three percent are stable."
        whisper = "Inside the smaller monitored cohort of 60 pools, 62% are stable."
        res = nv.verify_transcript(canonical, whisper, duration_s=6.0)
        self.assertFalse(res["passed"])
        self.assertFalse(res["numerical_findings"]["passed"])

    def test_rejects_mangled_technical_term(self) -> None:
        canonical = "Every forecast batch is hashed into a Merkle root and committed to Solana Devnet as an SPL Memo."
        whisper = "Every forecast batch is hashed into a miracle root and committed to Solana Devnet as an SPL Memo."
        res = nv.verify_transcript(canonical, whisper, duration_s=8.0)
        self.assertFalse(res["passed"])
        self.assertFalse(res["technical_terms"]["passed"])
        self.assertTrue(
            any("merkle" in m for m in res["technical_terms"]["mismatches"])
        )

    def test_all_current_scenes_self_verify_cleanly(self) -> None:
        scenes = json.loads(SCENES_PATH.read_text(encoding="utf-8"))["scenes"]
        self.assertEqual(len(scenes), 7)
        for sc in scenes:
            realistic_dur = round(len(sc["narration"].split()) / 2.4, 2)
            res = nv.verify_transcript(
                sc["narration"], sc["narration"], duration_s=realistic_dur
            )
            self.assertTrue(
                res["passed"],
                f"Scene {sc['id']} failed self-verification: {res['failure_reasons']}",
            )
            if sc["id"] == "scene-07":
                self.assertTrue(res["closing_tagline"]["required_in_scene"])
                self.assertEqual(len(res["closing_tagline"]["checks"]), 2)
                self.assertTrue(res["closing_tagline"]["passed"])

    def test_scene_03_04_05_06_realistic_whisper_outputs_pass(self) -> None:
        scenes = {
            s["id"]: s
            for s in json.loads(SCENES_PATH.read_text(encoding="utf-8"))["scenes"]
        }
        samples = {
            "scene-03": (
                "Using CoinGecko Analyst API and GeckoTerminal across 11 days with 0 gaps, "
                "we observed over 24,000 pools and followed 768 in daily cohorts, "
                "where the estimated proportion avoiding a 50% liquidity loss over 24 hours after enrollment is nearly 61%. "
                "0 of 140 distinct non-repricing pools recovered to at least half their pre-drop liquidity within 2 hours."
            ),
            "scene-04": (
                "In an isolated worker reading Solana Mainnet PumpSwap vaults directly, 5 leading AI models "
                "compete against conventional baselines on identical frozen evidence across 1, 6, 24, and "
                "72-hour horizons — over 63,000 forecasts including 12 matured "
                "72-hour rounds. Across 40 model comparisons, 0 beat the retrospective empirical reference, "
                "so rankings stay withheld."
            ),
            "scene-05": (
                "Before each outcome window opens, forecasts are hashed into a Merkle root and committed to "
                "Solana Devnet as an SPL Memo. 474 of 481 batches verified ahead of deadline — "
                "including this December 13th batch of 320 forecasts. "
                "A receipt proves timing, never accuracy."
            ),
            "scene-06": (
                "Each day, The Daily Reckoning keeps dated CoinGecko aggregates separate from independent Solana checks, "
                "where 3 of 20 pools saw 50% drawdowns and 0 recovered 80%. "
                "Over 80% of missing swap windows hit 2 hyperactive pools and are never guessed. "
                "With AI spending under $3, publishing that honest negative result matters most."
            ),
        }
        for sid, hyp in samples.items():
            canon = scenes[sid]["narration"]
            dur = round(len(canon.split()) / 2.5, 2)
            res = nv.verify_transcript(canon, hyp, duration_s=dur)
            self.assertTrue(res["passed"], f"{sid} failed: {res['failure_reasons']}")

    def test_url_spoken_vs_dotted_passes(self) -> None:
        canonical = (
            "Dead Reckoning is live at deadreckoning dot elasticbanana dot com, "
            "with open-source code on GitHub. Every token has a life expectancy. "
            "Every prediction has a receipt."
        )
        whisper = (
            "Dead Reckoning is live at deadreckoning.elasticbanana.com, "
            "with open-source code on GitHub. Every token has a life expectancy. "
            "Every prediction has a receipt."
        )
        res = nv.verify_transcript(canonical, whisper, duration_s=11.0)
        self.assertTrue(
            res["passed"], f"Expected pass, got failures: {res['failure_reasons']}"
        )
        self.assertTrue(res["closing_tagline"]["passed"])

    def test_tightened_dec_13_14_templates_verify_and_soundtrack_presets_build(
        self,
    ) -> None:
        canonical = (
            "As of December fourteenth, over two thousand pools entered the twenty-four-hour "
            "discovery frame with zero gaps; in the sixty-pool monitored cohort, "
            "sixty-three percent are stable and twenty-three percent are dormant or distressed."
        )
        whisper = (
            "As of December 14th, over 2,000 pools entered the 24-hour "
            "discovery frame with 0 gaps. In the 60-pool monitored cohort, "
            "63% are stable and 23% are dormant or distressed."
        )
        res = nv.verify_transcript(canonical, whisper, duration_s=14.0)
        self.assertTrue(
            res["passed"], f"Tightened template failed: {res['failure_reasons']}"
        )

        cfg = json.loads(
            (
                Path(__file__).resolve().parent.parent / "narration.config.json"
            ).read_text(encoding="utf-8")
        )
        self.assertTrue(cfg["owner_approved_narrator"]["approved"])
        self.assertEqual(cfg["owner_approved_narrator"]["voice"], "marin")
        self.assertEqual(cfg["soundtrack"]["active_preset"], "mix_c_plus7db")
        self.assertFalse(cfg["soundtrack"]["owner_mix_selection_pending"])
        self.assertTrue(cfg["soundtrack"]["owner_approved_mix"]["approved"])
        self.assertTrue(cfg["creative_freeze"]["frozen"])
        for key in ("mix_a_control", "mix_b_plus4db", "mix_c_plus7db"):
            preset = cfg["soundtrack"]["presets"][key]
            flt = master_audio.build_soundtrack_mix_filter(166.5, preset)
            self.assertIn(f"volume={preset['base_gain_db']:.2f}dB", flt)
            self.assertIn(f"ratio={preset['duck_ratio']}", flt)


class ClosedLoopRetryAndCacheTests(unittest.TestCase):
    def test_retries_and_caches_only_accepted_audio(self) -> None:
        canonical = "Every token has a life expectancy. Every prediction has a receipt."
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            cache_dir = tmp_path / "cache" / "tts"
            staging_dir = cache_dir / "staging"
            rejected_dir = cache_dir / "rejected"
            ledger_path = cache_dir / "spend-ledger.json"

            transcripts = iter(
                [
                    (
                        "Every taken has a life expectancy. Every prediction has a receipt.",
                        0.0004,
                    ),
                    (
                        "Every token has a life expectancy. Every prediction has a receipt.",
                        0.0004,
                    ),
                ]
            )

            def fake_synth(
                provider, model, voice, speed, direction, text, provider_cfg, out_wav
            ):
                _write_dummy_wav(out_wav, seconds=4.5)
                return {"usage": None, "model_transcript": canonical}

            def fake_stt(wav_path, stt_model="whisper-1"):
                return next(transcripts)

            with (
                mock.patch.object(tts_engine, "ROOT", tmp_path),
                mock.patch.object(tts_engine, "CACHE_DIR", cache_dir),
                mock.patch.object(tts_engine, "STAGING_DIR", staging_dir),
                mock.patch.object(tts_engine, "REJECTED_DIR", rejected_dir),
                mock.patch.object(tts_engine, "LEDGER_PATH", ledger_path),
                mock.patch.object(
                    tts_engine, "_synthesize_to_path", side_effect=fake_synth
                ),
                mock.patch.object(
                    nv, "transcribe_audio_independent", side_effect=fake_stt
                ),
            ):
                res = tts_engine.synthesize_verified_cached(
                    scene_id="scene-07",
                    provider="openai_realtime",
                    model="gpt-realtime-2.1",
                    voice="marin",
                    speed=1.0,
                    direction="Warm narrator",
                    tts_text=canonical,
                    canonical_text=canonical,
                    provider_cfg={},
                    cap_usd=10.0,
                    verification_cfg={
                        "enabled": True,
                        "stt_model": "whisper-1",
                        "max_attempts": 3,
                    },
                )
                self.assertFalse(res["cache_hit"])
                self.assertEqual(res["attempts"], 2)
                self.assertEqual(res["retries"], 1)
                self.assertTrue(res["verification"]["passed"])
                self.assertEqual(len(list(rejected_dir.glob("*.wav"))), 1)
                self.assertTrue(res["wav_path"].exists())

                # Second call MUST be a verified cache hit (0 extra synthesis/STT calls)
                res2 = tts_engine.synthesize_verified_cached(
                    scene_id="scene-07",
                    provider="openai_realtime",
                    model="gpt-realtime-2.1",
                    voice="marin",
                    speed=1.0,
                    direction="Warm narrator",
                    tts_text=canonical,
                    canonical_text=canonical,
                    provider_cfg={},
                    cap_usd=10.0,
                    verification_cfg={
                        "enabled": True,
                        "stt_model": "whisper-1",
                        "max_attempts": 3,
                    },
                )
                self.assertTrue(res2["cache_hit"])
                self.assertEqual(
                    res2["accepted_audio_sha256"], res["accepted_audio_sha256"]
                )

    def test_exhausting_3_attempts_fails_closed_without_caching(self) -> None:
        canonical = "Every token has a life expectancy. Every prediction has a receipt."
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            cache_dir = tmp_path / "cache" / "tts"
            staging_dir = cache_dir / "staging"
            rejected_dir = cache_dir / "rejected"
            ledger_path = cache_dir / "spend-ledger.json"

            def fake_synth(
                provider, model, voice, speed, direction, text, provider_cfg, out_wav
            ):
                _write_dummy_wav(out_wav, seconds=4.5)
                return {"usage": None, "model_transcript": canonical}

            def fake_stt(wav_path, stt_model="whisper-1"):
                return (
                    "All right, let me read that. Every token has a life expectancy.",
                    0.0004,
                )

            with (
                mock.patch.object(tts_engine, "ROOT", tmp_path),
                mock.patch.object(tts_engine, "CACHE_DIR", cache_dir),
                mock.patch.object(tts_engine, "STAGING_DIR", staging_dir),
                mock.patch.object(tts_engine, "REJECTED_DIR", rejected_dir),
                mock.patch.object(tts_engine, "LEDGER_PATH", ledger_path),
                mock.patch.object(
                    tts_engine, "_synthesize_to_path", side_effect=fake_synth
                ),
                mock.patch.object(
                    nv, "transcribe_audio_independent", side_effect=fake_stt
                ),
            ):
                with self.assertRaises(RuntimeError) as ctx:
                    tts_engine.synthesize_verified_cached(
                        scene_id="scene-07",
                        provider="openai_realtime",
                        model="gpt-realtime-2.1",
                        voice="marin",
                        speed=1.0,
                        direction="Warm narrator",
                        tts_text=canonical,
                        canonical_text=canonical,
                        provider_cfg={},
                        cap_usd=10.0,
                        verification_cfg={
                            "enabled": True,
                            "stt_model": "whisper-1",
                            "max_attempts": 3,
                        },
                    )
                self.assertIn("MANUAL REVIEW REQUIRED", str(ctx.exception))
                # Zero accepted WAVs in production cache; 3 rejected WAVs quarantined
                self.assertEqual(len(list(cache_dir.glob("*.wav"))), 0)
                self.assertEqual(len(list(rejected_dir.glob("*.wav"))), 3)
                self.assertTrue((cache_dir / "manual-review-required.json").exists())


if __name__ == "__main__":
    unittest.main()
