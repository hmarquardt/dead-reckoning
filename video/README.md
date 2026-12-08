# Dead Reckoning — Automated Demo Video Production Pipeline

This isolated production pipeline (branch `feat/hackathon-video-production`, directory `video/`) builds the submission-ready `1920×1080`, `30 fps` H.264/AAC demo video for the **CoinGecko × Superteam Long Tail Solana Hackathon** without modifying production application code.

## Prerequisites

- **Node.js 22+** (Remotion bundler & renderer)
- **Python 3.10+** with `playwright` (`chromium` installed)
- **FFmpeg & FFprobe** (`brew install ffmpeg`)
- **TTS & Soundtrack Configuration (Creative Freeze Locked `2026-12-08`):**
  - **Owner-approved narrator:** OpenAI `openai_realtime` / `gpt-realtime-2.1` / **`marin`** (`speed: 1.0`, closed-loop `whisper-1` verified; requires `OPENAI_API_KEY`)
  - **Owner-approved soundtrack mix:** **`mix_c_plus7db`** (7-scene dynamic D-Dorian, `+7.0 dB` base gain vs. control, `2.2:1` gentle ducking, `-14.0 LUFS` / `-1.5 dBTP`)
  - **Hackathon fallback narrator:** `openai` / `gpt-4o-mini-tts-2025-12-15` / **`cedar`** (`npm run tts:fallback:cedar`)
  - **Development frozen until December 13, 2026 owner-initiated final evidence refresh** — see `video/DEC13_REFRESH_RUNBOOK.md`.

## Anti-Contradiction Evidence-Lock & Closed-Loop Narration Verification

To prevent fresh browser footage from silently contradicting narration — and to prevent conversational TTS drift — every production build is gated by two fail-closed checks:

