# Dead Reckoning — Audio Production Report (`AUDIO_PRODUCTION.md`)

## 1. Locked Creative Selections, Creative Freeze & Preserved Fallbacks

- **Owner-Approved Final Narrator (Locked `2026-12-08`, Candidate A):** OpenAI **`openai_realtime`** · Model **`gpt-realtime-2.1`** · Voice **`marin`** · Speed `1.00`, gated by mandatory closed-loop independent STT verification (`video/scripts/narration_verifier.py`). **No further voice auditions are required.**
- **Owner-Approved Final Soundtrack Mix (Locked `2026-12-08`, Mix C):** Preset **`mix_c_plus7db`** in `video/narration.config.json` — 7-scene dynamic D-Dorian underscore (`+7.0 dB` base gain vs. control, `2.2:1` gentle sidechain ducking, `-3.0 dB` `2400 Hz` speech-pocket EQ, measured **`-14.02 LUFS` / `-1.50 dBTP`**, `25.45 dB` voice-to-music delta). **No further mix auditions are required.**
- **Creative Refresh Status (`2026-12-13` Final Editorial Cut):** Final December 13 evidence refresh + editorial qualification refinement executed cleanly against the canonical `2026-12-13T15:30:00Z` cutoff (`video/canonical-evidence-manifest.json`), rendering **`167.93 s`** (`5,038` frames @ `30 fps`), **`-14.01 LUFS` / `-1.45 dBTP`** (`mix_c_plus7db`, `25.24 dB` voice-to-music delta), **`100% WER = 0.0000`** across all 7 scenes (`4` cache hits on Scenes 2, 5, 6, 7).
- **Hackathon Fallback Narrator (Candidate B):** OpenAI **`openai`** · Model **`gpt-4o-mini-tts-2025-12-15`** · Voice **`cedar`** · Speed `1.00` (`npm run tts:fallback:cedar`).
- **Preserved Fallbacks (Unchanged):**
  - **Dec 13 Marin v1 Fallback Cut (`165.65 s`):** `video/out/archive/marin-dec13-v1-2026-12-13/` (`bb56bdea5ab0e44ead13dac06122123d18a75de5b1c5ff566847afb51036f591`).
  - **Cedar v2 Archived Production Cut (`166.05 s`):** `video/out/archive/cedar-v2-2026-12-08/` (`1ac9bfc6de9331b41be02624b2905826b39d44833f9a7e2e13076c20dea8b843`) and `video/out/archive/pre-dec13-refresh-backup/` remain **100% untouched**.
  - **Verified Marin Preview & Mix C Audio (`174.70 s`):** `video/out/marin-preview/` (`narration-marin.wav`, `mix-auditions/mix-C-plus7db.wav`, `scene-manifest-marin.json`) and verified SHA-256 accepted scenes in `video/cache/tts/` are preserved as fallbacks.
  - **Onyx v1 First-Cut Baseline:** Preserved untouched under `video/out/archive/dead-reckoning-demo-onyx-v1.mp4` (`narration-onyx-v1.wav`, `captions-onyx-v1.srt`).

---

## 2. Closed-Loop Narration Verification System

Before unattended production use of `gpt-realtime-2.1` (`marin`), `video/scripts/narration_verifier.py` and `video/scripts/tts_engine.py` enforce a strict closed-loop verification pipeline on every scene:

1. **Per-Scene Independent Generation:** Each scene is synthesized into `video/cache/tts/staging/` (never directly into the production cache).
2. **Independent STT Verification:** Every rendered WAV is transcribed via OpenAI **`whisper-1`** (`temperature=0.0`); the synthesis model's self-reported transcript is logged for diagnostics only and **never trusted** for pass/fail.
3. **Strict Canonical Comparison:** Allows harmless numeric, date-format, URL-punctuation, and domain-compound differences (e.g., `2,000` = `two thousand`, `December 8` = `December eighth`, `63%` = `sixty-three percent`, `deadreckoning.elasticbanana.com` = `deadreckoning dot elasticbanana dot com`), while rejecting **all** omissions, insertions, substitutions, unauthorized conversational commentary, and consequential pronunciation/morphological slips (`token`→`taken`, `recoveries`→`recovery`, `root`→`route`, `reserve`→`reserved`, `fades`→`faints`).
4. **Explicit Domain Validators:** Independently validates all technical terms, ordered numerical findings, and **both sentences of the closing tagline** (*"Every token has a life expectancy."* and *"Every prediction has a receipt."*).
5. **Selective Retry & Fail-Closed Halt:** Failed scenes regenerate selectively with targeted articulation guidance up to **3 attempts**; failed takes are quarantined under `video/cache/tts/rejected/`. If all 3 attempts fail, the pipeline writes `video/cache/tts/manual-review-required.json` and halts fail-closed without promoting any audio to the production cache.
6. **Accepted-Only Production Cache & Manifest Provenance:** Only verified WAVs are promoted into `video/cache/tts/` with full SHA-256 checksum verification on cache hits. Verification results, retry counts, per-scene TTS/STT costs, and `accepted_audio_sha256` hashes are recorded in the scene manifest (`scene-manifest.json` / `out/marin-preview/scene-manifest-marin.json`) and checked by `qa_verify.py`.

