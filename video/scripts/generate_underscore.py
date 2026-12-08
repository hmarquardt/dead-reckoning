#!/usr/bin/env python3
"""Generate an original, subtle atmospheric science-documentary underscore.

100% original procedural composition (MIT / CC0, zero third-party samples or
external Python dependencies). Uses warm low-pass filtered D-Dorian harmonic
pads with gentle evolving stereo width and soft felt-piano pulse notes,
rendered directly through FFmpeg at 48 kHz stereo PCM.
"""

from __future__ import annotations

import array
import json
import math
import subprocess
import sys
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TIMINGS_PATH = ROOT / "cache" / "tts" / "render-timings.json"
RAW_WAV = ROOT / "cache" / "underscore-raw.wav"
OUT_WAV = ROOT / "cache" / "underscore.wav"
SR = 24000  # Synthesize smoothly at 24 kHz then warm-filter & resample to 48 kHz in FFmpeg


def synthesize_underscore(duration_s: float) -> bytes:
    n = int(round((duration_s + 1.5) * SR))
    two_pi = 2.0 * math.pi
    inv_sr = 1.0 / SR

    # Minimalist D-Dorian warm voicing (low-mid frequencies so narrator midrange stays clear)
    chords = [
        (73.42, 146.83, 220.00, 261.63, 329.63),  # Dm9
        (65.41, 130.81, 196.00, 246.94, 293.66),  # Cmaj9
        (58.27, 116.54, 174.61, 220.00, 261.63),  # Bbmaj9
        (55.00, 110.00, 164.81, 220.00, 261.63),  # Am7
    ]
    weights = (0.34, 0.28, 0.20, 0.12, 0.08)
    chord_len = 16.0
    xfade = 3.5

    pulse_notes = (293.66, 329.63, 440.00, 392.00, 349.23, 329.63, 261.63, 293.66)
    step_s = 4.0

    # Pre-allocate stereo float buffers as Python arrays for fast inner loops
    left = array.array("f", [0.0]) * n
    right = array.array("f", [0.0]) * n

    sin = math.sin
    cos = math.cos
    exp = math.exp
    pi = math.pi

    num_segments = int(math.ceil((duration_s + 1.5) / chord_len)) + 1
    for seg in range(num_segments):
        chord = chords[seg % len(chords)]
        start_s = seg * chord_len
        end_s = min(duration_s + 1.5, start_s + chord_len + xfade)
        i0 = max(0, int(start_s * SR))
        i1 = min(n, int(end_s * SR))
        seg_dur = (i1 - i0) * inv_sr
        if seg_dur <= 0.1:
            continue
        fade = min(xfade, seg_dur / 3.0)
        freqs_l = [two_pi * (f + (0.17 if idx % 2 == 0 else -0.21)) for idx, f in enumerate(chord)]
        freqs_r = [two_pi * (f - (0.17 if idx % 2 == 0 else -0.21)) for idx, f in enumerate(chord)]

        for i in range(i0, i1):
            t = i * inv_sr
            st = t - start_s
            if st < fade:
                env = 0.5 * (1.0 - cos(pi * st / fade))
            elif st > seg_dur - fade:
                env = 0.5 * (1.0 - cos(pi * (seg_dur - st) / fade))
            else:
                env = 1.0
            lfo_l = 0.89 + 0.11 * sin(two_pi * 0.08 * t)
            lfo_r = 0.89 + 0.11 * sin(two_pi * 0.08 * t + 1.2)
            pl = 0.0
            pr = 0.0
            for idx in range(5):
                w = weights[idx]
                fl = freqs_l[idx]
                fr = freqs_r[idx]
                pl += w * (sin(fl * t) + 0.14 * sin(2.0 * fl * t + 0.4))
                pr += w * (sin(fr * t) + 0.14 * sin(2.0 * fr * t + 1.1))
            left[i] += pl * env * lfo_l
            right[i] += pr * env * lfo_r

    # Soft felt-piano pulse notes every 4.0s
    for k in range(int(duration_s / step_s)):
        onset = 2.0 + k * step_s
        if onset >= duration_s - 4.0:
            break
        w0 = two_pi * pulse_notes[k % len(pulse_notes)]
        i0 = int(onset * SR)
        i1 = min(n, int((onset + 3.6) * SR))
        pan_l = 0.60 if k % 2 == 0 else 0.40
        pan_r = 1.0 - pan_l
        for i in range(i0, i1):
            nt = (i - i0) * inv_sr
            atk = 1.0 if nt >= 0.04 else (nt / 0.04)
            dec = exp(-nt / 1.35)
            val = 0.085 * atk * dec * (sin(w0 * nt) + 0.20 * sin(2.0 * w0 * nt) * exp(-nt / 0.55))
            left[i] += val * pan_l
            right[i] += val * pan_r

    # Master fade-in / fade-out and normalization
    fi = int(2.2 * SR)
    fo = int(3.5 * SR)
    peak = 1e-6
    for i in range(n):
        env = 1.0
        if i < fi:
            env = (i / fi) ** 1.5
        elif i >= n - fo:
            env = ((n - 1 - i) / fo) ** 1.8
        left[i] *= env
        right[i] *= env
        al = abs(left[i])
        ar = abs(right[i])
        if al > peak:
            peak = al
        if ar > peak:
            peak = ar

    scale = (10.0 ** (-12.0 / 20.0)) * 32767.0 / peak
    pcm = array.array("h", [0]) * (n * 2)
    for i in range(n):
        pcm[2 * i] = max(-32767, min(32767, int(left[i] * scale)))
        pcm[2 * i + 1] = max(-32767, min(32767, int(right[i] * scale)))
    return pcm.tobytes()


def main() -> int:
    dur = 170.0
    if TIMINGS_PATH.exists():
        data = json.loads(TIMINGS_PATH.read_text(encoding="utf-8"))
        dur = float(data["total_timeline_s"])
    RAW_WAV.parent.mkdir(parents=True, exist_ok=True)
    raw_bytes = synthesize_underscore(dur)
    with wave.open(str(RAW_WAV), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(raw_bytes)

    # Warm analog lowpass + subtle stereo ambience + resample to 48kHz
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-hide_banner",
            "-i",
            str(RAW_WAV),
            "-af",
            "lowpass=f=780:p=2,highpass=f=45:p=2,aecho=0.8:0.88:55:0.18",
            "-ar",
            "48000",
            "-ac",
            "2",
            "-c:a",
            "pcm_s16le",
            str(OUT_WAV),
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    RAW_WAV.unlink(missing_ok=True)
    print(f"[music] Synthesized original documentary underscore: {dur:.2f}s -> {OUT_WAV}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
