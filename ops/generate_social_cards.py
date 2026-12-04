#!/usr/bin/env python3
"""Generate the 1200x630 PNG social cards used by Open Graph / Twitter metadata.

Why PNG: X, Facebook, LinkedIn and Discord do not render SVG preview images, which is
why the previous `/og/card.svg` cards produced no preview. The cards are committed
static assets, so the Worker serves them with no runtime rendering and CI needs no
browser.

Design rules
  * dark observatory tile (#0b1220), teal accents (#5eead4 / #2dd4bf), radar rings;
  * strong typography, nothing smaller than 19 px at 1200x630;
  * Dead Reckoning wordmark plus an Elastic Banana / Long Tail acknowledgement line;
  * no statistics except the ones passed explicitly for a dated edition, and those must
    come from the published edition itself (never invented).

Usage
    python3 ops/generate_social_cards.py            # writes web/public/og/*.png
    python3 ops/generate_social_cards.py --check    # fails if any card is missing

Requires Playwright's Chromium (already used by the project's verification scripts).
"""

import argparse
import html
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / "web" / "public" / "og"
WIDTH, HEIGHT = 1200, 630

# (slug, kicker, title, subtitle, accent_note)
CARDS: list[tuple[str, str, str, str, str]] = [
    (
        "observatory",
        "OBSERVATORY",
        "Dead Reckoning",
        "The Solana Market Ecology Observatory",
        "Prospective long-tail pool survival, measured every 15 minutes",
    ),
    (
        "atlas",
        "LIFECYCLE ATLAS",
        "Lifecycle Atlas",
        "Cohort survival, transitions and liquidity distress",
        "Kaplan-Meier curves with censoring stated, never hidden",
    ),
    (
        "proof-of-signal",
        "BENCHMARK",
        "Proof of Signal",
        "AI agents vs. statistical models on frozen evidence",
        "Every forecast committed to Solana Devnet before its window opens",
    ),
    (
        "receipts",
        "RECEIPT BOOK",
        "Receipt Book",
        "Independent cryptographic forecast verification",
        "SPL Memo commitments you can check yourself",
    ),
    (
        "daily-reckoning",
        "PUBLICATION",
        "The Daily Reckoning",
        "Dated Solana market ecology research dispatches",
        "Limited attributed figures, original findings, visible corrections",
    ),
    (
        "methodology",
        "METHODOLOGY",
        "Under the Hood",
        "Observational protocol, censoring and data governance",
        "Retention, provenance and licensing boundaries in the open",
    ),
    (
        "about",
        "PROJECT CHARTER",
        "About Dead Reckoning",
        "Why this observatory exists, and what would count as success",
        "Long Tail Hackathon - Analytics, Data & Media with CoinGecko data",
    ),
]

# Dated editions carry only figures published in that edition. 2026-12-03 keeps the
# as-published interpretation for that day; 2026-12-04 carries the corrected one.
EDITIONS: list[tuple[str, str, str, str, str]] = [
    (
        "edition-2026-12-03",
        "THE DAILY RECKONING - 2026-12-03",
        "A liquidity collapse that was mostly panel turnover",
        "22 pools paired end to end, median liquidity ratio 0.923",
        "21 of 22 moved together at flat token prices",
    ),
    (
        "edition-2026-12-04",
        "THE DAILY RECKONING - 2026-12-04",
        "Most liquidity halvings are not withdrawals",
        "47 crashes: 14 repricing, 4 exact zero, 28 near zero, 1 moderate",
        "No collapse recovered within two hours",
    ),
]


def radar_svg() -> str:
    """Concentric rings, a sweep wedge and a crosshair, drawn once behind the text."""
    rings = "".join(
        f'<circle cx="985" cy="318" r="{r}" fill="none" stroke="#134e4a" '
        f'stroke-width="2" opacity="{o}"/>'
        for r, o in ((250, 0.85), (185, 0.7), (120, 0.55), (55, 0.45))
    )
    spokes = "".join(
        f'<line x1="985" y1="318" x2="{985 + 250 * dx}" y2="{318 + 250 * dy}" '
        f'stroke="#134e4a" stroke-width="2" opacity="0.5"/>'
        for dx, dy in ((1, 0), (0, 1), (-1, 0), (0, -1))
    )
    return f"""<svg class="radar" viewBox="0 0 1200 630" width="1200" height="630" aria-hidden="true">
  <defs>
    <radialGradient id="sweep" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0%" stop-color="#2dd4bf" stop-opacity="0.55"/>
      <stop offset="100%" stop-color="#2dd4bf" stop-opacity="0"/>
    </radialGradient>
  </defs>
  {rings}{spokes}
  <path d="M985 318 L985 68 A250 250 0 0 1 1202 193 Z" fill="url(#sweep)" opacity="0.55"/>
  <circle cx="985" cy="318" r="7" fill="#5eead4"/>
</svg>"""


