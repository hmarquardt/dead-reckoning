#!/usr/bin/env python3
"""Produce Mix A (Control), Mix B (+4 dB), and Mix C (+7 dB) soundtrack previews
using the existing owner-approved Marin narration track ($0.00 API cost).

Outputs inside video/out/marin-preview/mix-auditions/:
  - underscore-dynamic.wav   (7-scene dynamic D-Dorian composition, MIT/CC0)
  - mix-A-control.wav        (Existing soundtrack level & ducking control)
  - mix-B-plus4db.wav        (Dynamic underscore, +4 dB base gain, gentle ducking)
  - mix-C-plus7db.wav        (Dynamic underscore, +7 dB base gain, gentle ducking)
  - mix-comparison-report.json (Exact integrated LUFS, True Peak, narration-to-music deltas,
                                and per-scene musical dynamics measurements)
"""

from __future__ import annotations

import json
import subprocess
import sys
from datetime import datetime
from pathlib import Path

UTC = (
    getattr(__import__("datetime"), "UTC", None) or __import__("datetime").timezone.utc
)

sys.path.insert(0, str(Path(__file__).resolve().parent))
import generate_underscore as gu
import master_audio as ma

ROOT = Path(__file__).resolve().parent.parent
CONFIG_PATH = ROOT / "narration.config.json"
MARIN_DIR = ROOT / "out" / "marin-preview"
MARIN_VOICE_WAV = MARIN_DIR / "narration-marin.wav"
MARIN_TIMINGS = MARIN_DIR / "render-timings.json"
LEGACY_UNDERSCORE = ROOT / "cache" / "underscore.wav"
OUT_DIR = MARIN_DIR / "mix-auditions"
WORK_DIR = OUT_DIR / "work"


def measure_scene_lufs(wav_path: Path, scenes: list[dict]) -> list[dict]:
    """Measure integrated LUFS of the underscore across each of the 7 scene windows."""
    results = []
    for sc in scenes:
        s0 = float(sc["start_s"])
        dur = float(sc["scene_duration_s"])
        clip = WORK_DIR / f"seg-{sc['id']}.wav"
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-hide_banner",
                "-ss",
                f"{s0:.3f}",
                "-t",
                f"{dur:.3f}",
                "-i",
                str(wav_path),
                "-ar",
                "48000",
                "-ac",
                "2",
                "-c:a",
                "pcm_s16le",
                str(clip),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        st = ma.measure_loudness(clip)
        clip.unlink(missing_ok=True)
        results.append(
            {
                "scene_id": sc["id"],
                "title": sc["title"],
                "start_s": s0,
                "end_s": float(sc["end_s"]),
                "integrated_lufs": float(st["input_i"]),
            }
        )
    return results


