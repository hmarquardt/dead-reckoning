import React from "react";
import { AbsoluteFill } from "remotion";

const FONT_SANS =
  '"IBM Plex Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
const FONT_MONO =
  '"IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, monospace';

export const YoutubeThumbnail: React.FC = () => {
  return (
    <AbsoluteFill
      style={{
        background:
          "radial-gradient(circle at 82% 24%, rgba(20, 184, 166, 0.16) 0%, rgba(15, 24, 32, 0.96) 44%, #090f14 100%)",
        padding: "56px 68px",
        display: "flex",
        flexDirection: "row",
        justifyContent: "space-between",
        alignItems: "center",
        fontFamily: FONT_SANS,
        color: "#eef2f6",
      }}
    >
      {/* Subtle scientific grid lines */}
      <svg
        width="1280"
        height="720"
        style={{ position: "absolute", inset: 0, opacity: 0.08 }}
      >
        {Array.from({ length: 16 }).map((_, i) => (
          <line
            key={`v-${i}`}
            x1={i * 80}
            y1={0}
            x2={i * 80}
            y2={720}
            stroke="#94a3b8"
            strokeWidth={1}
          />
        ))}
        {Array.from({ length: 9 }).map((_, i) => (
          <line
            key={`h-${i}`}
            x1={0}
            y1={i * 80}
            x2={1280}
            y2={i * 80}
            stroke="#94a3b8"
            strokeWidth={1}
          />
        ))}
      </svg>

      {/* Left editorial title column */}
      <div
        style={{
          position: "relative",
          zIndex: 2,
          maxWidth: 680,
          borderLeft: "5px solid #14b8a6",
          paddingLeft: 32,
        }}
      >
        <div
          style={{
            fontFamily: FONT_MONO,
            fontSize: 18,
            letterSpacing: "0.20em",
            color: "#14b8a6",
            fontWeight: 600,
            marginBottom: 14,
          }}
        >
          ELASTIC BANANA / RESEARCH
        </div>
        <div
          style={{
            fontSize: 78,
            fontWeight: 800,
            letterSpacing: "-0.03em",
            lineHeight: 1.0,
            marginBottom: 16,
            color: "#eef2f6",
          }}
        >
          DEAD
          <br />
          RECKONING
        </div>
        <div
          style={{
            fontSize: 27,
            color: "#a4b3c2",
            fontWeight: 500,
            marginBottom: 26,
          }}
        >
          Solana Market Ecology Observatory
        </div>
        <div
          style={{
            fontSize: 23,
            color: "#eef2f6",
            lineHeight: 1.4,
            marginBottom: 30,
          }}
        >
          Every token has a life expectancy.
          <br />
          Every prediction has a receipt.
        </div>

        <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
          {[
            "CoinGecko Analyst API",
            "Solana Devnet Receipts",
            "5 AI Models vs Baselines",
          ].map((tag) => (
            <span
              key={tag}
              style={{
                fontFamily: FONT_MONO,
                fontSize: 13,
                color: "#eef2f6",
                background: "rgba(20, 33, 44, 0.92)",
                border: "1px solid rgba(20, 184, 166, 0.45)",
                borderRadius: 6,
                padding: "7px 12px",
              }}
            >
              {tag}
            </span>
          ))}
        </div>
      </div>

      {/* Right authentic observatory telemetry card */}
      <div
        style={{
          position: "relative",
          zIndex: 2,
          width: 440,
          background: "rgba(15, 24, 32, 0.94)",
          border: "1px solid rgba(148, 163, 184, 0.28)",
          borderRadius: 12,
          padding: "28px 30px",
          boxShadow: "0 24px 60px rgba(0, 0, 0, 0.55)",
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: 20,
          }}
        >
          <span
            style={{
              fontFamily: FONT_MONO,
              fontSize: 12,
              letterSpacing: "0.14em",
              color: "#14b8a6",
              fontWeight: 600,
            }}
          >
            LIVE OBSERVATORY TELEMETRY
          </span>
          <span
            style={{
              fontFamily: FONT_MONO,
              fontSize: 11,
              color: "#14b8a6",
              background: "rgba(20, 184, 166, 0.14)",
              padding: "3px 8px",
              borderRadius: 4,
            }}
          >
            DEC 2026
          </span>
        </div>

        {[
          {
            label: "COINGECKO DISCOVERY FRAME (24H)",
            value: "2,033 pools",
            sub: "53,704 archived rows · 0 recorded gaps",
          },
          {
            label: "PROOF OF SIGNAL BENCHMARK",
            value: "29,946 forecasts",
            sub: "1h · 6h · 24h · 72h horizons · Rankings withheld",
          },
          {
            label: "SOLANA DEVNET ATTESTATIONS",
            value: "234 verified",
            sub: "SPL Memo v2 Merkle roots before deadline",
          },
        ].map((item) => (
          <div
            key={item.label}
            style={{
              borderTop: "1px solid rgba(148, 163, 184, 0.18)",
              paddingTop: 14,
              marginBottom: 16,
            }}
          >
            <div
              style={{
                fontFamily: FONT_MONO,
                fontSize: 11,
                letterSpacing: "0.10em",
                color: "#94a3b8",
                marginBottom: 4,
              }}
            >
              {item.label}
            </div>
            <div
              style={{
                fontFamily: FONT_MONO,
                fontSize: 30,
                fontWeight: 700,
                color: "#eef2f6",
                marginBottom: 2,
              }}
            >
              {item.value}
            </div>
            <div style={{ fontSize: 13, color: "#a4b3c2" }}>{item.sub}</div>
          </div>
        ))}

        {/* Stylized survival step curve icon */}
        <svg width="380" height="72" viewBox="0 0 380 72" style={{ marginTop: 4 }}>
          <path
            d="M 0 10 L 65 10 L 65 20 L 130 20 L 130 34 L 210 34 L 210 46 L 295 46 L 295 56 L 380 56"
            fill="none"
            stroke="#14b8a6"
            strokeWidth="3"
          />
          <path
            d="M 0 10 L 65 10 L 65 20 L 130 20 L 130 34 L 210 34 L 210 46 L 295 46 L 295 56 L 380 56 L 380 72 L 0 72 Z"
            fill="rgba(20, 184, 166, 0.14)"
          />
        </svg>

        <div
          style={{
            marginTop: 10,
            fontFamily: FONT_MONO,
            fontSize: 11,
            color: "#94a3b8",
            textAlign: "right",
          }}
        >
          Powered by CoinGecko · GeckoTerminal · Solana
        </div>
      </div>
    </AbsoluteFill>
  );
};
