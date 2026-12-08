#!/usr/bin/env python3
"""Master voice narration, duck original underscore, normalize to -14 LUFS / <= -1 dBTP,
and emit synchronized captions.srt + scene-manifest.json.

Broadcast mastering targets:
- Clean narration track: video/out/narration.wav (48 kHz stereo PCM, -14 LUFS, <= -1.5 dBTP)
- Master mix (voice + ducked underscore): video/cache/master-mix.wav (-14 LUFS, <= -1.5 dBTP)
- Captions: video/out/captions.srt (plus repo-tracked video/captions.srt)
- Scene manifest: video/scene-manifest.json
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCENES_PATH = ROOT / "scenes.json"
CONFIG_PATH = ROOT / "narration.config.json"
TIMINGS_PATH = ROOT / "cache" / "tts" / "render-timings.json"
CAPTURE_MANIFEST_PATH = ROOT / "capture-manifest.json"
UNDERSCORE_WAV = ROOT / "cache" / "underscore.wav"
OUT_DIR = ROOT / "out"
CACHE_DIR = ROOT / "cache"
MASTER_VOICE_WAV = OUT_DIR / "narration.wav"
MASTER_MIX_WAV = CACHE_DIR / "master-mix.wav"
CAPTIONS_OUT_SRT = OUT_DIR / "captions.srt"
CAPTIONS_TRACKED_SRT = ROOT / "captions.srt"
SCENE_MANIFEST_PATH = ROOT / "scene-manifest.json"
AUDIO_METRICS_PATH = CACHE_DIR / "audio-master-metrics.json"


def run(cmd: list[str], capture_stderr: bool = False) -> str:
    proc = subprocess.run(
        cmd,
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    return proc.stderr if capture_stderr else proc.stdout


def measure_loudness(wav_path: Path) -> dict:
    stderr = run(
        [
            "ffmpeg",
            "-hide_banner",
            "-i",
            str(wav_path),
            "-af",
            "loudnorm=I=-14:TP=-1.5:LRA=7:print_format=json",
            "-f",
            "null",
            "-",
        ],
        capture_stderr=True,
    )
    match = re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", stderr, re.DOTALL)
    if not match:
        raise RuntimeError(f"Could not parse loudnorm JSON from ffmpeg:\n{stderr[-800:]}")
    return json.loads(match.group(0))


def two_pass_loudnorm(src_wav: Path, dst_wav: Path, target_i: float = -14.0, target_tp: float = -1.5, target_lra: float = 7.0) -> dict:
    stats = measure_loudness(src_wav)
    af = (
        f"loudnorm=I={target_i}:TP={target_tp}:LRA={target_lra}:"
        f"measured_I={stats['input_i']}:measured_TP={stats['input_tp']}:"
        f"measured_LRA={stats['input_lra']}:measured_thresh={stats['input_thresh']}:"
        f"offset={stats['target_offset']}:linear=true:print_format=summary"
    )
    run(
        [
            "ffmpeg",
            "-y",
            "-hide_banner",
            "-i",
            str(src_wav),
            "-af",
            af,
            "-ar",
            "48000",
            "-ac",
            "2",
            "-c:a",
            "pcm_s16le",
            str(dst_wav),
        ]
    )
    verified = measure_loudness(dst_wav)
    return {
        "input_lufs": float(stats["input_i"]),
        "output_lufs": float(verified["input_i"]),
        "output_true_peak_dbtp": float(verified["input_tp"]),
        "output_lra_lu": float(verified["input_lra"]),
    }


def fmt_srt_time(seconds: float) -> str:
    ms_total = max(0, int(round(seconds * 1000)))
    h = ms_total // 3_600_000
    m = (ms_total % 3_600_000) // 60_000
    s = (ms_total % 60_000) // 1000
    ms = ms_total % 1000
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def split_caption_chunks(text: str, max_chars: int = 78) -> list[str]:
    """Split narration into natural, readable 1-2 line caption cues."""
    sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+", text.strip()) if s.strip()]
    chunks: list[str] = []
    for sent in sentences:
        if len(sent) <= max_chars:
            chunks.append(sent)
            continue
        # Split on em-dash / colon / semicolon / comma near midpoint
        words = sent.split()
        cur: list[str] = []
        for w in words:
            candidate = " ".join(cur + [w])
            if len(candidate) > max_chars and cur:
                chunks.append(" ".join(cur))
                cur = [w]
            else:
                cur.append(w)
        if cur:
            chunks.append(" ".join(cur))
    return chunks


def build_scene_captions(scene_start_s: float, lead_in_s: float, speech_dur_s: float, text: str) -> list[dict]:
    chunks = split_caption_chunks(text)
    total_weight = sum(max(1, len(c)) for c in chunks)
    t = scene_start_s + lead_in_s
    cues = []
    for idx, chunk in enumerate(chunks):
        dur = speech_dur_s * (len(chunk) / total_weight)
        c_start = round(t, 3)
        c_end = round(t + dur - (0.04 if idx < len(chunks) - 1 else 0.0), 3)
        cues.append({"start_s": c_start, "end_s": max(c_start + 0.4, c_end), "text": chunk})
        t += dur
    return cues


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--preview-dir",
        default=None,
        help="Optional directory (relative to video/) for non-destructive narration preview mastering.",
    )
    args = parser.parse_args()

    preview_dir = (ROOT / args.preview_dir) if args.preview_dir else None
    if preview_dir is not None:
        preview_dir.mkdir(parents=True, exist_ok=True)
        work_dir = preview_dir / "work"
        work_dir.mkdir(parents=True, exist_ok=True)
        timings_path = preview_dir / "render-timings.json"
        voice_tag = None  # resolved after reading timings
    else:
        OUT_DIR.mkdir(parents=True, exist_ok=True)
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        work_dir = CACHE_DIR
        timings_path = TIMINGS_PATH

    scenes_cfg = json.loads(SCENES_PATH.read_text(encoding="utf-8"))
    narration_cfg = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    timings = json.loads(timings_path.read_text(encoding="utf-8"))
    capture_manifest = (
        json.loads(CAPTURE_MANIFEST_PATH.read_text(encoding="utf-8"))
        if CAPTURE_MANIFEST_PATH.exists()
        else {"clips": []}
    )
    clips_by_scene = {c["scene_id"]: c for c in capture_manifest.get("clips", [])}

    if preview_dir is not None:
        voice_tag = str(timings.get("voice") or "preview").lower()
        master_voice_wav = preview_dir / f"narration-{voice_tag}.wav"
        master_mix_wav = preview_dir / f"narration-{voice_tag}-with-underscore.wav"
        captions_out_srt = preview_dir / f"captions-{voice_tag}.srt"
        captions_tracked_srt = None
        scene_manifest_out = preview_dir / f"scene-manifest-{voice_tag}.json"
        audio_metrics_out = preview_dir / f"audio-master-metrics-{voice_tag}.json"
    else:
        master_voice_wav = MASTER_VOICE_WAV
        master_mix_wav = MASTER_MIX_WAV
        captions_out_srt = CAPTIONS_OUT_SRT
        captions_tracked_srt = CAPTIONS_TRACKED_SRT
        scene_manifest_out = SCENE_MANIFEST_PATH
        audio_metrics_out = AUDIO_METRICS_PATH

    # 1. Assemble full-timeline clean voice WAV with exact lead-in / tail-pad silence
    total_s = float(timings["total_timeline_s"])
    timing_by_id = {s["id"]: s for s in timings["scenes"]}

    inputs = []
    filter_parts = []
    mix_labels = []

    for idx, sc in enumerate(scenes_cfg["scenes"]):
        tinfo = timing_by_id[sc["id"]]
        wav_path = ROOT / tinfo["wav_path"]
        delay_ms = int(round((tinfo["start_s"] + tinfo["lead_in_s"]) * 1000))
        inputs += ["-i", str(wav_path)]
        # Gentle documentary voice conditioning per clip:
        # 75Hz highpass, subtle de-ess/warmth polish, gentle 2.2:1 compression, stereo spread
        filter_parts.append(
            f"[{idx}:a]aformat=sample_rates=48000:channel_layouts=stereo,"
            f"highpass=f=75,"
            f"equalizer=f=220:t=q:w=1.2:g=-1.2,"
            f"equalizer=f=3200:t=q:w=1.4:g=1.4,"
            f"acompressor=threshold=-20dB:ratio=2.2:attack=12:release=140:makeup=2,"
            f"adelay={delay_ms}|{delay_ms}[v{idx}]"
        )
        mix_labels.append(f"[v{idx}]")

    raw_voice_timeline = work_dir / "voice-timeline-raw.wav"
    n_scenes = len(scenes_cfg["scenes"])
    filter_complex = (
        ";".join(filter_parts)
        + f";{''.join(mix_labels)}amix=inputs={n_scenes}:normalize=0,"
        f"apad=whole_dur={total_s:.3f},atrim=0:{total_s:.3f}[vout]"
    )
    run(
        ["ffmpeg", "-y", "-hide_banner"]
        + inputs
        + [
            "-filter_complex",
            filter_complex,
            "-map",
            "[vout]",
            "-ar",
            "48000",
            "-ac",
            "2",
            "-c:a",
            "pcm_s16le",
            str(raw_voice_timeline),
        ]
    )

    # 2. Export clean mastered narration WAV (-14 LUFS, <= -1.5 dBTP)
    voice_metrics = two_pass_loudnorm(raw_voice_timeline, master_voice_wav)
    print(
        f"[master] {master_voice_wav.name} -> {voice_metrics['output_lufs']:.2f} LUFS | "
        f"TP {voice_metrics['output_true_peak_dbtp']:.2f} dBTP | LRA {voice_metrics['output_lra_lu']:.2f} LU"
    )

    # 3. Mix mastered narration with ducked original atmospheric underscore
    if not UNDERSCORE_WAV.exists():
        raise FileNotFoundError(f"Missing underscore WAV: {UNDERSCORE_WAV}. Run generate_underscore.py first.")

    pre_norm_mix = work_dir / "master-mix-prenorm.wav"
    # Voice drives sidechaincompress on underscore so underscore sits ~-24dB in pauses and ducks ~7dB under speech
    mix_filter = (
        f"[0:a]asplit=2[voice_main][voice_sc];"
        f"[1:a]aloop=loop=-1:size=9000000,atrim=0:{total_s:.3f},asetpts=PTS-STARTPTS,volume=-18dB[music_base];"
        f"[music_base][voice_sc]sidechaincompress=threshold=0.015:ratio=4.5:attack=160:release=680:makeup=1[music_ducked];"
        f"[voice_main][music_ducked]amix=inputs=2:duration=first:weights=1 0.85:normalize=0,"
        f"alimiter=limit=0.89:attack=5:release=60[mixout]"
    )
    run(
        [
            "ffmpeg",
            "-y",
            "-hide_banner",
            "-i",
            str(master_voice_wav),
            "-i",
            str(UNDERSCORE_WAV),
            "-filter_complex",
            mix_filter,
            "-map",
            "[mixout]",
            "-ar",
            "48000",
            "-ac",
            "2",
            "-c:a",
            "pcm_s16le",
            str(pre_norm_mix),
        ]
    )

    mix_metrics = two_pass_loudnorm(pre_norm_mix, master_mix_wav)
    print(
        f"[master] {master_mix_wav.name} -> {mix_metrics['output_lufs']:.2f} LUFS | "
        f"TP {mix_metrics['output_true_peak_dbtp']:.2f} dBTP | LRA {mix_metrics['output_lra_lu']:.2f} LU"
    )

    # 4. Build synchronized captions + scene manifest (including verification, retries, costs, accepted hashes)
    fps = int(scenes_cfg["fps"])
    all_cues: list[dict] = []
    manifest_scenes: list[dict] = []
    cursor_frame = 0

    for sc in scenes_cfg["scenes"]:
        tinfo = timing_by_id[sc["id"]]
        cues = build_scene_captions(
            scene_start_s=tinfo["start_s"],
            lead_in_s=tinfo["lead_in_s"],
            speech_dur_s=tinfo["speech_duration_s"],
            text=sc["narration"],
        )
        all_cues.extend(cues)

        duration_frames = int(round(tinfo["scene_duration_s"] * fps))
        cap_info = clips_by_scene.get(sc["id"], {})
        scene_entry = {
            "id": sc["id"],
            "index": sc["index"],
            "title": sc["title"],
            "chapter": sc["chapter"],
            "target_window": sc["target_window"],
            "start_s": tinfo["start_s"],
            "end_s": tinfo["end_s"],
            "duration_s": tinfo["scene_duration_s"],
            "start_frame": cursor_frame,
            "duration_frames": duration_frames,
            "speech_start_s": round(tinfo["start_s"] + tinfo["lead_in_s"], 3),
            "speech_duration_s": tinfo["speech_duration_s"],
            "lead_in_s": tinfo["lead_in_s"],
            "tail_pad_s": tinfo["tail_pad_s"],
            "narration": sc["narration"],
            "word_count": tinfo["word_count"],
            "wpm": tinfo["wpm"],
            "tts_provider": tinfo["provider"],
            "tts_model": tinfo["model"],
            "tts_voice": tinfo["voice"],
            "tts_cache_hash": tinfo["cache_hash"],
            "accepted_audio_sha256": tinfo.get("accepted_audio_sha256"),
            "tts_attempts": tinfo.get("attempts", 1),
            "tts_retries": tinfo.get("retries", 0),
            "tts_costs_estimated_usd": {
                "synthesis_usd": tinfo.get("tts_estimated_usd", 0.0),
                "verification_stt_usd": tinfo.get("stt_estimated_usd", 0.0),
                "total_usd": tinfo.get("total_scene_cost_usd", 0.0),
            },
            "tts_verification": tinfo.get("verification"),
            "tts_attempt_history": tinfo.get("attempt_history", []),
            "capture_clip": sc["capture_clip"],
            "capture_duration_s": cap_info.get("duration_s"),
            "capture_urls": cap_info.get("urls", []),
            "lower_third": sc.get("lower_third"),
            "attribution_badge": sc.get("attribution_badge"),
            "callout": sc.get("callout"),
            "captions": cues,
        }
        manifest_scenes.append(scene_entry)
        cursor_frame += duration_frames

    # Write SRT
    srt_lines = []
    for i, cue in enumerate(all_cues, start=1):
        srt_lines.append(str(i))
        srt_lines.append(f"{fmt_srt_time(cue['start_s'])} --> {fmt_srt_time(cue['end_s'])}")
        srt_lines.append(cue["text"])
        srt_lines.append("")
    srt_text = "\n".join(srt_lines)
    captions_out_srt.write_text(srt_text, encoding="utf-8")
    if captions_tracked_srt is not None:
        captions_tracked_srt.write_text(srt_text, encoding="utf-8")

    # Save audio metrics + scene manifest
    audio_metrics = {
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "narration_wav": voice_metrics,
        "master_mix_wav": mix_metrics,
        "underscore_license": "Original procedural composition authored for Dead Reckoning (MIT / CC0)",
        "provider": timings.get("provider", narration_cfg["active_provider"]),
        "model": timings.get("model"),
        "voice": timings.get("voice"),
        "spend_ledger": timings.get("spend_ledger", {}),
    }
    audio_metrics_out.write_text(json.dumps(audio_metrics, indent=2) + "\n", encoding="utf-8")

    total_duration_s = round(cursor_frame / fps, 3)
    scene_manifest = {
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "preview_mode": preview_dir is not None,
        "evidence_lock_snapshot_id": scenes_cfg.get("evidence_lock_snapshot_id"),
        "evidence_lock_as_of_date": scenes_cfg.get("evidence_lock_as_of_date"),
        "project": scenes_cfg["project"],
        "subtitle": scenes_cfg["subtitle"],
        "tagline": scenes_cfg["tagline"],
        "production_url": scenes_cfg["production_url"],
        "repository_url": scenes_cfg["repository_url"],
        "hackathon": scenes_cfg["hackathon"],
        "track": scenes_cfg["track"],
        "fps": fps,
        "width": scenes_cfg["width"],
        "height": scenes_cfg["height"],
        "total_duration_s": total_duration_s,
        "total_frames": cursor_frame,
        "max_duration_s": scenes_cfg["max_duration_s"],
        "under_180s": total_duration_s < float(scenes_cfg["max_duration_s"]),
        "narration_verification": timings.get("narration_verification"),
        "audio_master": audio_metrics,
        "scenes": manifest_scenes,
    }
    scene_manifest_out.write_text(json.dumps(scene_manifest, indent=2) + "\n", encoding="utf-8")
    print(
        f"[master] Wrote {scene_manifest_out.name} ({cursor_frame} frames = {total_duration_s:.2f}s, "
        f"under_180s={scene_manifest['under_180s']}) and {len(all_cues)} caption cues -> {captions_out_srt.name}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
