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

## Switching Narrator or Dropping In Human Recordings

- **Human voice drop-in:** place `scene-01.wav` … `scene-07.wav` in `video/human-voice/`, set `"active_provider": "human"` in `video/narration.config.json`, and run `npm run tts && npm run music && npm run master && npm run render && npm run qa`.
- **Provider switch:** edit `active_provider` in `video/narration.config.json` (`openai`, `elevenlabs`, `xai`, `macos`, `human`).

## Key Deliverables

| Artifact | Path | Tracked in Git? |
| --- | --- | --- |
| Final Cedar demo video (`1920×1080`, `30 fps`, H.264/AAC) | `video/out/dead-reckoning-demo.mp4` | Gitignored |
| Archived Onyx v1 cut (for owner comparison) | `video/out/archive/dead-reckoning-demo-onyx-v1.mp4` | Gitignored |
| Clean mastered Cedar narration (`-14 LUFS`) | `video/out/narration.wav` | Gitignored |
| Evidence-synced YouTube thumbnail (`1280×720` PNG) | `video/out/youtube-thumbnail.png` | Gitignored |
| 5 voice auditions | `video/out/auditions/*.wav` | Gitignored |
| Evidence-lock manifest | `video/evidence-lock-manifest.json` | Tracked |
| Synchronized captions | `video/captions.srt` | Tracked |
| Screenplay & storyboard | `video/SCRIPT.md`, `video/STORYBOARD.md` | Tracked |
| Scene & capture manifests | `video/scene-manifest.json`, `video/capture-manifest.json` | Tracked |
| YouTube description (with AI narration disclosure) | `video/YOUTUBE_DESCRIPTION.md` | Tracked |
| Audio production & rights reports | `video/AUDIO_PRODUCTION.md`, `video/RIGHTS_AND_GOVERNANCE.md` | Tracked |