def _style() -> str:
    return f"""
  * {{ box-sizing: border-box; }}
  html, body {{ margin: 0; padding: 0; width: {WIDTH}px; height: {HEIGHT}px; }}
  body {{
    background: #0b1220;
    font-family: -apple-system, BlinkMacSystemFont, "Helvetica Neue", Helvetica, Arial, sans-serif;
    color: #e8eef7; position: relative; overflow: hidden;
  }}
  .glow {{
    position: absolute; inset: 0;
    background:
      radial-gradient(620px 420px at 88% 46%, rgba(45,212,191,0.16), transparent 70%),
      linear-gradient(160deg, rgba(94,234,212,0.06), rgba(11,18,32,0) 55%);
  }}
  .radar {{ position: absolute; right: -110px; top: 0; opacity: 0.95; }}
  .frame {{ position: absolute; inset: 26px; border: 1px solid rgba(94,234,212,0.22);
            border-radius: 18px; }}
  .content {{ position: absolute; left: 74px; top: 84px; width: 790px; }}
  .brandrow {{ display: flex; align-items: center; gap: 14px; margin-bottom: 24px; }}
  .dot {{ width: 12px; height: 12px; border-radius: 3px; background: #2dd4bf;
          box-shadow: 0 0 18px #2dd4bf; }}
  .wordmark {{ font-size: 21px; letter-spacing: 0.34em; font-weight: 700; color: #9fe9dd; }}
  .kicker {{
    display: inline-block; font-size: 19px; letter-spacing: 0.26em; font-weight: 700;
    color: #5eead4; border: 1px solid rgba(94,234,212,0.45); border-radius: 999px;
    padding: 8px 19px; margin-bottom: 20px; white-space: nowrap;
  }}
  /* Type scales with copy length so no card can collide with the footer band. */
  h1 {{ font-size: var(--title-size); line-height: 1.03; margin: 0 0 18px;
        letter-spacing: -0.02em; font-weight: 800; }}
  .sub {{ font-size: var(--sub-size); line-height: 1.26; color: #c6d4e6;
          margin: 0 0 18px; font-weight: 500; }}
  .note {{ font-size: 22px; line-height: 1.3; color: #7fe3d3; margin: 0; }}
  .rule {{ position: absolute; left: 74px; right: 74px; bottom: 108px; height: 1px;
           background: rgba(94,234,212,0.18); }}
  .foot {{
    position: absolute; left: 74px; right: 74px; bottom: 46px; display: flex;
    justify-content: space-between; align-items: flex-end; font-size: 19px;
    color: #7d8ea6; letter-spacing: 0.04em;
  }}
  .foot strong {{ color: #b9cbdf; font-weight: 600; }}"""


def page(title: str, kicker: str, subtitle: str, note: str) -> str:
    t, k, s, n = (html.escape(x) for x in (title, kicker, subtitle, note))
    title_size = 78 if len(title) <= 24 else 66 if len(title) <= 40 else 56
    sub_size = 31 if len(subtitle) <= 58 else 27 if len(subtitle) <= 78 else 24
    return f"""<!doctype html><html><head><meta charset="utf-8"/>
<style>:root {{ --title-size: {title_size}px; --sub-size: {sub_size}px; }}{_style()}
</style></head>
<body>
  <div class="glow"></div>
  {radar_svg()}
  <div class="frame"></div>
  <div class="content">
    <div class="brandrow"><span class="dot"></span><span class="wordmark">DEAD RECKONING</span></div>
    <span class="kicker">{k}</span>
    <h1>{t}</h1>
    <p class="sub">{s}</p>
    <p class="note">{n}</p>
  </div>
  <div class="rule"></div>
  <div class="foot">
    <span><strong>Elastic Banana Research</strong> &middot; deadreckoning.elasticbanana.com</span>
    <span>Long Tail Hackathon &middot; CoinGecko &times; Superteam</span>
  </div>
</body></html>"""


def render() -> int:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    written = 0
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        view = browser.new_page(viewport={"width": WIDTH, "height": HEIGHT})
        for slug, kicker, title, subtitle, note in CARDS + EDITIONS:
            view.set_content(page(title, kicker, subtitle, note), wait_until="load")
            target = OUT_DIR / f"{slug}.png"
            view.screenshot(path=str(target), type="png")
            written += 1
            print(f"wrote {target.relative_to(ROOT)} ({target.stat().st_size} bytes)")
        browser.close()
    return written


def check() -> int:
    expected = CARDS + EDITIONS
    missing = [
        f"{slug}.png" for slug, *_ in expected if not (OUT_DIR / f"{slug}.png").exists()
    ]
    if missing:
        print(f"missing social cards: {', '.join(missing)}", file=sys.stderr)
        return 1
    print(f"all {len(expected)} social cards present in {OUT_DIR.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--check", action="store_true", help="verify cards exist, do not render"
    )
    args = parser.parse_args()
    if args.check:
        raise SystemExit(check())
    raise SystemExit(0 if render() else 1)
