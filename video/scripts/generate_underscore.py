#!/usr/bin/env python3
"""Generate an original atmospheric science-documentary underscore (D-Dorian).

100% original procedural composition (MIT / CC0, zero third-party samples or
external Python dependencies). Uses warm harmonic pads with evolving stereo
width, felt-piano pulse notes, and scene-aware musical dynamics aligned to the
7-scene documentary structure:
  - Scene 1 (Opening):            Stronger warm entrance (+2.2 dB) & opening motif
  - Scene 2 (Observatory):        Settled documentary bed (0.0 dB)
  - Scenes 3-4 (Research/AI):     Restrained harmonic cushion (-1.2 dB) for dense speech
  - Scene 5 (Devnet Receipts):    Subtle rhythmic & harmonic development (+1.6 dB)
  - Scene 6 (Daily Reckoning):    Grounded reflective texture (-0.2 dB)
  - Scene 7 (Closing & Tagline):  Satisfying D-add9 resolution swell (+2.6 dB) & tail fade

Rendered directly through FFmpeg at 48 kHz stereo PCM with consistent EBU R128
reference loudness (-24.0 LUFS) so configurable mix presets in narration.config.json
behave predictably across rebuilds.
"""

from __future__ import annotations

import argparse
import array
import json
import math
import re
import subprocess
import sys
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TIMINGS_PATH = ROOT / "cache" / "tts" / "render-timings.json"
OUT_WAV = ROOT / "cache" / "underscore.wav"
SR = 24000  # Synthesize smoothly at 24 kHz then warm-filter & resample to 48 kHz in FFmpeg
REFERENCE_LUFS = -24.0

# Scene-by-scene dynamic envelope targets in dB (relative to research baseline)
DEFAULT_SCENE_GAINS_DB = {
    "scene-01": 2.2,  # Stronger opening
    "scene-02": 0.0,  # Balanced observatory intro
    "scene-03": -1.2,  # Restrained CoinGecko ecology section
    "scene-04": -1.2,  # Restrained Proof of Signal AI section
    "scene-05": 1.6,  # Subtle development during Devnet receipt verification
    "scene-06": -0.2,  # Grounded reflective Daily Reckoning findings
    "scene-07": 2.6,  # Satisfying closing resolution & tagline bloom
}


def _db_to_lin(db: float) -> float:
    return 10.0 ** (db / 20.0)


def _extract_scene_windows(timings_data: dict | None, duration_s: float) -> list[dict]:
    if (
        timings_data
        and isinstance(timings_data.get("scenes"), list)
        and timings_data["scenes"]
    ):
        windows = []
        for sc in timings_data["scenes"]:
            sid = sc["id"]
            windows.append(
                {
                    "id": sid,
                    "start_s": float(sc["start_s"]),
                    "end_s": float(sc["end_s"]),
                    "gain_db": float(DEFAULT_SCENE_GAINS_DB.get(sid, 0.0)),
                }
            )
        return windows

    # Fallback proportional 7-scene map if no timings file is present
    props = [
        ("scene-01", 0.00, 0.11),
        ("scene-02", 0.11, 0.23),
        ("scene-03", 0.23, 0.43),
        ("scene-04", 0.43, 0.61),
        ("scene-05", 0.61, 0.76),
        ("scene-06", 0.76, 0.91),
        ("scene-07", 0.91, 1.00),
    ]
    return [
        {
            "id": sid,
            "start_s": round(a * duration_s, 3),
            "end_s": round(b * duration_s, 3),
            "gain_db": float(DEFAULT_SCENE_GAINS_DB[sid]),
        }
        for sid, a, b in props
    ]


def _scene_gain_at(t: float, windows: list[dict], xfade_s: float = 2.0) -> float:
    """Smooth cosine-interpolated gain curve across the 7 scene boundaries."""
    if not windows:
        return 1.0
    # Find active window
    idx = 0
    for k, w in enumerate(windows):
        if t >= w["start_s"]:
            idx = k
    cur = windows[idx]
    cur_lin = _db_to_lin(cur["gain_db"])

    # Smoothly crossfade entering from previous scene
    if idx > 0:
        prev = windows[idx - 1]
        dt = t - cur["start_s"]
        if 0.0 <= dt < xfade_s:
            alpha = 0.5 * (1.0 - math.cos(math.pi * (dt / xfade_s)))
            prev_lin = _db_to_lin(prev["gain_db"])
            return prev_lin * (1.0 - alpha) + cur_lin * alpha
    return cur_lin


