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
from datetime import datetime
from pathlib import Path

UTC = (
    getattr(__import__("datetime"), "UTC", None) or __import__("datetime").timezone.utc
)

sys.path.insert(0, str(Path(__file__).resolve().parent))
import narration_verifier as nv

ROOT = Path(__file__).resolve().parent.parent
CONFIG_PATH = ROOT / "narration.config.json"
SCENES_PATH = ROOT / "scenes.json"
CACHE_DIR = ROOT / "cache" / "tts"
STAGING_DIR = CACHE_DIR / "staging"
REJECTED_DIR = CACHE_DIR / "rejected"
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
    try:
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
    except FileNotFoundError:
        with wave.open(str(path), "rb") as wf:
            frames = wf.getnframes()
            rate = wf.getframerate()
            return round(frames / float(rate), 3) if rate else 0.0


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
                (t_in / 1_000_000) * text_in_rate
                + (a_out / 1_000_000) * audio_out_rate,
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
        "timestamp_utc": datetime.now(UTC).isoformat(),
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
                    raise RuntimeError(
                        f"Realtime response status={status}: {resp_obj.get('status_details')}"
                    )
                usage = resp_obj.get("usage")
                break

    pcm_data = b"".join(pcm_chunks)
    if len(pcm_data) < 2000:
        raise RuntimeError(
            f"Realtime returned unexpectedly short audio ({len(pcm_data)} bytes)"
        )

    pcm16_to_wav(pcm_data, 24000, out_wav)
    return {
        "usage": usage,
        "model_transcript": "".join(transcript_parts).strip() or None,
    }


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
        except Exception as exc:  # noqa: BLE001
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
            "generated_at_utc": datetime.now(UTC).isoformat(),
            "sample_text": text,
            "voice_direction": direction,
            "auditions": results,
            "spend_ledger": load_ledger(),
        },
    )


def _synthesize_to_path(
    provider: str,
    model: str,
    voice: str,
    speed: float,
    direction: str,
    text: str,
    provider_cfg: dict,
    out_wav: Path,
) -> dict:
    if provider == "openai":
        return synthesize_openai(model, voice, speed, direction, text, out_wav)
    if provider == "openai_realtime":
        return synthesize_openai_realtime(model, voice, direction, text, out_wav)
    if provider == "openai_audio":
        return synthesize_openai_audio(model, voice, direction, text, out_wav)
    if provider == "gemini_tts":
        return synthesize_gemini_tts(model, voice, direction, text, out_wav)
    if provider == "macos":
        return synthesize_macos(provider_cfg, text, out_wav)
    raise ValueError(f"Unsupported provider: {provider}")


def _build_retry_direction(
    base_direction: str, attempt: int, prev_failures: list[str]
) -> str:
    if attempt <= 1 or not prev_failures:
        return base_direction
    summary = "; ".join(prev_failures[:4])
    extra_cues = []
    joined_lower = summary.lower()
    if "recoveries -> recovery" in joined_lower:
        extra_cues.append(
            "In the phrase 'zero recoveries so far', enunciate the plural ending '-ies' "
            "('re-KUV-er-eez') with a crisp, audible 'z' sound and a micro-pause before 'so far'."
        )
    if "token -> taken" in joined_lower:
        extra_cues.append(
            "In 'Every token has a life expectancy', pronounce 'token' with a clear long 'o' ('TOH-ken'), never 'taken'."
        )
    if "root -> route" in joined_lower:
        extra_cues.append(
            "In 'Merkle root', pronounce 'root' cleanly as 'ROOT' (rhyming with 'boot')."
        )
    cue_block = (
        ("\nSpecific articulation fix: " + " ".join(extra_cues)) if extra_cues else ""
    )
    return (
        f"{base_direction}\n\n"
        f"CRITICAL RETRY CORRECTION (Attempt {attempt}): The previous recording was rejected "
        f"by independent speech verification for: {summary}.{cue_block}\n"
        f"Read every single word inside <SCRIPT> verbatim with zero omissions, "
        f"zero extra words, zero preamble, exact plural endings, exact numbers, and both "
        f"closing tagline sentences cleanly pronounced."
    )


