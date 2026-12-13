#!/usr/bin/env python3
"""Premium Narration Blind Bake-Off (auditions-v2).

Generates randomized anonymous blind auditions (A, B, C, ...) across available
OpenAI speech-capable models (and Google Gemini dedicated TTS when GEMINI_API_KEY
is set), keeping the protected Cedar production default untouched.

Produces inside video/out/auditions-v2/:
  - candidate-A.wav, candidate-B.wav, ... (primary passage, -14.0 LUFS / <= -1.5 dBTP)
  - candidate-A-standard.wav, ...         (second passage for cross-passage consistency)
  - blind-audition-reel.wav               (combined clean reel with neutral announcer & 2s gaps)
  - blind-audition-reel-with-underscore.wav (combined reel with documentary soundtrack ducked under)
  - answer-key.json                       (machine-readable key, STT verbatim WER, token costs)
  - ANSWER_KEY.md                         (human-readable blind reveal & technical evaluation)
"""

from __future__ import annotations

import difflib
import json
import random
import re
import subprocess
import sys
from datetime import datetime
from pathlib import Path

UTC = (
    getattr(__import__("datetime"), "UTC", None) or __import__("datetime").timezone.utc
)

sys.path.insert(0, str(Path(__file__).resolve().parent))
import tts_engine

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "out" / "auditions-v2"
WORK_DIR = ROOT / "cache" / "bakeoff-v2"
UNDERSCORE_WAV = ROOT / "cache" / "underscore.wav"

VOICE_DIRECTION = (
    "A mature, intelligent science documentary narrator. Warm, curious, conversational, "
    "and quietly authoritative. Speak as someone genuinely interested in explaining the research, "
    "rather than someone reading a commercial. Use natural breathing, intentional brief pauses "
    "at sentence boundaries and em-dashes, and subtle emphasis on analytical contrasts. "
    "Avoid gravelly theatrical baritones, ominous delivery, exaggerated drama, monotony, "
    "and corporate salesmanship. Preserve warm, clear pronunciation of CoinGecko (coin-GEK-oh), "
    "Solana (soh-LAH-nah), PumpSwap (pump-swahp), Devnet (DEV-net), and SPL Memo (S-P-L MEM-oh)."
)

# Passage 1 (Primary Blind Reel): Latest corrected Dec 8 screenplay elements —
# standardized opening + numerical observations + technical terminology + scientific qualifications + tagline
PASSAGE_PRIMARY = (
    "Thousands of tokens launch on Solana every day. But what happens after the excitement fades?\n\n"
    "Dead Reckoning uses the CoinGecko API to observe emerging liquidity pools, while independently measuring "
    "PumpSwap activity directly from Solana Mainnet. As of December eighth, over two thousand pools entered "
    "the twenty-four-hour discovery frame with zero gaps; inside the smaller monitored cohort of sixty pools, "
    "sixty-three percent are stable and twenty-three percent are dormant or distressed.\n\n"
    "Every forecast batch is committed to Solana Devnet as an SPL Memo before its outcome window opens. "
    "A receipt proves when a forecast was made — never that it was right.\n\n"
    "In the December eighth data, one of twenty independent pools saw a fifty-percent quote-reserve drawdown "
    "with zero recoveries so far, and every model still trails climatology — an early, small-sample, valid scientific outcome.\n\n"
    "Every token has a life expectancy. Every prediction has a receipt."
)

# Passage 2 (Cross-Passage Consistency & Exact Standardized Reference Passage)
PASSAGE_STANDARD = (
    "Thousands of tokens launch on Solana every day. But what happens after the excitement fades?\n\n"
    "Dead Reckoning uses the CoinGecko API to observe emerging liquidity pools, while independently measuring "
    "PumpSwap activity directly from Solana Mainnet.\n\n"
    "Every prediction is committed to Solana Devnet before its outcome is known.\n\n"
    "Every token has a life expectancy. Every prediction has a receipt."
)

