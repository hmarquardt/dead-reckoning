# Dead Reckoning — December 13, 2026 Final Evidence Refresh Runbook

> **Status: DECEMBER 13 FINAL REFRESH RENDERED (`165.65 s`) — AWAITING OWNER PLAYBACK.**
> Final creative selections are locked in `video/narration.config.json`:
> - **Narrator:** OpenAI `openai_realtime` · `gpt-realtime-2.1` · **`marin`** (`speed: 1.0`, closed-loop `whisper-1` verified)
> - **Soundtrack Mix:** **`mix_c_plus7db`** (7-scene dynamic D-Dorian, `+7.0 dB` base gain vs. control, `2.2:1` gentle ducking, `-3.0 dB` `2400 Hz` speech-pocket EQ, `~-14.0 LUFS` / `<= -1.5 dBTP`)
> - **No further voice or soundtrack auditions are required.**

---

## 1. Preserved Fallbacks (Never Overwrite Before Archiving)

- **December 8 Cedar Video & Artifacts:** `video/out/archive/cedar-v2-2026-12-08/` (`dead-reckoning-demo.mp4`, `166.05 s`, SHA-256 `1ac9bfc6...843`, plus `narration.wav`, `captions.srt`, `scene-manifest.json`, `youtube-thumbnail.png`, `qa-report.json`).
- **December 8 Verified Marin Preview & Mix C Audio:** `video/out/marin-preview/` (`narration-marin.wav`, `mix-auditions/mix-C-plus7db.wav`, `scene-manifest-marin.json`) and verified SHA-256 scene cache in `video/cache/tts/`.
- **Hackathon Fallback Voice (Candidate B):** Pinned `openai` / `gpt-4o-mini-tts-2025-12-15` / `cedar` (`npm run tts:fallback:cedar`).

---

## 2. Pre-Flight Checklist (Before Running Refresh on December 13)

1. **Verify Production Model-Display Correction Is Deployed:** *(VERIFIED LIVE `2026-12-08T20:59:54Z` + DOM-verified `2026-12-13`)*
   - Authoritative per-model mapping on `main` (`36f46ea` / `dead-reckoning-web` `f3adc896`) is live and verified in Playwright DOM (`capture_site.py`: `['deepseek/deepseek-v4.1-flash', 'google/gemini-3.5-flash-lite', 'openai/gpt-5.4-mini', 'anthropic/claude-haiku-5.5', 'z-ai/glm-5.3-flash']`).
2. **Reassess All Scientific Findings & Matured 72-Hour Cohorts:**
   - Inspect live `https://deadreckoning.elasticbanana.com/api/snapshot`, `/api/editions`, and `/api/receipts`.
   - Check whether 72-hour cohorts have matured sufficiently to report updated survival, drawdown/recovery, censoring, and `1h`/`6h`/`24h`/`72h` Brier Skill Score (BSS) findings.
   - Update `video/scripts/evidence_lock.py` narration templates if matured 72-hour cohort results warrant updated scientific wording — **never imply predictive skill unless BSS > 0 is genuinely demonstrated**.
3. **Confirm Licensing-Safe Footage Rules (`capture_site.py`):**
   - `video/scripts/capture_site.py` is pre-wired so **Scene 3** captures exclusively `/methodology` + the dated `/daily-reckoning/<latest-slug>` research publication (zero live `/` CoinGecko aggregate dashboard panels), and **Scenes 1 & 7** stay above live CoinGecko aggregate panels.
   - Confirm CoinGecko & GeckoTerminal attribution remains clearly visible and zero raw observations, base58 pool IDs, or credentials appear on screen.
4. **Confirm Budget & Safeguards:**
   - Current cumulative estimated spend: **`~$1.2892 / $10.00`** (`~87%` headroom remaining).
   - Incremental Dec 13 Marin refresh estimate: **`~$0.15–$0.35`** (unchanged Scenes 1, 2, 7 hit the verified SHA-256 cache at `$0.00`; only scenes whose dated numbers change re-synthesize and re-verify).

---

## 3. Execution Sequence (Owner-Initiated on December 13, 2026)

```sh
cd /Users/hmarquardt/dead-reckoning-video/video

# 1. Verify closed-loop verifier & locked Marin/Mix C config tests
npm run test:verifier

# 2. Confirm production /proof-of-signal shows all 5 distinct authoritative model names
curl -s https://deadreckoning.elasticbanana.com/proof-of-signal | grep -E "Claude|Gemini|GPT|DeepSeek|Grok|Llama|Qwen" | head -n 10

# 3. Full atomic refresh against one fresh evidence lock:
#    evidence:lock -> closed-loop verified Marin TTS -> authorized 1920x1080 capture ->
#    7-scene dynamic D-Dorian underscore -> Mix C (-14 LUFS) master -> Remotion render -> QA
npm run refresh:final
```

---

## 4. Post-Render Verification Gates (Before Publishing)

1. **Runtime Window:** Confirm `video/out/qa-report.json` reports total duration inside **`165–170 s`** (strictly `< 180.0 s`) at Marin's natural `1.0x` speaking pace (never artificially sped up).
2. **Closed-Loop Narration Verification:** Confirm `scene-manifest.json` reports `narration_verification.all_passed == true`, `closing_tagline_verified == true`, `0.0000` WER across all 7 scenes, and recorded `accepted_audio_sha256` hashes.
3. **Audio Loudness:** Confirm `mix_c_plus7db` final MP4 measures `~-14.0 LUFS` (`-15.5` to `-12.5 LUFS`) and True Peak `<= -1.0 dBTP`.
4. **Synchronized Metadata Refresh:** Update `video/SCRIPT.md`, `video/STORYBOARD.md`, `video/YOUTUBE_DESCRIPTION.md` (preserving AI-narration disclosure for Marin `gpt-realtime-2.1` + verified Devnet Explorer link), `video/RIGHTS_AND_GOVERNANCE.md`, and `video/AUDIO_PRODUCTION.md` to match the December 13 `evidence-lock-manifest.json`.
5. **Security & Isolation:** Run `python3 ops/scan.py` (must report `0` findings) and perform full owner playback inspection of `video/out/dead-reckoning-demo.mp4` before publishing.
