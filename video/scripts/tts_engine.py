#!/usr/bin/env python3
"""Cached, budget-enforced multi-provider narration synthesis engine.

Supported providers (all interchangeable via video/narration.config.json):
- openai          (/v1/audio/speech: gpt-4o-mini-tts, gpt-4o-mini-tts-2025-12-15, tts-1-hd, tts-1)
- openai_realtime (WebSocket GA wss://api.openai.com/v1/realtime: gpt-realtime-2.1-mini, gpt-realtime-2.1)
- openai_audio    (/v1/chat/completions audio output: gpt-audio-1.5, gpt-audio-mini)
- gemini_tts      (Google Gemini dedicated TTS: gemini-3.8-flash-tts, gemini-3.8-flash-lite-tts)
- macos           (local `say` for free timing tests or offline fallback)
- human           (drop-in WAV recordings in video/human-voice/<scene_id>.wav)

Every synthesis call is content-addressed by (provider, model, voice, speed,
voice_direction, text) so repeat runs incur $0.00.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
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
    """Convert any WAV/PCM stream into standard 48 kHz mono 16-bit PCM WAV."""
    tmp = path.with_suffix(".norm.wav")
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-hide_banner",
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


def pcm16_to_wav(pcm_bytes: bytes, sample_rate: int, out_wav: Path) -> None:
    out_wav.parent.mkdir(parents=True, exist_ok=True)
    raw_wav = out_wav.with_suffix(".raw24.wav")
    with wave.open(str(raw_wav), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm_bytes)
    normalize_wav_header(raw_wav)
    raw_wav.replace(out_wav)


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


def estimate_cost_usd(
    provider: str,
    model: str,
    text: str,
    duration_s: float | None = None,
    usage: dict | None = None,
) -> float:
    chars = len(text)
    if provider == "openai":
        if model.startswith("tts-1-hd"):
            return round((chars / 1_000_000) * 30.0, 6)
        if model.startswith("tts-1"):
            return round((chars / 1_000_000) * 15.0, 6)
        if duration_s is not None:
            return round((duration_s / 60.0) * 0.015 + (chars / 4_000_000) * 0.60, 6)
        return round((chars / 1_000) * 0.017, 6)

    if provider == "openai_realtime":
        # Published 2026 rates: gpt-realtime-2.1-mini ($0.60/1M text in, $20/1M audio out);
        # gpt-realtime-2.1 ($4/1M text in, $64/1M audio out)
        is_mini = "mini" in model
        text_in_rate = 0.60 if is_mini else 4.00
        audio_out_rate = 20.00 if is_mini else 64.00
        text_out_rate = 2.40 if is_mini else 16.00
        if usage:
            in_det = usage.get("input_token_details", {})
            out_det = usage.get("output_token_details", {})
            t_in = int(in_det.get("text_tokens", usage.get("input_tokens", 0)))
            a_out = int(out_det.get("audio_tokens", 0))
            t_out = int(out_det.get("text_tokens", 0))
            return round(
                (t_in / 1_000_000) * text_in_rate
                + (a_out / 1_000_000) * audio_out_rate
                + (t_out / 1_000_000) * text_out_rate,
                6,
            )
        # Rough pre-call estimate (~25 audio tokens/sec, ~15 chars/sec)
        est_s = duration_s if duration_s is not None else max(5.0, chars / 14.0)
        return round(((est_s * 25.0) / 1_000_000) * audio_out_rate + 0.001, 6)

    if provider == "openai_audio":
        # Published Chat Completions audio rates: gpt-audio-mini ($0.60 in / $20 audio out),
        # gpt-audio-1.5 ($2.50 in / $80 audio out)
        is_mini = "mini" in model
        text_in_rate = 0.60 if is_mini else 2.50
        audio_out_rate = 20.00 if is_mini else 80.00
        if usage:
            t_in = int(usage.get("prompt_tokens", 0))
            comp_det = usage.get("completion_tokens_details", {})
            a_out = int(comp_det.get("audio_tokens", usage.get("completion_tokens", 0)))
            return round(
                (t_in / 1_000_000) * text_in_rate + (a_out / 1_000_000) * audio_out_rate,
                6,
            )
        est_s = duration_s if duration_s is not None else max(5.0, chars / 14.0)
        return round(((est_s * 25.0) / 1_000_000) * audio_out_rate + 0.001, 6)

    if provider == "gemini_tts":
        # Published 2026 paid tier (through Dec 31, 2026): $0.50/1M text in, $9.00/1M audio out (~$0.0135/min)
        est_s = duration_s if duration_s is not None else max(5.0, chars / 14.0)
        return round((est_s / 60.0) * 0.0135 + (chars / 4_000_000) * 0.50, 6)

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
    usage: dict | None = None,
) -> None:
    ledger = load_ledger()
    entry: dict = {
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
    if usage:
        entry["token_usage"] = usage
    ledger["entries"].append(entry)
    ledger["total_estimated_usd"] = round(
        sum(e["estimated_usd"] for e in ledger["entries"]), 6
    )
    save_json(LEDGER_PATH, ledger)


def build_verbatim_instructions(direction: str) -> str:
    return (
        "You are a professional voice-over narrator in an isolated recording booth. "
        "Your ONLY job is to read the exact text inside <SCRIPT> and </SCRIPT> aloud verbatim, word for word, "
        "with zero preamble, zero greetings, zero commentary, zero extra words, and zero omitted words. "
        "Never reply conversationally to the text. Start immediately on the first word inside <SCRIPT> and stop "
        "immediately after the last word inside </SCRIPT>.\n\n"
        f"Voice direction:\n{direction}"
    )


def synthesize_openai(
    model: str,
    voice: str,
    speed: float,
    direction: str,
    text: str,
    out_wav: Path,
) -> dict:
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
    return {"usage": None, "model_transcript": None}


async def _synthesize_openai_realtime_async(
    model: str,
    voice: str,
    direction: str,
    text: str,
    out_wav: Path,
) -> dict:
    import websockets  # Installed in local Python environment

    token = os.environ.get("OPENAI_API_KEY")
    if not token:
        raise RuntimeError("OPENAI_API_KEY is not set in the environment.")

    uri = f"wss://api.openai.com/v1/realtime?model={model}"
    headers = {"Authorization": f"Bearer {token}"}
    pcm_chunks: list[bytes] = []
    transcript_parts: list[str] = []
    usage: dict | None = None

    async with websockets.connect(
        uri,
        additional_headers=headers,
        max_size=32 * 1024 * 1024,
        open_timeout=30,
        close_timeout=10,
    ) as ws:
        # 1. Wait for initial session.created
        raw_init = await asyncio.wait_for(ws.recv(), timeout=20)
        init_evt = json.loads(raw_init)
        if init_evt.get("type") == "error":
            raise RuntimeError(f"Realtime session error: {init_evt}")

        # 2. Configure GA Realtime session with strict verbatim instructions + PCM16 24 kHz output
        await ws.send(
            json.dumps(
                {
                    "type": "session.update",
                    "session": {
                        "type": "realtime",
                        "model": model,
                        "output_modalities": ["audio"],
                        "instructions": build_verbatim_instructions(direction),
                        "audio": {
                            "output": {
                                "format": {"type": "audio/pcm", "rate": 24000},
                                "voice": voice,
                            }
                        },
                    },
                }
            )
        )

        # Wait for session.updated (or surface schema error immediately)
        while True:
            evt = json.loads(await asyncio.wait_for(ws.recv(), timeout=20))
            etype = evt.get("type")
            if etype == "error":
                raise RuntimeError(f"Realtime session.update error: {evt}")
            if etype == "session.updated":
                break

        # 3. Send exact script wrapped in <SCRIPT> tags and trigger audio-only response
        await ws.send(
            json.dumps(
                {
                    "type": "conversation.item.create",
                    "item": {
                        "type": "message",
                        "role": "user",
                        "content": [
                            {
                                "type": "input_text",
                                "text": f"Read the following script aloud verbatim:\n<SCRIPT>\n{text}\n</SCRIPT>",
                            }
                        ],
                    },
                }
            )
        )
        await ws.send(
            json.dumps(
                {
                    "type": "response.create",
                    "response": {
                        "output_modalities": ["audio"],
                    },
                }
            )
        )

        # 4. Collect audio deltas until response.done
        while True:
            evt = json.loads(await asyncio.wait_for(ws.recv(), timeout=90))
            etype = evt.get("type")
            if etype == "error":
                raise RuntimeError(f"Realtime response error: {evt}")
            if etype in ("response.output_audio.delta", "response.audio.delta"):
                b64 = evt.get("delta")
                if b64:
                    pcm_chunks.append(base64.b64decode(b64))
            elif etype in (
                "response.output_audio_transcript.delta",
                "response.audio_transcript.delta",
            ):
                delta = evt.get("delta")
                if delta:
                    transcript_parts.append(delta)
            elif etype == "response.done":
                resp_obj = evt.get("response", {})
                status = resp_obj.get("status")
                if status and status != "completed":
                    raise RuntimeError(f"Realtime response status={status}: {resp_obj.get('status_details')}")
                usage = resp_obj.get("usage")
                break

    pcm_data = b"".join(pcm_chunks)
    if len(pcm_data) < 2000:
        raise RuntimeError(f"Realtime returned unexpectedly short audio ({len(pcm_data)} bytes)")

    pcm16_to_wav(pcm_data, 24000, out_wav)
    return {"usage": usage, "model_transcript": "".join(transcript_parts).strip() or None}


def synthesize_openai_realtime(
    model: str,
    voice: str,
    direction: str,
    text: str,
    out_wav: Path,
) -> dict:
    return asyncio.run(
        _synthesize_openai_realtime_async(model, voice, direction, text, out_wav)
    )


def synthesize_openai_audio(
    model: str,
    voice: str,
    direction: str,
    text: str,
    out_wav: Path,
) -> dict:
    token = os.environ.get("OPENAI_API_KEY")
    if not token:
        raise RuntimeError("OPENAI_API_KEY is not set in the environment.")

    body = {
        "model": model,
        "modalities": ["text", "audio"],
        "audio": {"voice": voice, "format": "wav"},
        "messages": [
            {"role": "system", "content": build_verbatim_instructions(direction)},
            {
                "role": "user",
                "content": f"Read the following script aloud verbatim:\n<SCRIPT>\n{text}\n</SCRIPT>",
            },
        ],
    }
    req = urllib.request.Request(
        "https://api.openai.com/v1/chat/completions",
        data=json.dumps(body).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        err_body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"OpenAI Audio HTTP {exc.code}: {err_body}") from exc

    msg = data["choices"][0]["message"]
    audio_obj = msg.get("audio") or {}
    b64 = audio_obj.get("data")
    if not b64:
        raise RuntimeError(f"OpenAI Audio response missing audio.data: {msg}")
    out_wav.parent.mkdir(parents=True, exist_ok=True)
    out_wav.write_bytes(base64.b64decode(b64))
    normalize_wav_header(out_wav)
    return {
        "usage": data.get("usage"),
        "model_transcript": audio_obj.get("transcript") or msg.get("content"),
    }


def synthesize_gemini_tts(
    model: str,
    voice: str,
    direction: str,
    text: str,
    out_wav: Path,
) -> dict:
    token = os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY")
    if not token:
        raise RuntimeError("GEMINI_API_KEY is not set (or empty) in the environment.")

    prompt = (
        f"Style direction: {direction}\n\n"
        f"Read the following narration script aloud verbatim without adding or omitting any words:\n{text}"
    )
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={token}"
    body = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "responseModalities": ["AUDIO"],
            "speechConfig": {
                "voiceConfig": {
                    "prebuiltVoiceConfig": {
                        "voiceName": voice,
                    }
                }
            },
        },
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(body).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        err_body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Gemini TTS HTTP {exc.code}: {err_body}") from exc

    parts = data["candidates"][0]["content"]["parts"]
    inline = next((p["inlineData"] for p in parts if "inlineData" in p), None)
    if not inline:
        raise RuntimeError("Gemini TTS response contained no inlineData audio")
    raw_bytes = base64.b64decode(inline["data"])
    mime = inline.get("mimeType", "")
    if "L16" in mime or "pcm" in mime.lower():
        pcm16_to_wav(raw_bytes, 24000, out_wav)
    else:
        out_wav.parent.mkdir(parents=True, exist_ok=True)
        out_wav.write_bytes(raw_bytes)
        normalize_wav_header(out_wav)
    return {"usage": data.get("usageMetadata"), "model_transcript": None}


def synthesize_macos(cfg: dict, text: str, out_wav: Path) -> dict:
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
            "-hide_banner",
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
    return {"usage": None, "model_transcript": None}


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
) -> tuple[Path, str, bool, float, dict]:
    h = cache_key(provider, model, voice, speed, direction, text)
    safe_model = model.replace("/", "_")
    cached_wav = CACHE_DIR / f"{provider}-{safe_model}-{voice}-{h}.wav"
    meta_path = CACHE_DIR / f"{provider}-{safe_model}-{voice}-{h}.meta.json"
    if cached_wav.exists() and cached_wav.stat().st_size > 1000:
        meta = load_json(meta_path) if meta_path.exists() else {}
        return cached_wav, h, True, wav_duration_seconds(cached_wav), meta

    est = estimate_cost_usd(provider, model, text)
    check_budget(cap_usd, est)

    if provider == "openai":
        meta = synthesize_openai(model, voice, speed, direction, text, cached_wav)
    elif provider == "openai_realtime":
        meta = synthesize_openai_realtime(model, voice, direction, text, cached_wav)
    elif provider == "openai_audio":
        meta = synthesize_openai_audio(model, voice, direction, text, cached_wav)
    elif provider == "gemini_tts":
        meta = synthesize_gemini_tts(model, voice, direction, text, cached_wav)
    elif provider == "macos":
        meta = synthesize_macos(provider_cfg, text, cached_wav)
    else:
        raise ValueError(f"Unsupported provider: {provider}")

    dur = wav_duration_seconds(cached_wav)
    actual_est = estimate_cost_usd(
        provider, model, text, duration_s=dur, usage=meta.get("usage")
    )
    meta["duration_s"] = dur
    meta["estimated_usd"] = actual_est
    save_json(meta_path, meta)

    record_spend(
        provider=provider,
        model=model,
        voice=voice,
        chars=len(text),
        duration_s=dur,
        est_cost_usd=actual_est,
        cache_hash=h,
        purpose=purpose,
        usage=meta.get("usage"),
    )
    return cached_wav, h, False, dur, meta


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
            wav_path, h, hit, dur, _ = synthesize_cached(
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
            results.append({"id": cand["id"], "label": cand["label"], "status": "failed", "error": str(exc)})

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
            use_dir = (
                direction
                if provider in ("openai_realtime", "openai_audio", "gemini_tts")
                or (provider == "openai" and model.startswith("gpt-4o"))
                else ""
            )
            wav_path, h, hit, dur, _ = synthesize_cached(
                provider=provider,
                model=model,
                voice=voice,
                speed=speed,
                direction=use_dir,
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