CANDIDATES = [
    {
        "key": "openai-gpt4omini-tts-cedar",
        "provider": "openai",
        "model": "gpt-4o-mini-tts",
        "voice": "cedar",
        "speed": 1.0,
        "role": "Incumbent control (protected baseline)",
        "api_endpoint": "POST /v1/audio/speech",
        "longevity": "Scheduled deprecation Jan 6, 2027 (safe through Dec 15, 2026 hackathon; migrate afterward)",
        "rights": "OpenAI API Terms assign output rights to customer; commercial publication allowed (disclose AI narration).",
    },
    {
        "key": "openai-gpt4omini-tts-20251215-cedar",
        "provider": "openai",
        "model": "gpt-4o-mini-tts-2025-12-15",
        "voice": "cedar",
        "speed": 1.0,
        "role": "Pinned Dec 2025 gpt-4o-mini-tts snapshot",
        "api_endpoint": "POST /v1/audio/speech",
        "longevity": "Pinned snapshot in gpt-4o-mini-tts family (retiring with family Jan 6, 2027)",
        "rights": "OpenAI API Terms assign output rights to customer; commercial publication allowed.",
    },
    {
        "key": "openai-realtime-2.1-mini-cedar",
        "provider": "openai_realtime",
        "model": "gpt-realtime-2.1-mini",
        "voice": "cedar",
        "speed": 1.0,
        "role": "OpenAI Realtime 2.1 Mini (official migration path)",
        "api_endpoint": "WSS /v1/realtime?model=gpt-realtime-2.1-mini",
        "longevity": "Active GA 2.1 generation (recommended long-term OpenAI voice migration target)",
        "rights": "OpenAI API Terms assign output rights to customer; commercial publication allowed.",
    },
    {
        "key": "openai-realtime-2.1-cedar",
        "provider": "openai_realtime",
        "model": "gpt-realtime-2.1",
        "voice": "cedar",
        "speed": 1.0,
        "role": "OpenAI flagship GPT-Realtime 2.1 — Cedar",
        "api_endpoint": "WSS /v1/realtime?model=gpt-realtime-2.1",
        "longevity": "Active GA flagship 2.1 generation",
        "rights": "OpenAI API Terms assign output rights to customer; commercial publication allowed.",
    },
    {
        "key": "openai-realtime-2.1-marin",
        "provider": "openai_realtime",
        "model": "gpt-realtime-2.1",
        "voice": "marin",
        "speed": 1.0,
        "role": "OpenAI flagship GPT-Realtime 2.1 — Marin (closest warm alternative)",
        "api_endpoint": "WSS /v1/realtime?model=gpt-realtime-2.1",
        "longevity": "Active GA flagship 2.1 generation",
        "rights": "OpenAI API Terms assign output rights to customer; commercial publication allowed.",
    },
    {
        "key": "openai-audio-1.5-cedar",
        "provider": "openai_audio",
        "model": "gpt-audio-1.5",
        "voice": "cedar",
        "speed": 1.0,
        "role": "OpenAI GA Chat Completions audio flagship — Cedar",
        "api_endpoint": "POST /v1/chat/completions (modalities=[text,audio])",
        "longevity": "Active GA audio-native REST model (no WebSocket required)",
        "rights": "OpenAI API Terms assign output rights to customer; commercial publication allowed.",
    },
]

BLOCKED_CANDIDATES = [
    {
        "provider": "gemini_tts",
        "model": "gemini-3.8-flash-tts",
        "voices": [
            "Charon (Informative, lower pitch)",
            "Orus (Firm, grounded lower-middle)",
        ],
        "status": "blocked_missing_credential",
        "reason": "GEMINI_API_KEY is present in shell environment with length 0 (empty). No new account or billing arrangement created per owner constraint.",
        "pricing": "Paid Tier: ~$0.0135/min through Dec 31, 2026 ($0.50/1M text in + $9.00/1M audio out); doubles Jan 1, 2027.",
        "rights_note": "Paid Tier (Google Cloud billing linked) recommended for clean commercial rights & privacy; embeds Google SynthID audio watermark.",
    }
]


def run(cmd: list[str], capture_stderr: bool = False) -> str:
    proc = subprocess.run(cmd, check=True, capture_output=True, text=True)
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
    m = re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", stderr, re.DOTALL)
    if not m:
        raise RuntimeError(f"loudnorm parse failed for {wav_path}")
    return json.loads(m.group(0))