- **`npm run evidence:lock` / `npm run evidence:check`** (`scripts/evidence_lock.py`): locks live `/api/snapshot`, `/api/receipts`, and `/api/editions` from `https://deadreckoning.elasticbanana.com`, independently verifies the featured Solana Devnet receipt against `https://api.devnet.solana.com` (`commitment: "finalized"`), updates `scenes.json` atomically, and enforces exact manifest consistency.
- **Closed-loop STT verification** (`scripts/narration_verifier.py` + `scripts/tts_engine.py`): transcribes every rendered scene WAV independently with `whisper-1` (never trusting the synthesis model's self-reported transcript), rejects omissions, insertions, substitutions, unauthorized commentary, and consequential pronunciation slips, explicitly checks technical terms, numerical findings, and both closing tagline sentences, retries failed scenes selectively (max 3 attempts before halting for manual review), caches **only** accepted audio with SHA-256 checks, and records full verification results/retries/costs/hashes in `scene-manifest.json`. Run `npm run test:verifier` to verify the test suite locally.

## Final-Cut Refresh Commands (Owner-Initiated December 13 or 14, 2026)

To refresh live evidence, verified Marin narration, browser footage, captions, thumbnail, and final MP4 consistently before the December 15 submission deadline:

```sh
cd /Users/hmarquardt/dead-reckoning-video/video
npm ci
npm run test:verifier

# Optional: archive previous cut before overwriting (Cedar v2 is already archived in out/archive/cedar-v2-2026-12-08/)
mkdir -p out/archive
cp -p out/dead-reckoning-demo.mp4 out/archive/dead-reckoning-demo-prev.mp4

# Full atomic refresh: lock live snapshot + verify Devnet RPC + closed-loop verified Marin TTS +
# fresh 1920x1080 captures + underscore + -14 LUFS master + Remotion render + QA
npm run refresh:final
```

Estimated incremental OpenAI TTS + Whisper STT cost for a December 13/14 refresh with Marin: **~$0.15–$0.35** (unchanged verified scenes — Scenes 1, 2, 7 — hit `cache/tts/` at `$0.00`; only scenes whose dated numbers changed re-synthesize and re-verify).

If Marin ever hits the 3-attempt manual-review gate on a tight deadline, invoke the pinned **Candidate B Cedar fallback** (`gpt-4o-mini-tts-2025-12-15` / `cedar`):

```sh
npm run tts:fallback:cedar && npm run music && npm run master && npm run render && npm run qa
```

## Non-Destructive Marin Preview & Soundtrack Mix Auditions

All creative selections (`marin` + `mix_c_plus7db`) are locked in `video/narration.config.json`; no further voice or soundtrack auditions are required. The December 8 verified Marin narration and Mix C preview remain preserved under `video/out/marin-preview/`, and the December 8 Cedar fallback video remains preserved under `video/out/archive/cedar-v2-2026-12-08/` and `video/out/dead-reckoning-demo.mp4`. Follow `video/DEC13_REFRESH_RUNBOOK.md` when initiating the December 13 final evidence refresh.

## Rebuilding Without Changing Locked Evidence

```sh
cd /Users/hmarquardt/dead-reckoning-video/video
npm run build:video
```

## Blind Narration Bake-Off v2

To run or extend the randomized blind narration bake-off (without altering the protected Cedar v2 production video or `narration.config.json` default):

```sh
cd /Users/hmarquardt/dead-reckoning-video/video
npm run bakeoff:v2
```

This generates loudness-matched (`-14.0 LUFS`) blind audition WAVs (`candidate-A.wav`…), clean and underscore-mixed blind reels, Whisper STT alignment metrics, and a separate answer key under `video/out/auditions-v2/`. If `GEMINI_API_KEY` (Paid Tier) is exported in the shell, Google `gemini-3.8-flash-tts` (`Charon` and `Orus`) is included automatically. See `video/NARRATION_BAKEOFF_V2.md` for full technical findings.

## Switching Narrator or Dropping In Human Recordings

- **Protected Baseline Archive:** The verified Cedar v2 cut (`166.05 s`) is archived intact in `video/out/archive/cedar-v2-2026-12-08/` before any narrator switch.
- **Human voice drop-in:** place `scene-01.wav` … `scene-07.wav` in `video/human-voice/`, set `"active_provider": "human"` in `video/narration.config.json`, and run `npm run tts && npm run music && npm run master && npm run render && npm run qa`.
- **Provider switch:** after choosing a narrator from the blind bake-off, update `active_provider` (and `model`/`voice` if needed) in `video/narration.config.json` (`openai`, `openai_audio`, `openai_realtime`, `gemini_tts`, `macos`, `human`), then run `npm run tts && npm run music && npm run master && npm run render && npm run qa`.

## Key Deliverables

| Artifact | Path | Tracked in Git? |
| --- | --- | --- |
| Final Cedar demo video (`1920×1080`, `30 fps`, H.264/AAC, preserved) | `video/out/dead-reckoning-demo.mp4` | Gitignored |
| Protected Cedar v2 baseline archive | `video/out/archive/cedar-v2-2026-12-08/` | Gitignored |
| Verified Marin preview track, underscore mix & manifest | `video/out/marin-preview/` | Gitignored |
| Archived Onyx v1 cut (for owner comparison) | `video/out/archive/dead-reckoning-demo-onyx-v1.mp4` | Gitignored |
| Clean mastered Cedar narration (`-14 LUFS`) | `video/out/narration.wav` | Gitignored |
| Evidence-synced YouTube thumbnail (`1280×720` PNG) | `video/out/youtube-thumbnail.png` | Gitignored |
| Blind Bake-Off v2 WAVs, reels & answer key | `video/out/auditions-v2/` | Gitignored |
| Phase 3 initial auditions | `video/out/auditions/*.wav` | Gitignored |
| Evidence-lock manifest | `video/evidence-lock-manifest.json` | Tracked |
| Synchronized captions | `video/captions.srt` | Tracked |
| Screenplay & storyboard | `video/SCRIPT.md`, `video/STORYBOARD.md` | Tracked |
| Scene & capture manifests | `video/scene-manifest.json`, `video/capture-manifest.json` | Tracked |
| YouTube description (with AI narration disclosure) | `video/YOUTUBE_DESCRIPTION.md` | Tracked |
| December 13 final refresh runbook | `video/DEC13_REFRESH_RUNBOOK.md` | Tracked |
| Bake-Off v2 technical report | `video/NARRATION_BAKEOFF_V2.md` | Tracked |
| Audio production & rights reports | `video/AUDIO_PRODUCTION.md`, `video/RIGHTS_AND_GOVERNANCE.md` | Tracked |
