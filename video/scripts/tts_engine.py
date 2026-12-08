#!/usr/bin/env python3
"""Cached, budget-enforced multi-provider narration synthesis engine.

Supports:
- openai     (gpt-4o-mini-tts with natural-language instructions, tts-1-hd, tts-1)
- elevenlabs (eleven_multilingual_v2 / eleven_v3 via ELEVENLABS_API_KEY)
- xai        (grok-voice-tts-1.0 via XAI_API_KEY)
- macos      (local `say` for free timing tests or fallback)
- human      (drop-in WAV recordings in video/human-voice/<scene_id>.wav)

Every synthesis call is content-addressed by (provider, model, voice, speed,
voice_direction, text) so repeat runs incur $0.00.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import urllib.error
import urllib.request
import wave
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONFIG_PATH = ROOT / "narration.config.json"
SCENES_PATH = ROOT / "scenes.json"
CACHE_DIR = ROOT / "cache" / "tts"
LEDGER_PATH = CACHE_DIR / "spend-ledger.json"
AUDITIONS_DIR = ROOT / "out" / "auditions"


def load_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def save_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")


def load_ledger() -> dict:
    if LEDGER_PATH.exists():
        return load_json(LEDGER_PATH)
    return {"total_estimated_usd": 0.0, "entries": []}


def normalize_wav_header(path: Path) -> None:
    """Rewrite streaming WAVs (which often have 0xFFFFFFFF data length) into clean 48kHz PCM WAV."""
    tmp = path.with_suffix(".norm.wav")
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-i",
            str(path),
            "-ar",
            "48000",
            "-ac",
            "1",
            "-c:a",
            "pcm_s16le",
            str(tmp),
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    tmp.replace(path)


def wav_duration_seconds(path: Path) -> float:
    out = subprocess.check_output(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(path),
        ],
        text=True,
    ).strip()
    return round(float(out), 3)


def cache_key(
    provider: str,
    model: str,
    voice: str,
    speed: float,
    direction: str,
    text: str,
) -> str:
    payload = json.dumps(
        {
            "provider": provider,
            "model": model,
            "voice": voice,
            "speed": speed,
            "direction": direction,
            "text": text,
        },
        sort_keys=True,
    ).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()[:24]


def estimate_cost_usd(provider: str, model: str, text: str) -> float:
    chars = len(text)
    if provider == "openai":
        if model == "tts-1-hd":
            return round((chars / 1_000_000) * 30.0, 6)
        if model == "tts-1":
            return round((chars / 1_000_000) * 15.0, 6)
        # gpt-4o-mini-tts: ~$0.015/min; ~900 chars/min => ~$0.0167 per 1000 chars
        return round((chars / 1_000) * 0.017, 6)
    if provider == "elevenlabs":
        return round((chars / 1_000) * 0.10, 6)
    if provider == "xai":
        return round((chars / 1_000_000) * 15.0, 6)
    return 0.0


def check_budget(cap_usd: float, est_cost: float) -> None:
    ledger = load_ledger()
    projected = ledger["total_estimated_usd"] + est_cost
    if projected > cap_usd:
        raise RuntimeError(
            f"Budget cap exceeded: current=${ledger['total_estimated_usd']:.4f} + "
            f"estimated=${est_cost:.4f} > cap=${cap_usd:.2f}"
        )


def record_spend(
    provider: str,
    model: str,
    voice: str,
    chars: int,
    duration_s: float,
    est_cost_usd: float,
    cache_hash: str,
    purpose: str,
) -> None:
    ledger = load_ledger()
    ledger["entries"].append(
        {
            "timestamp_utc": datetime.now(timezone.utc).isoformat(),
            "provider": provider,
            "model": model,
            "voice": voice,
            "chars": chars,
            "duration_s": duration_s,
            "estimated_usd": est_cost_usd,
            "cache_hash": cache_hash,
            "purpose": purpose,
        }
    )
    ledger["total_estimated_usd"] = round(
        sum(e["estimated_usd"] for e in ledger["entries"]), 6
    )
    save_json(LEDGER_PATH, ledger)


def synthesize_openai(
    model: str,
    voice: str,
    speed: float,
    direction: str,
    text: str,
    out_wav: Path,
) -> None:
    token = os.environ.get("OPENAI_API_KEY")
    if not token:
        raise RuntimeError("OPENAI_API_KEY is not set in the environment.")

    body: dict = {
        "model": model,
        "voice": voice,
        "input": text,
        "response_format": "wav",
        "speed": speed,
    }
    if model.startswith("gpt-4o") and direction:
        body["instructions"] = direction

    req = urllib.request.Request(
        "https://api.openai.com/v1/audio/speech",
        data=json.dumps(body).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=90) as resp:
            audio_bytes = resp.read()
    except urllib.error.HTTPError as exc:
        err_body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"OpenAI TTS HTTP {exc.code}: {err_body}") from exc

    out_wav.parent.mkdir(parents=True, exist_ok=True)
    out_wav.write_bytes(audio_bytes)
    normalize_wav_header(out_wav)


def synthesize_elevenlabs(
    cfg: dict,
    text: str,
    out_wav: Path,
) -> None:
    token = os.environ.get(cfg.get("env_key", "ELEVENLABS_API_KEY"))
    if not token:
        raise RuntimeError("ELEVENLABS_API_KEY is not set in the environment.")
    voice_id = cfg["voice_id"]
    url = f"https://api.elevenlabs.io/v1/text-to-speech/{voice_id}?output_format=pcm_44100"
    body = {
        "text": text,
        "model_id": cfg["model"],
        "voice_settings": {
            "stability": cfg.get("stability", 0.55),
            "similarity_boost": cfg.get("similarity_boost", 0.78),
            "style": cfg.get("style", 0.15),
            "use_speaker_boost": True,
        },
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(body).encode("utf-8"),
        headers={
            "xi-api-key": token,
            "Content-Type": "application/json",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=90) as resp:
        pcm = resp.read()
    out_wav.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(out_wav), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(44100)
        wf.writeframes(pcm)


def synthesize_xai(cfg: dict, text: str, out_wav: Path) -> None:
    token = os.environ.get(cfg.get("env_key", "XAI_API_KEY"))
    if not token:
        raise RuntimeError("XAI_API_KEY is not set in the environment.")
    body = {
        "model": cfg["model"],
        "voice": cfg["voice"],
        "input": text,
        "response_format": "wav",
    }
    req = urllib.request.Request(
        "https://api.x.ai/v1/audio/speech",
        data=json.dumps(body).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=90) as resp:
        out_wav.parent.mkdir(parents=True, exist_ok=True)
        out_wav.write_bytes(resp.read())


def synthesize_macos(cfg: dict, text: str, out_wav: Path) -> None:
    out_wav.parent.mkdir(parents=True, exist_ok=True)
    aiff = out_wav.with_suffix(".aiff")
    subprocess.run(
        [
            "say",
            "-v",
            cfg.get("voice", "Daniel"),
            "-r",
            str(cfg.get("rate_wpm", 168)),
            "-o",
            str(aiff),
            text,
        ],
        check=True,
    )
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-i",
            str(aiff),
            "-ar",
            "48000",
            "-ac",
            "1",
            "-c:a",
            "pcm_s16le",
            str(out_wav),
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    aiff.unlink(missing_ok=True)


def synthesize_cached(
    provider: str,
    model: str,
    voice: str,
    speed: float,
    direction: str,
    text: str,
    provider_cfg: dict,
    cap_usd: float,
    purpose: str,
) -> tuple[Path, str, bool, float]:
    h = cache_key(provider, model, voice, speed, direction, text)
    cached_wav = CACHE_DIR / f"{provider}-{model}-{voice}-{h}.wav"
    if cached_wav.exists() and cached_wav.stat().st_size > 1000:
        return cached_wav, h, True, wav_duration_seconds(cached_wav)

    est = estimate_cost_usd(provider, model, text)
    check_budget(cap_usd, est)

    if provider == "openai":
        synthesize_openai(model, voice, speed, direction, text, cached_wav)
    elif provider == "elevenlabs":
        synthesize_elevenlabs(provider_cfg, text, cached_wav)
    elif provider == "xai":
        synthesize_xai(provider_cfg, text, cached_wav)
    elif provider == "macos":
        synthesize_macos(provider_cfg, text, cached_wav)
    else:
        raise ValueError(f"Unsupported provider: {provider}")

    dur = wav_duration_seconds(cached_wav)
    # Refine OpenAI gpt-4o-mini-tts cost estimate with actual audio duration
    actual_est = est
    if provider == "openai" and model.startswith("gpt-4o"):
        actual_est = round((dur / 60.0) * 0.015 + (len(text) / 4_000_000) * 0.60, 6)

    record_spend(
        provider=provider,
        model=model,
        voice=voice,
        chars=len(text),
        duration_s=dur,
        est_cost_usd=actual_est,
        cache_hash=h,
        purpose=purpose,
    )
    return cached_wav, h, False, dur


def run_auditions(cfg: dict, scenes: dict) -> None:
    AUDITIONS_DIR.mkdir(parents=True, exist_ok=True)
    text = scenes["audition_sample_text"]
    direction = cfg["voice_direction"]
    cap = float(cfg["budget_cap_usd"])
    openai_cfg = cfg["providers"]["openai"]
    results = []

    for cand in openai_cfg["audition_candidates"]:
        print(f"[audition] {cand['label']} ...")
        try:
            wav_path, h, hit, dur = synthesize_cached(
                provider="openai",
                model=cand["model"],
                voice=cand["voice"],
                speed=cand["speed"],
                direction=direction if cand["model"].startswith("gpt-4o") else "",
                text=text,
                provider_cfg=openai_cfg,
                cap_usd=cap,
                purpose=f"audition:{cand['id']}",
            )
            dest = AUDITIONS_DIR / f"{cand['id']}.wav"
            shutil.copy2(wav_path, dest)
            results.append(
                {
                    "id": cand["id"],
                    "label": cand["label"],
                    "provider": "openai",
                    "model": cand["model"],
                    "voice": cand["voice"],
                    "speed": cand["speed"],
                    "duration_s": dur,
                    "cache_hit": hit,
                    "cache_hash": h,
                    "output_file": str(dest.relative_to(ROOT)),
                    "status": "ok",
                }
            )
            print(f"  -> {dur:.2f}s (cache_hit={hit}) saved to {dest.name}")
        except Exception as exc:
            print(f"  -> FAILED: {exc}")
            results.append(
                {
                    "id": cand["id"],
                    "label": cand["label"],
                    "status": "failed",
                    "error": str(exc),
                }
            )

    save_json(
        AUDITIONS_DIR / "auditions-manifest.json",
        {
            "generated_at_utc": datetime.now(timezone.utc).isoformat(),
            "sample_text": text,
            "voice_direction": direction,
            "auditions": results,
            "spend_ledger": load_ledger(),
        },
    )


def run_render(cfg: dict, scenes: dict, voice_override: str | None = None) -> None:
    provider = cfg["active_provider"]
    p_cfg = cfg["providers"][provider]
    direction = cfg["voice_direction"]
    cap = float(cfg["budget_cap_usd"])
    out_scenes_dir = CACHE_DIR / "active-scenes"
    out_scenes_dir.mkdir(parents=True, exist_ok=True)

    rendered = []
    total_speech = 0.0
    total_timeline = 0.0

    for sc in scenes["scenes"]:
        sid = sc["id"]
        text = sc["narration"]
        tts_text = sc.get("tts_text", text)
        if provider == "human":
            human_path = ROOT / p_cfg["directory"] / p_cfg["filename_pattern"].format(scene_id=sid)
            if not human_path.exists():
                raise FileNotFoundError(f"Missing human recording: {human_path}")
            dur = wav_duration_seconds(human_path)
            dest = out_scenes_dir / f"{sid}.wav"
            shutil.copy2(human_path, dest)
            h = hashlib.sha256(human_path.read_bytes()).hexdigest()[:24]
            hit = True
            model = "human-recording"
            voice = "owner"
        else:
            model = p_cfg.get("model", provider)
            voice = voice_override or p_cfg.get("voice", p_cfg.get("voice_id", "default"))
            speed = float(p_cfg.get("speed", 1.0))
            wav_path, h, hit, dur = synthesize_cached(
                provider=provider,
                model=model,
                voice=voice,
                speed=speed,
                direction=direction if (provider == "openai" and model.startswith("gpt-4o")) else "",
                text=tts_text,
                provider_cfg=p_cfg,
                cap_usd=cap,
                purpose=f"render:{sid}",
            )
            dest = out_scenes_dir / f"{sid}.wav"
            shutil.copy2(wav_path, dest)

        scene_dur = round(sc["lead_in_s"] + dur + sc["tail_pad_s"], 3)
        start_s = round(total_timeline, 3)
        end_s = round(start_s + scene_dur, 3)
        total_speech += dur
        total_timeline = end_s

        rendered.append(
            {
                "id": sid,
                "index": sc["index"],
                "title": sc["title"],
                "provider": provider,
                "model": model,
                "voice": voice,
                "cache_hash": h,
                "cache_hit": hit,
                "wav_path": str(dest.relative_to(ROOT)),
                "speech_duration_s": dur,
                "lead_in_s": sc["lead_in_s"],
                "tail_pad_s": sc["tail_pad_s"],
                "scene_duration_s": scene_dur,
                "start_s": start_s,
                "end_s": end_s,
                "word_count": len(text.split()),
                "wpm": round((len(text.split()) / dur) * 60.0, 1) if dur > 0 else 0.0,
            }
        )
        print(
            f"[tts] {sid} ({sc['title']}): speech={dur:.2f}s | scene={scene_dur:.2f}s "
            f"| timeline={start_s:.2f}s->{end_s:.2f}s | {rendered[-1]['wpm']} WPM (cache={hit})"
        )

    print(
        f"[tts] TOTAL speech={total_speech:.2f}s | TOTAL timeline={total_timeline:.2f}s "
        f"(limit {scenes['max_duration_s']}s)"
    )
    save_json(
        CACHE_DIR / "render-timings.json",
        {
            "generated_at_utc": datetime.now(timezone.utc).isoformat(),
            "provider": provider,
            "total_speech_s": round(total_speech, 3),
            "total_timeline_s": round(total_timeline, 3),
            "scenes": rendered,
            "spend_ledger": load_ledger(),
        },
    )


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--audition", action="store_true")
    parser.add_argument("--render", action="store_true")
    parser.add_argument("--voice", default=None)
    args = parser.parse_args()

    cfg = load_json(CONFIG_PATH)
    scenes = load_json(SCENES_PATH)
    if args.audition:
        run_auditions(cfg, scenes)
    if args.render:
        run_render(cfg, scenes, voice_override=args.voice)
    if not args.audition and not args.render:
        parser.print_help()
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
