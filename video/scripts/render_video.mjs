#!/usr/bin/env node
/**
 * Render Dead Reckoning hackathon demo video (1920x1080, 30 fps, H.264, AAC, web-optimized MP4)
 * and YouTube thumbnail (1280x720 PNG) via Remotion + FFmpeg.
 */

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { bundle } from "@remotion/bundler";
import { renderMedia, renderStill, selectComposition } from "@remotion/renderer";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIDEO_ROOT = path.resolve(__dirname, "..");
const ENTRY = path.join(VIDEO_ROOT, "remotion", "src", "index.tsx");
const MANIFEST_PATH = path.join(VIDEO_ROOT, "scene-manifest.json");
const LOCK_PATH = path.join(VIDEO_ROOT, "evidence-lock-manifest.json");
const OUT_DIR = path.join(VIDEO_ROOT, "out");
const RAW_VIDEO_MP4 = path.join(VIDEO_ROOT, "cache", "remotion-video-only.mp4");
const MASTER_MIX_WAV = path.join(VIDEO_ROOT, "cache", "master-mix.wav");
const FINAL_MP4 = path.join(OUT_DIR, "dead-reckoning-demo.mp4");
const THUMB_PNG = path.join(OUT_DIR, "youtube-thumbnail.png");

function findBrowserExecutable() {
  if (process.env.REMOTION_BROWSER_EXECUTABLE) {
    return process.env.REMOTION_BROWSER_EXECUTABLE;
  }
  const home = process.env.HOME || "";
  const pwCache = path.join(home, "Library", "Caches", "ms-playwright");
  if (fs.existsSync(pwCache)) {
    const dirs = fs
      .readdirSync(pwCache)
      .filter((d) => d.startsWith("chromium-"))
      .sort()
      .reverse();
    for (const d of dirs) {
      for (const rel of [
        "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
        "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
      ]) {
        const candidate = path.join(pwCache, d, rel);
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  const sysChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  if (fs.existsSync(sysChrome)) return sysChrome;
  return undefined;
}

async function main() {
  if (!fs.existsSync(MANIFEST_PATH)) {
    throw new Error(`Missing ${MANIFEST_PATH}. Run npm run master first.`);
  }
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf-8"));
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const browserExecutable = findBrowserExecutable();
  const browserOpts = browserExecutable
    ? { browserExecutable, chromeMode: "chrome-for-testing" }
    : {};
  if (browserExecutable) {
    console.log(`[render] Using local Chromium: ${browserExecutable}`);
  }

  console.log(
    `[render] Bundling Remotion composition (${manifest.total_frames} frames = ${manifest.total_duration_s}s @ ${manifest.fps} fps)...`
  );
  // Prepare a clean Remotion publicDir containing only captures (avoid copying node_modules!)
  const publicDir = path.join(VIDEO_ROOT, "cache", "remotion-public");
  const publicCaptures = path.join(publicDir, "captures");
  fs.mkdirSync(publicDir, { recursive: true });
  if (fs.existsSync(publicCaptures)) {
    fs.rmSync(publicCaptures, { recursive: true, force: true });
  }
  fs.symlinkSync(path.join(VIDEO_ROOT, "captures"), publicCaptures, "dir");

  const serveUrl = await bundle({
    entryPoint: ENTRY,
    publicDir,
  });

  // 1. Render YouTube thumbnail (1280x720 PNG) synced to evidence-lock-manifest.json
  let thumbProps = {
    asOfDate: "2026-12-08",
    discoveryFramePools: 2037,
    monitoredPools: 60,
    archivedRows: 54420,
    recordedGaps: 0,
    forecastsIssued: 30386,
    verifiedReceipts: 237,
  };
  if (fs.existsSync(LOCK_PATH)) {
    const lock = JSON.parse(fs.readFileSync(LOCK_PATH, "utf-8"));
    const cg = lock.narrated_metrics.coingecko_licensed_lane;
    const ind = lock.narrated_metrics.independent_solana_lane;
    thumbProps = {
      asOfDate: lock.as_of_date,
      discoveryFramePools: cg.discovery_frame_pools_24h,
      monitoredPools: cg.monitored_cohort_pools,
      archivedRows: cg.archived_observations_total,
      recordedGaps: cg.recorded_gaps_24h,
      forecastsIssued: ind.proof_of_signal_forecasts_issued,
      verifiedReceipts: ind.devnet_verified_total,
    };
  }
  const thumbComp = await selectComposition({
    serveUrl,
    id: "YoutubeThumbnail",
    inputProps: thumbProps,
    ...browserOpts,
  });
  await renderStill({
    composition: thumbComp,
    serveUrl,
    output: THUMB_PNG,
    imageFormat: "png",
    inputProps: thumbProps,
    ...browserOpts,
  });
  console.log(`[render] Rendered thumbnail (as of ${thumbProps.asOfDate}) -> ${THUMB_PNG}`);

  // 2. Render 1920x1080 30fps H.264 video stream via Remotion
  const demoComp = await selectComposition({
    serveUrl,
    id: "DeadReckoningDemo",
    inputProps: { manifest },
    ...browserOpts,
  });

  let lastLoggedPct = -10;
  await renderMedia({
    composition: demoComp,
    serveUrl,
    codec: "h264",
    crf: 18,
    pixelFormat: "yuv420p",
    muted: true,
    outputLocation: RAW_VIDEO_MP4,
    inputProps: { manifest },
    concurrency: 4,
    ...browserOpts,
    onProgress: ({ progress }) => {
      const pct = Math.floor(progress * 100);
      if (pct >= lastLoggedPct + 10) {
        lastLoggedPct = pct;
        console.log(`[render] Video frames: ${pct}%`);
      }
    },
  });

  // 3. Encode universal broadcast-safe H.264 (yuv420p / bt709) + 192k AAC master (+faststart)
  console.log(`[render] Encoding universal yuv420p H.264 + 192k AAC broadcast master -> ${FINAL_MP4}`);
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-hide_banner",
      "-i",
      RAW_VIDEO_MP4,
      "-i",
      MASTER_MIX_WAV,
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
      "-vf",
      "scale=in_range=full:out_range=tv,format=yuv420p",
      "-c:v",
      "libx264",
      "-profile:v",
      "high",
      "-level:v",
      "4.1",
      "-crf",
      "18",
      "-preset",
      "medium",
      "-pix_fmt",
      "yuv420p",
      "-color_range",
      "tv",
      "-colorspace",
      "bt709",
      "-color_primaries",
      "bt709",
      "-color_trc",
      "bt709",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-movflags",
      "+faststart",
      "-shortest",
      FINAL_MP4,
    ],
    { stdio: "inherit" }
  );

  console.log(`[render] Final web-optimized MP4 ready: ${FINAL_MP4}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