def synthesize_verified_cached(
    *,
    scene_id: str,
    provider: str,
    model: str,
    voice: str,
    speed: float,
    direction: str,
    tts_text: str,
    canonical_text: str,
    provider_cfg: dict,
    cap_usd: float,
    verification_cfg: dict,
) -> dict:
    """Closed-loop verified scene synthesis.

    1. Only caches ACCEPTED (verified) narration as production-ready audio.
    2. Never trusts synthesis model self-reported transcripts; transcribes actual
       rendered WAV via independent speech recognition (whisper-1).
    3. Retries failed scenes selectively up to max_attempts (default 3) before
       requiring manual review (fail-closed).
    4. Tracks full attempt history, retries, TTS + STT costs, and accepted SHA-256.
    """
    enabled = bool(verification_cfg.get("enabled", True)) and provider != "macos"
    stt_model = str(verification_cfg.get("stt_model", "whisper-1"))
    max_attempts = int(verification_cfg.get("max_attempts", 3))

    h = cache_key(provider, model, voice, speed, direction, tts_text)
    safe_model = model.replace("/", "_")
    cached_wav = CACHE_DIR / f"{provider}-{safe_model}-{voice}-{h}.wav"
    meta_path = CACHE_DIR / f"{provider}-{safe_model}-{voice}-{h}.meta.json"

    # Production cache hit requires verified=True AND matching accepted_audio_sha256
    if cached_wav.exists() and cached_wav.stat().st_size > 1000 and meta_path.exists():
        meta = load_json(meta_path)
        v_rec = meta.get("verification")
        expected_sha = meta.get("accepted_audio_sha256")
        if not enabled or (
            isinstance(v_rec, dict)
            and v_rec.get("passed") is True
            and expected_sha
            and expected_sha == nv.sha256_file(cached_wav)
        ):
            dur = wav_duration_seconds(cached_wav)
            return {
                "wav_path": cached_wav,
                "cache_hash": h,
                "accepted_audio_sha256": expected_sha or nv.sha256_file(cached_wav),
                "cache_hit": True,
                "duration_s": dur,
                "attempts": int(meta.get("attempts", 1)),
                "retries": int(meta.get("retries", 0)),
                "tts_estimated_usd": float(
                    meta.get("tts_estimated_usd", meta.get("estimated_usd", 0.0))
                ),
                "stt_estimated_usd": float(meta.get("stt_estimated_usd", 0.0)),
                "total_estimated_usd": float(
                    meta.get("total_estimated_usd", meta.get("estimated_usd", 0.0))
                ),
                "verification": v_rec,
                "attempt_history": meta.get("attempt_history", []),
                "model_transcript": meta.get("model_transcript"),
            }

    STAGING_DIR.mkdir(parents=True, exist_ok=True)
    REJECTED_DIR.mkdir(parents=True, exist_ok=True)

    attempt_history: list[dict] = []
    prev_failures: list[str] = []
    total_tts_cost = 0.0
    total_stt_cost = 0.0

    for attempt in range(1, max_attempts + 1):
        staging_wav = (
            STAGING_DIR
            / f"{scene_id}-{provider}-{safe_model}-{voice}-{h}-attempt-{attempt}.wav"
        )
        attempt_dir = _build_retry_direction(direction, attempt, prev_failures)

        # Budget guard BEFORE synthesis
        est_tts_pre = estimate_cost_usd(provider, model, tts_text)
        check_budget(cap_usd, est_tts_pre)

        meta = _synthesize_to_path(
            provider=provider,
            model=model,
            voice=voice,
            speed=speed,
            direction=attempt_dir,
            text=tts_text,
            provider_cfg=provider_cfg,
            out_wav=staging_wav,
        )
        dur = wav_duration_seconds(staging_wav)
        tts_cost = estimate_cost_usd(
            provider, model, tts_text, duration_s=dur, usage=meta.get("usage")
        )
        total_tts_cost = round(total_tts_cost + tts_cost, 6)
        staging_sha = nv.sha256_file(staging_wav)

        record_spend(
            provider=provider,
            model=model,
            voice=voice,
            chars=len(tts_text),
            duration_s=dur,
            est_cost_usd=tts_cost,
            cache_hash=f"{h}:a{attempt}",
            purpose=f"render:{scene_id}:attempt-{attempt}",
            usage=meta.get("usage"),
        )

        if not enabled:
            staging_wav.replace(cached_wav)
            rec = {
                "passed": True,
                "skipped": True,
                "reason": "verification disabled or local macOS fallback",
            }
            out_meta = {
                **meta,
                "duration_s": dur,
                "accepted_audio_sha256": staging_sha,
                "attempts": attempt,
                "retries": attempt - 1,
                "tts_estimated_usd": total_tts_cost,
                "stt_estimated_usd": 0.0,
                "total_estimated_usd": total_tts_cost,
                "verification": rec,
                "attempt_history": attempt_history,
            }
            save_json(meta_path, out_meta)
            return {
                "wav_path": cached_wav,
                "cache_hash": h,
                "accepted_audio_sha256": staging_sha,
                "cache_hit": False,
                "duration_s": dur,
                "attempts": attempt,
                "retries": attempt - 1,
                "tts_estimated_usd": total_tts_cost,
                "stt_estimated_usd": 0.0,
                "total_estimated_usd": total_tts_cost,
                "verification": rec,
                "attempt_history": attempt_history,
                "model_transcript": meta.get("model_transcript"),
            }

        # Budget guard BEFORE independent STT transcription
        est_stt_pre = round((dur / 60.0) * 0.006, 6)
        check_budget(cap_usd, est_stt_pre)

        whisper_text, stt_cost = nv.transcribe_audio_independent(
            staging_wav, stt_model=stt_model
        )
        total_stt_cost = round(total_stt_cost + stt_cost, 6)

        record_spend(
            provider="openai_stt",
            model=stt_model,
            voice="transcribe",
            chars=len(whisper_text),
            duration_s=dur,
            est_cost_usd=stt_cost,
            cache_hash=staging_sha[:24],
            purpose=f"verify:{scene_id}:attempt-{attempt}",
        )

        ver = nv.verify_transcript(
            canonical_text=canonical_text,
            whisper_transcript=whisper_text,
            model_transcript=meta.get("model_transcript"),
            duration_s=dur,
        )

        attempt_entry = {
            "attempt": attempt,
            "passed": ver["passed"],
            "duration_s": dur,
            "audio_sha256": staging_sha,
            "tts_estimated_usd": tts_cost,
            "stt_estimated_usd": stt_cost,
            "wer": ver["wer"],
            "exact_match_ratio": ver["exact_match_ratio"],
            "technical_terms_passed": ver["technical_terms"]["passed"],
            "numerical_findings_passed": ver["numerical_findings"]["passed"],
            "closing_tagline_passed": ver["closing_tagline"]["passed"],
            "model_transcript_diverged_from_audio": ver[
                "model_transcript_diverged_from_audio"
            ],
            "whisper_transcript": whisper_text,
            "failure_reasons": ver["failure_reasons"],
        }

        if ver["passed"]:
            attempt_history.append(attempt_entry)
            # Promote ONLY accepted audio into the production-ready cache
            CACHE_DIR.mkdir(parents=True, exist_ok=True)
            staging_wav.replace(cached_wav)
            total_cost = round(total_tts_cost + total_stt_cost, 6)
            ver_record = {
                **ver,
                "stt_model": stt_model,
                "attempts": attempt,
                "retries": attempt - 1,
                "verified_at_utc": datetime.now(UTC).isoformat(),
            }
            out_meta = {
                "provider": provider,
                "model": model,
                "voice": voice,
                "speed": speed,
                "cache_hash": h,
                "accepted_audio_sha256": staging_sha,
                "duration_s": dur,
                "attempts": attempt,
                "retries": attempt - 1,
                "tts_estimated_usd": total_tts_cost,
                "stt_estimated_usd": total_stt_cost,
                "total_estimated_usd": total_cost,
                "estimated_usd": total_cost,
                "usage": meta.get("usage"),
                "model_transcript": meta.get("model_transcript"),
                "verification": ver_record,
                "attempt_history": attempt_history,
            }
            save_json(meta_path, out_meta)
            print(
                f"  [verify] ACCEPTED {scene_id} on attempt {attempt}/{max_attempts} | "
                f"WER={ver['wer']:.4f} | tech={ver['technical_terms']['passed']} | "
                f"num={ver['numerical_findings']['passed']} | tagline={ver['closing_tagline']['passed']} | "
                f"sha256={staging_sha[:12]}..."
            )
            return {
                "wav_path": cached_wav,
                "cache_hash": h,
                "accepted_audio_sha256": staging_sha,
                "cache_hit": False,
                "duration_s": dur,
                "attempts": attempt,
                "retries": attempt - 1,
                "tts_estimated_usd": total_tts_cost,
                "stt_estimated_usd": total_stt_cost,
                "total_estimated_usd": total_cost,
                "verification": ver_record,
                "attempt_history": attempt_history,
                "model_transcript": meta.get("model_transcript"),
            }

        # Reject failed take: quarantine outside production cache
        rejected_wav = (
            REJECTED_DIR
            / f"{scene_id}-{provider}-{safe_model}-{voice}-{h}-attempt-{attempt}.wav"
        )
        staging_wav.replace(rejected_wav)
        attempt_entry["rejected_audio_path"] = str(rejected_wav.relative_to(ROOT))
        attempt_history.append(attempt_entry)
        prev_failures = ver["failure_reasons"]
        print(
            f"  [verify] REJECTED {scene_id} attempt {attempt}/{max_attempts} | "
            f"WER={ver['wer']:.4f} | reasons={ver['failure_reasons']}"
        )

    # Exhausted max_attempts -> require manual review (fail-closed)
    failure_report = {
        "status": "manual_review_required",
        "generated_at_utc": datetime.now(UTC).isoformat(),
        "scene_id": scene_id,
        "provider": provider,
        "model": model,
        "voice": voice,
        "canonical_text": canonical_text,
        "max_attempts": max_attempts,
        "tts_estimated_usd": total_tts_cost,
        "stt_estimated_usd": total_stt_cost,
        "attempt_history": attempt_history,
        "fallback_hint": "Run `npm run tts:fallback:cedar` to use Candidate B (openai / gpt-4o-mini-tts-2025-12-15 / cedar).",
    }
    save_json(CACHE_DIR / "manual-review-required.json", failure_report)
    raise RuntimeError(
        f"MANUAL REVIEW REQUIRED: {scene_id} failed independent STT verification after "
        f"{max_attempts} attempts ({prev_failures}). Rejected takes quarantined in "
        f"video/cache/tts/rejected/; nothing promoted to production cache. "
        f"See video/cache/tts/manual-review-required.json."
    )