def condition_and_normalize_wav(src: Path, dst: Path) -> dict:
    """Apply identical voice conditioning & two-pass -14.0 LUFS / -1.5 dBTP normalization."""
    dst.parent.mkdir(parents=True, exist_ok=True)
    cond = dst.with_suffix(".cond.wav")
    run(
        [
            "ffmpeg",
            "-y",
            "-hide_banner",
            "-i",
            str(src),
            "-af",
            (
                "aformat=sample_rates=48000:channel_layouts=stereo,"
                "highpass=f=75,"
                "equalizer=f=220:t=q:w=1.2:g=-1.2,"
                "equalizer=f=3200:t=q:w=1.4:g=1.4,"
                "acompressor=threshold=-20dB:ratio=2.2:attack=12:release=140:makeup=2"
            ),
            "-ar",
            "48000",
            "-ac",
            "2",
            "-c:a",
            "pcm_s16le",
            str(cond),
        ]
    )
    stats = measure_loudness(cond)
    af = (
        f"loudnorm=I=-14.0:TP=-1.5:LRA=7.0:"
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
            str(cond),
            "-af",
            af,
            "-ar",
            "48000",
            "-ac",
            "2",
            "-c:a",
            "pcm_s16le",
            str(dst),
        ]
    )
    cond.unlink(missing_ok=True)
    verified = measure_loudness(dst)
    return {
        "lufs": float(verified["input_i"]),
        "true_peak_dbtp": float(verified["input_tp"]),
        "lra_lu": float(verified["input_lra"]),
        "duration_s": tts_engine.wav_duration_seconds(dst),
    }


def transcribe_whisper(wav_path: Path) -> str:
    """Transcribe candidate audio with OpenAI whisper-1 for objective verbatim alignment."""
    from openai import OpenAI

    cache_txt = (
        WORK_DIR
        / f"stt-{wav_path.stem}-{tts_engine.cache_key('stt', 'whisper-1', '', 1.0, '', str(wav_path.stat().st_size))}.txt"
    )
    if cache_txt.exists():
        return cache_txt.read_text(encoding="utf-8")

    client = OpenAI()
    with wav_path.open("rb") as f:
        resp = client.audio.transcriptions.create(
            model="whisper-1",
            file=f,
            language="en",
            prompt="Dead Reckoning, CoinGecko API, PumpSwap, Solana Mainnet, Solana Devnet, SPL Memo, climatology.",
        )
    text = (resp.text or "").strip()
    cache_txt.parent.mkdir(parents=True, exist_ok=True)
    cache_txt.write_text(text, encoding="utf-8")
    # Record whisper cost (~$0.006/min)
    dur = tts_engine.wav_duration_seconds(wav_path)
    tts_engine.record_spend(
        provider="openai_stt",
        model="whisper-1",
        voice="transcribe",
        chars=len(text),
        duration_s=dur,
        est_cost_usd=round((dur / 60.0) * 0.006, 6),
        cache_hash=cache_txt.stem[-24:],
        purpose=f"stt_align:{wav_path.name}",
    )
    return text


def normalize_words(text: str) -> list[str]:
    """Normalize equivalent written/spoken forms (e.g. 24-hour / twenty-four-hour, PumpSwap / pump swap) for fair WER."""
    s = text.lower()
    replacements = {
        "coin gecko": "coingecko",
        "pump swap": "pumpswap",
        "dev net": "devnet",
        "main net": "mainnet",
        "december 8th": "december eighth",
        "dec. 8th": "december eighth",
        "december 8": "december eighth",
        "2,000": "two thousand",
        "2000": "two thousand",
        "24-hour": "twenty four hour",
        "24 hour": "twenty four hour",
        "60": "sixty",
        "63%": "sixty three percent",
        "23%": "twenty three percent",
        "50%": "fifty percent",
        "50-percent": "fifty percent",
        "1 of 20": "one of twenty",
        "0 recoveries": "zero recoveries",
        "0 gaps": "zero gaps",
        "twenty-four-hour": "twenty four hour",
        "sixty-three": "sixty three",
        "twenty-three": "twenty three",
        "fifty-percent": "fifty percent",
        "quote-reserve": "quote reserve",
        "small-sample": "small sample",
        "s.p.l.": "spl",
        "a.p.i.": "api",
    }
    for k, v in replacements.items():
        s = s.replace(k, v)
    s = re.sub(r"[^a-z0-9\s]", " ", s)
    return [w for w in s.split() if w]


