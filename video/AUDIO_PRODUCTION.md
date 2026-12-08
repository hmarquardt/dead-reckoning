# Dead Reckoning — Audio Production Report (`AUDIO_PRODUCTION.md`)

## 1. Operational Narrator Default, Archives & Bake-Off v2 Status

- **Protected Operational Default:** OpenAI `gpt-4o-mini-tts` · Voice **`cedar`** · Speed `1.00` (warm, curious, conversational science-documentary direction). `video/narration.config.json` remains locked to this default pending owner review of the Premium Narration Bake-Off v2.
- **Preserved Production Archives:**
  - **Cedar v2 Protected Baseline (`166.05 s`):** Archived untouched in `video/out/archive/cedar-v2-2026-12-08/` (MP4, clean WAV, SRT, thumbnail, manifests, and config).
  - **Onyx v1 First-Cut Baseline:** Preserved untouched under `video/out/archive/dead-reckoning-demo-onyx-v1.mp4` (`narration-onyx-v1.wav`, `captions-onyx-v1.srt`).
- **Premium Narration Bake-Off v2 (`2026-12-08`):** Reopened narrator evaluation before final video export across 6 live OpenAI speech-capable candidates (`gpt-4o-mini-tts`, `gpt-4o-mini-tts-2025-12-15`, `gpt-realtime-2.1`, `gpt-realtime-2.1-mini`, `gpt-audio-1.5`) plus adapter support for Google `gemini-3.8-flash-tts`. Blind audio artifacts live in `video/out/auditions-v2/` (gitignored); full technical evaluation and migration findings are tracked in `video/NARRATION_BAKEOFF_V2.md`. **No winner has been selected automatically.**

---

## 2. Provider Configuration, Credential Audit & Jan 2027 Migration Path

Credential availability was inspected without exposing any secret values:

| Provider | Environment Credential | Status | Role & Longevity in Pipeline |
| --- | --- | --- | --- |
| **OpenAI TTS (`openai`)** *(Active Default)* | `OPENAI_API_KEY`: **SET** | Active (`gpt-4o-mini-tts`, `cedar`) | Protected operational narrator (`POST /v1/audio/speech`). **Scheduled OpenAI API retirement: Jan 6, 2027** (safe through the Dec 15, 2026 hackathon; migrate afterward). |
| **OpenAI Audio REST (`openai_audio`)** | `OPENAI_API_KEY`: **SET** | Auditioned (`gpt-audio-1.5`, `cedar`) | Active GA stateless REST audio model (`POST /v1/chat/completions`, `modalities=["text","audio"]`). Not affected by Jan 2027 retirement; scored `0.0000` WER across both bake-off passages. |
| **OpenAI Realtime (`openai_realtime`)** | `OPENAI_API_KEY`: **SET** | Auditioned (`gpt-realtime-2.1` & `2.1-mini`, `cedar`/`marin`) | Active GA 2.1 WebSocket models (`WSS /v1/realtime`). Expressive cadence, but conversational-native — **requires mandatory independent STT verification** (e.g., `gpt-realtime-2.1-mini` injected a conversational preamble on a short prompt). |
| **Google Gemini TTS (`gemini_tts`)** | `GEMINI_API_KEY`: **empty (`len=0`)** | Implemented, blocked on credential | Dedicated TTS (`gemini-3.8-flash-tts`, voices `Charon` / `Orus`). Ready once a Paid Tier key is exported. Embeds SynthID audio watermark. |
| **macOS `say` (`macos`)** | Local built-in | Fallback | Free offline timing draft fallback only. |
| **Human Voice (`human`)** | Local WAV drop-in | Supported via config | Drop `scene-01.wav`…`scene-07.wav` into `video/human-voice/` and set `"active_provider": "human"`. |

> **Excluded Providers (Per Owner Decision, Dec 8, 2026):** ElevenLabs (`v4` & `Multilingual v2`, PAYG lacks explicit commercial rights without a recurring subscription) and xAI Grok Voice TTS were excluded from the bake-off and removed from `video/narration.config.json`.

---

## 3. Estimated Expenditure & Billing Verification Disclosure