def _add_felt_note(
    left: array.array,
    right: array.array,
    onset_s: float,
    freq_hz: float,
    amp: float,
    decay_s: float,
    pan_l: float,
    shimmer: float = 0.0,
) -> None:
    n = len(left)
    inv_sr = 1.0 / SR
    two_pi = 2.0 * math.pi
    w0 = two_pi * freq_hz
    i0 = max(0, int(onset_s * SR))
    i1 = min(n, int((onset_s + decay_s * 3.2) * SR))
    pan_r = 1.0 - pan_l
    sin = math.sin
    exp = math.exp
    for i in range(i0, i1):
        nt = (i - i0) * inv_sr
        atk = 1.0 if nt >= 0.032 else (nt / 0.032)
        dec = exp(-nt / decay_s)
        # Warm felt-piano body + subtle 2nd & 3rd partials for laptop/mobile translation
        tone = (
            sin(w0 * nt)
            + 0.28 * sin(2.0 * w0 * nt) * exp(-nt / (decay_s * 0.52))
            + (0.10 + shimmer) * sin(3.0 * w0 * nt) * exp(-nt / (decay_s * 0.30))
        )
        val = amp * atk * dec * tone
        left[i] += val * pan_l
        right[i] += val * pan_r


def synthesize_dynamic_underscore(duration_s: float, windows: list[dict]) -> bytes:
    """Synthesize a 7-scene dynamically shaped D-Dorian documentary underscore."""
    total_s = duration_s + 1.5
    n = round(total_s * SR)
    two_pi = 2.0 * math.pi
    inv_sr = 1.0 / SR

    # D-Dorian harmonic palette: warm fundamentals + gentle 5th/9th upper color
    chords_dorian = [
        (73.42, 146.83, 220.00, 261.63, 329.63),  # Dm9
        (65.41, 130.81, 196.00, 246.94, 293.66),  # Cmaj9
        (58.27, 116.54, 174.61, 220.00, 261.63),  # Bbmaj9
        (55.00, 110.00, 164.81, 220.00, 261.63),  # Am7
    ]
    # Scene 5 receipt-verification harmonic lift (brighter D-Dorian Dorian-IV Gmaj7/A9 tension-release)
    chords_receipt = [
        (73.42, 146.83, 220.00, 329.63, 440.00),  # Dsus2/9 open fifth
        (98.00, 146.83, 196.00, 246.94, 329.63),  # G6/9 (classic bright Dorian IV)
        (65.41, 130.81, 196.00, 293.66, 392.00),  # C6/9
        (55.00, 110.00, 164.81, 261.63, 329.63),  # Am9
    ]
    # Scene 7 closing resolution: warm open D-add9 with gentle Picardy F#4 warmth
    chord_closing = (73.42, 146.83, 220.00, 329.63, 369.99)  # Dadd9 (D-D-A-E-F#)

    weights = (0.30, 0.26, 0.21, 0.14, 0.09)
    chord_len = 14.0
    xfade = 3.2

    win_by_id = {w["id"]: w for w in windows}
    s1 = win_by_id.get("scene-01", {"start_s": 0.0, "end_s": 18.0})
    s5 = win_by_id.get(
        "scene-05", {"start_s": duration_s * 0.61, "end_s": duration_s * 0.76}
    )
    s7 = win_by_id.get("scene-07", {"start_s": duration_s * 0.91, "end_s": duration_s})

    left = array.array("f", [0.0]) * n
    right = array.array("f", [0.0]) * n

    sin = math.sin
    cos = math.cos
    pi = math.pi

    # 1. Evolving stereo harmonic pads (switching chord color in Scene 5 and Scene 7)
    num_segments = math.ceil(total_s / chord_len) + 1
    for seg in range(num_segments):
        start_s = seg * chord_len
        mid_s = start_s + chord_len * 0.5
        if mid_s >= s7["start_s"] - 2.0:
            chord = chord_closing
            harm2 = 0.22
        elif s5["start_s"] - 1.5 <= mid_s < s5["end_s"] + 1.0:
            chord = chords_receipt[seg % len(chords_receipt)]
            harm2 = 0.20
        else:
            chord = chords_dorian[seg % len(chords_dorian)]
            harm2 = 0.16

        end_s = min(total_s, start_s + chord_len + xfade)
        i0 = max(0, int(start_s * SR))
        i1 = min(n, int(end_s * SR))
        seg_dur = (i1 - i0) * inv_sr
        if seg_dur <= 0.1:
            continue
        fade = min(xfade, seg_dur / 3.0)
        freqs_l = [
            two_pi * (f + (0.19 if idx % 2 == 0 else -0.23))
            for idx, f in enumerate(chord)
        ]
        freqs_r = [
            two_pi * (f - (0.19 if idx % 2 == 0 else -0.23))
            for idx, f in enumerate(chord)
        ]

        for i in range(i0, i1):
            t = i * inv_sr
            st = t - start_s
            if st < fade:
                env = 0.5 * (1.0 - cos(pi * st / fade))
            elif st > seg_dur - fade:
                env = 0.5 * (1.0 - cos(pi * (seg_dur - st) / fade))
            else:
                env = 1.0
            lfo_l = 0.88 + 0.12 * sin(two_pi * 0.085 * t)
            lfo_r = 0.88 + 0.12 * sin(two_pi * 0.085 * t + 1.3)
            pl = 0.0
            pr = 0.0
            for idx in range(5):
                w = weights[idx]
                fl = freqs_l[idx]
                fr = freqs_r[idx]
                pl += w * (sin(fl * t) + harm2 * sin(2.0 * fl * t + 0.4))
                pr += w * (sin(fr * t) + harm2 * sin(2.0 * fr * t + 1.1))
            left[i] += pl * env * lfo_l
            right[i] += pr * env * lfo_r

    # 2. Scene 1 opening motif (expressive felt-piano statement in lead-in + opening)
    opening_motif = [
        (0.55, 293.66, 0.15, 2.2, 0.46),  # D4
        (2.35, 440.00, 0.13, 2.0, 0.56),  # A4
        (4.60, 349.23, 0.12, 1.9, 0.44),  # F4
        (7.10, 329.63, 0.11, 2.0, 0.55),  # E4
        (10.20, 293.66, 0.11, 2.0, 0.45),  # D4
        (13.40, 392.00, 0.10, 1.9, 0.56),  # G4
        (16.20, 329.63, 0.10, 1.8, 0.46),  # E4
    ]
    for onset, freq, amp, dec, pan_l in opening_motif:
        if onset < s1["end_s"] - 0.5:
            _add_felt_note(left, right, onset, freq, amp, dec, pan_l, shimmer=0.05)

    # 3. Scenes 2-4 & 6 restrained documentary pulse (every 4.0 s, warm and unhurried)
    pulse_notes = (293.66, 329.63, 440.00, 392.00, 349.23, 329.63, 261.63, 293.66)
    t_cur = max(s1["end_s"] + 0.8, 19.0)
    k = 0
    while t_cur < s7["start_s"] - 1.5:
        if s5["start_s"] - 0.5 <= t_cur < s5["end_s"] - 0.3:
            # Skip base 4s pulse during Scene 5; handled by Scene 5 development arpeggio below
            t_cur += 4.0
            k += 1
            continue
        freq = pulse_notes[k % len(pulse_notes)]
        pan_l = 0.58 if k % 2 == 0 else 0.42
        _add_felt_note(
            left, right, t_cur, freq, amp=0.105, decay_s=1.55, pan_l=pan_l, shimmer=0.02
        )
        t_cur += 4.0
        k += 1

    # 4. Scene 5 subtle development: 2.0s crystalline felt arpeggio + gentle fifth shimmer
    receipt_notes = (293.66, 440.00, 523.25, 392.00, 329.63, 440.00, 587.33, 440.00)
    t_r = s5["start_s"] + 0.4
    rk = 0
    while t_r < s5["end_s"] - 0.8:
        freq = receipt_notes[rk % len(receipt_notes)]
        pan_l = 0.62 if rk % 2 == 0 else 0.38
        amp = 0.125 if rk % 2 == 0 else 0.095
        _add_felt_note(
            left, right, t_r, freq, amp=amp, decay_s=1.45, pan_l=pan_l, shimmer=0.07
        )
        t_r += 2.0
        rk += 1

    # 5. Scene 7 satisfying closing resolution (warm cadence + resonant final chime into tail)
    closing_notes = [
        (s7["start_s"] + 0.6, 293.66, 0.13, 2.2, 0.45),  # D4
        (s7["start_s"] + 3.4, 369.99, 0.13, 2.4, 0.56),  # F#4 (subtle warm resolution)
        (s7["start_s"] + 6.4, 440.00, 0.135, 2.6, 0.44),  # A4
        (
            max(s7["start_s"] + 9.2, s7["end_s"] - 3.6),
            587.33,
            0.145,
            3.2,
            0.54,
        ),  # D5 bloom
        (
            max(s7["start_s"] + 9.2, s7["end_s"] - 3.6),
            293.66,
            0.135,
            3.4,
            0.46,
        ),  # D4 octave anchor
    ]
    for onset, freq, amp, dec, pan_l in closing_notes:
        if onset < duration_s - 0.5:
            _add_felt_note(left, right, onset, freq, amp, dec, pan_l, shimmer=0.06)

    # 6. Apply smooth 7-scene dynamic gain envelope + crisp opening fade-in + natural tail fade-out
    fi = int(0.85 * SR)
    fo = int(2.4 * SR)
    peak = 1e-6
    for i in range(n):
        t = i * inv_sr
        dyn = _scene_gain_at(t, windows, xfade_s=2.2)
        env = dyn
        if i < fi:
            env *= (i / fi) ** 1.3
        elif i >= n - fo:
            env *= ((n - 1 - i) / fo) ** 1.7
        left[i] *= env
        right[i] *= env
        al = abs(left[i])
        ar = abs(right[i])
        peak = max(peak, al)
        peak = max(peak, ar)

    scale = (10.0 ** (-6.0 / 20.0)) * 32767.0 / peak
    pcm = array.array("h", [0]) * (n * 2)
    for i in range(n):
        pcm[2 * i] = max(-32767, min(32767, int(left[i] * scale)))
        pcm[2 * i + 1] = max(-32767, min(32767, int(right[i] * scale)))
    return pcm.tobytes()