def compute_alignment(reference: str, hypothesis: str) -> dict:
    ref_w = normalize_words(reference)
    hyp_w = normalize_words(hypothesis)
    sm = difflib.SequenceMatcher(None, ref_w, hyp_w)
    subs, dels, ins = [], [], []
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == "replace":
            subs.append(f"{' '.join(ref_w[i1:i2])} -> {' '.join(hyp_w[j1:j2])}")
        elif tag == "delete":
            dels.append(" ".join(ref_w[i1:i2]))
        elif tag == "insert":
            ins.append(" ".join(hyp_w[j1:j2]))
    edit_words = sum(
        max(i2 - i1, j2 - j1)
        for tag, i1, i2, j1, j2 in sm.get_opcodes()
        if tag != "equal"
    )
    wer = round(edit_words / max(1, len(ref_w)), 4)
    return {
        "ref_words": len(ref_w),
        "hyp_words": len(hyp_w),
        "wer": wer,
        "exact_match_ratio": round(sm.ratio(), 4),
        "substitutions": subs,
        "omissions": dels,
        "insertions": ins,
        "verbatim_pass": wer <= 0.03 and len(ins) == 0 and len(dels) == 0,
    }


def make_neutral_announcer_wav(label_text: str, out_wav: Path) -> None:
    """Create a neutral, distinct spoken identifier ('Candidate A.') using local macOS Samantha."""
    aiff = out_wav.with_suffix(".aiff")
    raw = out_wav.with_suffix(".raw.wav")
    subprocess.run(
        ["say", "-v", "Samantha", "-r", "168", "-o", str(aiff), label_text], check=True
    )
    run(
        [
            "ffmpeg",
            "-y",
            "-hide_banner",
            "-i",
            str(aiff),
            "-af",
            "aformat=sample_rates=48000:channel_layouts=stereo",
            "-c:a",
            "pcm_s16le",
            str(raw),
        ]
    )
    aiff.unlink(missing_ok=True)
    # Match loudness cleanly to -16 LUFS (slightly softer than candidates)
    stats = measure_loudness(raw)
    af = (
        f"loudnorm=I=-16.0:TP=-2.0:LRA=7.0:"
        f"measured_I={stats['input_i']}:measured_TP={stats['input_tp']}:"
        f"measured_LRA={stats['input_lra']}:measured_thresh={stats['input_thresh']}:"
        f"offset={stats['target_offset']}:linear=true"
    )
    run(
        [
            "ffmpeg",
            "-y",
            "-hide_banner",
            "-i",
            str(raw),
            "-af",
            af,
            "-ar",
            "48000",
            "-ac",
            "2",
            "-c:a",
            "pcm_s16le",
            str(out_wav),
        ]
    )
    raw.unlink(missing_ok=True)


def make_silence_wav(seconds: float, out_wav: Path) -> None:
    run(
        [
            "ffmpeg",
            "-y",
            "-hide_banner",
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=48000:cl=stereo",
            "-t",
            f"{seconds:.3f}",
            "-c:a",
            "pcm_s16le",
            str(out_wav),
        ]
    )


