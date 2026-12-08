/**
 * Dead Reckoning — Public Observatory Frontend Application (Vanilla ES Modules).
 *
 * Strictly enforces Live Authorized vs. Synthetic Demonstration separation,
 * fail-closed presentation states, accessible keyboard navigation, and
 * independent client-side cryptographic verification.
 */

import {
  bindChartTooltips,
  renderBrierCiSvg,
  renderCalibrationSvg,
  renderHorizontalBars,
  renderSurvivalSvg,
  renderTransitionMatrixTable,
} from "./charts.js";
import { mapAiCompetitionRows } from "./ai_competition.js";
import { verifyReceiptLocally } from "./crypto.js";

const state = {
  mode: "live", // "live" | "demo"
  route: window.location.pathname || "/",
  cache: { live: null, demo: null },
  error: null,
  selectedReceiptIdx: 0,
};

function esc(val) {
  return String(val ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function fmtNum(val, digits = 0) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return "—";
  return Number(val).toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function fmtUtc(isoOrEpoch) {
  if (!isoOrEpoch) return "—";
  const d =
    typeof isoOrEpoch === "number" ? new Date(isoOrEpoch * 1000) : new Date(String(isoOrEpoch));
  return Number.isNaN(d.getTime()) ? String(isoOrEpoch) : d.toISOString().replace(".000Z", "Z");
}

function modeBadge(presentationMode) {
  switch (presentationMode) {
    case "live_authorized":
      return `<span class="badge badge-live">Live Authorized</span>`;
    case "synthetic_demo":
      return `<span class="badge badge-demo">Synthetic Demo</span>`;
    case "insufficient_evidence":
      return `<span class="badge badge-insufficient">Collecting Evidence</span>`;
    case "licensing_restricted":
      return `<span class="badge badge-restricted">Licensing Restricted</span>`;
    default:
      return `<span class="badge badge-fail">Temporarily Unavailable</span>`;
  }
}

function setTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  localStorage.setItem("dr-theme", theme);
  const lbl = document.getElementById("theme-label");
  if (lbl) lbl.textContent = theme === "dark" ? "Light" : "Dark";
}

function initTheme() {
  const saved = localStorage.getItem("dr-theme");
  if (saved === "light" || saved === "dark") {
    setTheme(saved);
  } else {
    const prefersLight = window.matchMedia?.("(prefers-color-scheme: light)")?.matches;
    setTheme(prefersLight ? "light" : "dark");
  }
}

async function fetchBundle(mode) {
  if (mode === "demo" && state.cache[mode]) return state.cache[mode];
  const resp = await fetch(`/api/snapshot?mode=${mode}`, {
    headers: { Accept: "application/json" },
  });
  const data = await resp.json();
  if (!resp.ok) {
    throw new Error(data.message || data.error || `HTTP ${resp.status}`);
  }
  state.cache[mode] = data;
  return data;
}

function updateModeBanner(bundle) {
  const el = document.getElementById("mode-banner");
  const btnLive = document.getElementById("btn-mode-live");
  const btnDemo = document.getElementById("btn-mode-demo");

  btnLive?.classList.toggle("is-active", state.mode === "live");
  btnLive?.setAttribute("aria-pressed", String(state.mode === "live"));
  btnDemo?.classList.toggle("is-active", state.mode === "demo");
  btnDemo?.setAttribute("aria-pressed", String(state.mode === "demo"));

  if (!el) return;
  el.className = "mode-banner";

  if (state.error) {
    el.classList.add("is-error");
    el.innerHTML = `<div class="mode-banner-inner">
      <div><span class="badge badge-fail">Temporarily Unavailable</span> <strong>Public artifact unavailable:</strong> ${esc(state.error)}</div>
    </div>`;
    return;
  }

  if (state.mode === "demo") {
    el.classList.add("is-demo");
    el.innerHTML = `<div class="mode-banner-inner">
      <div>
        <span class="badge badge-demo">Synthetic Demonstration Data</span>
        <strong>Non-live validation fixture:</strong> All charts, Kaplan–Meier curves, Proof of Signal scores, Merkle proofs, and Daily Reckoning drafts below are computed by the production engine on seeded synthetic cohorts — never live Solana markets.
      </div>
      <button type="button" class="btn btn-secondary" id="banner-return-live">Return to Live View</button>
    </div>`;
    document.getElementById("banner-return-live")?.addEventListener("click", () => switchMode("live"));
    return;
  }

  el.classList.add("is-live");
  el.innerHTML = `<div class="mode-banner-inner">
    <div>
      <span class="badge badge-live">Live Authorized Telemetry</span>
      Sanitized operational &amp; independently sourced Solana PumpSwap evidence &middot; Generated <span class="mono">${esc(fmtUtc(bundle?.generated_at_utc))}</span> &middot; Methodology <span class="mono">${esc(bundle?.methodology_version || "observatory/v2.0")}</span>
    </div>
    <button type="button" class="btn btn-amber" id="banner-open-demo">Explore Full Synthetic Demo</button>
  </div>`;
  document.getElementById("banner-open-demo")?.addEventListener("click", () => switchMode("demo"));
}

function updateNavActive() {
  const path = state.route;
  document.querySelectorAll(".nav-link").forEach((a) => {
    const href = a.getAttribute("data-nav");
    const active = href === "/" ? path === "/" : path === href || path.startsWith(href + "/");
    if (active) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
}

// ---------------------------------------------------------------------------
// View 1: Observatory (/)
// ---------------------------------------------------------------------------
function renderObservatory(bundle) {
  const obs = bundle.panels.observatory;
  if (Number.isInteger(obs.independent_pools)) {
    const q = bundle.panels.data_quality;
    return `<h1>Observatory</h1>
      <p class="section-lead">We track liquidity and trading in a sample of Solana pools, forecast what happens in the next hour, and publish commitments so readers can check when predictions were made.</p>
      <section class="panel"><h2>Independent PumpSwap observations</h2>
      <p>${fmtNum(obs.independent_pools)} tracked pools · ${fmtNum(obs.independent_snapshots)} finalized balance snapshots</p>
      <p>Latest snapshot <time>${esc(fmtUtc(obs.last_snapshot_utc))}</time>. The latest collection read ${fmtNum(q?.snapshotted_pools)} of ${fmtNum(q?.tracked_pools)} tracked pools. Transaction sampling is incomplete.</p>
      <p>${esc(obs.presentation_note)}</p><a href="/proof-of-signal" data-nav="/proof-of-signal">See forecast activity</a></section>
      ${renderLicensedResearch(bundle)}`;
  }
  const df = obs.discovery_frame || {};
  const mc = obs.monitored_cohort || {};
  const ind = obs.independent_onchain || {};
  const health = bundle.system_health || {};
  const ingest = health.ingest_service || {};
  const fc = health.forecast_service || {};
  const lc = obs.lifecycle_distribution || {};

  return `
    <div class="section-head">
      <div>
        <h1>Observatory</h1>
        <p class="section-lead">
          Prospective Solana market ecology coverage separating raw launchpad discovery frames from
          stratified monitored cohorts and independently sourced Solana Mainnet PumpSwap observations.
        </p>
      </div>
      ${modeBadge(obs.presentation_mode)}
    </div>

    <div class="grid grid-4" style="margin-bottom:1rem">
      <div class="kpi-card">
        <div class="kpi-label">Discovery Frame Pools</div>
        <div class="kpi-value">${fmtNum(df.discovered_pools)}</div>
        <div class="kpi-sub">${fmtNum(df.distinct_base_mints)} distinct base mints &middot; ${fmtNum(df.distinct_quote_mints)} quote mints</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Monitored Cohort Panel</div>
        <div class="kpi-value">${fmtNum(mc.selected_pools)} <span class="panel-meta">/ ${fmtNum(mc.target_panel_cap)} cap</span></div>
        <div class="kpi-sub">${fmtNum(mc.snapshot_rows)} scheduled snapshots &middot; ${fmtNum(mc.gap_rows)} gaps</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Independent PumpSwap</div>
        <div class="kpi-value">${fmtNum(ind.tracked_pools)} pools</div>
        <div class="kpi-sub">${fmtNum(ind.snapshots)} finalized RPC snapshots &middot; ${fmtNum(ind.forecasts_issued)} forecasts</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Observation Cadence</div>
        <div class="kpi-value">${fmtNum(ingest.cadence_minutes || 15)}m UTC</div>
        <div class="kpi-sub">${fmtNum(ingest.discovery_slots)} slots &middot; avg discovery lag ${fmtNum(df.avg_discovery_lag_s, 1)}s</div>
      </div>
    </div>

    <div class="grid grid-2">
      <section class="panel">
        <div class="panel-header">
          <h2 class="panel-title">Discovery Frame DEX Concentration</h2>
          ${modeBadge(obs.presentation_mode)}
        </div>
        ${renderHorizontalBars(df.dex_concentration || [], {
          labelKey: "dex",
          valueKey: "discovered_count",
          subFn: (r) => `${fmtNum(r.avg_discovery_lag_s, 0)}s lag`,
        })}
        <div class="panel-foot">
          <span>Frame representativeness: <span class="mono">${esc(df.representativeness)}</span></span>
          <span>Never extrapolate page-1 discovery turnover to all Solana tokens.</span>
        </div>
      </section>

      <section class="panel">
        <div class="panel-header">
          <h2 class="panel-title">Monitored Cohort Lifecycle Distribution</h2>
          ${modeBadge(lc.presentation_mode)}
        </div>
        ${
          lc.counts
            ? renderHorizontalBars(
                Object.entries(lc.counts).map(([k, v]) => ({ state: k, count: v })),
                { labelKey: "state", valueKey: "count", barClass: "amber" },
              )
            : `<div class="notice notice-restricted">
                <div class="notice-title">CoinGecko Market Ecology Derivatives Gated</div>
                <p style="margin:0">${esc(lc.reason)}</p>
              </div>`
        }
        <div class="panel-foot">
          <span>Rules: <span class="mono">${esc(bundle.lifecycle_rule_version)}</span></span>
          <span>Missing slots never trigger dormancy or collapse.</span>
        </div>
      </section>
    </div>

    <div class="grid grid-2">
      <section class="panel">
        <div class="panel-header">
          <h2 class="panel-title">Freshness, Cadence &amp; Isolation Telemetry</h2>
          <span class="badge badge-ok">Zero Private Bindings</span>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr><th>Service</th><th>Status</th><th class="num">Cadence</th><th>Latest Observation (UTC)</th></tr>
            </thead>
            <tbody>
              <tr>
                <td class="mono">dead-reckoning-ingest</td>
                <td>${esc(ingest.status)}</td>
                <td class="num">${fmtNum(ingest.cadence_minutes)}m</td>
                <td class="mono">${esc(fmtUtc(ingest.last_observation_utc))}</td>
              </tr>
              <tr>
                <td class="mono">dead-reckoning-forecast</td>
                <td>${esc(fc.status)}</td>
                <td class="num">${fmtNum(fc.cadence_minutes)}m</td>
                <td class="mono">${esc(fmtUtc(fc.last_independent_snapshot_utc))}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="panel-foot">
          <span>Retention: <span class="mono">${esc(ingest.retention_policy)}</span></span>
          <span>Daily API headroom: <span class="mono">${fmtNum(ingest.credit_headroom_pct, 1)}%</span></span>
        </div>
      </section>

      <section class="panel">
        <div class="panel-header">
          <h2 class="panel-title">Proof of Signal Activity Pulse</h2>
          <a href="/proof-of-signal" data-nav="/proof-of-signal" class="mono" style="font-size:0.76rem">Open Benchmark &rarr;</a>
        </div>
        <div class="grid grid-2" style="gap:0.65rem">
          <div class="kpi-card">
            <div class="kpi-label">Forecasts Issued</div>
            <div class="kpi-value">${fmtNum(ind.forecasts_issued)}</div>
            <div class="kpi-sub">${fmtNum(ind.rounds_issued)} pre-registered rounds</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">Settled / Committed</div>
            <div class="kpi-value">${fmtNum(ind.resolutions_settled)} / ${fmtNum(ind.merkle_commitments)}</div>
            <div class="kpi-sub">Idempotent outcomes &middot; Merkle batches</div>
          </div>
        </div>
        <div class="panel-foot">
          <span>Source: <span class="mono">${esc(ind.protocol)}</span></span>
          <span><a href="/receipts" data-nav="/receipts">Verify cryptographic receipts &rarr;</a></span>
        </div>
      </section>
    </div>

    <section class="panel">
      <div class="panel-header">
        <h2 class="panel-title">Scope &amp; Methodological Limitations</h2>
        <span class="panel-meta">Classification: ${esc(obs.evidence_classification)}</span>
      </div>
      <ul style="margin:0;padding-left:1.2rem;color:var(--text-secondary);font-size:0.88rem">
        ${(obs.limitations || []).map((l) => `<li>${esc(l)}</li>`).join("")}
      </ul>
    </section>
  `;
}

// ---------------------------------------------------------------------------
// Licensed CoinGecko aggregate research (rendered only when authorized)
// ---------------------------------------------------------------------------
function renderLicensedResearch(bundle) {
  const panel = bundle.panels.licensed_research;
  if (!panel) return "";

  const population = panel.population || {};
  const lifecycle = Object.entries(panel.lifecycle_distribution || {})
    .filter(([, count]) => Number(count) > 0)
    .sort((a, b) => Number(b[1]) - Number(a[1]))
    .map(([state, count]) => ({ state, count }));
  const dex = Object.entries(panel.dex_concentration || {}).map(([id, row]) => ({
    dex: id,
    ...row,
  }));
  const cohorts = panel.cohorts || [];
  const quality = panel.data_quality || {};
  const horizons = panel.horizons || [];
  const incidence = panel.distress_incidence || {};
  const edition = panel.edition || {};
  const basis = bundle.licensed_edition || {};

  return `
    <section class="panel" id="licensed-research">
      <div class="panel-header">
        <div>
          <h2 class="panel-title">CoinGecko Population Research</h2>
          <div class="panel-meta">
            Dated edition ${esc(edition.edition_date_utc || basis.edition_date_utc || "—")}
            &middot; observation period ${fmtUtc(panel.observation_period?.start_utc)} → ${fmtUtc(panel.observation_period?.end_utc)}
            &middot; ${fmtNum(quality.retention_hours_authorized)}h authorized retention
          </div>
        </div>
        ${modeBadge(panel.presentation_mode)}
      </div>
      <div class="panel-foot" style="margin-bottom:0.9rem">
        <span>
          <strong>Data provided by <a href="https://www.coingecko.com/en/api" rel="noopener noreferrer">CoinGecko API</a></strong>
          &middot; <a href="https://www.geckoterminal.com" rel="noopener noreferrer">On-chain data provided by GeckoTerminal</a>
        </span>
        <span>Aggregate figures only — no raw observations, datasets or pool identities are published</span>
      </div>

      <p class="section-lead" style="margin-top:0">
        Long-tail Solana tokens live or die market by market: a pool can hold liquidity for months, drift into
        dormancy, revive, or fail outright. This panel summarises that ecology across a bounded panel of pools
        using CoinGecko-licensed market observations, independently of the Solana on-chain evidence elsewhere on
        this site. It is descriptive research, not a survival guarantee for any individual token.
      </p>

      <div class="grid grid-2">
        <div>
          <h3 class="panel-title" style="font-size:0.95rem">Population &amp; coverage</h3>
          <table class="data-table">
            <tbody>
              <tr><td>Monitored pools</td><td class="num">${fmtNum(population.monitored_pools)}</td></tr>
              <tr><td>Discovery frame pools</td><td class="num">${fmtNum(population.total_pools)}</td></tr>
              <tr><td>Distinct base mints (clusters)</td><td class="num">${fmtNum(population.distinct_base_mints)}</td></tr>
              <tr><td>Observed collection windows</td><td class="num">${fmtNum(quality.windows_observed)}</td></tr>
              <tr><td>Archived observations</td><td class="num">${fmtNum(quality.archived_rows)}</td></tr>
              <tr><td>Recorded gaps</td><td class="num">${fmtNum(quality.recorded_gaps)}</td></tr>
              <tr><td>Dormant or distressed now</td><td class="num">${fmtNum(incidence.events)} / ${fmtNum(incidence.n_subjects)}</td></tr>
            </tbody>
          </table>
        </div>
        <div>
          <h3 class="panel-title" style="font-size:0.95rem">Lifecycle distribution</h3>
          ${renderHorizontalBars(lifecycle, { labelKey: "state", valueKey: "count" })}
          <p class="panel-meta" style="margin-top:0.5rem">${esc(panel.lifecycle_definition || "")}</p>
          <h3 class="panel-title" style="font-size:0.95rem;margin-top:0.8rem">DEX concentration</h3>
          ${renderHorizontalBars(dex, {
            labelKey: "dex",
            valueKey: "pools_discovered",
            subFn: (r) => `${fmtNum(r.selected_pools)} monitored`,
          })}
        </div>
      </div>

      <div class="panel-header" style="margin-top:1rem">
        <h3 class="panel-title" style="font-size:0.95rem">Cohorts and horizon evidence</h3>
        <span class="panel-meta">A horizon appears as evidence only when the archived span and sample size support it</span>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr><th>Discovery cohort (UTC)</th><th class="num">Pools</th><th class="num">Share of frame</th><th class="num">Monitored</th></tr>
          </thead>
          <tbody>
            ${cohorts
              .map(
                (c) => `<tr><td class="mono">${esc(c.discovery_day_utc)}</td><td class="num">${fmtNum(c.pools)}</td><td class="num">${fmtNum((c.share || 0) * 100, 1)}%</td><td class="num">${fmtNum(c.observed_pools)}</td></tr>`,
              )
              .join("")}
          </tbody>
        </table>
      </div>
      <div class="table-wrap" style="margin-top:0.8rem">
        <table class="data-table">
          <thead><tr><th>Horizon</th><th>Status</th><th class="num">Required hours</th><th>Reason</th></tr></thead>
          <tbody>
            ${horizons
              .map(
                (h) => `<tr>
                  <td class="mono">${esc(h.horizon)}</td>
                  <td>${h.status === "evidence_available" ? '<span class="badge badge-ok">Evidence available</span>' : '<span class="badge badge-insufficient">Insufficient evidence</span>'}</td>
                  <td class="num">${fmtNum(h.required_hours)}</td>
                  <td class="mono">${esc(h.reason || "—")}</td>
                </tr>`,
              )
              .join("")}
          </tbody>
        </table>
      </div>

      <div class="notice" style="margin-top:1rem">
        <div class="notice-title">Authorization basis</div>
        <p style="margin:0 0 0.4rem">
          Published under the owner-approved interpretation of CoinGecko support ticket #26850 and the hackathon
          Analyst entitlement (${esc(basis.authority_source || "owner_approved_interpretation")}).
          This is an interpretation of the applicable research terms, <strong>not</strong> explicit written approval
          of every use. Raw observations, reusable datasets, per-pool records and private previews are never published,
          and external AI transfer, LLM training and permanent on-chain commitments of licensed data remain disabled.
        </p>
        <p class="panel-meta" style="margin:0">Edition digest <span class="mono">${esc((basis.sha256 || "").slice(0, 16))}…</span> &middot; refreshed ${fmtUtc(basis.generated_at_utc)}</p>
      </div>
      <div class="panel-foot">
        <span>${esc((panel.limitations || [])[0] || "")}</span>
        <span>Separate from the independent Solana evidence population — never pooled.</span>
      </div>
    </section>
  `;
}

// ---------------------------------------------------------------------------
// View 2: Lifecycle Atlas (/atlas)
// ---------------------------------------------------------------------------
function renderAtlas(bundle) {
  const atlas = bundle.panels.lifecycle_atlas ?? {presentation_mode: "licensing_restricted", reason: "Live population survival estimates are withheld pending licensing clearance and adequate follow-up."};
  const restricted = atlas.presentation_mode !== "synthetic_demo" && atlas.presentation_mode !== "live_authorized";
  const kmAll = atlas.survival_curves?.all;
  const kmByStratum = atlas.survival_curves?.by_stratum;

  return `
    <div class="section-head">
      <div>
        <h1>Lifecycle Atlas</h1>
        <p class="section-lead">
          Kaplan–Meier cohort survival with Kalbfleisch–Prentice 95% confidence bands, age-conditioned survival,
          recurrent lifecycle transition matrices (Wilson CIs), and discovery-bias diagnostics.
        </p>
      </div>
      ${modeBadge(atlas.presentation_mode)}
    </div>

    ${
      restricted
        ? `<div class="notice notice-restricted">
            <div class="notice-title">Live Cohort Survival &amp; Transition Curves Suppressed (${esc(atlas.presentation_mode)})</div>
            <p style="margin:0 0 0.6rem">${esc(atlas.reason)}</p>
            <button type="button" class="btn btn-amber" id="atlas-switch-demo">Open Synthetic Demonstration Atlas (n=120)</button>
          </div>`
        : `
      <section class="panel">
        <div class="panel-header">
          <h2 class="panel-title">Cohort Survival Curves (Kaplan–Meier, First Liquidity Distress)</h2>
          <span class="panel-meta">n=${fmtNum(kmAll?.n_subjects)} &middot; events=${fmtNum(kmAll?.events)} &middot; censored=${fmtNum(kmAll?.censored)} (${fmtNum((kmAll?.censored_fraction || 0) * 100, 1)}%)</span>
        </div>
        ${renderSurvivalSvg(kmAll, kmByStratum, "km-main")}
        <div class="panel-foot">
          <span>Estimator: Kaplan–Meier with Greenwood SE &amp; log-log 95% CI &middot; ${atlas.presentation_mode === "synthetic_demo" ? "Synthetic fixture data — " : ""}Source attribution: <a href="https://www.coingecko.com/en/api" rel="noopener noreferrer">Data provided by CoinGecko API</a> &middot; <a href="https://www.geckoterminal.com" rel="noopener noreferrer">On-chain data provided by GeckoTerminal</a></span>
          <span>Sensitivity bounds (all-event / all-survive): <span class="mono">${fmtNum(kmAll?.sensitivity_bounds?.lower_all_censored_event, 3)} – ${fmtNum(kmAll?.sensitivity_bounds?.upper_all_censored_survive, 3)}</span></span>
        </div>
      </section>

      <div class="grid grid-2">
        <section class="panel">
          <div class="panel-header">
            <h2 class="panel-title">Age-Conditioned 6h Survival P(T &gt; a + 6h | T &gt; a)</h2>
            ${modeBadge(atlas.presentation_mode)}
          </div>
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr><th class="num">Age a</th><th class="num">At Risk n</th><th class="num">Cond. Survival</th><th>Stability</th></tr>
              </thead>
              <tbody>
                ${(atlas.age_conditioned || [])
                  .map(
                    (row) => `<tr>
                      <td class="num">${fmtNum(row.current_age / 3600, 0)}h</td>
                      <td class="num">${fmtNum(row.n_at_risk_at_age)}</td>
                      <td class="num">${row.unstable ? "Suppressed (n<10)" : fmtNum((row.conditional_survival || 0) * 100, 1) + "%"}</td>
                      <td>${row.unstable ? '<span class="badge badge-insufficient">Unstable</span>' : '<span class="badge badge-ok">Qualified</span>'}</td>
                    </tr>`,
                  )
                  .join("")}
              </tbody>
            </table>
          </div>
          <div class="panel-foot">
            <span>Estimates with n_at_risk &lt; 10 are automatically suppressed.</span>
          </div>
        </section>

        <section class="panel">
          <div class="panel-header">
            <h2 class="panel-title">Liquidity Stratum Survival Comparison</h2>
            ${modeBadge(atlas.presentation_mode)}
          </div>
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr><th>Stratum</th><th class="num">n</th><th class="num">Events</th><th class="num">Censored</th><th class="num">Median Survival</th><th class="num">24h S(t)</th></tr>
              </thead>
              <tbody>
                ${(atlas.stratum_comparison || [])
                  .map(
                    (s) => `<tr>
                      <td class="mono">${esc(s.stratum)}</td>
                      <td class="num">${fmtNum(s.n)}</td>
                      <td class="num">${fmtNum(s.events)}</td>
                      <td class="num">${fmtNum(s.censored)}</td>
                      <td class="num">${s.median_survival_h !== null ? s.median_survival_h + "h" : "&gt;24h"}</td>
                      <td class="num">${fmtNum((s.final_survival || 0) * 100, 1)}%</td>
                    </tr>`,
                  )
                  .join("")}
              </tbody>
            </table>
          </div>
          <div class="panel-foot">
            <span>Strata defined at cohort entry (no look-ahead reclassification).</span>
          </div>
        </section>
      </div>

      <section class="panel">
        <div class="panel-header">
          <h2 class="panel-title">Recurrent Lifecycle Transition Matrix (lifecycle/v1.1)</h2>
          <span class="panel-meta">Hover any cell for exact count &amp; Wilson 95% CI</span>
        </div>
        ${renderTransitionMatrixTable(atlas.transition_matrix)}
        <div class="panel-foot">
          <span>Dormancy (6h continuous zero-tx) and revival (1h continuous recovery) are modeled separately from first-event failure.</span>
          <span>Rows with n &lt; 10 suppressed.</span>
        </div>
      </section>
    `
    }

    <section class="panel">
      <div class="panel-header">
        <h2 class="panel-title">Discovery Bias &amp; Observation Missingness Audit</h2>
        <span class="panel-meta">Missingness gaps: ${fmtNum(atlas.discovery_bias?.missingness_gaps)}</span>
      </div>
      ${renderHorizontalBars(atlas.discovery_bias?.dex_concentration || [], {
        labelKey: "dex",
        valueKey: "discovered_count",
        subFn: (r) => `${fmtNum(r.avg_discovery_lag_s, 0)}s avg lag`,
      })}
      <div class="panel-foot">
        <span>${esc((atlas.limitations || [])[0] || "")}</span>
      </div>
    </section>

    ${renderLicensedResearch(bundle)}
  `;
}

// ---------------------------------------------------------------------------
// View 3: Proof of Signal (/proof-of-signal)
// ---------------------------------------------------------------------------
function renderProofOfSignal(bundle) {
  const pos = bundle.panels.proof_of_signal;
  const act = pos.activity ?? {
    ...pos, forecasts_submitted: pos.forecasts_issued, pending: pos.challenges - pos.resolutions,
    censored: pos.censored_incomplete_coverage,
  };
  const lb = pos.leaderboard;
  const models = lb?.models || [];
  const topModel = models[0];

  return `
    <div class="section-head">
      <div>
        <h1>Proof of Signal</h1>
        <p class="section-lead">
          Fair forecasting competition comparing naive baselines, fitted statistical models, and zero-shot AI agents
          on identical frozen point-in-time EvidencePackets with proper scoring rules and cluster-level CIs.
        </p>
      </div>
      ${modeBadge(pos.presentation_mode)}
    </div>

    <div class="grid grid-4" style="margin-bottom:1rem">
      <div class="kpi-card">
        <div class="kpi-label">Prospective Forecasts</div>
        <div class="kpi-value">${fmtNum(act.forecasts_submitted)}</div>
        <div class="kpi-sub">${fmtNum(act.rounds)} rounds &middot; ${fmtNum(act.challenges)} challenges</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Resolved Outcomes</div>
        <div class="kpi-value">${fmtNum((act.resolved_positive || 0) + (act.resolved_negative || 0))}</div>
        <div class="kpi-sub">+${fmtNum(act.resolved_positive)} pos / ${fmtNum(act.resolved_negative)} neg &middot; ${fmtNum(act.pending)} pending</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Censored / Abstained</div>
        <div class="kpi-value">${fmtNum(act.censored)} / ${fmtNum(act.abstentions)}</div>
        <div class="kpi-sub">Explicit censoring &amp; abstention accounting</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Minimum Ranking Floor</div>
        <div class="kpi-value">n &ge; ${fmtNum(pos.min_sample_size || 20)}</div>
        <div class="kpi-sub">&ge;80% matched-case overlap required</div>
      </div>
    </div>

    ${
      !lb
        ? `<div class="notice notice-amber">
            <div class="notice-title">Collecting Evidence — Rankings Withheld Until Eligibility Thresholds Are Met</div>
            <p style="margin:0 0 0.6rem">${esc(pos.collecting_evidence_message || "Historical resolution counts include labels excluded by the independent audit. Predictive skill has yet to be established.")}</p>
            <button type="button" class="btn btn-amber" id="pos-switch-demo">Inspect Synthetic Proof of Signal Benchmark (n=40 clusters)</button>
          </div>`
        : `
      <section class="panel">
        <div class="panel-header">
          <h2 class="panel-title">Matched-Case Leaderboard (Primary Metric: Brier Score &amp; Clipped Log Loss)</h2>
          <span class="panel-meta">Reference baseline: ${esc(lb.reference_baseline)}</span>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Model</th>
                <th>Tier / Fit</th>
                <th class="num">Scored n</th>
                <th class="num">Brier (95% Cluster CI)</th>
                <th class="num">Brier Skill</th>
                <th class="num">Log Loss</th>
                <th class="num">Abstain</th>
                <th class="num">Latency / Cost</th>
              </tr>
            </thead>
            <tbody>
              ${models
                .map((m) => {
                  const ci = m.brier_ci_95_cluster || {};
                  const econ = m.economics || {};
                  return `<tr>
                    <td class="mono">${esc(m.model_id)}</td>
                    <td>${esc(m.tier)} &middot; ${m.is_trained ? "Fitted" : "Zero-shot"}</td>
                    <td class="num">${fmtNum(m.scored_n)} (${fmtNum(ci.clusters)} cl.)</td>
                    <td class="num">${fmtNum(m.brier_score, 4)} <span class="panel-meta">[${fmtNum(ci.ci_low, 3)}–${fmtNum(ci.ci_high, 3)}]</span></td>
                    <td class="num">${m.brier_skill_vs_baseline !== null ? (m.brier_skill_vs_baseline >= 0 ? "+" : "") + fmtNum(m.brier_skill_vs_baseline * 100, 1) + "%" : "ref"}</td>
                    <td class="num">${fmtNum(m.clipped_log_loss, 4)}</td>
                    <td class="num">${fmtNum((m.abstention_rate || 0) * 100, 1)}%</td>
                    <td class="num">${fmtNum(econ.mean_latency_ms, 2)}ms / $${fmtNum(econ.total_cost_usd, 4)}</td>
                  </tr>`;
                })
                .join("")}
            </tbody>
          </table>
        </div>
        <div class="panel-foot">
          <span>Raw accuracy is never used as the primary ranking metric. Cluster bootstrap resamples whole base_mint clusters.</span>
          <span>Target: <span class="mono">quote_reserve_drop_50 (1h)</span></span>
        </div>
      </section>

      <div class="grid grid-2">
        <section class="panel">
          <div class="panel-header">
            <h2 class="panel-title">Brier Score &amp; 95% Cluster Bootstrap CIs</h2>
            <span class="panel-meta">Lower is better</span>
          </div>
          ${renderBrierCiSvg(models)}
        </section>

        <section class="panel">
          <div class="panel-header">
            <h2 class="panel-title">Murphy Calibration Curve (${esc(topModel?.model_id || "")})</h2>
            <span class="panel-meta">Rel=${fmtNum(topModel?.murphy_decomposition?.reliability, 4)} &middot; Res=${fmtNum(topModel?.murphy_decomposition?.resolution, 4)} &middot; Unc=${fmtNum(topModel?.murphy_decomposition?.uncertainty, 4)}</span>
          </div>
          ${renderCalibrationSvg(topModel?.murphy_decomposition, topModel?.model_id, "cal-top")}
        </section>
      </div>

      <section class="panel">
        <div class="panel-header">
          <h2 class="panel-title">Matched-Case Pairwise Comparisons vs. Reference Baseline</h2>
          <span class="panel-meta">Negative delta = lower loss (better)</span>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr><th>Model</th><th class="num">Matched n</th><th class="num">Overlap</th><th class="num">&Delta; Brier (95% Cluster CI)</th><th class="num">&Delta; Log Loss</th><th>Qualification</th></tr>
            </thead>
            <tbody>
              ${(lb.matched_vs_reference || [])
                .map(
                  (c) => `<tr>
                    <td class="mono">${esc(c.model_a)}</td>
                    <td class="num">${fmtNum(c.matched_n)}</td>
                    <td class="num">${fmtNum((c.population_overlap_ratio || 0) * 100, 1)}%</td>
                    <td class="num">${fmtNum(c.brier_delta_a_minus_b?.mean, 4)} [${fmtNum(c.brier_delta_a_minus_b?.ci_low, 4)}, ${fmtNum(c.brier_delta_a_minus_b?.ci_high, 4)}]</td>
                    <td class="num">${fmtNum(c.log_loss_delta_a_minus_b?.mean, 4)}</td>
                    <td>${c.qualified_ranking ? '<span class="badge badge-ok">Qualified</span>' : '<span class="badge badge-insufficient">Unqualified</span>'}</td>
                  </tr>`,
                )
                .join("")}
            </tbody>
          </table>
        </div>
      </section>
    `
    }

    <section class="panel">
      <div class="panel-header">
        <h2 class="panel-title">Registered Model Roster (Naive vs. Fitted Statistical vs. AI)</h2>
        <span class="panel-meta">Prompt: pos-prompt/v1.0 &middot; Features: ${esc(bundle.feature_version)}</span>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr><th>Model ID</th><th>Category</th><th>Production Status</th><th>Runtime &amp; Scope</th></tr>
          </thead>
          <tbody>
            ${(pos.model_registry || [])
              .map(
                (m) => `<tr>
                  <td class="mono">${esc(m.model_id)}<div class="panel-meta">${esc(m.model_revision)}</div></td>
                  <td>${esc(m.category_label)}</td>
                  <td>${m.production_active ? '<span class="badge badge-live">Active</span>' : '<span class="badge badge-restricted">Offline / Gated</span>'}</td>
                  <td><div>${esc(m.description)}</div><div class="panel-meta">${esc(m.runtime)}</div></td>
                </tr>`,
              )
              .join("")}
          </tbody>
        </table>
      </div>
    </section>
  ${renderAiCompetition(bundle)}
  `;
}

// ---------------------------------------------------------------------------
// Dated research digest (Daily Reckoning edition body)
// ---------------------------------------------------------------------------
function renderResearchDigest(bundle) {
  const d = bundle.panels?.licensed_research?.research_digest;
  if (!d) return "";
  const badge = (c) =>
    c === "descriptive"
      ? '<span class="badge badge-ok">Descriptive</span>'
      : c === "exploratory_pilot"
        ? '<span class="badge badge-insufficient">Exploratory pilot</span>'
        : '<span class="badge badge-restricted">Operational</span>';
  const lane = (l) =>
    l === "coingecko" ? "CoinGecko lane" : "Independent Solana lane";
  return `
    <article class="panel" id="research-digest">
      <div class="panel-header">
        <div>
          <h2 class="panel-title">${esc(d.headline)}</h2>
          <div class="panel-meta">
            Edition ${esc(d.edition_date_utc)} &middot; data as of ${esc(d.as_of_utc)} &middot;
            ${Object.entries(d.observation_windows || {})
              .map(([k, v]) => `${esc(k.replace(/_/g, " "))}: ${esc(v)}`)
              .join(" &middot; ")}
          </div>
        </div>
      </div>
      <div class="panel-foot" style="margin-bottom:0.85rem">
        <span>
          <strong>Data provided by <a href="https://www.coingecko.com/en/api" rel="noopener noreferrer">CoinGecko API</a></strong>
          &middot; <a href="https://www.geckoterminal.com" rel="noopener noreferrer">On-chain data provided by GeckoTerminal</a>
        </span>
        <span>Independent Solana Mainnet PumpSwap lane reported separately — never pooled</span>
      </div>
      ${(d.findings || [])
        .map(
          (f, i) => `
        <section style="margin:1rem 0;padding-bottom:0.9rem;border-bottom:1px solid var(--border-hairline)">
          <div class="panel-header" style="margin-bottom:0.35rem">
            <h3 class="panel-title" style="font-size:0.98rem">${i + 1}. ${esc(f.headline)}</h3>
            <span style="display:flex;gap:0.35rem;align-items:center">${badge(f.classification)}<span class="panel-meta">${esc(lane(f.lane))}</span></span>
          </div>
          <p style="margin:0 0 0.4rem">${esc(f.detail)}</p>
          <p class="panel-meta" style="margin:0">Denominator: ${esc(f.denominator)}</p>
        </section>`,
        )
        .join("")}
      <div class="notice" style="margin-top:0.9rem">
        <div class="notice-title">Units, attribution and lane separation</div>
        <ul style="margin:0.3rem 0 0 1rem;padding:0">
          ${Object.entries(d.units_and_attribution || {})
            .map(([k, v]) => `<li>${esc(k.replace(/_/g, " "))}: ${esc(v)}</li>`)
            .join("")}
        </ul>
        <p class="panel-meta" style="margin:0.5rem 0 0">${esc(d.cross_lane_note)} &middot; Sources: <a href="https://www.coingecko.com/en/api" rel="noopener noreferrer">CoinGecko API</a> &middot; <a href="https://www.geckoterminal.com" rel="noopener noreferrer">GeckoTerminal</a></p>
      </div>
      <div class="notice notice-restricted" style="margin-top:0.9rem">
        <div class="notice-title">Evaluation status</div>
        <p style="margin:0 0 0.35rem">
          Attested, scientifically eligible AI cases: <strong>${fmtNum(d.evaluation_status?.attested_scientifically_eligible_ai_cases)}</strong>
          &middot; exploratory pilot scored cases: <strong>${fmtNum(d.evaluation_status?.exploratory_pilot_scored_cases)}</strong>
          &middot; positive outcomes in window: <strong>${fmtNum(d.evaluation_status?.positive_outcomes_in_window)}</strong>
          &middot; ranking published: <strong>${d.evaluation_status?.ranking_published ? "yes" : "no"}</strong>
        </p>
        <p style="margin:0">${esc(d.evaluation_status?.note || "")}</p>
      </div>
      <div class="panel-foot">
        <span>${esc((d.limitations || [])[0] || "")}</span>
        <span>Exploratory research. No predictive-skill or causal claim.</span>
      </div>
    </article>`;
}

// ---------------------------------------------------------------------------
// Proof of Signal: AI competition panel (Phase 5)
// ---------------------------------------------------------------------------
function renderAiCompetition(bundle) {
  const ai = bundle.panels?.ai_competition;
  if (!ai) return "";
  const roster = ai.roster || [];
  const models = ai.models || [];
  const budget = ai.budget || {};
  const evaluation = ai.evaluation || {};
  const running = ai.status === "running";
  return `
    <section class="panel" id="ai-competition">
      <div class="panel-header">
        <div>
          <h2 class="panel-title">AI competition (Proof of Signal)</h2>
          <div class="panel-meta">
            Protocol <span class="mono">${esc(ai.protocol_version || "ai-comp/v1")}</span>
            &middot; roster <span class="mono">${esc(ai.roster_version || "—")}</span>
            &middot; schedule ${(ai.schedule_utc_hours || []).map((h) => String(h).padStart(2, "0") + ":00").join(", ")} UTC
          </div>
        </div>
        <span class="badge ${running ? "badge-ok" : "badge-insufficient"}">${running ? "Running" : "Not started"}</span>
      </div>
      <p class="section-lead" style="margin-top:0">
        Five pinned third-party models receive the <strong>same frozen Solana evidence packet</strong> at the same cutoff and
        answer the same eligible questions as the conventional baselines. Their probabilities are committed to a Devnet memo
        <em>before</em> the forecast window opens. No model can browse, use tools or see any other competitor's answer.
      </p>

      <div class="grid grid-4" style="margin-bottom:0.8rem">
        <div class="kpi-card"><div class="kpi-label">Rounds</div><div class="kpi-value">${fmtNum(ai.rounds)}</div><div class="kpi-sub">${fmtNum(ai.commitments)} committed &middot; ${fmtNum(ai.verified_commitments)} verified</div></div>
        <div class="kpi-card"><div class="kpi-label">Cases</div><div class="kpi-value">${fmtNum(ai.cases)}</div><div class="kpi-sub">${fmtNum(ai.forecasts_issued)} AI probabilities &middot; ${fmtNum(ai.abstentions)} abstentions</div></div>
        <div class="kpi-card"><div class="kpi-label">Inference spend</div><div class="kpi-value">$${fmtNum(budget.spent_total_usd, 4)}</div><div class="kpi-sub">of $${fmtNum(budget.authorized_cumulative_hackathon_usd, 2)} authorized &middot; $${fmtNum(budget.authorized_daily_usd, 2)}/day</div></div>
        <div class="kpi-card"><div class="kpi-label">Evaluation</div><div class="kpi-value" style="font-size:1rem">${evaluation.eligible_resolved > 0 ? "Collecting" : "Insufficient evidence"}</div><div class="kpi-sub">${fmtNum(evaluation.eligible_resolved)} resolved &middot; ${fmtNum(evaluation.censored)} censored</div></div>
      </div>

      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Family</th><th>Pinned model</th><th class="num">Requests</th><th class="num">OK</th><th class="num">Failed</th><th class="num">Predictions</th><th class="num">Mean latency</th></tr></thead>
          <tbody>
            ${mapAiCompetitionRows(roster, models)
              .map(
                (m) => `<tr>
                  <td>${esc(m.family)}</td>
                  <td class="mono" style="font-size:0.75rem">${esc(m.model_id)}</td>
                  <td class="num">${fmtNum(m.requests)}</td>
                  <td class="num">${fmtNum(m.ok)}</td>
                  <td class="num">${fmtNum(m.failed)}</td>
                  <td class="num">${fmtNum(m.predictions)}</td>
                  <td class="num">${m.mean_latency_ms === null || m.mean_latency_ms === undefined ? "—" : fmtNum(m.mean_latency_ms, 0) + " ms"}</td>
                </tr>`,
              )
              .join("")}
          </tbody>
        </table>
      </div>

      <div class="notice" style="margin-top:0.9rem">
        <div class="notice-title">Research status</div>
        <p style="margin:0 0 0.4rem">
          ${esc(evaluation.note || "Scores are withheld until matched-case minimums are met.")}
          No AI model has demonstrated predictive advantage; a model that fails to beat persistence is a valid result.
          Ranking is deliberately not published while the evidence is insufficient.
        </p>
        <p class="panel-meta" style="margin:0">
          AI competitors receive independently sourced Solana evidence only. No CoinGecko observation or licensed derivative is ever sent to a model.
          Inference runs autonomously in Cloudflare with integer micro-USD accounting; the key is never exposed.
        </p>
      </div>
    </section>`;
}

// ---------------------------------------------------------------------------
// View 4: Receipt Book (/receipts)
// ---------------------------------------------------------------------------
function renderReceiptBook(bundle) {
  const rb = bundle.panels.receipt_book;
  const commits = rb.commitments || [];
  if (Object.hasOwn(rb, "verified_attestations")) {
    return `<h1>Receipt Book</h1><p class="section-lead">Recent round commitments on Solana Devnet</p>
      <section class="panel"><p>${fmtNum(commits.length)} recent batches shown. ${fmtNum(rb.verified_attestations)} round attestations recorded as verified in the preceding 24 hours. Each batch can contain several forecasts.</p>
      <p>Explorer links show the transaction. Checking a single forecast also requires its reveal and inclusion proof.</p>
      <div class="table-wrap"><table class="data-table"><thead><tr><th>Round</th><th>Forecasts</th><th>Receipt</th></tr></thead><tbody>
      ${commits.map(c => `<tr><td>${esc(c.round_id)}</td><td>${fmtNum(c.leaf_count)}</td><td>${c.verified && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(c.signature) ? `<a href="https://explorer.solana.com/tx/${c.signature}?cluster=devnet">Devnet transaction</a>` : "Unverified"}</td></tr>`).join("")}
      </tbody></table></div></section>`;
  }
  const net = rb.network_status || {};
  const selected = commits[state.selectedReceiptIdx] || commits[0] || null;

  return `
    <div class="section-head">
      <div>
        <h1>Receipt Book</h1>
        <p class="section-lead">
          Independent cryptographic verification of canonical <span class="mono">forecast/1</span> SHA-256 commitments,
          domain-separated <span class="mono">0x00/0x01</span> Merkle inclusion proofs, and compact Solana SPL Memo v2 receipts.
        </p>
      </div>
      ${modeBadge(rb.presentation_mode)}
    </div>

    <div class="grid grid-2" style="margin-bottom:1rem">
      <section class="panel" style="margin-bottom:0">
        <div class="panel-header">
          <h2 class="panel-title">What a Commitment PROVES</h2>
          <span class="badge badge-ok">Cryptographic Scope</span>
        </div>
        <ul style="margin:0;padding-left:1.2rem;font-size:0.86rem;color:var(--text-secondary)">
          ${(rb.proves || []).map((x) => `<li>${esc(x)}</li>`).join("")}
        </ul>
      </section>
      <section class="panel" style="margin-bottom:0">
        <div class="panel-header">
          <h2 class="panel-title">What a Commitment DOES NOT PROVE</h2>
          <span class="badge badge-restricted">Explicit Boundaries</span>
        </div>
        <ul style="margin:0;padding-left:1.2rem;font-size:0.86rem;color:var(--text-secondary)">
          ${(rb.does_not_prove || []).map((x) => `<li>${esc(x)}</li>`).join("")}
        </ul>
      </section>
    </div>

    <div class="notice notice-amber">
      <div class="notice-title">Attestation Network Status: ${esc(net.attestation_cluster || "solana-devnet")} (Mainnet Anchored: ${net.mainnet_anchored ? "Yes" : "No"})</div>
      <p style="margin:0">${esc(net.note || "")} Devnet signer: <span class="mono">${esc(net.devnet_signer_pubkey || "")}</span></p>
    </div>

    ${
      commits.length === 0
        ? `<div class="panel">
            <p class="panel-meta">No authorized public commitment receipts are staged in the current snapshot yet. Switch to Synthetic Demo Mode to run the interactive browser Merkle &amp; SHA-256 verifier.</p>
            <button type="button" class="btn btn-amber" id="rb-switch-demo">Load Verifiable Synthetic Receipts</button>
          </div>`
        : `
      <section class="panel">
        <div class="panel-header">
          <h2 class="panel-title">Authorized Public Commitments (${commits.length})</h2>
          <span class="panel-meta">Select any receipt to inspect &amp; verify locally in Web Crypto</span>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr><th>Round / Challenge</th><th>Model</th><th>Target</th><th class="num">Pred (ppm)</th><th>Commitment Digest</th><th>Network / Outcome</th><th>Action</th></tr>
            </thead>
            <tbody>
              ${commits
                .map(
                  (c, idx) => `<tr>
                    <td class="mono">${esc(c.round_id)}<div class="panel-meta">${esc(String(c.challenge_id || "").slice(0, 14))}...</div></td>
                    <td class="mono">${esc(c.model_id)}</td>
                    <td class="mono">${esc(c.target)} (${c.horizon_hours}h)</td>
                    <td class="num">${c.probability_ppm === null ? "ABSTAIN" : fmtNum(c.probability_ppm)}</td>
                    <td class="mono">${esc(String(c.commitment_digest || "").slice(0, 18))}...</td>
                    <td>
                      <div class="panel-meta">${esc(c.finality_status || c.network)}</div>
                      <div>${esc(c.resolution_status || "pending")}${c.outcome !== null && c.outcome !== undefined ? ` (y=${c.outcome})` : ""}</div>
                    </td>
                    <td><button type="button" class="btn btn-secondary btn-select-receipt" data-idx="${idx}">Inspect</button></td>
                  </tr>`,
                )
                .join("")}
            </tbody>
          </table>
        </div>
      </section>

      <section class="panel">
        <div class="panel-header">
          <h2 class="panel-title">Local Browser Cryptographic Verifier (Web Crypto SHA-256)</h2>
          <span class="badge badge-live">Zero Server Trust</span>
        </div>
        <div class="verifier-grid">
          <div>
            <label for="receipt-json-input" class="kpi-label" style="display:block;margin-bottom:0.4rem">Canonical Reveal Envelope + Merkle Proof JSON (editable for tamper testing)</label>
            <textarea id="receipt-json-input" class="code-area">${esc(JSON.stringify(selected, null, 2))}</textarea>
            <div class="btn-row">
              <button type="button" class="btn" id="btn-verify-local">Verify Cryptographically</button>
              <button type="button" class="btn btn-amber" id="btn-tamper-test">Tamper Test (+1 ppm)</button>
              <button type="button" class="btn btn-secondary" id="btn-reset-receipt">Reset Original</button>
            </div>
          </div>
          <div>
            <div class="kpi-label" style="margin-bottom:0.4rem">Independent Verification Result</div>
            <div id="verify-output" class="panel-meta">Click "Verify Cryptographically" to run local Web Crypto SHA-256 verification.</div>
          </div>
        </div>
      </section>
    `
    }
  `;
}

// ---------------------------------------------------------------------------
// View 5: The Daily Reckoning (/daily-reckoning)
// ---------------------------------------------------------------------------
function renderAiEditionNote(bundle) {
  const ai = bundle.panels?.ai_competition;
  if (!ai || !ai.rounds) return "";
  return `
    <section class="panel" id="ai-edition-note">
      <div class="panel-header">
        <div>
          <h2 class="panel-title">AI competition dispatch</h2>
          <div class="panel-meta">
            ${fmtNum(ai.rounds)} round(s) &middot; ${fmtNum(ai.cases)} cases &middot;
            ${fmtNum(ai.forecasts_issued)} AI probabilities &middot; ${fmtNum(ai.abstentions)} abstentions &middot;
            $${fmtNum((ai.budget || {}).spent_total_usd, 4)} inference spend
          </div>
        </div>
        <span class="badge badge-insufficient">Descriptive</span>
      </div>
      <p style="margin:0">
        Every AI prediction in this dispatch was committed to a Solana Devnet memo before its forecast window opened and is
        scored against the same matched baselines. These notes are generated deterministically from committed records:
        <strong>no AI model writes this narrative</strong>, and no model receives CoinGecko-licensed evidence.
        Comparative skill remains unpublished while the evidence is insufficient.
      </p>
    </section>`;
}

function renderDailyReckoning(bundle) {
  const hasLiveDigest = Boolean(bundle.panels?.licensed_research?.research_digest);
  const dr = bundle.panels.daily_reckoning ?? {
    presentation_mode: hasLiveDigest
      ? (bundle.panels.licensed_research.presentation_mode || "live_authorized")
      : "licensing_restricted",
    licensing_notice: "Publication of live CoinGecko-derived editions awaits written authorization.",
  };
  const editions = dr.editions || [];
  const slugMatch = state.route.match(/^\/daily-reckoning\/([^/]+)$/);
  const activeEdition = slugMatch
    ? editions.find((e) => e.slug === slugMatch[1]) || editions[0]
    : editions[0];

  return `
    <div class="section-head">
      <div>
        <h1>The Daily Reckoning</h1>
        <p class="section-lead">
          Dated Solana Market Ecology research dispatches pairing original analytical commentary with bounded,
          properly attributed aggregate market figures, explicit methodology, and revision history.
        </p>
      </div>
      <div style="display:flex;gap:0.5rem;align-items:center">
        ${modeBadge(dr.presentation_mode)}
        <a href="/rss.xml" class="btn btn-secondary">RSS Feed</a>
      </div>
    </div>

    ${renderResearchDigest(bundle)}
    ${renderAiEditionNote(bundle)}
    ${
      editions.length === 0
        ? `<div class="notice notice-restricted">
            <div class="notice-title">Live CoinGecko-Attributed Editions Gated Pending Question #7 Confirmation</div>
            <p style="margin:0 0 0.65rem">${esc(dr.licensing_notice)}</p>
            <button type="button" class="btn btn-amber" id="dr-switch-demo">Read Synthetic Validation Edition</button>
          </div>`
        : `
      <div class="grid grid-2">
        <aside class="panel" aria-label="Edition Archive">
          <div class="panel-header"><h2 class="panel-title">Chronological Archive</h2></div>
          <ul style="list-style:none;padding:0;margin:0;display:flex;flex-direction:column;gap:0.65rem">
            ${editions
              .map(
                (ed) => `<li style="padding-bottom:0.65rem;border-bottom:1px solid var(--border-hairline)">
                  <div class="mono" style="font-size:0.75rem;color:var(--text-muted)">${esc(ed.edition_date_utc)} &middot; ${esc(ed.revision)}</div>
                  <a href="/daily-reckoning/${esc(ed.slug)}" data-nav="/daily-reckoning/${esc(ed.slug)}" style="font-weight:600;display:block;margin:0.15rem 0">${esc(ed.title)}</a>
                  <div style="font-size:0.78rem;color:var(--text-secondary)">${esc(ed.summary)}</div>
                </li>`,
              )
              .join("")}
          </ul>
        </aside>

        <article class="panel article-prose">
          <div class="panel-header">
            <div>
              <div class="mono" style="font-size:0.74rem;color:var(--text-muted)">${esc(activeEdition.edition_date_utc)} UTC &middot; Canonical: ${esc(activeEdition.canonical_url)}</div>
              <h2 style="margin:0.2rem 0 0">${esc(activeEdition.title)}</h2>
            </div>
            ${activeEdition.synthetic_draft ? '<span class="badge badge-demo">Synthetic Validation Draft</span>' : '<span class="badge badge-live">Authorized Edition</span>'}
          </div>
          <pre>${esc(activeEdition.markdown)}</pre>
          <div class="panel-foot">
            <span>Revision History: ${(activeEdition.revisions || []).map((r) => `${r.version} (${r.at_utc})`).join(", ")}</span>
            <span><a href="https://www.coingecko.com/en/api" rel="noopener noreferrer">Data provided by CoinGecko API</a> &middot; <a href="https://www.geckoterminal.com" rel="noopener noreferrer">On-chain data provided by GeckoTerminal</a></span>
          </div>
        </article>
      </div>
    `
    }
  `;
}

// ---------------------------------------------------------------------------
// View 6: Under the Hood (/methodology)
// ---------------------------------------------------------------------------
function renderMethodology(bundle) {
  const h = bundle.system_health || {};
  return `
    <div class="section-head">
      <div>
        <h1>Under the Hood</h1>
        <p class="section-lead">
          Transparent scientific protocol, statistical safeguards, cryptographic guarantees, data governance boundaries,
          and honest accounting of current operational maturity.
        </p>
      </div>
      <span class="badge badge-live">${esc(bundle.methodology_version)}</span>
    </div>

    <div class="grid grid-2">
      <section class="panel">
        <h2 class="panel-title">1. Population Identity &amp; Sampling Bias</h2>
        <p style="font-size:0.88rem;color:var(--text-secondary)">
          Dead Reckoning enforces an 8-level identity hierarchy (<span class="mono">Network &rarr; TokenMint &rarr; TradingPool &rarr; Observation &rarr; CohortMembership &rarr; LifecycleEvent</span>),
          deduplicating multi-pool mints at slot level and classifying quote assets into wSOL, major stablecoins, or exotic non-canonical mints.
          Page-1 discovery frames capture high-turnover launchpad slices (~77% Pump.fun) and are never extrapolated to all Solana tokens without a chain-native census.
        </p>
      </section>

      <section class="panel">
        <h2 class="panel-title">2. Lifecycle Rules &amp; Survival Analysis</h2>
        <p style="font-size:0.88rem;color:var(--text-secondary)">
          <span class="mono">lifecycle/v1.1</span> requires consecutive covered 15-minute slots (no inter-receipt gap &gt;20m) with hysteresis buffers (+25% exit buffer for liquidity distress).
          <strong>Missing observations never trigger dormancy or collapse.</strong> First-event survival uses Kaplan–Meier with Greenwood SE, Kalbfleisch–Prentice 95% CIs,
          and censoring sensitivity bounds; recurrent dormancy/revival is estimated separately with Wilson 95% CIs.
        </p>
      </section>

      <section class="panel">
        <h2 class="panel-title">3. Fair Proof of Signal &amp; Proper Scoring</h2>
        <p style="font-size:0.88rem;color:var(--text-secondary)">
          All competing models receive identical frozen <span class="mono">EvidencePacket</span> JSON filtered strictly by receipt time (<span class="mono">received &le; cutoff &lt; origin_utc</span>).
          Models are ranked exclusively by proper scoring rules (Brier score, clipped log loss, Murphy reliability/resolution/uncertainty decomposition) with
          <strong>cluster-level bootstrap 95% CIs grouped by base_mint</strong> and matched-case pairwise overlap (&ge;80%, n &ge; 20).
        </p>
      </section>

      <section class="panel">
        <h2 class="panel-title">4. Independent Solana Evidence &amp; Governance</h2>
        <p style="font-size:0.88rem;color:var(--text-secondary)">
          Three physically isolated Cloudflare Workers enforce licensing boundaries: <span class="mono">dead-reckoning-ingest</span> (CoinGecko 6h raw / 24h normalized TTL),
          <span class="mono">dead-reckoning-forecast</span> (direct finalized Solana Mainnet PumpSwap AMM RPC, native vault balances never mislabeled as USD, zero CoinGecko bindings),
          and <span class="mono">dead-reckoning-web</span> (zero private DB bindings or API credentials; fail-closed publication boundary).
        </p>
      </section>
    </div>

    <section class="panel">
      <div class="panel-header">
        <h2 class="panel-title">5. Honest Project Maturity &amp; Active Gates</h2>
        <span class="panel-meta">No fabricated metrics &middot; Fail-closed governance</span>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Capability</th><th>Status</th><th>Detail</th></tr></thead>
          <tbody>
            <tr><td>CoinGecko 15m prospective ingestion</td><td><span class="badge badge-ok">Live</span></td><td>${fmtNum(bundle.panels?.licensed_research?.data_quality?.windows_observed ?? h.ingest_service?.discovery_slots)} trailing windows, ${fmtNum(bundle.panels?.licensed_research?.data_quality?.recorded_gaps ?? h.ingest_service?.gap_rows ?? 0)} gaps, strict 6h raw / 24h normalized TTL plus private longitudinal archive.</td></tr>
            <tr><td>Independent PumpSwap Solana collector</td><td><span class="badge badge-live">Live / Isolated</span></td><td>${fmtNum(bundle.panels?.observatory?.independent_pools)} pools, ${fmtNum(bundle.panels?.observatory?.independent_snapshots)} finalized snapshots; zero CoinGecko credentials or bindings.</td></tr>
            <tr><td>Solana Devnet Memo v2 attestation</td><td>${(bundle.panels?.receipt_book?.verified_total || bundle.panels?.receipt_book?.verified_attestations || 0) > 0 ? '<span class="badge badge-ok">Live / Verified</span>' : '<span class="badge badge-insufficient">Offline / Synthetic</span>'}</td><td>${(bundle.panels?.receipt_book?.verified_total || bundle.panels?.receipt_book?.verified_attestations || 0) > 0 ? `${fmtNum(bundle.panels?.receipt_book?.verified_total ?? bundle.panels?.receipt_book?.verified_attestations)} verified Devnet SPL Memo v2 batch commitments across 1h, 6h, 24h and 72h horizons.` : 'Offline Ed25519 wire-tx &amp; browser Web Crypto Merkle verifier active.'}</td></tr>
            <tr><td>Tier 3 AI forecasting inference</td><td>${bundle.panels?.ai_competition?.status === "running" ? '<span class="badge badge-ok">Live ($1/day &middot; $10 Cap)</span>' : '<span class="badge badge-restricted">Gated</span>'}</td><td>${bundle.panels?.ai_competition?.status === "running" ? `5 pinned models on independent Solana evidence only (${fmtNum(bundle.panels.ai_competition.rounds)} rounds, $${fmtNum(bundle.panels.ai_competition.budget?.spent_total_usd, 4)} spent of $${fmtNum(bundle.panels.ai_competition.budget?.authorized_cumulative_hackathon_usd, 2)} cap); rankings withheld pending skill.` : 'Adapters &amp; pre-request cost reservation tested; independent Solana evidence only.'}</td></tr>
            <tr><td>CoinGecko bounded research &amp; Daily Reckoning</td><td>${bundle.panels?.licensed_research ? '<span class="badge badge-ok">Live (Ticket #26850)</span>' : '<span class="badge badge-restricted">Licensing Gated</span>'}</td><td>${bundle.panels?.licensed_research ? 'Published as dated, attributed aggregate research under the recorded owner-approved interpretation of CoinGecko support ticket #26850 (explicit_written_approval_claimed: false). Raw redistribution, external AI transfer and on-chain commitment of licensed data remain disabled.' : 'Bounded CoinGecko-attributed editions require live entitlement authorization.'}</td></tr>
          </tbody>
        </table>
      </div>
    </section>
  `;
}

// ---------------------------------------------------------------------------
// Rendering & Event Binding
// ---------------------------------------------------------------------------
function bindViewEvents(bundle) {
  const main = document.getElementById("main-content");
  if (!main) return;
  bindChartTooltips(main);

  document.getElementById("atlas-switch-demo")?.addEventListener("click", () => switchMode("demo"));
  document.getElementById("pos-switch-demo")?.addEventListener("click", () => switchMode("demo"));
  document.getElementById("rb-switch-demo")?.addEventListener("click", () => switchMode("demo"));
  document.getElementById("dr-switch-demo")?.addEventListener("click", () => switchMode("demo"));

  main.querySelectorAll(".btn-select-receipt").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.selectedReceiptIdx = Number(btn.getAttribute("data-idx") || 0);
      renderCurrentView(bundle);
    });
  });

  const runVerify = async () => {
    const out = document.getElementById("verify-output");
    const ta = document.getElementById("receipt-json-input");
    if (!out || !ta) return;
    try {
      const parsed = JSON.parse(ta.value);
      const res = await verifyReceiptLocally(parsed);
      track("receipt_verify", { result: res.ok ? "pass" : "fail" });
      out.innerHTML = `
        <div style="margin-bottom:0.5rem">
          ${res.ok ? '<span class="badge badge-ok">VERIFIED — ALL CRYPTOGRAPHIC CHECKS PASSED</span>' : '<span class="badge badge-fail">VERIFICATION FAILED — TAMPERING OR MISMATCH DETECTED</span>'}
        </div>
        <ul class="verify-steps">
          ${res.checks
            .map(
              (ch) => `<li class="verify-step ${ch.ok ? "ok" : "fail"}">
                <strong>${ch.ok ? "PASS" : "FAIL"}: ${esc(ch.name)}</strong>
                <div style="margin-top:0.2rem;opacity:0.9">${esc(ch.detail)}</div>
              </li>`,
            )
            .join("")}
        </ul>`;
    } catch (err) {
      out.innerHTML = `<div class="verify-step fail"><strong>JSON Parse Error:</strong> ${esc(err.message)}</div>`;
    }
  };

  document.getElementById("btn-verify-local")?.addEventListener("click", runVerify);
  document.getElementById("btn-tamper-test")?.addEventListener("click", () => {
    const ta = document.getElementById("receipt-json-input");
    if (!ta) return;
    try {
      const parsed = JSON.parse(ta.value);
      parsed.probability_ppm = Number(parsed.probability_ppm || 0) + 1;
      ta.value = JSON.stringify(parsed, null, 2);
      runVerify();
    } catch {
      // Ignore invalid JSON during tamper click
    }
  });
  document.getElementById("btn-reset-receipt")?.addEventListener("click", () => {
    const commits = bundle.panels.receipt_book?.commitments || [];
    const orig = commits[state.selectedReceiptIdx] || commits[0];
    const ta = document.getElementById("receipt-json-input");
    if (ta && orig) {
      ta.value = JSON.stringify(orig, null, 2);
      runVerify();
    }
  });

  if (document.getElementById("btn-verify-local")) {
    runVerify();
  }
}

