#!/usr/bin/env python3
"""Automate genuine 1920x1080 browser footage of Dead Reckoning production site.

Captures only live, unedited production footage from:
  - https://deadreckoning.elasticbanana.com
  - https://explorer.solana.com/tx/<sig>?cluster=devnet (genuine verified receipt)

Preserves all CoinGecko / GeckoTerminal attribution and exposes zero secrets,
private endpoints, or licensed raw observations.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

from playwright.sync_api import Page, sync_playwright

ROOT = Path(__file__).resolve().parent.parent
CAPTURES_DIR = ROOT / "captures"
TIMINGS_PATH = ROOT / "cache" / "tts" / "render-timings.json"
MANIFEST_PATH = ROOT / "capture-manifest.json"
BASE_URL = "https://deadreckoning.elasticbanana.com"
VIEWPORT = {"width": 1920, "height": 1080}

CURSOR_JS = """
() => {
  if (document.getElementById('dr-demo-cursor')) return;
  const el = document.createElement('div');
  el.id = 'dr-demo-cursor';
  el.style.cssText = [
    'position: fixed',
    'left: 960px',
    'top: 540px',
    'width: 24px',
    'height: 24px',
    'margin-left: -12px',
    'margin-top: -12px',
    'border-radius: 9999px',
    'border: 2px solid rgba(20, 184, 166, 0.92)',
    'background: rgba(20, 184, 166, 0.16)',
    'box-shadow: 0 0 14px rgba(20, 184, 166, 0.45)',
    'pointer-events: none',
    'z-index: 2147483647',
    'transition: transform 140ms ease-out',
    'opacity: 0'
  ].join(';');
  const dot = document.createElement('div');
  dot.style.cssText = [
    'position: absolute',
    'left: 50%',
    'top: 50%',
    'width: 5px',
    'height: 5px',
    'margin-left: -2.5px',
    'margin-top: -2.5px',
    'border-radius: 9999px',
    'background: #eef2f6'
  ].join(';');
  el.appendChild(dot);
  document.body.appendChild(el);
}
"""


def inject_cursor(page: Page) -> None:
    page.evaluate(CURSOR_JS)


def move_cursor(page: Page, x: float, y: float, duration_ms: int = 700, show: bool = True) -> None:
    page.evaluate(
        """({tx, ty, duration, show}) => new Promise(resolve => {
          const el = document.getElementById('dr-demo-cursor');
          if (!el) return resolve();
          el.style.opacity = show ? '1' : '0';
          const sx = parseFloat(el.style.left) || 960;
          const sy = parseFloat(el.style.top) || 540;
          const start = performance.now();
          function step(now) {
            const p = Math.min(1, (now - start) / Math.max(1, duration));
            const e = p < 0.5 ? 4*p*p*p : 1 - Math.pow(-2*p + 2, 3) / 2;
            el.style.left = (sx + (tx - sx) * e) + 'px';
            el.style.top = (sy + (ty - sy) * e) + 'px';
            if (p < 1) requestAnimationFrame(step);
            else resolve();
          }
          requestAnimationFrame(step);
        })""",
        {"tx": x, "ty": y, "duration": duration_ms, "show": show},
    )


def pulse_cursor(page: Page) -> None:
    page.evaluate(
        """() => new Promise(resolve => {
          const el = document.getElementById('dr-demo-cursor');
          if (!el) return resolve();
          el.style.transform = 'scale(0.75)';
          setTimeout(() => { el.style.transform = 'scale(1.18)'; }, 120);
          setTimeout(() => { el.style.transform = 'scale(1)'; resolve(); }, 280);
        })"""
    )


def smooth_scroll(page: Page, target_y: int, duration_ms: int = 2400) -> None:
    page.evaluate(
        """({targetY, duration}) => new Promise(resolve => {
          const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
          const endY = Math.min(maxY, Math.max(0, targetY));
          const startY = window.scrollY;
          const start = performance.now();
          function step(now) {
            const p = Math.min(1, (now - start) / Math.max(1, duration));
            const e = p < 0.5 ? 4*p*p*p : 1 - Math.pow(-2*p + 2, 3) / 2;
            window.scrollTo(0, startY + (endY - startY) * e);
            if (p < 1) requestAnimationFrame(step);
            else resolve();
          }
          requestAnimationFrame(step);
        })""",
        {"targetY": target_y, "duration": duration_ms},
    )


def scroll_to_heading(page: Page, text_substr: str, offset: int = -110, duration_ms: int = 2000) -> bool:
    y = page.evaluate(
        """({needle, offset}) => {
          const els = Array.from(document.querySelectorAll('h1, h2, h3, section, .panel, tr, div'));
          for (const el of els) {
            const txt = (el.textContent || '').trim();
            if (txt.includes(needle) && el.getBoundingClientRect().height < 600) {
              const rect = el.getBoundingClientRect();
              return Math.max(0, Math.round(window.scrollY + rect.top + offset));
            }
          }
          return null;
        }""",
        {"needle": text_substr, "offset": offset},
    )
    if y is None:
        return False
    smooth_scroll(page, y, duration_ms=duration_ms)
    return True


def click_nav_smooth(page: Page, label: str) -> None:
    loc = page.locator("header nav a, nav a").filter(has_text=label).first
    box = loc.bounding_box()
    if box:
        cx = box["x"] + box["width"] / 2
        cy = box["y"] + box["height"] / 2
        move_cursor(page, cx, cy, duration_ms=650, show=True)
        pulse_cursor(page)
        loc.click()
        page.wait_for_load_state("networkidle")
        page.wait_for_timeout(700)
        inject_cursor(page)


def transcode_to_mp4(webm_path: Path, mp4_path: Path, trim_start_s: float = 0.0) -> float:
    mp4_path.parent.mkdir(parents=True, exist_ok=True)
    cmd = ["ffmpeg", "-y"]
    if trim_start_s > 0:
        cmd += ["-ss", f"{trim_start_s:.3f}"]
    cmd += [
        "-i",
        str(webm_path),
        "-r",
        "30",
        "-vf",
        "scale=1920:1080:flags=lanczos",
        "-c:v",
        "libx264",
        "-crf",
        "16",
        "-preset",
        "medium",
        "-pix_fmt",
        "yuv420p",
        "-an",
        "-movflags",
        "+faststart",
        str(mp4_path),
    ]
    subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    dur = subprocess.check_output(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(mp4_path),
        ],
        text=True,
    ).strip()
    return round(float(dur), 3)


def fetch_json(url: str) -> dict:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            "Accept": "application/json",
        },
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        return json.loads(resp.read().decode("utf-8"))


def fetch_live_snapshot_meta() -> dict:
    snap = fetch_json(f"{BASE_URL}/api/snapshot")
    rec = fetch_json(f"{BASE_URL}/api/receipts")
    editions = fetch_json(f"{BASE_URL}/api/editions")
    commits = rec.get("receipt_book", {}).get("commitments", [])
    # Honor evidence-lock-manifest.json featured receipt & dated edition when present
    lock_path = ROOT / "evidence-lock-manifest.json"
    pinned_sig = None
    pinned_edition = None
    if lock_path.exists():
        lock = json.loads(lock_path.read_text(encoding="utf-8"))
        pinned_sig = lock.get("verified_devnet_receipt", {}).get("signature")
        pinned_edition = lock.get("snapshot", {}).get("latest_edition_slug")
    preferred = (
        next((c for c in commits if pinned_sig and c.get("signature") == pinned_sig), None)
        or next((c for c in commits if c.get("verified") and str(c.get("round_id", "")).startswith("ai-") and str(c.get("round_id", "")).endswith("-24h")), None)
        or next((c for c in commits if c.get("verified") and str(c.get("round_id", "")).startswith("ai-")), None)
        or (commits[0] if commits else {})
    )
    edition_slug = pinned_edition or (editions.get("edition_index", [{}])[0].get("slug") or "")
    return {
        "snapshot_generated_at_utc": snap.get("generated_at_utc"),
        "artifact_id": snap.get("artifact_id"),
        "presentation_mode": snap.get("presentation_mode"),
        "latest_edition_slug": edition_slug,
        "featured_receipt": preferred,
    }


def record_clip(browser, clip_name: str, actions_fn, trim_start_s: float = 0.8) -> dict:
    tmp_dir = Path(tempfile.mkdtemp(prefix="dr-cap-"))
    started_utc = datetime.now(timezone.utc).isoformat()
    context = browser.new_context(
        viewport=VIEWPORT,
        color_scheme="dark",
        record_video_dir=str(tmp_dir),
        record_video_size=VIEWPORT,
    )
    page = context.new_page()
    meta = actions_fn(page)
    video = page.video
    context.close()
    raw_webm = Path(video.path())
    mp4_path = CAPTURES_DIR / clip_name
    dur_s = transcode_to_mp4(raw_webm, mp4_path, trim_start_s=trim_start_s)
    shutil.rmtree(tmp_dir, ignore_errors=True)
    finished_utc = datetime.now(timezone.utc).isoformat()
    print(f"[capture] {clip_name}: {dur_s:.2f}s | urls={meta.get('urls')}")
    return {
        "clip": clip_name,
        "path": str(mp4_path.relative_to(ROOT)),
        "duration_s": dur_s,
        "viewport": "1920x1080",
        "fps": 30,
        "captured_start_utc": started_utc,
        "captured_end_utc": finished_utc,
        **meta,
    }


def get_target_durations() -> dict[str, float]:
    defaults = {
        "scene-01": 21.0,
        "scene-02": 22.0,
        "scene-03": 32.0,
        "scene-04": 32.0,
        "scene-05": 27.0,
        "scene-06": 27.0,
        "scene-07": 16.0,
    }
    if TIMINGS_PATH.exists():
        data = json.loads(TIMINGS_PATH.read_text(encoding="utf-8"))
        for sc in data.get("scenes", []):
            defaults[sc["id"]] = float(sc["scene_duration_s"])
    return defaults


def main() -> int:
    CAPTURES_DIR.mkdir(parents=True, exist_ok=True)
    live_meta = fetch_live_snapshot_meta()
    durs = get_target_durations()
    receipt = live_meta["featured_receipt"]
    receipt_round = receipt.get("round_id", "")
    receipt_url = receipt.get("explorer_url", "")
    edition_slug = live_meta.get("latest_edition_slug", "")
    dated_edition_url = f"{BASE_URL}/daily-reckoning/{edition_slug}" if edition_slug else f"{BASE_URL}/daily-reckoning"
    print(
        f"[capture] Live artifact: {live_meta['artifact_id']} "
        f"| Dated edition: {dated_edition_url} "
        f"| Featured Devnet receipt: {receipt_round} ({receipt.get('leaf_count')} leaves)"
    )

    records = []
    with sync_playwright() as p:
        browser = p.chromium.launch()

        # Scene 1: Observatory landing hero & independent status (stays above live CoinGecko aggregate panels)
        def s1(page: Page) -> dict:
            page.goto(f"{BASE_URL}/", wait_until="networkidle", timeout=30000)
            page.wait_for_timeout(1200)
            inject_cursor(page)
            page.wait_for_timeout(3200)
            move_cursor(page, 620, 320, 900, True)
            page.wait_for_timeout(3200)
            smooth_scroll(page, 260, 4800)
            page.wait_for_timeout(3800)
            smooth_scroll(page, 0, 4200)
            extra = max(2500, int((durs["scene-01"] + 3.0 - 18.0) * 1000))
            page.wait_for_timeout(extra)
            return {
                "scene_id": "scene-01",
                "urls": [f"{BASE_URL}/"],
                "interactions": ["load /", "dwell hero & independent PumpSwap observatory header", "gentle top-band scroll"],
                "attribution_visible": True,
                "live_coingecko_dashboard_panels_excluded": True,
            }

        records.append(record_clip(browser, "scene-01-observatory-intro.mp4", s1, trim_start_s=1.2))

        # Scene 2: About / project charter & scientific commitments
        def s2(page: Page) -> dict:
            page.goto(f"{BASE_URL}/", wait_until="networkidle", timeout=30000)
            page.wait_for_timeout(1100)
            inject_cursor(page)
            page.wait_for_timeout(1400)
            click_nav_smooth(page, "About")
            page.wait_for_timeout(3200)
            smooth_scroll(page, 620, 3600)
            page.wait_for_timeout(3400)
            smooth_scroll(page, 1480, 4200)
            page.wait_for_timeout(3800)
            smooth_scroll(page, 2150, 3600)
            extra = max(2200, int((durs["scene-02"] + 3.0 - 21.0) * 1000))
            page.wait_for_timeout(extra)
            return {
                "scene_id": "scene-02",
                "urls": [f"{BASE_URL}/", f"{BASE_URL}/about"],
                "interactions": ["click About nav", "scroll Why it exists", "scroll Research questions & Scientific commitments"],
                "attribution_visible": True,
            }

        records.append(record_clip(browser, "scene-02-about-observatory.mp4", s2, trim_start_s=1.0))

        # Scene 3: Authorized Methodology + Dated Daily Reckoning Research Publication
        # (Replaces live '/' CoinGecko aggregate dashboard panels per RIGHTS_AND_GOVERNANCE.md & owner Dec 8 directive)
        def s3(page: Page) -> dict:
            page.goto(f"{BASE_URL}/methodology", wait_until="networkidle", timeout=30000)
            page.wait_for_timeout(1200)
            inject_cursor(page)
            page.wait_for_timeout(3200)
            move_cursor(page, 560, 320, 900, True)
            smooth_scroll(page, 640, 3400)
            page.wait_for_timeout(4000)
            smooth_scroll(page, 1380, 3400)
            page.wait_for_timeout(3600)
            # Transition cleanly to the dated, attributed Daily Reckoning research dispatch
            page.goto(dated_edition_url, wait_until="networkidle", timeout=30000)
            page.wait_for_timeout(1400)
            inject_cursor(page)
            move_cursor(page, 540, 340, 900, True)
            page.wait_for_timeout(3600)
            smooth_scroll(page, 580, 3600)
            extra = max(4500, int((durs["scene-03"] + 3.0 - 27.0) * 1000))
            page.wait_for_timeout(extra)
            return {
                "scene_id": "scene-03",
                "urls": [f"{BASE_URL}/methodology", dated_edition_url],
                "interactions": [
                    "load /methodology (15-minute CoinGecko discovery design, lane isolation & attribution)",
                    "scroll methodology & data governance sections",
                    f"navigate to dated attributed research dispatch ({dated_edition_url})",
                    "dwell dated CoinGecko market ecology findings & attribution",
                ],
                "attribution_visible": True,
                "live_coingecko_dashboard_panels_excluded": True,
            }

        records.append(record_clip(browser, "scene-03-coingecko-ecology.mp4", s3, trim_start_s=1.2))

        # Scene 4: Proof of Signal AI Forecasting Competition
        def s4(page: Page) -> dict:
            page.goto(f"{BASE_URL}/", wait_until="networkidle", timeout=30000)
            page.wait_for_timeout(1000)
            inject_cursor(page)
            click_nav_smooth(page, "Proof of Signal")
            page.wait_for_timeout(4200)
            move_cursor(page, 380, 310, 900, True)
            page.wait_for_timeout(3400)
            scroll_to_heading(page, "AI competition (Proof of Signal)", offset=-100, duration_ms=3600)
            page.wait_for_timeout(5800)
            move_cursor(page, 520, 420, 1000, True)
            page.wait_for_timeout(4200)
            scroll_to_heading(page, "Research status", offset=-240, duration_ms=3400)
            extra = max(5500, int((durs["scene-04"] + 3.5 - 27.0) * 1000))
            page.wait_for_timeout(extra)
            return {
                "scene_id": "scene-04",
                "urls": [f"{BASE_URL}/", f"{BASE_URL}/proof-of-signal"],
                "interactions": [
                    "click Proof of Signal nav",
                    "dwell prospective forecasts KPIs & rankings withheld notice",
                    "scroll AI competition panel (5 pinned models, 60 rounds, 11,480 probabilities)",
                    "scroll Research status (independent Solana evidence only, no predictive advantage claimed)",
                ],
                "attribution_visible": True,
            }

        records.append(record_clip(browser, "scene-04-proof-of-signal.mp4", s4, trim_start_s=1.0))

        # Scene 5: Live Receipt Book -> genuine Solana Explorer Devnet transaction & SPL Memo v2
        def s5(page: Page) -> dict:
            page.goto(f"{BASE_URL}/receipts", wait_until="networkidle", timeout=30000)
            page.wait_for_timeout(1200)
            inject_cursor(page)
            page.wait_for_timeout(4200)
            # Find the featured AI 24h (or 320-forecast) row link
            target_link = page.locator("table tbody tr").filter(has_text=receipt_round).locator("a").first
            if target_link.count() == 0:
                target_link = page.locator("table tbody tr a").first
            href = target_link.get_attribute("href") or receipt_url
            box = target_link.bounding_box()
            if box:
                move_cursor(page, box["x"] + box["width"] / 2, box["y"] + box["height"] / 2, 1200, True)
                page.wait_for_timeout(1200)
                pulse_cursor(page)
            # Navigate cleanly in the same recorded page to Solana Explorer Devnet
            page.goto(href, wait_until="domcontentloaded", timeout=30000)
            page.wait_for_timeout(4500)
            inject_cursor(page)
            move_cursor(page, 640, 420, 900, True)
            page.wait_for_timeout(3200)
            # Scroll down to Memo Program instruction showing DR1|...|320|<merkle_root>|<deadline>
            found_memo = scroll_to_heading(page, "Memo Program", offset=-160, duration_ms=3200)
            if not found_memo:
                smooth_scroll(page, 1050, 3200)
            page.wait_for_timeout(5600)
            move_cursor(page, 620, 520, 900, True)
            extra = max(4000, int((durs["scene-05"] + 3.5 - 25.0) * 1000))
            page.wait_for_timeout(extra)
            return {
                "scene_id": "scene-05",
                "urls": [f"{BASE_URL}/receipts", href],
                "verified_round_id": receipt_round,
                "verified_signature": receipt.get("signature"),
                "verified_merkle_root": receipt.get("merkle_root"),
                "verified_memo_payload": receipt.get("memo_payload"),
                "verified_slot": receipt.get("slot"),
                "verified_block_time": receipt.get("block_time"),
                "verified_deadline_utc": receipt.get("deadline_utc"),
                "headroom_seconds": (
                    int(receipt["deadline_utc"]) - int(receipt["block_time"])
                    if receipt.get("deadline_utc") and receipt.get("block_time")
                    else None
                ),
                "interactions": [
                    "load /receipts",
                    f"hover & click Devnet transaction for {receipt_round}",
                    "inspect Finalized Solana Devnet summary (slot & timestamp)",
                    "scroll to Memo Program UTF-8 DR1|... Merkle root payload",
                ],
                "attribution_visible": True,
            }

        records.append(record_clip(browser, "scene-05-devnet-receipts.mp4", s5, trim_start_s=1.2))

        # Scene 6: The Daily Reckoning live edition & authentic findings
        def s6(page: Page) -> dict:
            page.goto(f"{BASE_URL}/daily-reckoning", wait_until="networkidle", timeout=30000)
            page.wait_for_timeout(1200)
            inject_cursor(page)
            page.wait_for_timeout(3600)
            move_cursor(page, 520, 380, 900, True)
            smooth_scroll(page, 520, 3600)
            page.wait_for_timeout(4500)
            smooth_scroll(page, 1180, 3800)
            page.wait_for_timeout(4600)
            smooth_scroll(page, 1850, 3800)
            page.wait_for_timeout(4200)
            smooth_scroll(page, 2320, 3000)
            extra = max(3500, int((durs["scene-06"] + 3.5 - 27.0) * 1000))
            page.wait_for_timeout(extra)
            return {
                "scene_id": "scene-06",
                "urls": [f"{BASE_URL}/daily-reckoning"],
                "interactions": [
                    "load /daily-reckoning live edition",
                    "scroll Findings #1-#2 (CoinGecko lane paired halvings & distress)",
                    "scroll Findings #3-#4 (Independent Solana lane reserve immobility & persistent collapse)",
                    "scroll Findings #5-#6 & Evaluation status (no skill claimed)",
                ],
                "attribution_visible": True,
            }

        records.append(record_clip(browser, "scene-06-daily-reckoning.mp4", s6, trim_start_s=1.2))

        # Scene 7: Observatory ambient backdrop for closing card (top hero band only)
        def s7(page: Page) -> dict:
            page.goto(f"{BASE_URL}/", wait_until="networkidle", timeout=30000)
            page.wait_for_timeout(1200)
            smooth_scroll(page, 220, 7500)
            page.wait_for_timeout(2500)
            smooth_scroll(page, 0, 7500)
            page.wait_for_timeout(2000)
            return {
                "scene_id": "scene-07",
                "urls": [f"{BASE_URL}/"],
                "interactions": ["gentle top-band Observatory drift for closing title card"],
                "attribution_visible": True,
                "live_coingecko_dashboard_panels_excluded": True,
            }

        records.append(record_clip(browser, "scene-07-closing-card.mp4", s7, trim_start_s=1.2))

        browser.close()

    manifest = {
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "production_url": BASE_URL,
        "viewport": "1920x1080",
        "color_scheme": "dark",
        "live_snapshot": live_meta,
        "compliance": {
            "genuine_production_footage_only": True,
            "synthetic_dashboards_substituted": False,
            "coingecko_attribution_preserved": True,
            "live_coingecko_dashboard_panels_excluded": True,
            "secrets_or_private_endpoints_exposed": False,
            "raw_licensed_observations_exposed": False,
        },
        "clips": records,
    }
    MANIFEST_PATH.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(f"[capture] Wrote {MANIFEST_PATH} ({len(records)} clips)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