> **Billing Verification Note:** On `2026-12-08`, read-only verification calls to OpenAI's billing/usage APIs (`/v1/organization/costs` and `/v1/organization/usage/audio_speeches`) returned **`HTTP 403` (`Missing scopes: api.usage.read`)** for the active API key. Accordingly, **all dollar figures below are estimates** derived from published OpenAI API rate cards (`~$0.015/min` for `gpt-4o-mini-tts`, `$30.00/1M chars` for `tts-1-hd`, `$0.60/$20` per 1M text-in/audio-out tokens for `gpt-realtime-2.1-mini`, `$4/$64` for `gpt-realtime-2.1`, `$2.50/$80` for `gpt-audio-1.5`, and `$0.006/min` for `whisper-1`) and measured durations/token usage in `video/cache/tts/spend-ledger.json` — **not directly reconciled against an OpenAI billing invoice**. Check the OpenAI Billing Dashboard to confirm invoiced charges.

All API calls are SHA-256 content-addressed in `video/cache/tts/` so unchanged scenes and auditions incur **$0.00** on repeat runs.

| Production Stage | Calls | Estimated Cost (USD) *(Estimate)* |
| --- | ---: | ---: |
| 5 comparative voice auditions (Phase 3) | 5 | `~$0.0393` |
| Onyx v1 drafts & pronunciation polish (archived) | 16 | `~$0.1002` |
| Cedar v2 full revised editorial script (7 scenes) | 7 | `~$0.0425` |
| Cedar v2 runtime tightening (Scenes 3, 5, 6; 4 cache hits) | 3 | `~$0.0196` |
| Bake-Off v2 TTS synthesis (6 candidates × 2 passages) | 12 | `~$0.4496` |
| Bake-Off v2 Whisper STT alignment (`whisper-1`, 12 WAVs) | 12 | `~$0.0504` |
| **Cumulative Estimated Spend vs. $10.00 Approved Cap** | **55** | **`~$0.7016` (~7.0% of $10.00 cap, estimated)** |

---

## 4. Audio Mastering & Underscore Licensing

- **Narration Conditioning:** `75 Hz` high-pass filter, gentle `220 Hz` low-mid cleanup (`-1.2 dB`), `3.2 kHz` presence clarity (`+1.4 dB`), soft `2.2:1` compression (`-20 dB` threshold, `12 ms` attack, `140 ms` release).
- **Clean Narration Export (`video/out/narration.wav`):** `48 kHz` 16-bit stereo PCM WAV, two-pass EBU R128 normalized to **`~-14.0 LUFS`**, True Peak **`<= -1.4 dBTP`**.
- **Atmospheric Underscore (`video/scripts/generate_underscore.py`):** 100% original procedural D-Dorian harmonic pad + subtle felt pulse notes authored for Dead Reckoning (**MIT / CC0** — zero third-party samples or licensing risk).
- **Full Master Mix (`video/cache/master-mix.wav` → `192 kbps` AAC in `dead-reckoning-demo.mp4`):** Sidechain-ducked underscore (`sidechaincompress`, `160 ms` attack, `680 ms` release), two-pass EBU R128 normalized to **`~-14.0 LUFS`**, True Peak **`<= -1.4 dBTP`**, zero distracting sound effects.

---

## 5. Optional Google Gemini 3.8 Flash TTS Setup Reference

To audition or enable Google's dedicated TTS model (`gemini-3.8-flash-tts`, voices `Charon` and `Orus`) without changing pipeline code:

1. In [Google AI Studio](https://aistudio.google.com/), link a **Paid Tier** Google Cloud Billing project (recommended over Free Tier for clean commercial publication rights and non-training data terms; Paid Tier pricing is `~$0.0135/min` through Dec 31, 2026 and doubles Jan 1, 2027).
2. Generate a Gemini API key and export it in your shell (never commit it):
   ```sh
   export GEMINI_API_KEY="<paste-key-from-google-ai-studio>"
   ```
3. Run `cd video && npm run bakeoff:v2` to audition `Charon` and `Orus` alongside cached OpenAI results (estimated incremental cost `~$0.03`), or set `"active_provider": "gemini_tts"` in `video/narration.config.json` before running `npm run tts && npm run music && npm run master && npm run render && npm run qa`.
4. Note that Gemini TTS outputs include an imperceptible **Google SynthID** audio watermark.
