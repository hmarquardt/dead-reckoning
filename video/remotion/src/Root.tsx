import React from "react";
import { Composition, Still } from "remotion";
import { DemoVideo, SceneManifest } from "./DemoVideo";
import { YoutubeThumbnail } from "./Thumbnail";

export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="DeadReckoningDemo"
        component={DemoVideo}
        durationInFrames={5070}
        fps={30}
        width={1920}
        height={1080}
        calculateMetadata={({ props }) => {
          const manifest = (props as { manifest: SceneManifest }).manifest;
          return {
            durationInFrames: manifest.total_frames,
            fps: manifest.fps,
            width: manifest.width,
            height: manifest.height,
          };
        }}
        defaultProps={{
          manifest: {
            project: "Dead Reckoning",
            subtitle: "The Solana Market Ecology Observatory",
            tagline: "Every token has a life expectancy. Every prediction has a receipt.",
            production_url: "https://deadreckoning.elasticbanana.com",
            repository_url: "https://github.com/hmarquardt/dead-reckoning",
            hackathon: "CoinGecko × Superteam Long Tail Solana Hackathon",
            track: "Long Tail: Analytics, Data & Media with CoinGecko Data",
            fps: 30,
            width: 1920,
            height: 1080,
            total_frames: 5070,
            total_duration_s: 169,
            scenes: [],
          },
        }}
      />
      <Still
        id="YoutubeThumbnail"
        component={YoutubeThumbnail}
        width={1280}
        height={720}
        defaultProps={{
          asOfDate: "2026-12-08",
          discoveryFramePools: 2037,
          monitoredPools: 60,
          archivedRows: 54420,
          recordedGaps: 0,
          forecastsIssued: 30386,
          verifiedReceipts: 237,
        }}
      />
    </>
  );
};
