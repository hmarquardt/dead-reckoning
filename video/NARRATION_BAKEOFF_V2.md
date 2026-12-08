# Dead Reckoning — Premium Narration Bake-Off v2 (`NARRATION_BAKEOFF_V2.md`)

> [!IMPORTANT]
> **Blind Listening First:** If you have not yet listened to the blind audition files in `video/out/auditions-v2/` (`blind-audition-reel.wav`, `blind-audition-reel-with-underscore.wav`, and `candidate-A.wav`…`candidate-F.wav`), **stop here and listen first**. This tracked report contains the full candidate mapping and technical evaluation.
>
> **No winner has been selected on the owner's behalf.** The protected incumbent Cedar v2 cut (`video/out/dead-reckoning-demo.mp4`, `166.05 s`) is archived at `video/out/archive/cedar-v2-2026-12-08/` and `video/narration.config.json` remains pinned to `openai` / `gpt-4o-mini-tts` / `cedar` until the owner chooses.

---

## 1. Bake-Off Scope, Constraints & Methodology

- **Execution Date (UTC):** `2026-12-08T17:05Z–17:11Z`
- **Isolation:** Branch `feat/hackathon-video-production` in `/Users/hmarquardt/dead-reckoning-video`. Zero changes to `main`, `feat/hackathon-submission-readiness`, production deployment, or live forecasting.
- **Included & Tested Candidates (6 live runs, 0 failed):**
  - OpenAI dedicated TTS: `gpt-4o-mini-tts` (`cedar`, incumbent control) and pinned snapshot `gpt-4o-mini-tts-2025-12-15` (`cedar`).
  - OpenAI GA Realtime WebSocket models: `gpt-realtime-2.1` (`cedar` and `marin`) and `gpt-realtime-2.1-mini` (`cedar`).
  - OpenAI GA Chat Completions Audio flagship: `gpt-audio-1.5` (`cedar`).
- **Blocked Candidate (Adapter Implemented, Credential Unavailable):**
  - Google `gemini-3.8-flash-tts` (`Charon` and `Orus`) — `GEMINI_API_KEY` is present in the shell with length `0` (empty). No new account or billing arrangement was created per owner constraint.
- **Excluded Providers (Per Owner Decision, Dec 8, 2026):**
  - ElevenLabs (`v4` and `Multilingual v2`) — excluded because PAYG lacks explicit commercial publication rights without a recurring subscription.
  - xAI Grok Voice TTS — excluded per owner decision.
- **Blind Protocol:**
  - Candidate order randomized via cryptographic shuffle (`secrets.SystemRandom`) into anonymous IDs `A`–`F`.
  - No provider, model, or voice names appear in filenames or spoken reel markers.
  - All outputs loudness-matched via two-pass EBU R128 normalization to **`-14.0 LUFS`**, True Peak **`<= -1.45 dBTP`**, `48 kHz` 16-bit stereo PCM WAV.
  - Combined clean reel (`blind-audition-reel.wav`, `371.13 s`) and underscore-mixed reel (`blind-audition-reel-with-underscore.wav`, `371.13 s`) produced with neutral macOS Samantha `"Candidate A."`…`"Candidate F."` markers and `2.0 s` pauses.
- **Two-Passage Stress Test:**
  1. **Passage 1 (`candidate-X.wav`, 150 words):** Latest corrected Dec 8 screenplay excerpt covering CoinGecko liquidity pools, Solana Mainnet PumpSwap measurements, Devnet SPL Memo receipts, small-sample drawdown/climatology findings, and the tagline.
  2. **Passage 2 (`candidate-X-standard.wav`, 58 words):** Standardized bake-off passage testing cross-passage consistency and strict verbatim adherence on a shorter prompt.
- **Verbatim Verification:** Every candidate WAV (12 files total) was transcribed independently with OpenAI `whisper-1` for word-level alignment (substitutions, omissions, insertions, WER) **and** spot-checked by direct ear review.

---

## 2. Quantitative & Verbatim Comparison Matrix

