# Design System — Dead Reckoning Public Observatory

Dead Reckoning is built with **vanilla ES modules, semantic HTML5, modern CSS custom properties, and zero external frontend libraries** (`web/public/`).

## 1. Brand Hierarchy & Editorial Voice

```text
ELASTIC BANANA / RESEARCH
DEAD RECKONING
The Solana Market Ecology Observatory
Every token has a life expectancy. Every prediction has a receipt.
```

- **Direction:** Scientific observatory meets financial research terminal.
- **Strict exclusions:** No neon crypto hype gradients, no price tickers, no trading recommendations, no wallet connect buttons, and no transaction signing UX.
- **Honest scientific disclosures:** Every analytical panel states its presentation mode, sample size (`n`), methodology version, evidence source, and known limitations. Unsupported estimates (`n < 10` survival/transitions; `n < 20` or `< 80%` overlap leaderboards) are explicitly suppressed rather than fabricated.

## 2. Theme & Color Tokens (`web/public/styles.css`)

Both **Dark (Observatory Terminal, default)** and **Light (Archival Research Paper)** themes are implemented via `[data-theme="dark" | "light"]`, honoring `prefers-color-scheme` and persisted in `localStorage`.

| Token | Dark Theme | Light Theme | Semantic Role |
| --- | --- | --- | --- |
| `--bg-canvas` | `#090f14` | `#f4f6f5` | Page canvas |
| `--bg-surface` | `#0f1820` | `#ffffff` | Primary cards & tables |
| `--bg-elevated` | `#14212c` | `#f8faf9` | Callouts, hover rows, active pills |
| `--text-primary` | `#eef2f6` | `#0f172a` | Headings, primary figures |
| `--text-secondary` | `#a4b3c2` | `#334155` | Prose, descriptions |
| `--accent-teal` | `#14b8a6` | `#0d9488` | Live authorized telemetry, primary curves, pass states |
| `--accent-amber` | `#f59e0b` | `#d97706` | Synthetic demonstration banner, collecting-evidence states, secondary series |
| `--accent-slate` | `#94a3b8` | `#475569` | Licensing-restricted notices, reference baselines |
| `--accent-danger` | `#ef4444` | `#dc2626` | Verification failures, tamper detection, unavailable states |

## 3. Typography & Tabular Precision

- **UI / Prose:** `"IBM Plex Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`
- **Data / Code / Digests:** `"IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace` with `font-variant-numeric: tabular-nums` across all KPIs, tables, confidence intervals, and SHA-256 digests.

## 4. Data Visualization Components (`web/public/js/charts.js`)

All charts render as crisp, scalable inline SVGs with accessible `role="img"`, descriptive `aria-label`, and keyboard-focusable (`tabindex="0"`) interactive nodes updating live readout strips:

1. **Kaplan–Meier Survival Curve (`renderSurvivalSvg`):** Step-function survival trajectory with shaded Kalbfleisch–Prentice 95% CI ribbon, multi-stratum overlays (`high`, `mid`, `low`), and sensitivity bounds.
2. **Murphy Calibration Reliability Diagram (`renderCalibrationSvg`):** 45° perfect-calibration diagonal, empirical outcome bins with Wilson 95% CI whiskers, and bottom bin-count histogram.
3. **Brier Score Cluster-CI Comparison (`renderBrierCiSvg`):** Horizontal proper-score comparison with 95% cluster-level bootstrap intervals and `0.25` uninformative reference line.
4. **Lifecycle Transition Heatmap (`renderTransitionMatrixTable`):** State-to-state transition matrix shading empirical rates with Wilson 95% CI tooltips and automatic `< 10` row suppression.
5. **Discovery & Lifecycle Proportion Bars (`renderHorizontalBars`):** Accessible `role="progressbar"` horizontal bars for DEX concentration and lifecycle distributions.

## 5. Responsive Breakpoints & Accessibility

- **Layout breakpoints:** Desktop (`>= 1025px`, 4-col KPI / 2-col panels), Tablet (`721–1024px`, 2-col grids), Mobile (`<= 720px`, single-column stack with horizontal scroll containers on wide tables and `0 px` page overflow verified at `390×844`).
- **Accessibility:** Skip-to-content link (`.skip-link`), semantic landmarks (`header`, `nav`, `main`, `article`, `footer`), `aria-current="page"`, `aria-pressed` on mode toggles, `aria-live="polite"` mode banner, and high-visibility `:focus-visible` outlines.

## Related Documents

- [PUBLICATION_PROTOCOL.md](PUBLICATION_PROTOCOL.md)
- [PHASE_3_REPORT.md](PHASE_3_REPORT.md)