// ---------------------------------------------------------------------------
// Shared research context: every route must state what this is and what it is not.
// ---------------------------------------------------------------------------
function renderResearchContext() {
  return `
    <section class="panel" id="research-context">
      <div class="panel-header">
        <h2 class="panel-title">How to read this observatory</h2>
        <span class="badge badge-insufficient">Experimental · no predictive advantage demonstrated</span>
      </div>
      <div class="grid grid-2">
        <div>
          <h3 class="panel-title" style="font-size:0.9rem">What Dead Reckoning measures</h3>
          <p>Liquidity, trading activity and lifecycle state for long-tail Solana liquidity pools, sampled on a fixed 15-minute schedule.</p>
          <h3 class="panel-title" style="font-size:0.9rem;margin-top:0.7rem">Why long-tail ecology matters</h3>
          <p>Most tokens never reach a major venue. Their pools are where price discovery, dormancy and failure actually happen, and that behaviour is rarely measured in public.</p>
        </div>
        <div>
          <h3 class="panel-title" style="font-size:0.9rem">Two evidence lanes, never pooled</h3>
          <p><strong>CoinGecko-licensed observations</strong> describe multisource market state for a bounded panel. <strong>Solana on-chain evidence</strong> is read directly from RPC by a separate collector with no CoinGecko credentials. They answer different questions and are evaluated separately.</p>
          <h3 class="panel-title" style="font-size:0.9rem;margin-top:0.7rem">How forecasts are made and judged</h3>
          <p>Simple baselines and a small statistical model issue probabilities before an outcome window opens. Resolution compares exact units from the same vault, censors anything the transaction sample cannot witness, and scores with proper rules once enough eligible events exist.</p>
        </div>
      </div>
      <div class="grid grid-2" style="margin-top:0.5rem">
        <div>
          <h3 class="panel-title" style="font-size:0.9rem">How receipts prove commitment</h3>
          <p>Each round commits a Merkle root to a Solana Devnet memo transaction before the outcome exists. The memo carries the round id, leaf count, root and deadline, so a reader can check that the commitment predates the result.</p>
        </div>
        <div>
          <h3 class="panel-title" style="font-size:0.9rem">What has and has not been established</h3>
          <p>Established: the pipeline collects, commits and settles honestly, and incomplete evidence is censored rather than guessed. <strong>Not established: any predictive skill, calibration guarantee, or population life expectancy.</strong> Insufficient evidence is a research state, not a fault.</p>
          <h3 class="panel-title" style="font-size:0.9rem;margin-top:0.7rem">Hackathon entry</h3>
          <p>
            Dead Reckoning is an independent entry to the
            <a href="https://superteam.fun/earn/hackathon/long-tail" rel="noopener noreferrer">Long Tail Hackathon</a>
            by CoinGecko API and Superteam, in the &ldquo;Analytics, Data &amp; Media with CoinGecko data&rdquo; track.
            CoinGecko, Superteam and the other services named on this site have not endorsed the project.
            <a href="/about" data-nav="/about">Read the project charter &rarr;</a>
          </p>
        </div>
      </div>
    </section>`;

}