def _measure_loudness(wav_path: Path) -> dict:
    proc = subprocess.run(
        [
            "ffmpeg",
            "-hide_banner",
            "-i",
            str(wav_path),
            "-af",
            "loudnorm=I=-24:TP=-3:LRA=9:print_format=json",
            "-f",
            "null",
            "-",
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    m = re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", proc.stderr, re.DOTALL)
    if not m:
        raise RuntimeError(f"Failed to measure loudness for {wav_path}")
    return json.loads(m.group(0))


def render_underscore(
    *,
    timings_path: Path,
    out_wav: Path,
    target_lufs: float = REFERENCE_LUFS,
) -> dict:
    timings_data = (
        json.loads(timings_path.read_text(encoding="utf-8"))
        if timings_path.exists()
        else None
    )
    dur = (
        float(
            timings_data.get(
                "total_timeline_s", timings_data.get("total_duration_s", 170.0)
            )
        )
        if timings_data
        else 170.0
    )
    windows = _extract_scene_windows(timings_data, dur)

    out_wav.parent.mkdir(parents=True, exist_ok=True)
    raw_wav = out_wav.with_suffix(".raw.wav")
    filtered_wav = out_wav.with_suffix(".filt.wav")

    raw_bytes = synthesize_dynamic_underscore(dur, windows)
    with wave.open(str(raw_wav), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(raw_bytes)

    # Warm documentary filter that translates cleanly on laptops, headphones & mobile
    # (widened from 780 Hz -> 2400 Hz so felt-piano harmonics are gently audible on small speakers)
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-hide_banner",
            "-i",
            str(raw_wav),
            "-af",
            "lowpass=f=2400:p=2,highpass=f=45:p=2,aecho=0.8:0.86:55:0.18",
            "-ar",
            "48000",
            "-ac",
            "2",
            "-c:a",
            "pcm_s16le",
            str(filtered_wav),
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )

    # Normalize to consistent reference loudness (-24.0 LUFS) using linear gain only
    # (preserving the intentional 7-scene dynamic range without compressing it away!)
    stats = _measure_loudness(filtered_wav)
    measured_i = float(stats["input_i"])
    gain_db = round(target_lufs - measured_i, 2)
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-hide_banner",
            "-i",
            str(filtered_wav),
            "-af",
            f"volume={gain_db:.2f}dB,alimiter=limit=0.89:attack=5:release=60",
            "-ar",
            "48000",
            "-ac",
            "2",
            "-c:a",
            "pcm_s16le",
            str(out_wav),
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    raw_wav.unlink(missing_ok=True)
    filtered_wav.unlink(missing_ok=True)

    final_stats = _measure_loudness(out_wav)
    info = {
        "out_wav": str(out_wav),
        "duration_s": round(dur, 3),
        "integrated_lufs": float(final_stats["input_i"]),
        "true_peak_dbtp": float(final_stats["input_tp"]),
        "lra_lu": float(final_stats["input_lra"]),
        "scene_windows": windows,
    }
    print(
        f"[music] Synthesized 7-scene dynamic D-Dorian underscore: {dur:.2f}s -> {out_wav.name} "
        f"({info['integrated_lufs']:.2f} LUFS, TP {info['true_peak_dbtp']:.2f} dBTP, LRA {info['lra_lu']:.2f} LU)"
    )
    return info


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--timings",
        default=str(TIMINGS_PATH),
        help="Path to render-timings.json or scene-manifest.json",
    )
    parser.add_argument(
        "--out", default=str(OUT_WAV), help="Output underscore WAV path"
    )
    parser.add_argument("--target-lufs", type=float, default=REFERENCE_LUFS)
    args = parser.parse_args()

    t_path = Path(args.timings)
    if not t_path.is_absolute():
        t_path = ROOT / t_path
    o_path = Path(args.out)
    if not o_path.is_absolute():
        o_path = ROOT / o_path

    render_underscore(timings_path=t_path, out_wav=o_path, target_lufs=args.target_lufs)
    return 0


if __name__ == "__main__":
    sys.exit(main())
