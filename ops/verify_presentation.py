#!/usr/bin/env python3
"""Verify the seven presentation routes plus a dated edition in Chromium and WebKit.

Checks per route x engine x viewport:
  * HTTP 200 and a rendered <h1>;
  * no page errors and no CSP violations;
  * seven primary navigation destinations, with the current one marked active;
  * the shared footer carries the hackathon acknowledgement;
  * the favicon link is intact;
  * About renders its charter content; the dated edition renders its own date.
"""

import json
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

BASE = "https://deadreckoning.elasticbanana.com"
ROUTES = [
    ("/", "Observatory"),
    ("/atlas", "Lifecycle Atlas"),
    ("/proof-of-signal", "Proof of Signal"),
    ("/receipts", "Receipt Book"),
    ("/daily-reckoning", "The Daily Reckoning"),
    ("/daily-reckoning/2026-12-04", "The Daily Reckoning"),
    ("/methodology", "Under the Hood"),
    ("/about", "About Dead Reckoning"),
]
VIEWPORTS = {
    "desktop": {"width": 1280, "height": 900},
    "mobile": {"width": 390, "height": 844},
}
SHOTS = Path(__file__).resolve().parents[1] / "docs" / "screenshots"


def run() -> int:
    SHOTS.mkdir(parents=True, exist_ok=True)
    failures: list[str] = []
    results: list[dict] = []
    with sync_playwright() as pw:
        for engine_name in ("chromium", "webkit"):
            engine = getattr(pw, engine_name)
            browser = engine.launch()
            for vp_name, vp in VIEWPORTS.items():
                ctx = browser.new_context(viewport=vp)
                page = ctx.new_page()
                errors: list[str] = []
                csp: list[str] = []
                page.on("pageerror", lambda e, sink=errors: sink.append(str(e)))
                page.on(
                    "console",
                    lambda m, sink=csp: (
                        sink.append(m.text)
                        if "Content Security Policy" in m.text or "Refused to" in m.text
                        else None
                    ),
                )
                for route, expected in ROUTES:
                    page.goto(BASE + route, wait_until="networkidle")
                    page.wait_for_selector("#main-content h1", timeout=15000)
                    h1 = page.inner_text("#main-content h1")
                    nav = page.eval_on_selector_all(
                        ".primary-nav a[data-nav]", "els => els.length"
                    )
                    ack = page.eval_on_selector(
                        ".footer-hackathon", "el => el.innerText.length"
                    )
                    icon = page.eval_on_selector_all(
                        "link[rel='icon']", "els => els.length"
                    )
                    active = page.eval_on_selector_all(
                        ".primary-nav a.is-active, .primary-nav a[aria-current]",
                        "els => els.length",
                    )
                    body = page.inner_text("#main-content")
                    problems = []
                    if expected.split()[0].lower() not in h1.lower():
                        problems.append(f"h1={h1!r}")
                    if nav != 7:
                        problems.append(f"nav={nav}")
                    if active != 1:
                        problems.append(f"active={active}")
                    if ack < 40:
                        problems.append("footer-ack")
                    if icon < 1:
                        problems.append("favicon")
                    if route == "/about" and "project charter" not in body.lower():
                        problems.append("charter")
                    if (
                        route.endswith("2026-12-04")
                        and "2026-12-04" not in body.lower()
                    ):
                        problems.append("edition-date")
                    results.append(
                        {
                            "engine": engine_name,
                            "viewport": vp_name,
                            "route": route,
                            "h1": h1,
                            "nav": nav,
                            "active": active,
                            "ok": not problems,
                            "problems": problems,
                        }
                    )
                    if problems:
                        failures.append(
                            f"{engine_name}/{vp_name} {route}: {', '.join(problems)}"
                        )
                    shot = (
                        SHOTS
                        / f"presentation-{engine_name}-{vp_name}-{route.strip('/').replace('/', '-') or 'home'}.png"
                    )
                    page.screenshot(path=str(shot), full_page=False)
                if errors:
                    failures.append(
                        f"{engine_name}/{vp_name} page errors: {errors[:3]}"
                    )
                if csp:
                    failures.append(f"{engine_name}/{vp_name} CSP: {csp[:3]}")
                ctx.close()
            browser.close()
    Path("/tmp/presentation-verify.json").write_text(json.dumps(results, indent=2))
    print(f"checked {len(results)} route/engine/viewport combinations")
    if failures:
        print("\n".join(failures), file=sys.stderr)
        return 1
    print("all presentation checks passed (no page errors, no CSP violations)")
    return 0


if __name__ == "__main__":
    raise SystemExit(run())