// ---------------------------------------------------------------------------
// View 7: About (/about) — project charter, hackathon context, corrections
// ---------------------------------------------------------------------------
function renderAbout() {
  return `
    <div class="section-head">
      <div>
        <h1>About Dead Reckoning</h1>
        <p class="section-lead">
          An independent, instrumented study of what happens to newly launched Solana tokens — and a
          benchmark asking whether AI agents actually forecast better than a plain statistical baseline
          when both are held to the same frozen evidence and the same on-chain receipts.
        </p>
      </div>
      <span class="badge badge-live">Project Charter</span>
    </div>

    <section class="panel">
      <div class="panel-header"><h2 class="panel-title">Why this exists</h2></div>
      <p>
        Thousands of tokens launch on Solana every day and almost none are followed afterwards. Aggregators
        show price; they rarely show whether a pool still holds liquidity a day later, whether its trades
        stopped, or whether it ever came back. The most common question in this market —
        <em>does this thing still exist?</em> — has no instrumented answer.
      </p>
      <p>
        Dead Reckoning is that instrument. Every fifteen minutes it observes a bounded cohort of newly
        discovered Solana pools, records what it saw, and publishes survival and lifecycle statistics that
        state their own uncertainty. In parallel it runs a forecasting competition on the same populations:
        statistical baselines and large language models predict the same events from the same frozen
        evidence, and every prediction is cryptographically committed before its outcome window opens, so
        the record cannot be edited afterwards.
      </p>
      <p class="panel-foot" style="margin:0">
        The point is not confident-sounding predictions. It is to make the measurement auditable —
        including the possibility that it shows nothing useful at all.
      </p>
    </section>

    <section class="panel">
      <div class="panel-header">
        <h2 class="panel-title">The Long Tail Hackathon</h2>
        <span class="panel-meta">Transcribed from the official listing</span>
      </div>
      <p>
        <strong>Long Tail: a CoinGecko API Hackathon on Solana</strong> is described by its organisers as
        &ldquo;a two-week Solana hackathon by CoinGecko API and Superteam&rdquo;, with a prize pool worth
        <strong>$125,000+</strong> across <strong>five tracks</strong> and <strong>25 winners</strong> (five per track).
      </p>
      <div class="table-wrap">
        <table class="data-table">
          <tbody>
            <tr><th>Organisers</th><td>CoinGecko API and Superteam (listing hosted on Superteam Earn)</td></tr>
            <tr><th>Build window</th><td>1–15 December 2026</td></tr>
            <tr><th>Results</th><td>22 December 2026, as scheduled by the sponsor</td></tr>
            <tr><th>Intended track</th><td><strong>Long Tail: Analytics, Data &amp; Media with CoinGecko Data</strong></td></tr>
            <tr><th>Prizes (this track)</th><td>1st $8,988 · 2nd $7,988 · 3rd $7,238 · 4th $1,548 · 5th $1,548 — each the total of USDC plus a one-year CoinGecko API plan. USDC is paid to 1st–3rd only.</td></tr>
            <tr><th>API access</th><td>Registered builders receive complimentary <strong>Analyst</strong> plan access until <strong>31 December 2026</strong>. The key is for the builder's own project: it may not be shared, sold or published, and CoinGecko data may not be resold.</td></tr>
            <tr><th>Submission type</th><td>A working tool with sample output. A one-off article does not count.</td></tr>
          </tbody>
        </table>
      </div>
      <p>
        The brief asks for market data turned into &ldquo;something people read, watch and share&rdquo;, and
        states that &ldquo;the bar is insight&rdquo;. Its ideas list — a launchpad survival study, a
        narrative-rotation tracker, embeddable charts, a treasury risk tracker, a daily recap generator — is
        explicitly framed as prompts rather than requirements. The listing also states what judges look for:
        usefulness to a specific user, and CoinGecko data genuinely at work rather than merely mentioned. Its
        published disqualifiers include concept mock-ups without a working build, projects that name
        CoinGecko without meaningfully using the API, a starter template with a new skin, leaked API keys,
        fabricated results, and one project entered in several tracks.
      </p>
      <p class="panel-foot" style="margin:0">
        Sources:
        <a href="https://superteam.fun/earn/hackathon/long-tail" rel="noopener noreferrer">hackathon page</a> ·
        <a href="https://superteam.fun/earn/listing/long-tail-analytics-data-and-media-with-coingecko-data" rel="noopener noreferrer">this track's listing</a>.
        The official pages are authoritative; these figures were verified on 8 December 2026.
      </p>
    </section>

    <section class="panel">
      <div class="panel-header"><h2 class="panel-title">How this extends the suggested study</h2></div>
      <p>
        One suggested starting point is a <strong>launchpad survival study</strong>: follow every token from
        launch and show how many still have real liquidity after 7 and 30 days, by launchpad, as a live
        dashboard. Dead Reckoning takes that brief and adds the three things it implies but does not specify:
      </p>
      <ul style="margin:0.4rem 0 0;padding-left:1.2rem;color:var(--text-secondary)">
        <li><strong>Prospective resolution instead of retrospective lookup.</strong> A cohort is fixed at discovery and then observed forward; outcomes resolve from observations that did not exist when the prediction was committed.</li>
        <li><strong>Censoring as a first-class result.</strong> A pool that stops being observed is censored, never silently counted as dead or alive; every survival figure carries its censoring fraction.</li>
        <li><strong>Forecasts with receipts.</strong> Survival statistics describe the past. The competition asks whether those statistics, or an AI agent, can predict the next step — and commits each forecast to Solana Devnet before the window opens.</li>
      </ul>
      <p style="margin-bottom:0">
        The 7/30-day question is answered only at horizons the evidence actually supports. As of 8 December 2026,
        the CoinGecko archive spans roughly seven days and 1-hour, 6-hour, 24-hour and 72-hour horizons are all
        active and resolving as cohorts mature, while 30-day horizons remain outside the 15-day build window and
        are never projected.
      </p>
    </section>

    <section class="panel">
      <div class="panel-header"><h2 class="panel-title">Research questions</h2></div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>#</th><th>Question</th><th>What would count against a positive answer</th></tr></thead>
          <tbody>
            <tr><td class="num">Q1</td><td>How long do newly launched long-tail pools retain usable liquidity?</td><td>Confidence bands overlapping the no-information curve, or cohorts so censored that no band is estimable.</td></tr>
            <tr><td class="num">Q2</td><td>Do pools occupy distinguishable lifecycle states (emerging, expanding, established, contracting, distressed, dormant, reviving)?</td><td>Transition matrices statistically indistinguishable from one lumped state.</td></tr>
            <tr><td class="num">Q3</td><td>Is dormancy temporary or terminal, and how often does revival follow it?</td><td>Revival rates whose intervals include zero across a sufficient sample.</td></tr>
            <tr><td class="num">Q4</td><td>When USD liquidity falls, is that a withdrawal or a repricing of the quoted asset?</td><td>A decomposition that cannot separate price moves from reserve moves in the same panel.</td></tr>
            <tr><td class="num">Q5</td><td>Do AI agents forecast these events better than conventional statistical baselines on identical evidence?</td><td>Matched-case intervals straddling zero — or all models failing to beat empirical climatology.</td></tr>
            <tr><td class="num">Q6</td><td>What is a forecast worth per unit of latency and dollars spent?</td><td>Cost per resolved forecast rising faster than any measured skill.</td></tr>
          </tbody>
        </table>
      </div>
    </section>

    <section class="panel">
      <div class="panel-header"><h2 class="panel-title">Scientific commitments</h2></div>
      <ul style="margin:0;padding-left:1.2rem;color:var(--text-secondary)">
        <li><strong>Point-in-time evidence.</strong> Features are built only from rows received before a strict cutoff; nothing after it can influence a forecast.</li>
        <li><strong>Pre-registration.</strong> A round's evidence, model roster and Merkle root are committed before the outcome window opens, and the commitment is publicly verifiable.</li>
        <li><strong>Censoring and eligibility are reported, never hidden.</strong> Censored, ineligible, unverified and legacy-timing cohorts appear as separate populations rather than being dropped.</li>
        <li><strong>Correlated observations are clustered.</strong> Pools sharing a token mint count as one cluster, and intervals resample clusters rather than rows.</li>
        <li><strong>No retroactive editing.</strong> Resolved outcomes are immutable; a mistake is fixed by publishing a correction and a new analysis, not by rewriting history.</li>
        <li><strong>Separated evidence lanes.</strong> CoinGecko-derived aggregates and independently sourced Solana chain evidence are measured, labelled and evaluated separately, and never pooled.</li>
      </ul>
    </section>

    <section class="panel">
      <div class="panel-header"><h2 class="panel-title">Why CoinGecko and Solana are both essential</h2></div>
      <div class="grid grid-2">
        <div>
          <h3 class="panel-title" style="font-size:0.95rem">CoinGecko supplies the population</h3>
          <p style="color:var(--text-secondary);font-size:0.9rem">
            A survival study needs to know which pools exist, when they were created, and what they held.
            CoinGecko's on-chain pools surface provides that frame — new-pool discovery, pool identity across
            DEXes, USD reserves and rolling trade counts — for 51M+ tokens across 360+ networks and 2,000+
            DEXes. Without a provider-side pool census, "the long tail" is only whatever a single DEX chose
            to index.
          </p>
        </div>
        <div>
          <h3 class="panel-title" style="font-size:0.95rem">Solana supplies the ground truth</h3>
          <p style="color:var(--text-secondary);font-size:0.9rem">
            A provider can be wrong, delayed or rate-limited. Solana's finalized JSON-RPC surface is
            independent of it: vault balances, LP supply and swap transactions can be read directly from the
            chain, and a forecast commitment can be written to a public ledger. That is what makes the
            evidence two-sourced and the claims checkable by someone who does not trust the vendor — or us.
          </p>
        </div>
      </div>
      <p class="panel-foot" style="margin:0">
        The two lanes are never averaged: licensed CoinGecko aggregates drive the research panels, and
        independently sourced Solana evidence drives the forecasting competition and its receipts.
      </p>
    </section>

    <section class="panel">
      <div class="panel-header"><h2 class="panel-title">Market ecology, the AI competition, and intelligence economics</h2></div>
      <p>
        <strong>Market ecology</strong> treats a launch cohort the way an ecologist treats a population: entry,
        maturation, contraction, dormancy and revival. Instead of one headline number, the observatory
        reports the distribution — who survived, who stopped trading, who came back, and how much of that we
        can actually see.
      </p>
      <p>
        <strong>Proof of Signal</strong> is the competition layer. Every round freezes one evidence packet
        and gives it to every competitor: three conventional baselines (persistence, liquidity-and-activity
        rules, EWMA trend), fitted statistical models (logistic regression, stratified base rates,
        Kaplan-Meier hazard) and five large language models reached through a single router. Each forecast is
        hashed into a Merkle tree and the root is written to a Solana Devnet memo before the outcome window
        opens. Anyone can check afterwards that the forecast predates its result.
      </p>
      <p style="margin-bottom:0">
        <strong>Intelligence economics</strong> is the question underneath: a forecast is only worth what it
        costs. The observatory records latency, tokens, dollars per forecast, dollars per <em>resolved</em>
        forecast and cost per point of Brier skill — because a model that costs a thousand times more for no
        measurable improvement is a finding, not a failure.
      </p>
    </section>

    <section class="panel">
      <div class="panel-header"><h2 class="panel-title">What scientific success would look like</h2></div>
      <p>
        Success is not a winning leaderboard. It is any of the following, honestly obtained:
      </p>
      <ul style="margin:0.3rem 0 0;padding-left:1.2rem;color:var(--text-secondary)">
        <li>A survival curve with tight enough bands, and low enough censoring, to be useful to someone deciding whether to trust a launch cohort.</li>
        <li>A measured, reproducible effect — for example that low-liquidity pools fail materially faster — with the denominator and uncertainty stated.</li>
        <li>A forecasting result that survives matched-case comparison with confidence intervals excluding zero.</li>
      </ul>
      <p style="margin-top:0.6rem">
        <strong>And the null result is a real result.</strong> If five AI models, three statistical baselines
        and a fitted logistic regression all fail to beat a persistence rule on identical evidence, that is a
        publishable finding about long-tail market forecasting — widely asserted, rarely tested. The
        observatory is built so that outcome is reportable without embarrassment: forecasts are committed
        before outcomes, censoring is disclosed, and nothing is re-scored after the fact. Today the honest
        position is that <em>no model has demonstrated positive predictive skill over climatology</em>, so
        rankings remain withheld.
      </p>
    </section>

    <section class="panel">
      <div class="panel-header">
        <h2 class="panel-title">Journey and published corrections</h2>
        <span class="panel-meta">Every correction below is still visible in the record</span>
      </div>
      <ul style="margin:0;padding-left:1.2rem;color:var(--text-secondary)">
        <li><strong>Phase 0–1 — instrument first.</strong> Sampling design, point-in-time features, forecast contracts and Merkle commitments, before any model was fitted.</li>
        <li><strong>Phase 2 — independent evidence.</strong> A direct PumpSwap RPC collector, so the competition never depends on a single provider, plus Devnet attestation of every round.</li>
        <li><strong>Phase 3–4 — publication with a fail-closed boundary.</strong> The public observatory serves validated aggregates only; licensed and independent evidence stay separate.</li>
        <li><strong>Phase 5 — the AI competition goes live.</strong> Five models, one router, frozen evidence, per-round cost and latency accounting.</li>
        <li><strong>Correction 1 (3 December) — the lifecycle denominator.</strong> An earlier edition classified 138 rows for 69 pools because a per-pool window selection was applied per row. The published denominator was corrected and the correction is retained in the edition record.</li>
        <li><strong>Correction 2 (4 December) — the liquidity decomposition.</strong> A first draft reported 43 one-hour halvings with 20 attributed to zero-reserve reporting artefacts. Corroboration showed the collapses persist rather than clear, and the count was wrong: the corrected decomposition is 47 halvings — 14 token repricing, 4 exact zero, 28 near-zero and 1 moderate. The superseded interpretation was withdrawn before publication, not after.</li>
        <li><strong>Correction 3 — the attestation scheduler.</strong> Four scheduled AI rounds expired unattested because one commitment per tick was consumed by the conventional lane. The scheduler now claims commitments by earliest deadline and attests both lanes in one tick; the expired rounds remain expired in the record.</li>
      </ul>
      <p class="panel-foot" style="margin:0">
        Corrections are part of the method here. A project that only publishes its final numbers is not
        showing you its work.
      </p>
    </section>

    <section class="panel">
      <div class="panel-header"><h2 class="panel-title">Roles and acknowledgements</h2></div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Role</th><th>Party</th><th>What they actually do here</th></tr></thead>
          <tbody>
            <tr><td>Organizer &amp; platform</td><td>Superteam</td><td>Runs Superteam Earn, hosts the hackathon listing, administers submissions and pays USDC prizes.</td></tr>
            <tr><td>Sponsor &amp; data provider</td><td>CoinGecko API</td><td>Sponsors the hackathon, supplies the Analyst API entitlement this project collects with, and sets the data licence.</td></tr>
            <tr><td>Blockchain</td><td>Solana</td><td>The chain whose long-tail token market is measured; every independent observation is a finalized RPC read, and every commitment is a Devnet memo.</td></tr>
            <tr><td>On-chain data provider</td><td>GeckoTerminal</td><td>CoinGecko's DEX data surface: pool identity, reserves and trade counts. Attributed wherever its figures appear.</td></tr>
            <tr><td>RPC infrastructure</td><td>Helius</td><td>Authenticated Solana JSON-RPC endpoint used for independent collection and Devnet attestation.</td></tr>
            <tr><td>Hosting &amp; edge</td><td>Cloudflare</td><td>Workers, D1, R2 and Cron Triggers run collection, forecasting, attestation and publication.</td></tr>
            <tr><td>Model routing</td><td>OpenRouter</td><td>Routes the AI competitors' inference requests to their upstream providers.</td></tr>
            <tr><td>Publisher</td><td>Elastic Banana</td><td>The independent research label that builds and operates Dead Reckoning.</td></tr>
          </tbody>
        </table>
      </div>
      <div class="notice notice-restricted" style="margin-top:0.9rem">
        <div class="notice-title">Independence statement</div>
        <p style="margin:0">
          Dead Reckoning is an independent entry to the Long Tail Hackathon. Superteam, CoinGecko, Solana,
          GeckoTerminal, Helius, Cloudflare, OpenRouter and the AI model providers have <strong>not endorsed
          this project and do not sponsor it</strong>. Names and marks are used descriptively to identify the
          services the project depends on. No third-party logo is reproduced here, and no partnership,
          endorsement or official status is claimed or implied.
        </p>
      </div>
      <p class="panel-foot" style="margin:0.8rem 0 0">
        <a href="https://superteam.fun/earn/hackathon/long-tail" rel="noopener noreferrer">Official hackathon page</a> ·
        <a href="https://superteam.fun/earn/listing/long-tail-analytics-data-and-media-with-coingecko-data" rel="noopener noreferrer">Official track listing</a> ·
        <a href="https://github.com/hmarquardt/dead-reckoning" rel="noopener noreferrer">Source on GitHub</a> ·
        <a href="/methodology" data-nav="/methodology">Methodology &amp; governance</a> ·
        <a href="/rss.xml">RSS</a>
      </p>
    </section>
  `;
}

