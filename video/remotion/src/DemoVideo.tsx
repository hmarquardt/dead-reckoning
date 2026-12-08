import React from "react";
import {
  AbsoluteFill,
  OffthreadVideo,
  Sequence,
  interpolate,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";

export interface CaptionCue {
  start_s: number;
  end_s: number;
  text: string;
}

export interface LowerThirdData {
  kicker: string;
  title: string;
  detail: string;
}

export interface CalloutData {
  show_from_pct: number;
  show_to_pct: number;
  label: string;
  text: string;
}

export interface SceneItem {
  id: string;
  index: number;
  title: string;
  chapter: string;
  start_s: number;
  end_s: number;
  duration_s: number;
  start_frame: number;
  duration_frames: number;
  capture_clip: string;
  lower_third: LowerThirdData | null;
  attribution_badge: string;
  callout: CalloutData | null;
  captions: CaptionCue[];
}

export interface SceneManifest {
  project: string;
  subtitle: string;
  tagline: string;
  production_url: string;
  repository_url: string;
  hackathon: string;
  track: string;
  fps: number;
  width: number;
  height: number;
  total_frames: number;
  total_duration_s: number;
  scenes: SceneItem[];
}

const COLORS = {
  bgCanvas: "#090f14",
  bgSurface: "rgba(15, 24, 32, 0.90)",
  bgElevated: "rgba(20, 33, 44, 0.92)",
  textPrimary: "#eef2f6",
  textSecondary: "#a4b3c2",
  teal: "#14b8a6",
  amber: "#f59e0b",
  slate: "#94a3b8",
  border: "rgba(148, 163, 184, 0.24)",
};

const FONT_SANS =
  '"IBM Plex Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
const FONT_MONO =
  '"IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, monospace';

const OpeningTitleVeil: React.FC<{ localFrame: number; fps: number }> = ({
  localFrame,
  fps,
}) => {
  const veilEnd = Math.round(fps * 3.1);
  if (localFrame > veilEnd + 15) return null;

  const opacity = interpolate(
    localFrame,
    [0, 12, Math.round(fps * 2.2), veilEnd],
    [0.97, 0.95, 0.93, 0],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" }
  );
  const yShift = interpolate(localFrame, [0, 22], [14, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  return (
    <AbsoluteFill
      style={{
        background:
          "radial-gradient(circle at 30% 35%, rgba(20, 33, 44, 0.94), rgba(9, 15, 20, 0.98))",
        opacity,
        justifyContent: "center",
        alignItems: "center",
        padding: 96,
      }}
    >
      <div
        style={{
          maxWidth: 1180,
          width: "100%",
          transform: `translateY(${yShift}px)`,
          borderLeft: `4px solid ${COLORS.teal}`,
          paddingLeft: 44,
        }}
      >
        <div
          style={{
            fontFamily: FONT_MONO,
            fontSize: 19,
            letterSpacing: "0.22em",
            color: COLORS.teal,
            marginBottom: 18,
            fontWeight: 600,
          }}
        >
          ELASTIC BANANA / RESEARCH
        </div>
        <div
          style={{
            fontFamily: FONT_SANS,
            fontSize: 82,
            fontWeight: 700,
            color: COLORS.textPrimary,
            letterSpacing: "-0.025em",
            lineHeight: 1.05,
            marginBottom: 18,
          }}
        >
          DEAD RECKONING
        </div>
        <div
          style={{
            fontFamily: FONT_SANS,
            fontSize: 32,
            fontWeight: 400,
            color: COLORS.textSecondary,
            marginBottom: 30,
          }}
        >
          The Solana Market Ecology Observatory
        </div>
        <div
          style={{
            fontFamily: FONT_SANS,
            fontSize: 25,
            fontStyle: "italic",
            color: COLORS.textPrimary,
            opacity: 0.92,
            borderTop: `1px solid ${COLORS.border}`,
            paddingTop: 22,
          }}
        >
          “Every token has a life expectancy. Every prediction has a receipt.”
        </div>
      </div>
    </AbsoluteFill>
  );
};

const ClosingCard: React.FC<{
  localFrame: number;
  durationFrames: number;
  manifest: SceneManifest;
}> = ({ localFrame, durationFrames, manifest }) => {
  const fadeIn = interpolate(localFrame, [0, 24], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const yShift = interpolate(localFrame, [0, 28], [16, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const fadeOut = interpolate(
    localFrame,
    [durationFrames - 16, durationFrames],
    [1, 0.92],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" }
  );

  return (
    <AbsoluteFill
      style={{
        background:
          "linear-gradient(155deg, rgba(9, 15, 20, 0.93) 0%, rgba(15, 24, 32, 0.96) 60%, rgba(9, 15, 20, 0.98) 100%)",
        opacity: fadeIn * fadeOut,
        justifyContent: "center",
        alignItems: "center",
        padding: "72px 110px",
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: 1320,
          transform: `translateY(${yShift}px)`,
        }}
      >
        <div
          style={{
            fontFamily: FONT_MONO,
            fontSize: 18,
            letterSpacing: "0.22em",
            color: COLORS.teal,
            marginBottom: 16,
            fontWeight: 600,
          }}
        >
          ELASTIC BANANA / RESEARCH · OPEN-SOURCE OBSERVATORY
        </div>
        <div
          style={{
            fontFamily: FONT_SANS,
            fontSize: 76,
            fontWeight: 700,
            color: COLORS.textPrimary,
            letterSpacing: "-0.025em",
            lineHeight: 1.06,
            marginBottom: 20,
          }}
        >
          DEAD RECKONING
        </div>
        <div
          style={{
            fontFamily: FONT_SANS,
            fontSize: 30,
            color: COLORS.textPrimary,
            opacity: 0.95,
            marginBottom: 42,
            borderLeft: `4px solid ${COLORS.teal}`,
            paddingLeft: 24,
          }}
        >
          Every token has a life expectancy. Every prediction has a receipt.
        </div>

        <div
          style={{
            display: "flex",
            gap: 24,
            marginBottom: 38,
          }}
        >
          <div
            style={{
              flex: 1,
              background: COLORS.bgElevated,
              border: `1px solid ${COLORS.border}`,
              borderRadius: 10,
              padding: "22px 26px",
            }}
          >
            <div
              style={{
                fontFamily: FONT_MONO,
                fontSize: 14,
                letterSpacing: "0.14em",
                color: COLORS.teal,
                marginBottom: 8,
              }}
            >
              LIVE PRODUCTION OBSERVATORY
            </div>
            <div
              style={{
                fontFamily: FONT_MONO,
                fontSize: 23,
                color: COLORS.textPrimary,
                fontWeight: 600,
              }}
            >
              deadreckoning.elasticbanana.com
            </div>
          </div>

          <div
            style={{
              flex: 1,
              background: COLORS.bgElevated,
              border: `1px solid ${COLORS.border}`,
              borderRadius: 10,
              padding: "22px 26px",
            }}
          >
            <div
              style={{
                fontFamily: FONT_MONO,
                fontSize: 14,
                letterSpacing: "0.14em",
                color: COLORS.teal,
                marginBottom: 8,
              }}
            >
              OPEN-SOURCE CODE &amp; METHODOLOGY
            </div>
            <div
              style={{
                fontFamily: FONT_MONO,
                fontSize: 23,
                color: COLORS.textPrimary,
                fontWeight: 600,
              }}
            >
              github.com/hmarquardt/dead-reckoning
            </div>
          </div>
        </div>

        <div
          style={{
            borderTop: `1px solid ${COLORS.border}`,
            paddingTop: 18,
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            fontFamily: FONT_MONO,
            fontSize: 15,
            color: COLORS.textSecondary,
          }}
        >
          <span>
            Data by CoinGecko API · Powered by CoinGecko · On-chain data provided
            by GeckoTerminal
          </span>
          <span style={{ color: COLORS.slate }}>
            {manifest.hackathon} · Independent Entry
          </span>
        </div>
      </div>
    </AbsoluteFill>
  );
};

const SceneView: React.FC<{
  scene: SceneItem;
  manifest: SceneManifest;
}> = ({ scene, manifest }) => {
  const localFrame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const dur = scene.duration_frames;
  const progress = localFrame / Math.max(1, dur);

  // Clean cross-dissolve at scene edges (10 frames)
  const sceneOpacity = interpolate(
    localFrame,
    [0, 10, dur - 10, dur],
    [0, 1, 1, 0],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" }
  );

  // Lower-third timing: visible from 0.6s to 7.8s (after opening veil in scene 1)
  const ltStart = scene.index === 1 ? Math.round(fps * 3.3) : Math.round(fps * 0.5);
  const ltEnd = ltStart + Math.round(fps * 6.8);
  const ltOpacity = scene.lower_third
    ? interpolate(
        localFrame,
        [ltStart, ltStart + 14, ltEnd - 14, ltEnd],
        [0, 1, 1, 0],
        { extrapolateLeft: "clamp", extrapolateRight: "clamp" }
      )
    : 0;
  const ltSlide = interpolate(localFrame, [ltStart, ltStart + 16], [-18, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  // Contextual callout timing (top-right, never blocking main content)
  let calloutOpacity = 0;
  if (scene.callout) {
    const cStart = Math.round(dur * scene.callout.show_from_pct);
    const cEnd = Math.round(dur * scene.callout.show_to_pct);
    calloutOpacity = interpolate(
      localFrame,
      [cStart, cStart + 14, cEnd - 14, cEnd],
      [0, 1, 1, 0],
      { extrapolateLeft: "clamp", extrapolateRight: "clamp" }
    );
  }

  return (
    <AbsoluteFill style={{ backgroundColor: COLORS.bgCanvas, opacity: sceneOpacity }}>
      {/* Genuine 1920x1080 live production browser footage */}
      <AbsoluteFill>
        <OffthreadVideo
          src={staticFile(`captures/${scene.capture_clip}`)}
          muted
          style={{
            width: "100%",
            height: "100%",
            objectFit: "cover",
          }}
        />
      </AbsoluteFill>

      {/* Subtle bottom vignette solely for crisp caption & lower-third legibility */}
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 0,
          height: 220,
          background:
            "linear-gradient(to top, rgba(9, 15, 20, 0.84) 0%, rgba(9, 15, 20, 0.35) 55%, rgba(9, 15, 20, 0) 100%)",
          pointerEvents: "none",
        }}
      />

      {/* Top-right compact chapter badge (non-closing scenes) */}
      {scene.index < 7 && (
        <div
          style={{
            position: "absolute",
            top: 22,
            right: 28,
            display: "flex",
            alignItems: "center",
            gap: 10,
            background: "rgba(9, 15, 20, 0.86)",
            border: `1px solid ${COLORS.border}`,
            borderRadius: 6,
            padding: "7px 14px",
            fontFamily: FONT_MONO,
            fontSize: 13,
            letterSpacing: "0.08em",
            color: COLORS.textPrimary,
          }}
        >
          <span
            style={{
              width: 8,
              height: 8,
              borderRadius: "50%",
              backgroundColor: COLORS.teal,
              display: "inline-block",
            }}
          />
          <span style={{ color: COLORS.teal, fontWeight: 600 }}>
            {scene.chapter}
          </span>
          <span style={{ color: COLORS.slate }}>· LIVE PRODUCTION</span>
        </div>
      )}

      {/* Contextual analytical highlight callout (top-right under chapter badge) */}
      {scene.callout && calloutOpacity > 0.01 && (
        <div
          style={{
            position: "absolute",
            top: 72,
            right: 28,
            maxWidth: 460,
            background: "rgba(15, 24, 32, 0.93)",
            border: `1px solid rgba(20, 184, 166, 0.45)`,
            borderLeft: `4px solid ${COLORS.teal}`,
            borderRadius: 8,
            padding: "14px 18px",
            opacity: calloutOpacity,
            boxShadow: "0 12px 32px rgba(0, 0, 0, 0.45)",
          }}
        >
          <div
            style={{
              fontFamily: FONT_MONO,
              fontSize: 12,
              letterSpacing: "0.14em",
              color: COLORS.teal,
              fontWeight: 600,
              marginBottom: 6,
            }}
          >
            {scene.callout.label}
          </div>
          <div
            style={{
              fontFamily: FONT_SANS,
              fontSize: 17,
              lineHeight: 1.4,
              color: COLORS.textPrimary,
              fontWeight: 500,
            }}
          >
            {scene.callout.text}
          </div>
        </div>
      )}

      {/* Restrained lower-third card (positioned cleanly above bottom captions) */}
      {scene.lower_third && ltOpacity > 0.01 && (
        <div
          style={{
            position: "absolute",
            left: 36,
            bottom: 112,
            maxWidth: 760,
            background: "rgba(9, 15, 20, 0.90)",
            border: `1px solid ${COLORS.border}`,
            borderLeft: `4px solid ${COLORS.teal}`,
            borderRadius: 8,
            padding: "14px 22px",
            opacity: ltOpacity,
            transform: `translateX(${ltSlide}px)`,
            boxShadow: "0 10px 28px rgba(0, 0, 0, 0.42)",
          }}
        >
          <div
            style={{
              fontFamily: FONT_MONO,
              fontSize: 12,
              letterSpacing: "0.14em",
              color: COLORS.teal,
              fontWeight: 600,
              marginBottom: 4,
            }}
          >
            {scene.lower_third.kicker}
          </div>
          <div
            style={{
              fontFamily: FONT_SANS,
              fontSize: 22,
              fontWeight: 600,
              color: COLORS.textPrimary,
              lineHeight: 1.25,
              marginBottom: 4,
            }}
          >
            {scene.lower_third.title}
          </div>
          <div
            style={{
              fontFamily: FONT_MONO,
              fontSize: 13,
              color: COLORS.textSecondary,
            }}
          >
            {scene.lower_third.detail}
          </div>
        </div>
      )}

      {/* Subtle persistent source attribution tag (bottom-right) */}
      {scene.index < 7 && scene.attribution_badge && (
        <div
          style={{
            position: "absolute",
            right: 28,
            bottom: 14,
            fontFamily: FONT_MONO,
            fontSize: 11.5,
            color: COLORS.slate,
            background: "rgba(9, 15, 20, 0.72)",
            padding: "4px 10px",
            borderRadius: 4,
            border: `1px solid rgba(148, 163, 184, 0.16)`,
          }}
        >
          {scene.attribution_badge}
        </div>
      )}

      {/* Opening title veil on Scene 1 */}
      {scene.index === 1 && <OpeningTitleVeil localFrame={localFrame} fps={fps} />}

      {/* Closing card on Scene 7 */}
      {scene.index === 7 && (
        <ClosingCard
          localFrame={localFrame}
          durationFrames={dur}
          manifest={manifest}
        />
      )}

      {/* Subtle scene-level progress cue */}
      <div
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          height: 2,
          width: `${Math.min(100, progress * 100)}%`,
          backgroundColor: "rgba(20, 184, 166, 0.35)",
        }}
      />
    </AbsoluteFill>
  );
};

export const DemoVideo: React.FC<{ manifest: SceneManifest }> = ({ manifest }) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const currentSec = frame / fps;

  // Find active synchronized caption cue across all scenes
  let activeCaption: string | null = null;
  for (const sc of manifest.scenes) {
    for (const cue of sc.captions) {
      if (currentSec >= cue.start_s && currentSec <= cue.end_s) {
        activeCaption = cue.text;
        break;
      }
    }
    if (activeCaption) break;
  }

  const totalProgressPct = (frame / Math.max(1, durationInFrames)) * 100;

  return (
    <AbsoluteFill style={{ backgroundColor: COLORS.bgCanvas }}>
      {/* Broadcast-mastered audio mix (-14 LUFS, <= -1.5 dBTP) is muxed cleanly in render_video.mjs */}

      {/* Synchronized scene sequences */}
      {manifest.scenes.map((sc) => (
        <Sequence
          key={sc.id}
          from={sc.start_frame}
          durationInFrames={sc.duration_frames}
        >
          <SceneView scene={sc} manifest={manifest} />
        </Sequence>
      ))}

      {/* Synchronized clean bottom captions (also shipped as captions.srt) */}
      {activeCaption && (
        <div
          style={{
            position: "absolute",
            left: 140,
            right: 140,
            bottom: 42,
            display: "flex",
            justifyContent: "center",
            pointerEvents: "none",
          }}
        >
          <div
            style={{
              background: "rgba(9, 15, 20, 0.88)",
              border: `1px solid rgba(148, 163, 184, 0.22)`,
              borderRadius: 8,
              padding: "10px 22px",
              fontFamily: FONT_SANS,
              fontSize: 24,
              fontWeight: 500,
              lineHeight: 1.35,
              color: COLORS.textPrimary,
              textAlign: "center",
              maxWidth: 1340,
              boxShadow: "0 8px 24px rgba(0, 0, 0, 0.45)",
            }}
          >
            {activeCaption}
          </div>
        </div>
      )}

      {/* Global thin timeline bar */}
      <div
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          height: 3,
          width: `${totalProgressPct}%`,
          backgroundColor: COLORS.teal,
        }}
      />
    </AbsoluteFill>
  );
};