def run_render(
    cfg: dict,
    scenes: dict,
    *,
    provider_override: str | None = None,
    model_override: str | None = None,
    voice_override: str | None = None,
    preview_dir: Path | None = None,
    skip_verify: bool = False,
) -> None:
    provider = provider_override or cfg["active_provider"]
    p_cfg = cfg["providers"][provider]
    direction = cfg["voice_direction"]
    cap = float(cfg["budget_cap_usd"])
    verification_cfg = dict(
        cfg.get(
            "verification",
            {"enabled": True, "stt_model": "whisper-1", "max_attempts": 3},
        )
    )
    if skip_verify:
        verification_cfg["enabled"] = False

    if preview_dir is not None:
        out_scenes_dir = preview_dir / "scenes"
        timings_path = preview_dir / "render-timings.json"
    else:
        out_scenes_dir = CACHE_DIR / "active-scenes"
        timings_path = CACHE_DIR / "render-timings.json"
    out_scenes_dir.mkdir(parents=True, exist_ok=True)

    rendered = []
    total_speech = 0.0
    total_timeline = 0.0
    total_attempts = 0
    total_retries = 0
    total_tts_cost = 0.0
    total_stt_cost = 0.0
    tagline_verified_scenes = 0

    for sc in scenes["scenes"]:
        sid = sc["id"]
        canonical_text = sc["narration"]
        # Dedicated gpt-4o-mini-tts benefits from `tts_text` spacing ('Pump Swap');
        # Realtime/Audio models read canonical 'PumpSwap' naturally.
        tts_text = (
            sc.get("tts_text", canonical_text)
            if provider == "openai"
            else canonical_text
        )

        if provider == "human":
            human_path = (
                ROOT
                / p_cfg["directory"]
                / p_cfg["filename_pattern"].format(scene_id=sid)
            )
            if not human_path.exists():
                raise FileNotFoundError(f"Missing human recording: {human_path}")
            dur = wav_duration_seconds(human_path)
            dest = out_scenes_dir / f"{sid}.wav"
            shutil.copy2(human_path, dest)
            accepted_sha = nv.sha256_file(human_path)
            h = accepted_sha[:24]
            hit = True
            model = "human-recording"
            voice = "owner"
            attempts = 1
            retries = 0
            s_tts_cost = 0.0
            s_stt_cost = 0.0
            ver_rec = {
                "passed": True,
                "skipped": True,
                "reason": "human recording drop-in",
            }
            attempt_history = []
        else:
            model = model_override or p_cfg.get("model", provider)
            voice = voice_override or p_cfg.get(
                "voice", p_cfg.get("voice_id", "default")
            )
            speed = float(p_cfg.get("speed", 1.0))
            use_dir = (
                direction
                if provider in ("openai_realtime", "openai_audio", "gemini_tts")
                or (provider == "openai" and model.startswith("gpt-4o"))
                else ""
            )
            res = synthesize_verified_cached(
                scene_id=sid,
                provider=provider,
                model=model,
                voice=voice,
                speed=speed,
                direction=use_dir,
                tts_text=tts_text,
                canonical_text=canonical_text,
                provider_cfg=p_cfg,
                cap_usd=cap,
                verification_cfg=verification_cfg,
            )
            dest = out_scenes_dir / f"{sid}.wav"
            shutil.copy2(res["wav_path"], dest)
            h = res["cache_hash"]
            accepted_sha = res["accepted_audio_sha256"]
            hit = res["cache_hit"]
            dur = res["duration_s"]
            attempts = res["attempts"]
            retries = res["retries"]
            s_tts_cost = res["tts_estimated_usd"]
            s_stt_cost = res["stt_estimated_usd"]
            ver_rec = res["verification"]
            attempt_history = res["attempt_history"]

        scene_dur = round(sc["lead_in_s"] + dur + sc["tail_pad_s"], 3)
        start_s = round(total_timeline, 3)
        end_s = round(start_s + scene_dur, 3)
        total_speech += dur
        total_timeline = end_s
        total_attempts += attempts
        total_retries += retries
        total_tts_cost = round(total_tts_cost + s_tts_cost, 6)
        total_stt_cost = round(total_stt_cost + s_stt_cost, 6)

        if isinstance(ver_rec, dict):
            ct = ver_rec.get("closing_tagline") or {}
            if ct.get("required_in_scene") and ct.get("passed"):
                tagline_verified_scenes += 1

        rendered.append(
            {
                "id": sid,
                "index": sc["index"],
                "title": sc["title"],
                "provider": provider,
                "model": model,
                "voice": voice,
                "cache_hash": h,
                "accepted_audio_sha256": accepted_sha,
                "cache_hit": hit,
                "wav_path": str(dest.relative_to(ROOT)),
                "speech_duration_s": dur,
                "lead_in_s": sc["lead_in_s"],
                "tail_pad_s": sc["tail_pad_s"],
                "scene_duration_s": scene_dur,
                "start_s": start_s,
                "end_s": end_s,
                "word_count": len(canonical_text.split()),
                "wpm": round((len(canonical_text.split()) / dur) * 60.0, 1)
                if dur > 0
                else 0.0,
                "attempts": attempts,
                "retries": retries,
                "tts_estimated_usd": s_tts_cost,
                "stt_estimated_usd": s_stt_cost,
                "total_scene_cost_usd": round(s_tts_cost + s_stt_cost, 6),
                "verification": ver_rec,
                "attempt_history": attempt_history,
            }
        )
        print(
            f"[tts] {sid} ({sc['title']}): speech={dur:.2f}s | scene={scene_dur:.2f}s "
            f"| timeline={start_s:.2f}s->{end_s:.2f}s | {rendered[-1]['wpm']} WPM "
            f"| attempts={attempts} (retries={retries}, cache={hit})"
        )

    under_180 = total_timeline < float(scenes["max_duration_s"])
    all_passed = all(
        bool((r.get("verification") or {}).get("passed")) for r in rendered
    )
    closing_tagline_verified = tagline_verified_scenes >= 1

    # Clear any prior manual-review alert once all scenes pass verification
    if all_passed:
        (CACHE_DIR / "manual-review-required.json").unlink(missing_ok=True)

    print(
        f"[tts] TOTAL speech={total_speech:.2f}s | TOTAL timeline={total_timeline:.2f}s "
        f"(limit {scenes['max_duration_s']}s, under_limit={under_180}) | "
        f"attempts={total_attempts} retries={total_retries} | "
        f"verified={all_passed} tagline_verified={closing_tagline_verified}"
    )
    save_json(
        timings_path,
        {
            "generated_at_utc": datetime.now(UTC).isoformat(),
            "provider": provider,
            "model": rendered[0]["model"] if rendered else None,
            "voice": rendered[0]["voice"] if rendered else None,
            "preview_mode": preview_dir is not None,
            "total_speech_s": round(total_speech, 3),
            "total_timeline_s": round(total_timeline, 3),
            "max_duration_s": scenes["max_duration_s"],
            "under_180s": under_180,
            "narration_verification": {
                "enabled": bool(verification_cfg.get("enabled", True)),
                "stt_model": verification_cfg.get("stt_model", "whisper-1"),
                "max_attempts_per_scene": int(verification_cfg.get("max_attempts", 3)),
                "scenes_total": len(rendered),
                "scenes_verified": sum(
                    1 for r in rendered if (r.get("verification") or {}).get("passed")
                ),
                "all_passed": all_passed,
                "closing_tagline_verified": closing_tagline_verified,
                "total_attempts": total_attempts,
                "total_retries": total_retries,
                "synthesis_estimated_usd": total_tts_cost,
                "verification_stt_estimated_usd": total_stt_cost,
                "track_total_estimated_usd": round(total_tts_cost + total_stt_cost, 6),
                "accepted_only_cache_policy": True,
            },
            "scenes": rendered,
            "spend_ledger": load_ledger(),
        },
    )


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--audition", action="store_true")
    parser.add_argument("--render", action="store_true")
    parser.add_argument("--provider", default=None)
    parser.add_argument("--model", default=None)
    parser.add_argument("--voice", default=None)
    parser.add_argument(
        "--preview-dir",
        default=None,
        help="Optional output directory (relative to video/) for non-destructive preview rendering.",
    )
    parser.add_argument(
        "--skip-verify",
        action="store_true",
        help="Bypass STT verification (debug only).",
    )
    args = parser.parse_args()

    cfg = load_json(CONFIG_PATH)
    scenes = load_json(SCENES_PATH)
    preview_path = (ROOT / args.preview_dir) if args.preview_dir else None

    if args.audition:
        run_auditions(cfg, scenes)
    if args.render:
        run_render(
            cfg,
            scenes,
            provider_override=args.provider,
            model_override=args.model,
            voice_override=args.voice,
            preview_dir=preview_path,
            skip_verify=args.skip_verify,
        )
    if not args.audition and not args.render:
        parser.print_help()
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