function renderCurrentView(bundle) {
  const main = document.getElementById("main-content");
  if (!main) return;
  updateModeBanner(bundle);
  updateNavActive();

  if (state.route === "/about") {
    main.innerHTML = renderAbout();
    document.title = "About — Dead Reckoning | Elastic Banana Research";
    bindViewEvents(bundle || null);
    return;
  }

  if (state.error || !bundle) {
    main.innerHTML = `<div class="notice notice-danger">
      <div class="notice-title">Temporarily Unavailable</div>
      <p style="margin:0 0 0.65rem">${esc(state.error || "Unable to load validated public snapshot.")}</p>
      ${state.mode === "live" ? '<button type="button" class="btn btn-amber" id="err-switch-demo">Open Credential-Free Synthetic Demo</button>' : ""}
    </div>`;
    document.getElementById("err-switch-demo")?.addEventListener("click", () => switchMode("demo"));
    return;
  }

  const p = state.route;
  let html = "";
  let pageTitle = "Observatory";
  if (p === "/atlas") {
    html = renderAtlas(bundle);
    pageTitle = "Lifecycle Atlas";
  } else if (p === "/proof-of-signal") {
    html = renderProofOfSignal(bundle);
    pageTitle = "Proof of Signal";
  } else if (p === "/receipts") {
    html = renderReceiptBook(bundle);
    pageTitle = "Receipt Book";
  } else if (p === "/daily-reckoning" || p.startsWith("/daily-reckoning/")) {
    html = renderDailyReckoning(bundle);
    pageTitle = "The Daily Reckoning";
  } else if (p === "/methodology") {
    html = renderMethodology(bundle);
    pageTitle = "Under the Hood";
  } else if (p === "/about") {
    html = renderAbout(bundle);
    pageTitle = "About";
  } else {
    html = renderObservatory(bundle);
    pageTitle = "Observatory";
  }

  document.title = `${pageTitle} — Dead Reckoning | Elastic Banana Research`;
  main.innerHTML = html + renderResearchContext();
  bindViewEvents(bundle);
}