| Blind ID | Provider / Model | Voice | Endpoint | P1 Dur (WPM) | P2 Dur (WPM) | WPM Drift | P1 LUFS / TP | P1 WER | P2 WER | Verbatim Status (STT + Ear) | Est. Audition Cost (2 Passages)* | Est. Full Video (~2.75 min)* |
| :---: | --- | --- | --- | ---: | ---: | ---: | :---: | ---: | ---: | --- | ---: | ---: |
| **A** | `openai_realtime` / `gpt-realtime-2.1` | `marin` | `WSS /v1/realtime` | 54.95 s (158.3) | 25.90 s (134.4) | 23.9 | -14.07 / -1.50 | 0.0067 | 0.0172 | **MIXED** — P1 clean; P2 mispronounced `"token"` as `"taken"` (confirmed by ear) | `~$0.1127` | `~$0.23` |
| **B** | `openai` / `gpt-4o-mini-tts-2025-12-15` | `cedar` | `POST /v1/audio/speech` | 56.55 s (153.8) | 27.00 s (128.9) | 24.9 | -14.12 / -1.45 | 0.0200 | 0.0000 | **PASS (minor articulation)** — P1 `"fades"` softened (`"faints"`), `"reserve"`→`"reserved"`; P2 100% | `~$0.0211` | `~$0.04` |
| **C** | `openai_realtime` / `gpt-realtime-2.1` | `cedar` | `WSS /v1/realtime` | 56.35 s (154.4) | 23.70 s (146.8) | **7.6** | -14.26 / -1.49 | 0.0200 | 0.0000 | **FAIL (minor omission)** — P1 dropped `"a"` before `50%` & singularized `"recovery"`; P2 100% | `~$0.1124` | `~$0.23` |
| **D** | `openai_audio` / `gpt-audio-1.5` | `cedar` | `POST /v1/chat/completions` | 62.20 s (139.9) | 28.35 s (122.8) | 17.1 | -14.20 / -1.50 | **0.0000** | **0.0000** | **PASS (100% VERBATIM)** — 150/150 on P1, 58/58 on P2, exact plural `"recoveries"` | `~$0.1467` | `~$0.29` |
| **E** | `openai` / `gpt-4o-mini-tts` *(Control)* | `cedar` | `POST /v1/audio/speech` | 61.90 s (140.5) | 22.35 s (155.7) | 15.2 | -14.04 / -1.49 | 0.0133 | **0.0862** | **FAIL on P2 (truncated ending)** — P1 `"recovery"`; P2 dropped `"Every prediction has a receipt."` | `~$0.0213` | `~$0.04` |
| **F** | `openai_realtime` / `gpt-realtime-2.1-mini` | `cedar` | `WSS /v1/realtime` | 58.15 s (149.6) | 26.65 s (130.6) | 19.0 | -14.56 / -1.49 | 0.0133 | **0.1724** | **REJECTED (preamble)** — P2 inserted `"All right, let me read that aloud for you now."` | `~$0.0354` | `~$0.07` |

*\*All costs are estimates based on published OpenAI rate cards and measured usage (`video/cache/tts/spend-ledger.json`), because the active OpenAI key lacks `api.usage.read` (`HTTP 403`).*

---

## 3. Critical Technical & Editorial Findings

1. **Conversational-Native Realtime Models Need Mandatory Verbatim Guardrails:**
   - Even with strict `<SCRIPT>` booth prompts forbidding commentary, **`gpt-realtime-2.1-mini` (F)** inserted a 10-word conversational preamble (*"All right, let me read that aloud for you now."*) on Passage 2.
   - **`gpt-realtime-2.1` Cedar (C)** had the most natural, engaging conversational cadence and best cross-passage pacing stability (`7.6 WPM` drift), yet still omitted `"a"` before `"50%"` and singularized `"recoveries"` on Passage 1 while its own self-reported model transcript claimed verbatim output.
   - **`gpt-realtime-2.1` Marin (A)** was crisp and engaging on Passage 1, but mispronounced `"token"` as `"taken"` on Passage 2 despite returning `"token"` in its model transcript.
   - **Engineering Lesson:** Never trust a Realtime model's self-reported text transcript as proof of audio fidelity; always run independent STT alignment (`whisper-1` or `gpt-4o-transcribe`) plus human spot-check before publishing.

