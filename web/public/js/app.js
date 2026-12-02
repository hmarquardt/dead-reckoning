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
      <p>${esc(obs.presentation_note)}</p><a href="/proof-of-signal" data-nav="/proof-of-signal">See forecast activity</a></section>`;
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
  const distribution = Object.entries(panel.lifecycle_distribution || {}).map(
    ([state, count]) => ({ state, count }),
  );
  const dex = Object.entries(panel.dex_concentration || {}).map(([id, row]) => ({
    dex: id,
    ...row,
  }));
  const incidence = panel.liquidity_distress_incidence || {};
  const dormancy = panel.dormancy_and_revival || {};
  const quality = panel.data_quality || {};
  const evaluations = panel.forecast_evaluation || [];

  return `
    <section class="panel" id="licensed-research">
      <div class="panel-header">
        <div>
          <h2 class="panel-title">Licensed CoinGecko Population Research</h2>
          <div class="panel-meta">
            Observation period ${fmtUtc(panel.observation_period?.start_utc)} → ${fmtUtc(panel.observation_period?.end_utc)}
            &middot; retention ${fmtNum(quality.retention_hours)}h
          </div>
        </div>
        ${modeBadge(panel.presentation_mode)}
      </div>
      <div class="panel-foot" style="margin-bottom:0.9rem">
        <span>${esc(panel.attribution)}</span>
        <span>Aggregates only — no raw observations are published</span>
      </div>

      <div class="grid grid-2">
        <div>
          <h3 class="panel-title" style="font-size:0.95rem">Population &amp; coverage</h3>
          <table class="data-table">
            <tbody>
              <tr><td>Monitored pools</td><td class="num">${fmtNum(population.selected_pools ?? population.total_pools)}</td></tr>
              <tr><td>Distinct base mints (clusters)</td><td class="num">${fmtNum(population.distinct_base_mints)}</td></tr>
              <tr><td>Cohort frames</td><td class="num">${fmtNum(population.cohorts)}</td></tr>
              <tr><td>Archived observations</td><td class="num">${fmtNum(quality.observation_count)}</td></tr>
              <tr><td>Liquidity distress incidence</td><td class="num">${fmtNum(incidence.events)} events / ${fmtNum(incidence.n_subjects)} subjects</td></tr>
              <tr><td>End-of-window distress survival</td><td class="num">${incidence.final_survival === null || incidence.final_survival === undefined ? "—" : fmtNum(incidence.final_survival * 100, 1) + "%"}</td></tr>
              <tr><td>Revival given dormancy</td><td class="num">${dormancy.revived_given_dormant?.rate === null || dormancy.revived_given_dormant?.rate === undefined ? "—" : fmtNum(dormancy.revived_given_dormant.rate * 100, 1) + "%"} <span class="mono">(n=${fmtNum(dormancy.revived_given_dormant?.n)})</span></td></tr>
            </tbody>
          </table>
        </div>
        <div>
          <h3 class="panel-title" style="font-size:0.95rem">Lifecycle distribution</h3>
          ${renderHorizontalBars(distribution, {
            labelKey: "state",
            valueKey: "count",
          })}
          <h3 class="panel-title" style="font-size:0.95rem;margin-top:0.8rem">DEX concentration</h3>
          ${renderHorizontalBars(dex, {
            labelKey: "dex",
            valueKey: "pools_discovered",
            subFn: (r) => `${fmtNum(r.selected_pools)} monitored · ${fmtNum(r.monitored_distressed)} distressed`,
          })}
        </div>
      </div>

      <div class="panel-header" style="margin-top:1rem">
        <h3 class="panel-title" style="font-size:0.95rem">Held-out forecast evaluation (proper scoring rules)</h3>
        <span class="panel-meta">Temporal split with embargo &middot; cluster-level bootstrap CI &middot; minimum n=${fmtNum(quality.min_sample_size)}</span>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Target / horizon</th><th>Model</th><th class="num">n</th>
              <th class="num">Brier</th><th class="num">Brier skill</th><th class="num">Log loss</th><th>Status</th>
            </tr>
          </thead>
          <tbody>
            ${evaluations
              .map((entry) => {
                if (entry.status !== "live_authorized") {
                  return `<tr>
                    <td class="mono">${esc(entry.target_horizon)}</td>
                    <td colspan="5">Insufficient resolved evidence (${esc(entry.reason)}) — suppressed rather than approximated.</td>
                    <td><span class="badge badge-insufficient">Collecting</span></td>
                  </tr>`;
                }
                return (entry.models || [])
                  .map(
                    (m) => `<tr>
                      <td class="mono">${esc(entry.target_horizon)}</td>
                      <td class="mono">${esc(m.model_id)}</td>
                      <td class="num">${fmtNum(m.scored_n)}</td>
                      <td class="num">${m.brier_score === null ? "—" : fmtNum(m.brier_score, 4)}</td>
                      <td class="num">${m.brier_skill_vs_baseline === null ? "—" : fmtNum(m.brier_skill_vs_baseline, 4)}</td>
                      <td class="num">${m.clipped_log_loss === null ? "—" : fmtNum(m.clipped_log_loss, 4)}</td>
                      <td>${m.unstable ? '<span class="badge badge-insufficient">Preliminary</span>' : '<span class="badge badge-ok">Qualified</span>'}</td>
                    </tr>`,
                  )
                  .join("");
              })
              .join("")}
          </tbody>
        </table>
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
          <span>Estimator: Kaplan–Meier with Greenwood SE &amp; log-log 95% CI</span>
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
  `;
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
function renderDailyReckoning(bundle) {
  const dr = bundle.panels.daily_reckoning ?? { presentation_mode: "licensing_restricted", licensing_notice: "Publication of live CoinGecko-derived editions awaits written authorization." };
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
            <span>Data by Coingecko API &middot; On-chain data provided by GeckoTerminal</span>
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
            <tr><td>CoinGecko 15m prospective ingestion</td><td><span class="badge badge-ok">Live</span></td><td>${fmtNum(h.ingest_service?.discovery_slots)} consecutive slots, ${fmtNum(h.ingest_service?.gap_rows)} gaps, strict 6h/24h TTL.</td></tr>
            <tr><td>Independent PumpSwap Solana collector</td><td><span class="badge badge-live">Live / Isolated</span></td><td>Snapshot-first RPC budget reservation, round-robin fairness, PublicNode + mainnet-beta failover.</td></tr>
            <tr><td>Solana Devnet Memo v2 attestation</td><td><span class="badge badge-insufficient">Awaiting Test SOL</span></td><td>Offline Ed25519 wire-tx &amp; browser Web Crypto Merkle verifier operational; Devnet RPC faucet closed (requires web faucet funding).</td></tr>
            <tr><td>Tier 3 AI forecasting inference</td><td><span class="badge badge-restricted">Disabled ($0 Cap)</span></td><td>Adapters &amp; pre-request cost reservation tested; kept disabled until explicit daily/cumulative USD budget is approved.</td></tr>
            <tr><td>CoinGecko derivatives &amp; Daily Reckoning</td><td><span class="badge badge-restricted">Licensing Gated</span></td><td>Written clarification requested from CoinGecko (Q#1–Q#7); live licensed derivatives withheld until authorization.</td></tr>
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

function renderCurrentView(bundle) {
  const main = document.getElementById("main-content");
  if (!main) return;
  updateModeBanner(bundle);
  updateNavActive();

  if (state.error || !bundle) {
    main.innerHTML = `<div class="notice notice-danger">
      <div class="notice-title">Temporarily Unavailable</div>
      <p style="margin:0">${esc(state.error || "Unable to load validated public snapshot.")}</p>
    </div>`;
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
  } else {
    html = renderObservatory(bundle);
    pageTitle = "Observatory";
  }

  document.title = `${pageTitle} — Dead Reckoning | Elastic Banana Research`;
  main.innerHTML = html;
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
  window.scrollTo({ top: 0, behavior: "instant" });
}

function switchMode(mode) {
  if (mode !== "live" && mode !== "demo") return;
  state.mode = mode;
  state.selectedReceiptIdx = 0;
  loadAndRender();
}

function init() {
  initTheme();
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