async function loadAndRender() {
  const mode = state.mode;
  state.error = null;
  try {
    const bundle = await fetchBundle(mode);
    if (mode !== state.mode) return;
    renderCurrentView(bundle);
  } catch (err) {
    if (mode !== state.mode) return;
    state.error = err.message || String(err);
    renderCurrentView(null);
  }
}

function navigate(path) {
  if (path === state.route) return;
  state.route = path;
  window.history.pushState({}, "", path);
  loadAndRender();
  track("section_view", { section: sectionOf(path) });
  window.scrollTo({ top: 0, behavior: "instant" });
}

function switchMode(mode) {
  if (mode !== "live" && mode !== "demo") return;
  state.mode = mode;
  state.selectedReceiptIdx = 0;
  loadAndRender();
  track("mode_change", { mode });
}

// ---------------------------------------------------------------------------
// Analytics (CFLab shared collector — reused, never reimplemented)
// ---------------------------------------------------------------------------
// The collector script sends one pageview per full page load and attaches UTM
// parameters and a sessionStorage-only session id. Everything else is emitted here
// through window.cflabAnalytics.track(). Payloads are deliberately minimal: a
// section name, a mode, a date slug, or a boolean outcome. No licensed
// observation, no pool or mint identifier, no forecast evidence and no personal
// data is ever sent, and a missing or blocked collector degrades to a no-op.
const ANALYTICS_SECTIONS = {
  "/": "observatory",
  "/atlas": "lifecycle_atlas",
  "/proof-of-signal": "proof_of_signal",
  "/receipts": "receipt_book",
  "/daily-reckoning": "daily_reckoning",
  "/methodology": "methodology",
  "/about": "about",
};