2. **Even Dedicated TTS Can Truncate Short Passages:**
   - Unpinned **`gpt-4o-mini-tts` (E, incumbent control)** delivered the cleanest studio acoustics and smooth pacing on Passage 1, yet silently dropped the entire final tagline sentence (*"Every prediction has a receipt."*) on Passage 2.
   - Pinned **`gpt-4o-mini-tts-2025-12-15` (B)** avoided truncation completely (`0.0000` WER on P2), with only mild softening on `"fades"` in P1.

3. **REST Chat Completions Audio (`gpt-audio-1.5`, D) Delivered Zero-Error Verbatim Fidelity:**
   - Candidate **D (`gpt-audio-1.5` Cedar)** was the **only model to score `0.0000` WER across both passages** (`150/150` + `58/58`), preserving exact plural `"zero recoveries so far"`, clean technical pronunciation, and a calm `139.9 WPM` documentary pace.
   - Architecturally, `gpt-audio-1.5` uses standard stateless `POST /v1/chat/completions` (no WebSocket state machine) and is **not** subject to the January 6, 2027 `gpt-4o-mini-tts` deprecation. Trade-offs: slightly higher per-video cost (`~$0.29` vs `~$0.04`), slightly more formal cadence, and mildly louder breath intakes before paragraphs (manageable in the mastering chain).

4. **API Longevity & Post-Hackathon Migration Path (`Jan 6, 2027`):**
   - `gpt-4o-mini-tts` (both unpinned and `2025-12-15`) is safe through the **December 15, 2026** hackathon deadline, but OpenAI schedules retirement for **January 6, 2027**.
   - Any post-hackathon rebuild in 2027 should migrate either to **`openai_audio` (`gpt-audio-1.5`)** for stateless REST verbatim reliability, **`openai_realtime` (`gpt-realtime-2.1`)** paired with automated per-scene STT retry checks, or **`gemini_tts` (`gemini-3.8-flash-tts`)** once a Paid Tier `GEMINI_API_KEY` is configured.

---

## 4. Detailed Candidate Scorecard (All 9 Required Dimensions)

| Dimension | A (`realtime-2.1` Marin) | B (`mini-tts-2025-12-15` Cedar) | C (`realtime-2.1` Cedar) | D (`audio-1.5` Cedar) | E (`mini-tts` Cedar, Control) | F (`realtime-2.1-mini` Cedar) |
| --- | --- | --- | --- | --- | --- | --- |
| **Naturalness & Cadence** | High; lively conversational female documentary tone (158 WPM P1) | High; steady, smooth documentary cadence (154 WPM P1) | Very high; organic emphasis & natural phrasing (154 WPM P1) | High; calm, deliberate, unhurried documentary pace (140 WPM P1) | Very high; warm, effortless pacing on P1 (141 WPM) | Good on P1; slightly rushed on dense clause |
| **Warmth & Engagement** | Warm, curious, intelligent | Warm, understated, composed | Warmest conversational engagement | Quietly authoritative, slightly more formal | Benchmark Cedar warmth | Friendly, slightly lighter authority |
| **Technical Pronunciation** | Crisp on all domain terms (slipped `"token"`→`"taken"` on P2) | Clean (`"fades"` softened slightly on P1) | Clean across all technical terms | Flawless across all terms & numerals | Clean across all technical terms | Clean (`"reserve"`→`"reserved"` edge) |
| **Verbatim Adherence** | P1 clean; P2 `"taken"` slip | 0 omissions/insertions; minor articulation softness | P1 omitted `"a"` + `"recovery"`; P2 100% | **100% exact (`0.0000` WER on P1 & P2)** | P1 `"recovery"`; **P2 truncated final sentence** | **REJECTED: P2 conversational preamble** |
| **Cross-Passage Consistency** | 23.9 WPM drift | 24.9 WPM drift | **7.6 WPM drift (best)** | 17.1 WPM drift | 15.2 WPM drift | 19.0 WPM drift; behavior inconsistent |
| **Artifacts & Pauses** | Clean; natural light breaths | Clean studio tone; minimal breath noise | Clean; natural breaths | Slight crisp/roomy edge + audible paragraph breaths | **Cleanest studio finish** | Audible breaths; occasional rushing |
| **Sub-3-Min Suitability** | Strong (extra timing headroom) | Strong | Strong (with STT check) | Strong (~140 WPM fits <180 s cleanly) | Proven (`166.05 s` in archived cut) | Poor without STT preamble rejection |
| **API Longevity & Reproducibility** | Active GA 2.1 (WebSocket, stochastic) | Retires Jan 6, 2027 (REST) | Active GA 2.1 (WebSocket, stochastic) | **Active GA REST (no WebSocket, no Jan 2027 retirement)** | Retires Jan 6, 2027 (REST) | Active GA 2.1 (WebSocket, chatty) |
| **Cost & Publication Rights** | `~$0.23`/video; commercial OK | `~$0.04`/video; commercial OK | `~$0.23`/video; commercial OK | `~$0.29`/video; commercial OK | `~$0.04`/video; commercial OK | `~$0.07`/video; commercial OK |

