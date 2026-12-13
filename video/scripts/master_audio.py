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
import subprocess
import sys
from datetime import datetime
from pathlib import Path

UTC = (
    getattr(__import__("datetime"), "UTC", None) or __import__("datetime").timezone.utc
)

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
        capture_output=True,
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
        raise RuntimeError(
            f"Could not parse loudnorm JSON from ffmpeg:\n{stderr[-800:]}"
        )
    return json.loads(match.group(0))


def two_pass_loudnorm(
    src_wav: Path,
    dst_wav: Path,
    target_i: float = -14.0,
    target_tp: float = -1.5,
    target_lra: float = 7.0,
) -> dict:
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
    ms_total = max(0, round(seconds * 1000))
    h = ms_total // 3_600_000
    m = (ms_total % 3_600_000) // 60_000
    s = (ms_total % 60_000) // 1000
    ms = ms_total % 1000
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def split_caption_chunks(text: str, max_chars: int = 78) -> list[str]:
    """Split narration into natural, readable 1-2 line caption cues."""
    sentences = [
        s.strip() for s in re.split(r"(?<=[.!?])\s+", text.strip()) if s.strip()
    ]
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


def build_scene_captions(
    scene_start_s: float, lead_in_s: float, speech_dur_s: float, text: str
) -> list[dict]:
    chunks = split_caption_chunks(text)
    total_weight = sum(max(1, len(c)) for c in chunks)
    t = scene_start_s + lead_in_s
    cues = []
    for idx, chunk in enumerate(chunks):
        dur = speech_dur_s * (len(chunk) / total_weight)
        c_start = round(t, 3)
        c_end = round(t + dur - (0.04 if idx < len(chunks) - 1 else 0.0), 3)
        cues.append(
            {"start_s": c_start, "end_s": max(c_start + 0.4, c_end), "text": chunk}
        )
        t += dur
    return cues


def build_soundtrack_mix_filter(
    total_s: float,
    preset: dict,
    *,
    stem_only: bool = False,
) -> str:
    """Build FFmpeg filtergraph from configurable soundtrack intensity & ducking parameters."""
    base_gain_db = float(preset.get("base_gain_db", -18.0))
    eq_hz = int(preset.get("speech_pocket_eq_hz", 2400))
    eq_db = float(preset.get("speech_pocket_eq_db", 0.0))
    thresh = float(preset.get("duck_threshold", 0.015))
    ratio = float(preset.get("duck_ratio", 4.5))
    attack = float(preset.get("duck_attack_ms", 160))
    release = float(preset.get("duck_release_ms", 680))
    makeup = float(preset.get("duck_makeup", 1.0))
    weight = float(preset.get("music_weight", 0.85))

    eq_clause = (
        f",equalizer=f={eq_hz}:t=q:w=1.1:g={eq_db:.2f}" if abs(eq_db) > 0.01 else ""
    )
    music_chain = (
        f"[1:a]aloop=loop=-1:size=9000000,atrim=0:{total_s:.3f},asetpts=PTS-STARTPTS"
        f"{eq_clause},volume={base_gain_db:.2f}dB[music_base];"
        f"[music_base][voice_sc]sidechaincompress="
        f"threshold={thresh}:ratio={ratio}:attack={attack}:release={release}:makeup={makeup}"
    )
    if stem_only:
        return f"[0:a]acopy[voice_sc];{music_chain},volume={weight:.3f}[mixout]"
    return (
        f"[0:a]asplit=2[voice_main][voice_sc];"
        f"{music_chain}[music_ducked];"
        f"[voice_main][music_ducked]amix=inputs=2:duration=first:weights=1 {weight:.3f}:normalize=0,"
        f"alimiter=limit=0.89:attack=5:release=60[mixout]"
    )