function sectionOf(path) {
  const clean = String(path || "/").split("?")[0].replace(/\/+$/, "") || "/";
  if (clean.startsWith("/daily-reckoning/")) return "daily_reckoning_edition";
  return ANALYTICS_SECTIONS[clean] || "other";
}

function track(name, props) {
  try {
    const lib = window.cflabAnalytics;
    if (!lib || typeof lib.track !== "function") return;
    lib.track(name, props || undefined);
  } catch {
    /* analytics must never break the page */
  }
}

function initAnalytics() {
  track("section_view", { section: sectionOf(state.route), initial: true });

  // Outbound links, RSS, receipt verification and edition selection are delegated
  // once so re-renders cannot double-count.
  document.addEventListener("click", (ev) => {
    const anchor = ev.target.closest?.("a[href]");
    if (anchor) {
      const href = anchor.getAttribute("href") || "";
      if (href.includes("explorer.solana.com")) {
        track("outbound_click", { target: "solana_explorer" });
      } else if (href.includes("github.com")) {
        track("outbound_click", { target: "github" });
      } else if (href === "/rss.xml" || href.endsWith("/rss.xml")) {
        track("rss_click", { section: sectionOf(state.route) });
      } else if (href.startsWith("/daily-reckoning/")) {
        const slug = href.split("/").filter(Boolean).pop() || "";
        track("edition_open", { edition: /^\d{4}-\d{2}-\d{2}$/.test(slug) ? slug : "unknown" });
      }
      if (href.includes("/proof-of-signal") && sectionOf(state.route) !== "proof_of_signal") {
        track("benchmark_click", { from: sectionOf(state.route) });
      }
    }

    const target = ev.target.closest?.("[id]");
    const id = target?.id || "";
    if (id === "btn-verify-local") track("receipt_verify", { action: "requested" });
    if (id === "btn-tamper-test") track("receipt_tamper_test", {});
    if (id === "atlas-switch-demo" || id === "pos-switch-demo" || id === "rb-switch-demo" || id === "dr-switch-demo") {
      track("demo_invite_click", { section: sectionOf(state.route) });
    }
  });
}

function init() {
  initTheme();
  initAnalytics();
  const params = new URLSearchParams(window.location.search);
  if (params.get("mode") === "demo") state.mode = "demo";

  document.getElementById("btn-mode-live")?.addEventListener("click", () => switchMode("live"));
  document.getElementById("btn-mode-demo")?.addEventListener("click", () => switchMode("demo"));
  document.getElementById("btn-theme-toggle")?.addEventListener("click", () => {
    const cur = document.documentElement.getAttribute("data-theme") || "dark";
    setTheme(cur === "dark" ? "light" : "dark");
  });

  document.addEventListener("click", (ev) => {
    const link = ev.target.closest?.("a[data-nav]");
    if (!link) return;
    if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
    ev.preventDefault();
    navigate(link.getAttribute("data-nav"));
  });

  window.addEventListener("popstate", () => {
    state.route = window.location.pathname || "/";
    loadAndRender();
  });

  loadAndRender();
}

init();
