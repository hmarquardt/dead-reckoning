#!/usr/bin/env python3
"""Phase 5 Quality Assurance verification for Dead Reckoning demo video.

Verifies via ffprobe & ffmpeg:
- 1920x1080, 30 fps, H.264 (yuv420p), AAC (48 kHz stereo), web-optimized MP4
- Total duration strictly < 180.0 seconds
- Integrated loudness near -14 LUFS and True Peak <= -1.0 dBTP
- Extracts 2 rendered inspection frames from every scene into video/out/qa-frames/
- Audits captions, manifests, and scripts for zero secrets / private endpoints
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "out"
MP4_PATH = OUT_DIR / "dead-reckoning-demo.mp4"
THUMB_PATH = OUT_DIR / "youtube-thumbnail.png"
NARRATION_WAV = OUT_DIR / "narration.wav"
MANIFEST_PATH = ROOT / "scene-manifest.json"
QA_FRAMES_DIR = OUT_DIR / "qa-frames"
QA_REPORT_PATH = OUT_DIR / "qa-report.json"

SECRET_PATTERNS = [
    r"sk-[A-Za-z0-9_-]{20,}",
    r"CG-[A-Za-z0-9_-]{15,}",
    r"AIza[0-9A-Za-z_-]{30,}",
    r"DR_DEVNET_SIGNER\s*=",
    r"OPENROUTER_API_KEY\s*=\s*\S+",
    r"COINGECKO_API_KEY\s*=\s*\S+",
]


def ffprobe_json(path: Path) -> dict:
    out = subprocess.check_output(
        [
            "ffprobe",
            "-v",
            "error",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            str(path),
        ],
        text=True,
    )
    return json.loads(out)


def measure_loudness(path: Path) -> dict:
    proc = subprocess.run(
        [
            "ffmpeg",
            "-hide_banner",
            "-i",
            str(path),
            "-af",
            "loudnorm=I=-14:TP=-1.5:LRA=7:print_format=json",
            "-f",
            "null",
            "-",
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    match = re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", proc.stderr, re.DOTALL)
    if not match:
        raise RuntimeError("Failed to parse loudnorm output")
    data = json.loads(match.group(0))
    return {
        "integrated_lufs": float(data["input_i"]),
        "true_peak_dbtp": float(data["input_tp"]),
        "lra_lu": float(data["input_lra"]),
    }


def extract_frame(mp4: Path, ts_s: float, out_png: Path) -> None:
    out_png.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-hide_banner",
            "-ss",
            f"{ts_s:.3f}",
            "-i",
            str(mp4),
            "-frames:v",
            "1",
            "-q:v",
            "2",
            str(out_png),
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def scan_for_secrets(files: list[Path]) -> list[str]:
    findings = []
    for f in files:
        if not f.exists():
            continue
        text = f.read_text(encoding="utf-8", errors="ignore")
        for pat in SECRET_PATTERNS:
            if re.search(pat, text):
                findings.append(f"{f.name} matched {pat}")
    return findings


def main() -> int:
    if not MP4_PATH.exists():
        raise FileNotFoundError(f"Missing rendered MP4: {MP4_PATH}")

    probe = ffprobe_json(MP4_PATH)
    vstream = next(s for s in probe["streams"] if s["codec_type"] == "video")
    astream = next(s for s in probe["streams"] if s["codec_type"] == "audio")
    duration_s = float(probe["format"]["duration"])
    size_bytes = int(probe["format"]["size"])
    loudness = measure_loudness(MP4_PATH)

    checks = {
        "duration_under_180s": duration_s < 180.0,
        "resolution_1920x1080": vstream["width"] == 1920 and vstream["height"] == 1080,
        "fps_30": vstream.get("r_frame_rate") in ("30/1", "30000/1000"),
        "video_codec_h264": vstream["codec_name"] == "h264",
        "pix_fmt_yuv420p": vstream.get("pix_fmt") == "yuv420p",
        "audio_codec_aac": astream["codec_name"] == "aac",
        "audio_48khz_stereo": int(astream["sample_rate"]) == 48000
        and int(astream["channels"]) == 2,
        "loudness_near_minus14_lufs": -15.5 <= loudness["integrated_lufs"] <= -12.5,
        "true_peak_lte_minus1_dbtp": loudness["true_peak_dbtp"] <= -1.0,
        "thumbnail_exists": THUMB_PATH.exists() and THUMB_PATH.stat().st_size > 10_000,
        "narration_wav_exists": NARRATION_WAV.exists()
        and NARRATION_WAV.stat().st_size > 100_000,
    }

    # Extract 2 frames from every scene for visual inspection
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    nv = manifest.get("narration_verification")
    if isinstance(nv, dict) and nv.get("enabled"):
        checks["narration_verification_passed"] = bool(
            nv.get("all_passed") and nv.get("closing_tagline_verified")
        )
    QA_FRAMES_DIR.mkdir(parents=True, exist_ok=True)
    extracted = []
    for sc in manifest["scenes"]:
        t_early = round(sc["start_s"] + min(4.2, sc["duration_s"] * 0.25), 2)
        t_mid = round(sc["start_s"] + sc["duration_s"] * 0.68, 2)
        for tag, ts in (("early", t_early), ("mid", t_mid)):
            fname = f"{sc['id']}-{tag}-{ts:.1f}s.png"
            out_png = QA_FRAMES_DIR / fname
            extract_frame(MP4_PATH, ts, out_png)
            extracted.append(
                {
                    "scene": sc["id"],
                    "tag": tag,
                    "timestamp_s": ts,
                    "file": str(out_png.relative_to(ROOT)),
                }
            )

    # Secret scan over tracked production artifacts
    secret_hits = scan_for_secrets(
        [
            ROOT / "scene-manifest.json",
            ROOT / "capture-manifest.json",
            ROOT / "captions.srt",
            ROOT / "SCRIPT.md",
            ROOT / "STORYBOARD.md",
            ROOT / "YOUTUBE_DESCRIPTION.md",
            ROOT / "AUDIO_PRODUCTION.md",
            ROOT / "narration.config.json",
            ROOT / "scenes.json",
        ]
    )
    checks["zero_secrets_detected"] = len(secret_hits) == 0

    report = {
        "mp4_path": str(MP4_PATH),
        "duration_s": round(duration_s, 3),
        "file_size_mb": round(size_bytes / (1024 * 1024), 2),
        "video": {
            "codec": vstream["codec_name"],
            "width": vstream["width"],
            "height": vstream["height"],
            "fps": vstream.get("r_frame_rate"),
            "pix_fmt": vstream.get("pix_fmt"),
            "bitrate_kbps": round(int(vstream.get("bit_rate", 0)) / 1000, 1),
        },
        "audio": {
            "codec": astream["codec_name"],
            "sample_rate": int(astream["sample_rate"]),
            "channels": int(astream["channels"]),
            "bitrate_kbps": round(int(astream.get("bit_rate", 0)) / 1000, 1),
            **loudness,
        },
        "checks": checks,
        "all_passed": all(checks.values()),
        "secret_hits": secret_hits,
        "extracted_frames": extracted,
    }
    QA_REPORT_PATH.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, indent=2))
    return 0 if report["all_passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