---

## 3. Provider Configuration, Credential Audit & Jan 2027 Migration Path

Credential availability was inspected without exposing any secret values:

| Provider | Environment Credential | Status | Role & Longevity in Pipeline |
| --- | --- | --- | --- |
| **OpenAI Realtime (`openai_realtime`)** *(Active Preferred)* | `OPENAI_API_KEY`: **SET** | Active (`gpt-realtime-2.1`, `marin`) | Owner-selected production narrator (`WSS /v1/realtime`), gated by closed-loop `whisper-1` verification. Active GA 2.1 generation (not affected by Jan 2027 `gpt-4o-mini-tts` retirement). |
| **OpenAI TTS (`openai`)** *(Hackathon Fallback)* | `OPENAI_API_KEY`: **SET** | Fallback (`gpt-4o-mini-tts-2025-12-15`, `cedar`) | Candidate B pinned hackathon fallback (`POST /v1/audio/speech`). **Scheduled OpenAI API retirement: Jan 6, 2027** (safe through Dec 15, 2026 hackathon). |
| **OpenAI Audio REST (`openai_audio`)** | `OPENAI_API_KEY`: **SET** | Auditioned (`gpt-audio-1.5`, `cedar`) | Active GA stateless REST audio model (`POST /v1/chat/completions`, `modalities=["text","audio"]`). Not affected by Jan 2027 retirement. |
| **Google Gemini TTS (`gemini_tts`)** | `GEMINI_API_KEY`: **empty (`len=0`)** | Implemented, blocked on credential | Dedicated TTS (`gemini-3.8-flash-tts`, voices `Charon` / `Orus`). Ready once a Paid Tier key is exported. Embeds SynthID audio watermark. |
| **macOS `say` (`macos`)** | Local built-in | Fallback | Free offline timing draft fallback only. |
| **Human Voice (`human`)** | Local WAV drop-in | Supported via config | Drop `scene-01.wav`…`scene-07.wav` into `video/human-voice/` and set `"active_provider": "human"`. |

> **Excluded Providers (Per Owner Decision, Dec 8, 2026):** ElevenLabs (`v4` & `Multilingual v2`, PAYG lacks explicit commercial rights without a recurring subscription) and xAI Grok Voice TTS were excluded and removed from `video/narration.config.json`.

---

## 4. Estimated Expenditure & Billing Verification Disclosure

> **Billing Verification Note:** On `2026-12-08`, read-only verification calls to OpenAI's billing/usage APIs (`/v1/organization/costs` and `/v1/organization/usage/audio_speeches`) returned **`HTTP 403` (`Missing scopes: api.usage.read`)** for the active API key. Accordingly, **all dollar figures below are estimates** derived from published OpenAI API rate cards (`~$0.015/min` for `gpt-4o-mini-tts`, `$30.00/1M chars` for `tts-1-hd`, `$0.60/$20` per 1M text-in/audio-out tokens for `gpt-realtime-2.1-mini`, `$4/$64/$16` for `gpt-realtime-2.1`, `$2.50/$80` for `gpt-audio-1.5`, and `$0.006/min` for `whisper-1`) and measured durations/token usage in `video/cache/tts/spend-ledger.json` — **not directly reconciled against an OpenAI billing invoice**. Check the OpenAI Billing Dashboard to confirm invoiced charges.

All accepted API calls are SHA-256 content-addressed in `video/cache/tts/` so unchanged verified scenes incur **$0.00** on repeat builds.

| Production Stage | Calls | Estimated Cost (USD) *(Estimate)* |
| --- | ---: | ---: |
| 5 comparative voice auditions (Phase 3) | 5 | `~$0.0393` |
| Onyx v1 drafts & pronunciation polish (archived) | 16 | `~$0.1002` |
| Cedar v2 full revised editorial script (7 scenes) | 7 | `~$0.0425` |
| Cedar v2 runtime tightening (Scenes 3, 5, 6; 4 cache hits) | 3 | `~$0.0196` |
| Bake-Off v2 TTS synthesis (6 candidates × 2 passages) | 12 | `~$0.4496` |
| Bake-Off v2 Whisper STT alignment (`whisper-1`, 12 WAVs) | 12 | `~$0.0504` |
| Marin preview synthesis (`gpt-realtime-2.1`, 7 scenes incl. retries & initial Scene 6 halt) | 15 | `~$0.5499` |
| Marin preview independent STT verification (`whisper-1`, 15 takes) | 15 | `~$0.0377` |
| Dec 13 Initial Marin Refresh (`gpt-realtime-2.1` + `whisper-1`) | 16 | `~$0.2786` |
| **Dec 13 Editorial Refinement (Scenes 1, 3, 4; 4 cache hits @ `$0.00`)** | **14** | **`~$0.2867`** |
| **Cumulative Estimated Spend vs. $10.00 Approved Cap (Dec 13 Total: `$0.5653`)** | **115** | **`~$1.8545` (~18.5% of $10.00 cap, estimated)** |