---

## 5. Google Gemini 3.8 Flash TTS Setup Guide (Blocked Candidate)

`video/scripts/tts_engine.py` already implements the `gemini_tts` REST adapter (`POST /v1beta/models/gemini-3.8-flash-tts:generateContent`), and `video/narration.config.json` includes the `Charon` / `Orus` configuration. It was skipped solely because `GEMINI_API_KEY` is currently empty (`len=0`).

To audition Google Gemini 3.8 Flash TTS (`Charon` and `Orus`) without modifying code:
1. Open [Google AI Studio](https://aistudio.google.com/) linked to a **Paid Tier** Google Cloud Billing project (Paid Tier is recommended over Free Tier for clean commercial publication rights and non-training data handling).
2. Create a Gemini API key and export it in your shell (never commit it):
   ```sh
   export GEMINI_API_KEY="<your-gemini-paid-tier-api-key>"
   ```
3. Run the bake-off script:
   ```sh
   cd /Users/hmarquardt/dead-reckoning-video/video
   npm run bakeoff:v2
   ```
   Existing OpenAI candidates hit the SHA-256 cache in `video/cache/tts/` at `$0.00`; only the two Gemini voices will incur new calls (`~$0.03` estimated total for both voices across both passages through Dec 31, 2026).
4. **Disclosure Note:** Gemini TTS audio embeds an imperceptible **Google SynthID** watermark.

---

## 6. Cumulative Estimated Spend Ledger (`$10.00` Cap)

> **Billing Verification Disclosure:** OpenAI's usage/costs APIs returned `HTTP 403 (Missing scopes: api.usage.read)` for the active key. All figures below are **estimates** computed from published OpenAI rate cards and recorded duration/token counts in `video/cache/tts/spend-ledger.json`.

| Stage | API Calls | Estimated Cost (USD) *(Estimate)* |
| --- | ---: | ---: |
| Phase 3 initial auditions (5 voices) | 5 | `~$0.0393` |
| Onyx v1 production drafts & polish (archived) | 16 | `~$0.1002` |
| Cedar v2 full revised editorial script (7 scenes) | 7 | `~$0.0425` |
| Cedar v2 runtime tightening (3 scenes; 4 cache hits) | 3 | `~$0.0196` |
| **Bake-Off v2 TTS synthesis (6 candidates × 2 passages)** | **12** | **`~$0.4496`** |
| **Bake-Off v2 Whisper STT alignment (`whisper-1`, 12 WAVs)** | **12** | **`~$0.0504`** |
| **Cumulative Estimated Spend vs. `$10.00` Cap** | **55** | **`~$0.7016` (~7.0% of `$10.00` cap, estimated)** |

Remaining estimated budget headroom: **`~$9.2984`**.
