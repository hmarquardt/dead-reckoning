# Dead Reckoning — Automated Demo Video Production Pipeline

This isolated production pipeline (branch `feat/hackathon-video-production`, directory `video/`) builds the submission-ready 1920×1080, 30 fps H.264/AAC demo video for the **CoinGecko × Superteam Long Tail Solana Hackathon** without modifying any production application code, methodology, schedules, or deployment configuration.

## Prerequisites

- **Node.js 22+** (Remotion bundler & renderer)
- **Python 3.10+** with `playwright` (`chromium` installed)
- **FFmpeg & FFprobe** (`brew install ffmpeg`)
- **TTS credential** (default `OPENAI_API_KEY` in shell environment; or switch to `elevenlabs`, `xai`, `macos`, or `human` in `narration.config.json`)

## One-Command Repeatable Build

```sh
cd video
npm ci
npm run build:video
```

This executes the complete 6-stage pipeline in sequence:

1. `npm run tts` — Synthesizes per-scene narration (`scripts/tts_engine.py --render`) using SHA-256 content-hash caching (`cache/tts/`) and fail-closed budget enforcement (`$10.00` cap). Repeat runs with unchanged text incur **$0.00**.
2. `npm run capture` — Captures genuine 1920×1080 dark-mode production browser footage of `https://deadreckoning.elasticbanana.com` and a live verified Solana Devnet receipt on `https://explorer.solana.com` (`scripts/capture_site.py`), writing `capture-manifest.json`.
3. `npm run music` — Synthesizes the original D-Dorian documentary ambient underscore (`scripts/generate_underscore.py`, MIT / CC0).
4. `npm run master` — Conditions voice narration, exports `out/narration.wav`, sidechain-ducks the underscore, runs two-pass EBU R128 loudness normalization (`-14.0 LUFS`, `<= -1.5 dBTP`), and writes `captions.srt` and `scene-manifest.json` (`scripts/master_audio.py`).
5. `npm run render` — Renders the 1920×1080 30 fps Remotion composition + 1280×720 `out/youtube-thumbnail.png` and muxes H.264 + 192 kbps AAC with `+faststart` (`scripts/render_video.mjs`).
6. `npm run qa` — Verifies resolution, fps, codecs, duration (`< 180 s`), loudness (`-14 LUFS`, `<= -1 dBTP`), zero secrets, and extracts 2 inspection PNG frames per scene (`scripts/qa_verify.py`).

## Replacing Narration (Provider Switch or Human Voice Recording)

No pipeline code changes are required to switch narration sources:

- **Switch OpenAI voice** (e.g., `onyx` → `cedar` or `sage`): edit `providers.openai.voice` in `video/narration.config.json` and re-run `npm run tts && npm run music && npm run master && npm run render && npm run qa`.
- **Switch to ElevenLabs or xAI:** export `ELEVENLABS_API_KEY` or `XAI_API_KEY`, set `"active_provider": "elevenlabs"` (or `"xai"`) in `video/narration.config.json`, and run the same command.
- **Drop in a human voice recording:** place per-scene WAV recordings (`scene-01.wav` … `scene-07.wav`) in `video/human-voice/`, set `"active_provider": "human"` in `video/narration.config.json`, and re-run `npm run tts && npm run music && npm run master && npm run render && npm run qa`. All scene durations, captions, underscore length, and visual pacing automatically re-synchronize to the human timing.
- **Free offline timing test:** set `"active_provider": "macos"` to use local macOS `say` at `$0.00`.

## Deliverables

| Artifact | Location | Tracked in Git? |
| --- | --- | --- |
| Rendered demo video (`1920×1080`, 30 fps, H.264/AAC) | `video/out/dead-reckoning-demo.mp4` | Gitignored (large media) |
| Mastered clean voice track (`-14 LUFS`, `-1.5 dBTP`) | `video/out/narration.wav` | Gitignored (large media) |
| YouTube thumbnail (`1280×720` PNG) | `video/out/youtube-thumbnail.png` | Gitignored (large media) |
| 5 comparative voice auditions | `video/out/auditions/*.wav` | Gitignored (large media) |
| Synchronized captions | `video/captions.srt` (& `video/out/captions.srt`) | Tracked |
| Narration screenplay | `video/SCRIPT.md` | Tracked |
| Visual storyboard | `video/STORYBOARD.md` | Tracked |
| Scene timing & metadata manifest | `video/scene-manifest.json` | Tracked |
| Timestamped browser capture manifest | `video/capture-manifest.json` | Tracked |
| YouTube upload description & chapters | `video/YOUTUBE_DESCRIPTION.md` | Tracked |
| Audio production & expenditure report | `video/AUDIO_PRODUCTION.md` | Tracked |
| Submission requirements audit | `video/SUBMISSION_AUDIT.md` | Tracked |