---

## 5. Audio Mastering, Dynamic 7-Scene Underscore & Configurable Mix Presets

- **Narration Conditioning:** `75 Hz` high-pass filter, gentle `220 Hz` low-mid cleanup (`-1.2 dB`), `3.2 kHz` presence clarity (`+1.4 dB`), soft `2.2:1` compression (`-20 dB` threshold, `12 ms` attack, `140 ms` release).
- **Clean Narration Export (`video/out/narration.wav` / `video/out/marin-preview/narration-marin.wav`):** `48 kHz` 16-bit stereo PCM WAV, two-pass EBU R128 normalized to **`~-14.0 LUFS`**, True Peak **`<= -1.4 dBTP`**.
- **Dynamic 7-Scene Atmospheric Underscore (`video/scripts/generate_underscore.py`):** 100% original procedural D-Dorian harmonic pad + felt-piano motifs authored for Dead Reckoning (**MIT / CC0** — zero third-party samples or licensing risk). Shaped across the 7 scene boundaries: stronger warm opening (Scene 1, `-21.14 LUFS`), restrained research cushion (Scenes 2–4, `-24.5` to `-25.5 LUFS`), subtle rhythmic & harmonic development during Solana Devnet receipt verification (Scene 5, `-21.18 LUFS`), grounded reflection (Scene 6, `-24.16 LUFS`), and a satisfying D-add9 closing resolution (Scene 7, `-20.02 LUFS`). Warm `2400 Hz` low-pass ensures translation on laptop and mobile speakers, while a subtle `2400 Hz` speech-pocket EQ dip (`-2.5` to `-3.0 dB`) on the music bus preserves Marin's vocal intelligibility.
- **Configurable Mix Presets (`video/narration.config.json` → `soundtrack.presets`):** Intensity, sidechain ducking (`threshold`, `ratio`, `attack`, `release`), music weight, and speech-pocket EQ are all config-driven (overridable via `master_audio.py --mix-preset <name>`). Measured Marin mix auditions (`$0.00` API cost, `npm run mix:auditions`):

| Mix Preview | Preset Key | Final Mix LUFS / TP | Pre-Duck Music LUFS | Post-Duck Music LUFS | Effective Ducking | Voice-to-Music Delta |
| --- | --- | :---: | ---: | ---: | ---: | ---: |
| **Mix A (Control)** | `mix_a_control` | `-14.01 LUFS` / `-1.50 dBTP` | `-44.43 LUFS` | `-53.31 LUFS` | `8.88 dB` | `39.30 dB` |
| **Mix B (+4 dB)** | `mix_b_plus4db` | `-14.01 LUFS` / `-1.50 dBTP` | `-36.96 LUFS` | `-42.20 LUFS` | `5.24 dB` | `28.19 dB` |
| **Mix C (+7 dB)** | `mix_c_plus7db` | `-14.02 LUFS` / `-1.50 dBTP` | `-33.96 LUFS` | `-39.46 LUFS` | `5.50 dB` | `25.45 dB` |

---

## 6. Optional Google Gemini 3.8 Flash TTS Setup Reference

To audition or enable Google's dedicated TTS model (`gemini-3.8-flash-tts`, voices `Charon` and `Orus`) without changing pipeline code:

1. In [Google AI Studio](https://aistudio.google.com/), link a **Paid Tier** Google Cloud Billing project (recommended over Free Tier for clean commercial publication rights and non-training data terms; Paid Tier pricing is `~$0.0135/min` through Dec 31, 2026 and doubles Jan 1, 2027).
2. Generate a Gemini API key and export it in your shell (never commit it):
   ```sh
   export GEMINI_API_KEY="<paste-key-from-google-ai-studio>"
   ```
3. Run `cd video && npm run bakeoff:v2` to audition `Charon` and `Orus` alongside cached OpenAI results (estimated incremental cost `~$0.03`), or set `"active_provider": "gemini_tts"` in `video/narration.config.json` before running `npm run tts && npm run music && npm run master && npm run render && npm run qa`.
4. Note that Gemini TTS outputs include an imperceptible **Google SynthID** audio watermark.