def mix_narration_with_soundtrack(
    *,
    voice_wav: Path,
    underscore_wav: Path,
    out_wav: Path,
    work_dir: Path,
    total_s: float,
    preset: dict,
    target_lufs: float = -14.0,
    target_tp: float = -1.5,
    target_lra: float = 7.0,
    measure_stems: bool = True,
) -> dict:
    """Mix mastered narration with underscore using configurable preset and measure exact deltas."""
    work_dir.mkdir(parents=True, exist_ok=True)
    out_wav.parent.mkdir(parents=True, exist_ok=True)

    pre_norm_mix = work_dir / f"{out_wav.stem}-prenorm.wav"
    mix_filter = build_soundtrack_mix_filter(total_s, preset, stem_only=False)
    run(
        [
            "ffmpeg",
            "-y",
            "-hide_banner",
            "-i",
            str(voice_wav),
            "-i",
            str(underscore_wav),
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
    mix_metrics = two_pass_loudnorm(
        pre_norm_mix,
        out_wav,
        target_i=target_lufs,
        target_tp=target_tp,
        target_lra=target_lra,
    )
    pre_norm_mix.unlink(missing_ok=True)

    if measure_stems:
        voice_stats = measure_loudness(voice_wav)
        voice_lufs = float(voice_stats["input_i"])

        # Measure pre-ducked music stem (with base gain + speech-pocket EQ + weight)
        pre_duck_wav = work_dir / f"{out_wav.stem}-music-preduck.wav"
        eq_hz = int(preset.get("speech_pocket_eq_hz", 2400))
        eq_db = float(preset.get("speech_pocket_eq_db", 0.0))
        eq_clause = (
            f",equalizer=f={eq_hz}:t=q:w=1.1:g={eq_db:.2f}" if abs(eq_db) > 0.01 else ""
        )
        base_gain_db = float(preset.get("base_gain_db", -18.0))
        weight = float(preset.get("music_weight", 0.85))
        run(
            [
                "ffmpeg",
                "-y",
                "-hide_banner",
                "-i",
                str(underscore_wav),
                "-af",
                (
                    f"aloop=loop=-1:size=9000000,atrim=0:{total_s:.3f},asetpts=PTS-STARTPTS"
                    f"{eq_clause},volume={base_gain_db:.2f}dB,volume={weight:.3f}"
                ),
                "-ar",
                "48000",
                "-ac",
                "2",
                "-c:a",
                "pcm_s16le",
                str(pre_duck_wav),
            ]
        )
        pre_duck_stats = measure_loudness(pre_duck_wav)
        pre_duck_lufs = float(pre_duck_stats["input_i"])
        pre_duck_wav.unlink(missing_ok=True)

        # Measure post-ducked music stem (exact music contribution under Marin's voice)
        post_duck_wav = work_dir / f"{out_wav.stem}-music-postduck.wav"
        stem_filter = build_soundtrack_mix_filter(total_s, preset, stem_only=True)
        run(
            [
                "ffmpeg",
                "-y",
                "-hide_banner",
                "-i",
                str(voice_wav),
                "-i",
                str(underscore_wav),
                "-filter_complex",
                stem_filter,
                "-map",
                "[mixout]",
                "-ar",
                "48000",
                "-ac",
                "2",
                "-c:a",
                "pcm_s16le",
                str(post_duck_wav),
            ]
        )
        post_duck_stats = measure_loudness(post_duck_wav)
        post_duck_lufs = float(post_duck_stats["input_i"])
        post_duck_tp = float(post_duck_stats["input_tp"])
        post_duck_lra = float(post_duck_stats["input_lra"])
        post_duck_wav.unlink(missing_ok=True)

        mix_metrics["narration_stem_lufs"] = voice_lufs
        mix_metrics["music_pre_duck_lufs"] = pre_duck_lufs
        mix_metrics["music_post_duck_lufs"] = post_duck_lufs
        mix_metrics["music_post_duck_true_peak_dbtp"] = post_duck_tp
        mix_metrics["music_post_duck_lra_lu"] = post_duck_lra
        mix_metrics["effective_ducking_db"] = round(pre_duck_lufs - post_duck_lufs, 2)
        mix_metrics["narration_to_music_pre_duck_delta_db"] = round(
            voice_lufs - pre_duck_lufs, 2
        )
        mix_metrics["narration_to_music_post_duck_delta_db"] = round(
            voice_lufs - post_duck_lufs, 2
        )

    return mix_metrics


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--preview-dir",
        default=None,
        help="Optional directory (relative to video/) for non-destructive narration preview mastering.",
    )
    parser.add_argument(
        "--mix-preset",
        default=None,
        help="Optional soundtrack preset name from narration.config.json['soundtrack']['presets'].",
    )
    parser.add_argument(
        "--underscore",
        default=None,
        help="Optional override path to underscore WAV (relative to video/ or absolute).",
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
        delay_ms = round((tinfo["start_s"] + tinfo["lead_in_s"]) * 1000)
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

    # 3. Mix mastered narration with ducked original atmospheric underscore (configurable preset)
    st_cfg = narration_cfg.get("soundtrack", {})
    preset_name = args.mix_preset or st_cfg.get("active_preset", "mix_a_control")
    presets = st_cfg.get("presets", {})
    preset = presets.get(
        preset_name,
        {
            "label": "Default control",
            "base_gain_db": -18.0,
            "speech_pocket_eq_hz": 2400,
            "speech_pocket_eq_db": 0.0,
            "duck_threshold": 0.015,
            "duck_ratio": 4.5,
            "duck_attack_ms": 160,
            "duck_release_ms": 680,
            "duck_makeup": 1.0,
            "music_weight": 0.85,
        },
    )
    if args.underscore:
        u_path = Path(args.underscore)
        underscore_path = u_path if u_path.is_absolute() else (ROOT / u_path)
    else:
        underscore_path = UNDERSCORE_WAV
    if not underscore_path.exists():
        raise FileNotFoundError(
            f"Missing underscore WAV: {underscore_path}. Run generate_underscore.py first."
        )

    mix_metrics = mix_narration_with_soundtrack(
        voice_wav=master_voice_wav,
        underscore_wav=underscore_path,
        out_wav=master_mix_wav,
        work_dir=work_dir,
        total_s=total_s,
        preset=preset,
        target_lufs=float(st_cfg.get("target_integrated_lufs", -14.0)),
        target_tp=float(st_cfg.get("target_true_peak_dbtp", -1.5)),
        target_lra=float(st_cfg.get("target_lra_lu", 7.0)),
        measure_stems=True,
    )
    mix_metrics["preset_name"] = preset_name
    mix_metrics["preset_config"] = preset
    print(
        f"[master] {master_mix_wav.name} ({preset_name}) -> {mix_metrics['output_lufs']:.2f} LUFS | "
        f"TP {mix_metrics['output_true_peak_dbtp']:.2f} dBTP | LRA {mix_metrics['output_lra_lu']:.2f} LU | "
        f"voice-to-music={mix_metrics.get('narration_to_music_post_duck_delta_db')} dB"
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

        duration_frames = round(tinfo["scene_duration_s"] * fps)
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
        srt_lines.append(
            f"{fmt_srt_time(cue['start_s'])} --> {fmt_srt_time(cue['end_s'])}"
        )
        srt_lines.append(cue["text"])
        srt_lines.append("")
    srt_text = "\n".join(srt_lines)
    captions_out_srt.write_text(srt_text, encoding="utf-8")
    if captions_tracked_srt is not None:
        captions_tracked_srt.write_text(srt_text, encoding="utf-8")

    # Save audio metrics + scene manifest
    audio_metrics = {
        "generated_at_utc": datetime.now(UTC).isoformat(),
        "narration_wav": voice_metrics,
        "master_mix_wav": mix_metrics,
        "underscore_license": "Original procedural composition authored for Dead Reckoning (MIT / CC0)",
        "provider": timings.get("provider", narration_cfg["active_provider"]),
        "model": timings.get("model"),
        "voice": timings.get("voice"),
        "spend_ledger": timings.get("spend_ledger", {}),
    }
    audio_metrics_out.write_text(
        json.dumps(audio_metrics, indent=2) + "\n", encoding="utf-8"
    )

    total_duration_s = round(cursor_frame / fps, 3)
    scene_manifest = {
        "generated_at_utc": datetime.now(UTC).isoformat(),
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
    scene_manifest_out.write_text(
        json.dumps(scene_manifest, indent=2) + "\n", encoding="utf-8"
    )
    print(
        f"[master] Wrote {scene_manifest_out.name} ({cursor_frame} frames = {total_duration_s:.2f}s, "
        f"under_180s={scene_manifest['under_180s']}) and {len(all_cues)} caption cues -> {captions_out_srt.name}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