def main() -> int:
    if not MARIN_VOICE_WAV.exists():
        raise FileNotFoundError(
            f"Missing verified Marin narration WAV: {MARIN_VOICE_WAV}. Run `npm run tts:preview:marin` first."
        )
    if not LEGACY_UNDERSCORE.exists():
        raise FileNotFoundError(
            f"Missing legacy control underscore: {LEGACY_UNDERSCORE}"
        )

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    WORK_DIR.mkdir(parents=True, exist_ok=True)

    cfg = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    timings = json.loads(MARIN_TIMINGS.read_text(encoding="utf-8"))
    total_s = float(timings["total_timeline_s"])
    st_cfg = cfg["soundtrack"]
    presets = st_cfg["presets"]

    # 1. Render refined 7-scene dynamic D-Dorian underscore aligned to Marin's exact scenes
    dyn_underscore = OUT_DIR / "underscore-dynamic.wav"
    dyn_info = gu.render_underscore(timings_path=MARIN_TIMINGS, out_wav=dyn_underscore)

    # Measure scene-by-scene dynamics on the dynamic underscore vs legacy control
    dyn_scene_lufs = measure_scene_lufs(dyn_underscore, timings["scenes"])
    leg_scene_lufs = measure_scene_lufs(LEGACY_UNDERSCORE, timings["scenes"])

    # 2. Produce Mix A (Control), Mix B (+4 dB), and Mix C (+7 dB) — zero API spend
    targets = [
        ("mix_a_control", "mix-A-control.wav", LEGACY_UNDERSCORE),
        ("mix_b_plus4db", "mix-B-plus4db.wav", dyn_underscore),
        ("mix_c_plus7db", "mix-C-plus7db.wav", dyn_underscore),
    ]

    mix_results: dict[str, dict] = {}
    for preset_key, fname, u_wav in targets:
        preset = presets[preset_key]
        out_wav = OUT_DIR / fname
        metrics = ma.mix_narration_with_soundtrack(
            voice_wav=MARIN_VOICE_WAV,
            underscore_wav=u_wav,
            out_wav=out_wav,
            work_dir=WORK_DIR,
            total_s=total_s,
            preset=preset,
            target_lufs=float(st_cfg.get("target_integrated_lufs", -14.0)),
            target_tp=float(st_cfg.get("target_true_peak_dbtp", -1.5)),
            target_lra=float(st_cfg.get("target_lra_lu", 7.0)),
            measure_stems=True,
        )
        mix_results[preset_key] = {
            "file": fname,
            "path": str(out_wav),
            "underscore_source": u_wav.name,
            "preset": preset,
            "metrics": metrics,
        }
        print(
            f"[mix-audition] {fname:22s} | final={metrics['output_lufs']:.2f} LUFS "
            f"(TP {metrics['output_true_peak_dbtp']:.2f} dBTP) | "
            f"music_pre={metrics['music_pre_duck_lufs']:.2f} LUFS | "
            f"music_post={metrics['music_post_duck_lufs']:.2f} LUFS | "
            f"voice-to-music={metrics['narration_to_music_post_duck_delta_db']:.2f} dB | "
            f"ducking={metrics['effective_ducking_db']:.2f} dB"
        )

    # Compute exact deltas relative to Mix A control and between Mix B & Mix C
    a_pre = mix_results["mix_a_control"]["metrics"]["music_pre_duck_lufs"]
    a_post = mix_results["mix_a_control"]["metrics"]["music_post_duck_lufs"]
    b_pre = mix_results["mix_b_plus4db"]["metrics"]["music_pre_duck_lufs"]
    b_post = mix_results["mix_b_plus4db"]["metrics"]["music_post_duck_lufs"]
    c_pre = mix_results["mix_c_plus7db"]["metrics"]["music_pre_duck_lufs"]
    c_post = mix_results["mix_c_plus7db"]["metrics"]["music_post_duck_lufs"]

    comparisons = {
        "mix_b_vs_mix_a_base_gain_db": round(
            presets["mix_b_plus4db"]["base_gain_db"]
            - presets["mix_a_control"]["base_gain_db"],
            2,
        ),
        "mix_c_vs_mix_a_base_gain_db": round(
            presets["mix_c_plus7db"]["base_gain_db"]
            - presets["mix_a_control"]["base_gain_db"],
            2,
        ),
        "mix_c_vs_mix_b_base_gain_db": round(
            presets["mix_c_plus7db"]["base_gain_db"]
            - presets["mix_b_plus4db"]["base_gain_db"],
            2,
        ),
        "mix_b_vs_mix_a_pre_duck_lufs_delta_db": round(b_pre - a_pre, 2),
        "mix_c_vs_mix_a_pre_duck_lufs_delta_db": round(c_pre - a_pre, 2),
        "mix_b_vs_mix_a_post_duck_lufs_delta_db": round(b_post - a_post, 2),
        "mix_c_vs_mix_a_post_duck_lufs_delta_db": round(c_post - a_post, 2),
        "mix_c_vs_mix_b_post_duck_lufs_delta_db": round(c_post - b_post, 2),
    }

    report = {
        "generated_at_utc": datetime.now(UTC).isoformat(),
        "additional_api_cost_usd": 0.0,
        "narration_source": str(MARIN_VOICE_WAV.relative_to(ROOT)),
        "duration_s": total_s,
        "dynamic_underscore": dyn_info,
        "scene_dynamics_lufs": {
            "dynamic_7_scene": dyn_scene_lufs,
            "legacy_control": leg_scene_lufs,
        },
        "mixes": mix_results,
        "comparisons": comparisons,
    }
    report_path = OUT_DIR / "mix-comparison-report.json"
    report_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(f"\n[mix-audition] Wrote {report_path}")
    print("[mix-audition] Additional API cost: $0.00")
    return 0


if __name__ == "__main__":
    sys.exit(main())
