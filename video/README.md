# Dead Reckoning — Automated Demo Video Production Pipeline

This isolated production pipeline (branch `feat/hackathon-video-production`, directory `video/`) builds the submission-ready `1920×1080`, `30 fps` H.264/AAC demo video for the **CoinGecko × Superteam Long Tail Solana Hackathon** without modifying production application code.

## Prerequisites

- **Node.js 22+** (Remotion bundler & renderer)
- **Python 3.10+** with `playwright` (`chromium` installed)
- **FFmpeg & FFprobe** (`brew install ffmpeg`)
- **TTS credential:** `OPENAI_API_KEY` in shell environment (active narrator: OpenAI `gpt-4o-mini-tts`, voice **`cedar`**)

## Anti-Contradiction Evidence-Lock Workflow

To prevent fresh browser footage from silently contradicting older narration, captions, or thumbnail figures, every build is gated by `scripts/evidence_lock.py`:

- **`npm run evidence:lock`** fetches live `/api/snapshot`, `/api/receipts`, and `/api/editions` from `https://deadreckoning.elasticbanana.com`, independently verifies the featured Solana Devnet receipt against `https://api.devnet.solana.com` (`commitment: "finalized"`), writes `evidence-lock-manifest.json`, and updates `scenes.json` spoken text, callouts, and thumbnail inputs atomically.
- **`npm run evidence:check`** runs fail-closed inside `npm run build:video` and `npm run qa` to verify that `scenes.json`, `capture-manifest.json`, `scene-manifest.json`, and `evidence-lock-manifest.json` all match the exact same snapshot ID, verified receipt signature, and narrated text.

## Final-Cut Refresh Commands (December 13 or 14, 2026)

To refresh live evidence, Cedar narration, browser footage, captions, thumbnail, and final MP4 consistently before the December 15 submission deadline:

```sh
cd /Users/hmarquardt/dead-reckoning-video/video
npm ci

# Optional: archive previous cut before overwriting
mkdir -p out/archive
cp -p out/dead-reckoning-demo.mp4 out/archive/dead-reckoning-demo-prev.mp4

# Full atomic refresh: lock live snapshot + verify Devnet RPC + Cedar TTS +
# fresh 1920x1080 captures + underscore + -14 LUFS master + Remotion render + QA
npm run refresh:final
```

Estimated incremental OpenAI TTS cost for a December 13/14 refresh: **~$0.02–$0.04** (only scenes whose dated numbers changed re-synthesize; unchanged scenes hit `cache/tts/` at `$0.00`).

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
| Final Cedar demo video (`1920×1080`, `30 fps`, H.264/AAC) | `video/out/dead-reckoning-demo.mp4` | Gitignored |
| Protected Cedar v2 baseline archive | `video/out/archive/cedar-v2-2026-12-08/` | Gitignored |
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
| Bake-Off v2 technical report | `video/NARRATION_BAKEOFF_V2.md` | Tracked |
| Audio production & rights reports | `video/AUDIO_PRODUCTION.md`, `video/RIGHTS_AND_GOVERNANCE.md` | Tracked |
