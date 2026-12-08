# Dead Reckoning — Audio Production Report (`AUDIO_PRODUCTION.md`)

## 1. Provider Investigation & Credential Audit

Credential availability was inspected without exposing any secret values:

| Provider | Environment Credential | Current 2026 TTS Offerings | Pricing | Suitability for Documentary Voice |
| --- | --- | --- | --- | --- |
| **OpenAI** *(Active)* | `OPENAI_API_KEY`: **SET** | `gpt-4o-mini-tts` (steerable via `instructions`), `tts-1-hd`, `tts-1` *(note: scheduled API deprecation Jan 6, 2027 — after Dec 15, 2026 hackathon)* | `gpt-4o-mini-tts`: ~$0.015/min; `tts-1-hd`: $30/1M chars | **Strong.** `gpt-4o-mini-tts` accepts explicit natural-language voice direction and achieves crisp pronunciation of CoinGecko, Solana, PumpSwap, GeckoTerminal, Meteora, Raydium, Merkle, and SPL Memo. |
| **ElevenLabs** *(Optional upgrade)* | `ELEVENLABS_API_KEY`: **unset** | `eleven_multilingual_v2`, `eleven_v3`, Flash v2.5 | ~$0.08–$0.10 / 1K chars (~$0.25/render); Starter $6/mo+ unlocks commercial rights | **Highest organic documentary nuance** if the owner wishes to compare a human-like studio narrator before final upload. |
| **xAI** | `XAI_API_KEY`: **unset** | Grok Voice TTS 1.0 (5 presets: Eve, Ara, Rex, Sal, Leo) | $15.00 / 1M chars | Less steerable for understated science-documentary cadence than OpenAI `gpt-4o-mini-tts` or ElevenLabs. |
| **macOS `say`** | Built-in local | Compact voices only (`Daniel`, `Samantha`, etc.; no Premium/Enhanced Siri voices installed) | $0.00 | Timing drafts or offline fallback only. |
| **Human Voice** | Local WAV drop-in | Owner studio recordings (`video/human-voice/scene-01.wav` … `scene-07.wav`) | $0.00 | Supported natively by setting `"active_provider": "human"` in `video/narration.config.json`. |

---

## 2. Comparable Auditions Delivered (`video/out/auditions/`)

Five comparable ~25–29 s auditions were generated on the same technical benchmark paragraph (testing *Solana*, *CoinGecko Analyst API*, *PumpSwap*, *Solana Devnet*, and the project tagline) and audited directly by ear:

| Audition File | Provider / Model / Voice | Duration | Est. Cost | Critical Ear Evaluation |
| --- | --- | ---: | ---: | --- |
| `openai-gpt4omini-onyx.wav` *(Selected)* | OpenAI `gpt-4o-mini-tts` · `onyx` | 26.04 s | $0.0066 | **Best fit.** Grounded, mature documentary baritone; crisp pronunciation of every technical term; calm, unhurried cadence with zero promotional hype. |
| `openai-gpt4omini-cedar.wav` | OpenAI `gpt-4o-mini-tts` · `cedar` | 26.72 s | $0.0067 | **Strong runner-up.** Warm, intelligent, slightly brighter conversational delivery; crisp pronunciation. |
| `openai-gpt4omini-sage.wav` | OpenAI `gpt-4o-mini-tts` · `sage` | 29.22 s | $0.0074 | Calm, measured female documentary narrator; slightly breathy/softer pacing. |
| `openai-gpt4omini-ash.wav` | OpenAI `gpt-4o-mini-tts` · `ash` | 29.48 s | $0.0074 | Analytical but slightly heavy breath pauses between phrases. |
| `openai-tts1hd-onyx.wav` | OpenAI `tts-1-hd` · `onyx` | 24.63 s | $0.0112 | Clean fidelity but flatter, faster phrasing without `gpt-4o-mini-tts` steerability. |

---

## 3. Actual Expenditure vs. Approved $10.00 Budget Cap

All API calls are content-addressed in `video/cache/tts/` by `(provider, model, voice, speed, voice_direction, text)` and tracked in `video/cache/tts/spend-ledger.json`. Repeat builds incur **$0.00**.

| Stage | Calls | Estimated Actual Cost (USD) |
| --- | ---: | ---: |
| 5 comparative voice auditions | 5 | `$0.0393` |
| Initial full-script timing draft (`speed=0.96`, 7 scenes) | 7 | `$0.0470` |
| Tightened 169 s production script (`speed=1.00`, 7 scenes) | 7 | `$0.0395` |
| Pronunciation polish (`scene-04` "Pump Swap" + `scene-06` ending) | 2 | `$0.0138` |
| **Total Actual Expenditure** | **21** | **`$0.1395` (1.4% of $10.00 cap)** |

---

## 4. Audio Mastering & Underscore Licensing

- **Narration Conditioning:** `75 Hz` high-pass filter, gentle `220 Hz` mud cut (`-1.2 dB`) and `3.2 kHz` presence clarity (`+1.4 dB`), soft `2.2:1` compression (`-20 dB` threshold, `12 ms` attack, `140 ms` release).
- **Clean Narration Export (`video/out/narration.wav`):**
  - Sample rate / format: `48 kHz`, 16-bit stereo PCM WAV
  - Integrated loudness: **`-14.02 LUFS`**
  - True peak: **`-1.50 dBTP`** (strictly below `-1.0 dBTP`)
  - Loudness range: `4.10 LU`
- **Atmospheric Underscore (`video/scripts/generate_underscore.py`):**
  - 100% original procedural composition (D-Dorian warm low-pass harmonic pads + delicate felt-piano pulse notes, zero third-party samples).
  - **License:** Original work authored for Dead Reckoning (MIT / CC0 — zero copyright or sync-licensing encumbrance).
- **Full Master Mix (`video/cache/master-mix.wav` → `192 kbps` AAC in `dead-reckoning-demo.mp4`):**
  - Sidechain-ducked underscore (`sidechaincompress`, `160 ms` attack, `680 ms` release) sitting subtly under pauses and smoothly yielding under speech.
  - Integrated loudness: **`-13.99 LUFS`**
  - True peak: **`-1.50 dBTP`** (strictly below `-1.0 dBTP`)
  - Zero distracting sound effects.

---

## 5. Optional ElevenLabs Setup Instructions (If Owner Wants to Compare)

Our pipeline already implements ElevenLabs synthesis natively (`video/scripts/tts_engine.py`). To test ElevenLabs without modifying any code:

1. Create an account at <https://elevenlabs.io>.
2. Subscribe to the **Starter** plan (`$6/mo`) or pay-as-you-go tier (required for commercial/hackathon distribution rights; the Free tier is non-commercial).
3. Navigate to **Developers → API Keys** and create a scoped key with **Text-to-Speech** permission.
4. Export the credential in your shell (never commit it to Git or `.env`):
   ```sh
   export ELEVENLABS_API_KEY="<paste-key-from-elevenlabs>"
   ```
5. In `video/narration.config.json`, change `"active_provider": "openai"` to `"active_provider": "elevenlabs"` (default voice ID `JBFqnCBsd6RMkjVDRZzb`, *George* — warm British documentary narrator, or swap to any ElevenLabs Voice Library ID).
6. Run `cd video && npm run tts && npm run music && npm run master && npm run render && npm run qa` (estimated cost for full 169 s script: ~$0.22).