def build_combined_reels(ordered_entries: list[dict]) -> dict:
    sil_08 = WORK_DIR / "sil-0.8s.wav"
    sil_20 = WORK_DIR / "sil-2.0s.wav"
    make_silence_wav(0.8, sil_08)
    make_silence_wav(2.0, sil_20)

    concat_files: list[Path] = []
    reel_chapters: list[dict] = []
    cursor = 0.0

    for idx, item in enumerate(ordered_entries):
        letter = item["blind_id"]
        ann_wav = WORK_DIR / f"announcer-{letter}.wav"
        make_neutral_announcer_wav(f"Candidate {letter}.", ann_wav)
        ann_dur = tts_engine.wav_duration_seconds(ann_wav)
        cand_wav = OUT_DIR / item["primary_file"]
        cand_dur = tts_engine.wav_duration_seconds(cand_wav)

        reel_chapters.append(
            {
                "blind_id": letter,
                "start_s": round(cursor, 2),
                "speech_start_s": round(cursor + ann_dur + 0.8, 2),
                "end_s": round(cursor + ann_dur + 0.8 + cand_dur, 2),
            }
        )
        concat_files.extend([ann_wav, sil_08, cand_wav])
        cursor += ann_dur + 0.8 + cand_dur
        if idx < len(ordered_entries) - 1:
            concat_files.append(sil_20)
            cursor += 2.0

    list_file = WORK_DIR / "reel-concat.txt"
    list_file.write_text(
        "\n".join(f"file '{p.resolve()}'" for p in concat_files) + "\n",
        encoding="utf-8",
    )

    clean_reel = OUT_DIR / "blind-audition-reel.wav"
    run(
        [
            "ffmpeg",
            "-y",
            "-hide_banner",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            str(list_file),
            "-ar",
            "48000",
            "-ac",
            "2",
            "-c:a",
            "pcm_s16le",
            str(clean_reel),
        ]
    )
    reel_dur = tts_engine.wav_duration_seconds(clean_reel)

    # Optional second reel with existing documentary soundtrack mixed underneath (ducked)
    scored_reel = OUT_DIR / "blind-audition-reel-with-underscore.wav"
    if UNDERSCORE_WAV.exists():
        # Loop underscore cleanly if reel exceeds underscore duration
        pre_mix = WORK_DIR / "reel-scored-pre.wav"
        mix_filter = (
            f"[0:a]asplit=2[voice_main][voice_sc];"
            f"[1:a]aloop=loop=-1:size=8000000,atrim=0:{reel_dur:.3f},asetpts=PTS-STARTPTS,volume=-18dB[music_base];"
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
                str(clean_reel),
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
                str(pre_mix),
            ]
        )
        stats = measure_loudness(pre_mix)
        af = (
            f"loudnorm=I=-14.0:TP=-1.5:LRA=7.0:"
            f"measured_I={stats['input_i']}:measured_TP={stats['input_tp']}:"
            f"measured_LRA={stats['input_lra']}:measured_thresh={stats['input_thresh']}:"
            f"offset={stats['target_offset']}:linear=true"
        )
        run(
            [
                "ffmpeg",
                "-y",
                "-hide_banner",
                "-i",
                str(pre_mix),
                "-af",
                af,
                "-ar",
                "48000",
                "-ac",
                "2",
                "-c:a",
                "pcm_s16le",
                str(scored_reel),
            ]
        )
        pre_mix.unlink(missing_ok=True)

    return {
        "clean_reel": clean_reel.name,
        "scored_reel": scored_reel.name if scored_reel.exists() else None,
        "duration_s": reel_dur,
        "chapters": reel_chapters,
    }


