# Dead Reckoning — Audio Production Report (`AUDIO_PRODUCTION.md`)

## 1. Owner Voice Decision & Archived Baseline

- **Owner-Approved Active Narrator:** OpenAI `gpt-4o-mini-tts` · Voice **`cedar`** · Speed `1.00` (warm, curious, conversational science-documentary direction).
- **Preserved Comparison Baseline:** The original first-cut **Onyx** render (`dead-reckoning-demo-onyx-v1.mp4`, `narration-onyx-v1.wav`, `captions-onyx-v1.srt`) is preserved untouched under `video/out/archive/` for side-by-side playback comparison.
- **No Additional Auditions:** Cedar is locked as the production voice; no further auditions or provider trials are required.

---

## 2. Provider Configuration & Credential Audit

Credential availability was inspected without exposing any secret values:

| Provider | Environment Credential | Status | Role in Pipeline |
| --- | --- | --- | --- |
| **OpenAI** *(Active)* | `OPENAI_API_KEY`: **SET** | Active (`gpt-4o-mini-tts`, `cedar`) | Production narrator. *(Note: OpenAI schedules `gpt-4o-mini-tts` API deprecation for Jan 6, 2027 — after the Dec 15, 2026 hackathon.)* |
| **ElevenLabs** | `ELEVENLABS_API_KEY`: **unset** | Supported via config | Interchangeable provider ready if ever desired. |
| **xAI** | `XAI_API_KEY`: **unset** | Supported via config | Interchangeable provider ready if ever desired. |
| **macOS `say`** | Local built-in | Fallback | Free offline timing draft fallback only. |
| **Human Voice** | Local WAV drop-in | Supported via config | Drop `scene-01.wav`…`scene-07.wav` into `video/human-voice/` and set `"active_provider": "human"`. |

---

## 3. Estimated Expenditure & Billing Verification Disclosure

> **Billing Verification Note:** On `2026-12-08`, read-only verification calls to OpenAI's billing/usage APIs (`/v1/organization/costs` and `/v1/organization/usage/audio_speeches`) returned **`HTTP 403` (`Missing scopes: api.usage.read`)** for the active API key. Accordingly, **all dollar figures below are estimates** derived from OpenAI's published API pricing (`~$0.015/min` for `gpt-4o-mini-tts` and `$30.00 / 1M chars` for `tts-1-hd`) and actual measured audio durations in `video/cache/tts/spend-ledger.json` — **not directly reconciled against an OpenAI billing invoice**. Check the OpenAI Billing Dashboard to confirm invoiced charges.

All API calls are SHA-256 content-addressed in `video/cache/tts/` so unchanged scenes incur **$0.00** on repeat builds.

| Production Stage | Calls | Estimated Cost (USD) *(Estimate)* |
| --- | ---: | ---: |
| 5 comparative voice auditions (Phase 3) | 5 | `~$0.0393` |
| Onyx v1 drafts & pronunciation polish (archived) | 16 | `~$0.1002` |
| Cedar v2 full revised editorial script (7 scenes) | 7 | `~$0.0425` |
| Cedar v2 runtime tightening (Scenes 3, 5, 6; 4 cache hits) | 3 | `~$0.0196` |
| **Cumulative Estimated Spend vs. $10.00 Approved Cap** | **31** | **`~$0.2016` (~2.0% of $10.00 cap, estimated)** |

---

## 4. Audio Mastering & Underscore Licensing

- **Narration Conditioning:** `75 Hz` high-pass filter, gentle `220 Hz` low-mid cleanup (`-1.2 dB`), `3.2 kHz` presence clarity (`+1.4 dB`), soft `2.2:1` compression (`-20 dB` threshold, `12 ms` attack, `140 ms` release).
- **Clean Narration Export (`video/out/narration.wav`):** `48 kHz` 16-bit stereo PCM WAV, two-pass EBU R128 normalized to **`~-14.0 LUFS`**, True Peak **`<= -1.4 dBTP`**.
- **Atmospheric Underscore (`video/scripts/generate_underscore.py`):** 100% original procedural D-Dorian harmonic pad + subtle felt pulse notes authored for Dead Reckoning (**MIT / CC0** — zero third-party samples or licensing risk).
- **Full Master Mix (`video/cache/master-mix.wav` → `192 kbps` AAC in `dead-reckoning-demo.mp4`):** Sidechain-ducked underscore (`sidechaincompress`, `160 ms` attack, `680 ms` release), two-pass EBU R128 normalized to **`~-14.0 LUFS`**, True Peak **`<= -1.4 dBTP`**, zero distracting sound effects.

---

## 5. Optional ElevenLabs Setup Reference

Should the owner ever wish to swap providers:

1. Create an account at <https://elevenlabs.io> and select the **Starter** plan (`$6/mo`) or pay-as-you-go for commercial rights.
2. Create an API key with Text-to-Speech permission under **Developers → API Keys**.
3. Export the credential in your shell (never commit it):
   ```sh
   export ELEVENLABS_API_KEY="<paste-key-from-elevenlabs>"
   ```
4. Set `"active_provider": "elevenlabs"` in `video/narration.config.json` and run `cd video && npm run build:video`.