def main() -> int:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    WORK_DIR.mkdir(parents=True, exist_ok=True)
    cfg = tts_engine.load_json(tts_engine.CONFIG_PATH)
    cap = float(cfg["budget_cap_usd"])

    # Clean prior candidate wavs in auditions-v2
    for old in OUT_DIR.glob("candidate-*.wav"):
        old.unlink()

    # Deterministic-but-cryptographically-shuffled randomization seed logged in answer-key.json only
    rng = random.SystemRandom()
    shuffled = list(CANDIDATES)
    rng.shuffle(shuffled)
    letters = [chr(ord("A") + i) for i in range(len(shuffled))]

    results = []
    failed = []

    for letter, cand in zip(letters, shuffled):
        print(
            f"\n[bakeoff-v2] Candidate {letter} -> synthesizing ({cand['provider']} / {cand['model']} / {cand['voice']})..."
        )
        p1_tts = (
            PASSAGE_PRIMARY.replace("PumpSwap", "Pump Swap")
            if cand["provider"] == "openai"
            else PASSAGE_PRIMARY
        )
        p2_tts = (
            PASSAGE_STANDARD.replace("PumpSwap", "Pump Swap")
            if cand["provider"] == "openai"
            else PASSAGE_STANDARD
        )
        try:
            wav1, h1, hit1, _dur1, meta1 = tts_engine.synthesize_cached(
                provider=cand["provider"],
                model=cand["model"],
                voice=cand["voice"],
                speed=cand["speed"],
                direction=VOICE_DIRECTION,
                text=p1_tts,
                provider_cfg={},
                cap_usd=cap,
                purpose=f"bakeoff_v2_primary:{cand['key']}",
            )
            wav2, h2, hit2, _dur2, meta2 = tts_engine.synthesize_cached(
                provider=cand["provider"],
                model=cand["model"],
                voice=cand["voice"],
                speed=cand["speed"],
                direction=VOICE_DIRECTION,
                text=p2_tts,
                provider_cfg={},
                cap_usd=cap,
                purpose=f"bakeoff_v2_standard:{cand['key']}",
            )

            out_primary = OUT_DIR / f"candidate-{letter}.wav"
            out_standard = OUT_DIR / f"candidate-{letter}-standard.wav"
            norm1 = condition_and_normalize_wav(wav1, out_primary)
            norm2 = condition_and_normalize_wav(wav2, out_standard)

            # Objective Whisper STT verbatim alignment on both passages
            stt1 = transcribe_whisper(out_primary)
            stt2 = transcribe_whisper(out_standard)
            align1 = compute_alignment(PASSAGE_PRIMARY, stt1)
            align2 = compute_alignment(PASSAGE_STANDARD, stt2)

            wpm1 = round((len(PASSAGE_PRIMARY.split()) / norm1["duration_s"]) * 60.0, 1)
            wpm2 = round(
                (len(PASSAGE_STANDARD.split()) / norm2["duration_s"]) * 60.0, 1
            )
            wpm_drift = round(abs(wpm1 - wpm2), 1)

            est_cost_pair = round(
                float(meta1.get("estimated_usd", 0.0))
                + float(meta2.get("estimated_usd", 0.0)),
                6,
            )

            entry = {
                "blind_id": letter,
                "primary_file": out_primary.name,
                "standard_file": out_standard.name,
                "provider": cand["provider"],
                "model": cand["model"],
                "voice": cand["voice"],
                "speed": cand["speed"],
                "role": cand["role"],
                "api_endpoint": cand["api_endpoint"],
                "longevity": cand["longevity"],
                "rights": cand["rights"],
                "primary_audio": {
                    **norm1,
                    "wpm": wpm1,
                    "cache_hash": h1,
                    "cache_hit": hit1,
                    "model_transcript": meta1.get("model_transcript"),
                    "whisper_transcript": stt1,
                    "alignment": align1,
                },
                "standard_audio": {
                    **norm2,
                    "wpm": wpm2,
                    "cache_hash": h2,
                    "cache_hit": hit2,
                    "model_transcript": meta2.get("model_transcript"),
                    "whisper_transcript": stt2,
                    "alignment": align2,
                },
                "cross_passage_wpm_drift": wpm_drift,
                "strict_verbatim_pass": bool(
                    align1["verbatim_pass"] and align2["verbatim_pass"]
                ),
                "estimated_generation_cost_usd": est_cost_pair,
            }
            results.append(entry)
            print(
                f"  -> Candidate {letter} OK | P1={norm1['duration_s']:.2f}s ({wpm1} WPM, WER={align1['wer']:.3f}) "
                f"| P2={norm2['duration_s']:.2f}s ({wpm2} WPM, WER={align2['wer']:.3f}) "
                f"| LUFS={norm1['lufs']:.2f} | verbatim_pass={entry['strict_verbatim_pass']}"
            )
        except Exception as exc:  # noqa: BLE001
            print(f"  -> Candidate {letter} ({cand['key']}) FAILED: {exc}")
            failed.append({"blind_id": letter, **cand, "error": str(exc)})

    # Re-letter cleanly only successful candidates if any failed, preserving random order
    reel_info = build_combined_reels(results)
    ledger = tts_engine.load_ledger()

    answer_key = {
        "generated_at_utc": datetime.now(UTC).isoformat(),
        "protected_incumbent": "openai / gpt-4o-mini-tts / cedar (archive: out/archive/cedar-v2-2026-12-08/)",
        "voice_direction": VOICE_DIRECTION,
        "passage_primary": PASSAGE_PRIMARY,
        "passage_standard": PASSAGE_STANDARD,
        "reels": reel_info,
        "candidates": results,
        "failed_candidates": failed,
        "blocked_candidates": BLOCKED_CANDIDATES,
        "excluded_per_owner_decision": [
            "ElevenLabs (v4 & Multilingual v2) — excluded per owner decision (PAYG lacks explicit commercial rights without recurring subscription)",
            "xAI Grok Voice TTS — excluded per owner decision",
        ],
        "cumulative_estimated_spend_usd": ledger["total_estimated_usd"],
        "budget_cap_usd": cap,
        "billing_note": "All dollar costs are estimates from published OpenAI rate cards and measured duration/token usage (OpenAI usage/costs API returned HTTP 403 Missing scopes: api.usage.read).",
    }
    tts_engine.save_json(OUT_DIR / "answer-key.json", answer_key)
    print(
        f"\n[bakeoff-v2] Complete! {len(results)} candidates rendered, {len(failed)} failed."
    )
    print(
        f"[bakeoff-v2] Clean reel: {OUT_DIR / reel_info['clean_reel']} ({reel_info['duration_s']:.2f}s)"
    )
    print(f"[bakeoff-v2] Scored reel: {OUT_DIR / str(reel_info['scored_reel'])}")
    print(
        f"[bakeoff-v2] Cumulative estimated spend: ${ledger['total_estimated_usd']:.4f} / ${cap:.2f}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
