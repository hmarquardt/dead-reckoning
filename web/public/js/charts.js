/**
 * Interactive, zero-dependency scientific SVG charts for Dead Reckoning.
 * Palette: restrained teal (#14b8a6), amber (#f59e0b), muted slate (#94a3b8).
 */

function esc(val) {
  return String(val ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function renderHorizontalBars(rows, { valueKey, labelKey, subFn, barClass = "" }) {
  if (!rows || rows.length === 0) {
    return `<p class="panel-meta">No authorized observations available.</p>`;
  }
  const total = rows.reduce((acc, r) => acc + Number(r[valueKey] || 0), 0) || 1;
  const maxVal = Math.max(...rows.map((r) => Number(r[valueKey] || 0)), 1);
  return `<div class="hbar-list">
    ${rows
      .map((r) => {
        const val = Number(r[valueKey] || 0);
        const pct = ((val / total) * 100).toFixed(1);
        const width = ((val / maxVal) * 100).toFixed(1);
        return `<div class="hbar-row">
          <span class="mono">${esc(r[labelKey])}</span>
          <div class="hbar-track" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="${esc(r[labelKey])}">
            <div class="hbar-fill ${barClass}" style="width:${width}%"></div>
          </div>
          <span class="mono" style="text-align:right">${val} (${pct}%)${subFn ? " · " + esc(subFn(r)) : ""}</span>
        </div>`;
      })
      .join("")}
  </div>`;
}

export function renderSurvivalSvg(kmAll, kmByStratum, containerId) {
  const W = 760;
  const H = 310;
  const pad = { top: 18, right: 24, bottom: 44, left: 54 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  const allSteps = (kmAll?.steps || []).filter((s) => typeof s.time === "number");
  const maxT = Math.max(24 * 3600, ...allSteps.map((s) => s.time));
  const xOf = (tSec) => pad.left + (tSec / maxT) * plotW;
  const yOf = (surv) => pad.top + (1 - Math.max(0, Math.min(1, surv))) * plotH;

  function buildStepPath(steps) {
    let d = `M ${xOf(0).toFixed(1)} ${yOf(1).toFixed(1)}`;
    let prevS = 1.0;
    for (const st of steps) {
      const x = xOf(st.time).toFixed(1);
      d += ` L ${x} ${yOf(prevS).toFixed(1)} L ${x} ${yOf(st.survival).toFixed(1)}`;
      prevS = st.survival;
    }
    d += ` L ${xOf(maxT).toFixed(1)} ${yOf(prevS).toFixed(1)}`;
    return d;
  }

  function buildCiArea(steps) {
    if (!steps.length) return "";
    const upper = [[0, 1]];
    const lower = [[0, 1]];
    let prevHi = 1;
    let prevLo = 1;
    for (const st of steps) {
      const hi = typeof st.ci_high === "number" ? st.ci_high : st.survival;
      const lo = typeof st.ci_low === "number" ? st.ci_low : st.survival;
      upper.push([st.time, prevHi], [st.time, hi]);
      lower.push([st.time, prevLo], [st.time, lo]);
      prevHi = hi;
      prevLo = lo;
    }
    upper.push([maxT, prevHi]);
    lower.push([maxT, prevLo]);
    const pts = [
      ...upper.map(([t, s]) => `${xOf(t).toFixed(1)},${yOf(s).toFixed(1)}`),
      ...lower.reverse().map(([t, s]) => `${xOf(t).toFixed(1)},${yOf(s).toFixed(1)}`),
    ];
    return `<polygon points="${pts.join(" ")}" fill="rgba(20, 184, 166, 0.14)" stroke="none"/>`;
  }

  const yTicks = [0, 0.25, 0.5, 0.75, 1.0];
  const xTicksH = [0, 4, 8, 12, 16, 20, 24];

  const strataDefs = [
    { key: "high", label: "High stratum", color: "#5eead4", dash: "4 3" },
    { key: "mid", label: "Mid stratum", color: "#94a3b8", dash: "2 3" },
    { key: "low", label: "Low stratum", color: "#f59e0b", dash: "6 3" },
  ];

  const strataPaths = strataDefs
    .map((sd) => {
      const km = kmByStratum?.[sd.key];
      if (!km || km.unstable || !km.steps?.length) return "";
      return `<path d="${buildStepPath(km.steps)}" fill="none" stroke="${sd.color}" stroke-width="1.75" stroke-dasharray="${sd.dash}" opacity="0.88"/>`;
    })
    .join("");

  const interactiveDots = allSteps
    .filter((_, idx) => idx % Math.max(1, Math.floor(allSteps.length / 18)) === 0 || idx === allSteps.length - 1)
    .map((st) => {
      const hrs = (st.time / 3600).toFixed(2);
      const survPct = (st.survival * 100).toFixed(1);
      const ciLo = typeof st.ci_low === "number" ? (st.ci_low * 100).toFixed(1) : "—";
      const ciHi = typeof st.ci_high === "number" ? (st.ci_high * 100).toFixed(1) : "—";
      const tip = `t=${hrs}h · S(t)=${survPct}% (95% CI ${ciLo}%–${ciHi}%) · at risk n=${st.n_risk ?? st.n_at_risk ?? "—"} · events=${st.events}`;
      return `<circle cx="${xOf(st.time).toFixed(1)}" cy="${yOf(st.survival).toFixed(1)}" r="4"
        fill="#14b8a6" stroke="#090f14" stroke-width="1.5" tabindex="0" role="img"
        aria-label="${esc(tip)}" data-tip="${esc(tip)}" data-tip-target="${containerId}-tip"/>`;
    })
    .join("");

  return `
    <div class="chart-legend">
      <span class="legend-item"><span class="legend-swatch" style="background:#14b8a6"></span>All cohorts (KM + 95% KP band)</span>
      <span class="legend-item"><span class="legend-swatch" style="background:#5eead4"></span>High stratum</span>
      <span class="legend-item"><span class="legend-swatch" style="background:#94a3b8"></span>Mid stratum</span>
      <span class="legend-item"><span class="legend-swatch" style="background:#f59e0b"></span>Low stratum</span>
    </div>
    <div class="chart-box">
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Kaplan-Meier cohort survival curves with 95% confidence band">
        ${yTicks
          .map(
            (v) => `<g>
              <line x1="${pad.left}" y1="${yOf(v)}" x2="${W - pad.right}" y2="${yOf(v)}" stroke="currentColor" opacity="0.12"/>
              <text x="${pad.left - 8}" y="${yOf(v) + 4}" text-anchor="end" fill="currentColor" opacity="0.65" font-family="var(--font-mono)" font-size="11">${Math.round(v * 100)}%</text>
            </g>`,
          )
          .join("")}
        ${xTicksH
          .map(
            (h) => `<g>
              <line x1="${xOf(h * 3600)}" y1="${pad.top}" x2="${xOf(h * 3600)}" y2="${H - pad.bottom}" stroke="currentColor" opacity="0.08"/>
              <text x="${xOf(h * 3600)}" y="${H - pad.bottom + 18}" text-anchor="middle" fill="currentColor" opacity="0.65" font-family="var(--font-mono)" font-size="11">${h}h</text>
            </g>`,
          )
          .join("")}
        <text x="${pad.left + plotW / 2}" y="${H - 6}" text-anchor="middle" fill="currentColor" opacity="0.65" font-family="var(--font-mono)" font-size="11">Elapsed hours since cohort entry</text>
        ${buildCiArea(allSteps)}
        ${strataPaths}
        <path d="${buildStepPath(allSteps)}" fill="none" stroke="#14b8a6" stroke-width="2.5"/>
        ${interactiveDots}
      </svg>
      <div id="${containerId}-tip" class="chart-tooltip">Hover or focus any curve node to inspect exact Kaplan–Meier survival, 95% CI, and risk set.</div>
    </div>`;
}

export function renderCalibrationSvg(murphy, modelLabel, containerId) {
  const bins = (murphy?.bins || []).filter((b) => b.n > 0);
  if (!bins.length) {
    return `<p class="panel-meta">Insufficient resolved forecasts to render calibration curve.</p>`;
  }
  const W = 520;
  const H = 300;
  const pad = { top: 18, right: 20, bottom: 44, left: 52 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;
  const xOf = (p) => pad.left + p * plotW;
  const yOf = (r) => pad.top + (1 - r) * plotH;
  const maxN = Math.max(...bins.map((b) => b.n), 1);

  const linePts = bins.map((b) => `${xOf(b.mean_predicted).toFixed(1)},${yOf(b.empirical_rate).toFixed(1)}`).join(" ");

  return `<div class="chart-box">
    <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Murphy reliability calibration diagram for ${esc(modelLabel)}">
      ${[0, 0.25, 0.5, 0.75, 1]
        .map(
          (v) => `<g>
            <line x1="${pad.left}" y1="${yOf(v)}" x2="${W - pad.right}" y2="${yOf(v)}" stroke="currentColor" opacity="0.11"/>
            <line x1="${xOf(v)}" y1="${pad.top}" x2="${xOf(v)}" y2="${H - pad.bottom}" stroke="currentColor" opacity="0.08"/>
            <text x="${pad.left - 8}" y="${yOf(v) + 4}" text-anchor="end" fill="currentColor" opacity="0.65" font-family="var(--font-mono)" font-size="11">${v.toFixed(2)}</text>
            <text x="${xOf(v)}" y="${H - pad.bottom + 18}" text-anchor="middle" fill="currentColor" opacity="0.65" font-family="var(--font-mono)" font-size="11">${v.toFixed(2)}</text>
          </g>`,
        )
        .join("")}
      <!-- Perfect calibration diagonal -->
      <line x1="${xOf(0)}" y1="${yOf(0)}" x2="${xOf(1)}" y2="${yOf(1)}" stroke="#94a3b8" stroke-dasharray="4 4" stroke-width="1.4" opacity="0.7"/>
      <!-- Sample size histogram bars along bottom -->
      ${bins
        .map((b) => {
          const bh = (b.n / maxN) * 38;
          return `<rect x="${(xOf(b.mean_predicted) - 10).toFixed(1)}" y="${(H - pad.bottom - bh).toFixed(1)}" width="20" height="${bh.toFixed(1)}" fill="rgba(245, 158, 11, 0.22)" stroke="rgba(245, 158, 11, 0.55)" stroke-width="1"/>`;
        })
        .join("")}
      <!-- Calibration polyline + Wilson CI whiskers -->
      <polyline points="${linePts}" fill="none" stroke="#14b8a6" stroke-width="2.2"/>
      ${bins
        .map((b) => {
          const x = xOf(b.mean_predicted);
          const y = yOf(b.empirical_rate);
          const lo = b.ci?.low ?? b.empirical_rate;
          const hi = b.ci?.high ?? b.empirical_rate;
          const tip = `Bin ${b.bin} · n=${b.n} · mean pred=${b.mean_predicted.toFixed(3)} · observed=${b.empirical_rate.toFixed(3)} (Wilson 95% CI ${lo.toFixed(3)}–${hi.toFixed(3)})`;
          return `<g>
            <line x1="${x.toFixed(1)}" y1="${yOf(hi).toFixed(1)}" x2="${x.toFixed(1)}" y2="${yOf(lo).toFixed(1)}" stroke="#14b8a6" stroke-width="1.4" opacity="0.75"/>
            <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4.5" fill="#14b8a6" stroke="#090f14" stroke-width="1.5"
              tabindex="0" role="img" aria-label="${esc(tip)}" data-tip="${esc(tip)}" data-tip-target="${containerId}-tip"/>
          </g>`;
        })
        .join("")}
      <text x="${pad.left + plotW / 2}" y="${H - 6}" text-anchor="middle" fill="currentColor" opacity="0.65" font-family="var(--font-mono)" font-size="11">Mean predicted probability (bars = bin n)</text>
    </svg>
    <div id="${containerId}-tip" class="chart-tooltip">Hover or focus any calibration bin to inspect Wilson 95% CI and bin sample count.</div>
  </div>`;
}

export function renderBrierCiSvg(models) {
  const valid = (models || []).filter((m) => typeof m.brier_score === "number");
  if (!valid.length) return "";
  const rowH = 34;
  const W = 680;
  const H = 40 + valid.length * rowH;
  const left = 215;
  const right = 88;
  const plotW = W - left - right;
  const maxB = Math.max(0.35, ...valid.map((m) => m.brier_ci_95_cluster?.ci_high ?? m.brier_score));
  const xOf = (v) => left + (v / maxB) * plotW;

  return `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Brier score comparison with 95% cluster bootstrap confidence intervals">
    <line x1="${xOf(0.25)}" y1="8" x2="${xOf(0.25)}" y2="${H - 22}" stroke="#f59e0b" stroke-dasharray="3 3" opacity="0.55"/>
    <text x="${xOf(0.25)}" y="${H - 6}" text-anchor="middle" fill="#f59e0b" font-family="var(--font-mono)" font-size="10">0.25 (uninformative 50/50)</text>
    ${valid
      .map((m, idx) => {
        const y = 24 + idx * rowH;
        const lo = m.brier_ci_95_cluster?.ci_low ?? m.brier_score;
        const hi = m.brier_ci_95_cluster?.ci_high ?? m.brier_score;
        const color = m.tier === "tier2_statistical" ? "#14b8a6" : "#94a3b8";
        return `<g>
          <text x="${left - 10}" y="${y + 4}" text-anchor="end" fill="currentColor" font-family="var(--font-mono)" font-size="11">${esc(m.model_id)}</text>
          <line x1="${xOf(lo).toFixed(1)}" y1="${y}" x2="${xOf(hi).toFixed(1)}" y2="${y}" stroke="${color}" stroke-width="2.5" opacity="0.8"/>
          <circle cx="${xOf(m.brier_score).toFixed(1)}" cy="${y}" r="4.5" fill="${color}"/>
          <text x="${W - 8}" y="${y + 4}" text-anchor="end" fill="currentColor" font-family="var(--font-mono)" font-size="11">${m.brier_score.toFixed(4)}</text>
        </g>`;
      })
      .join("")}
  </svg>`;
}

export function renderTransitionMatrixTable(tmatrix) {
  if (!tmatrix || !tmatrix.rows) {
    return `<p class="panel-meta">No transition matrix available.</p>`;
  }
  const fromStates = Object.keys(tmatrix.rows).sort();
  const toSet = new Set();
  for (const s of fromStates) {
    for (const dest of Object.keys(tmatrix.rows[s].transitions || {})) {
      toSet.add(dest);
    }
  }
  const toStates = [...toSet].sort();
  return `<div class="table-wrap">
    <table class="data-table">
      <thead>
        <tr>
          <th>From \\ To</th>
          <th class="num">Row n</th>
          ${toStates.map((s) => `<th class="num">${esc(s.replaceAll("_", " "))}</th>`).join("")}
        </tr>
      </thead>
      <tbody>
        ${fromStates
          .map((from) => {
            const row = tmatrix.rows[from];
            if (row.unstable) {
              return `<tr>
                <td class="mono">${esc(from)}</td>
                <td class="num">${row.row_total}</td>
                <td colspan="${toStates.length}" class="panel-meta">Suppressed (row n=${row.row_total} &lt; minimum threshold ${tmatrix.min_row_n})</td>
              </tr>`;
            }
            return `<tr>
              <td class="mono">${esc(from)}</td>
              <td class="num">${row.row_total}</td>
              ${toStates
                .map((to) => {
                  const cell = row.transitions?.[to];
                  const cnt = cell?.k ?? cell?.count ?? 0;
                  if (!cell || cnt === 0) {
                    return `<td class="heatmap-cell" style="opacity:0.35">—</td>`;
                  }
                  const alpha = Math.min(0.45, 0.08 + cell.rate * 0.42).toFixed(2);
                  const ciLo = cell.ci_low ?? cell.ci?.low ?? cell.rate;
                  const ciHi = cell.ci_high ?? cell.ci?.high ?? cell.rate;
                  return `<td class="heatmap-cell" style="background:rgba(20,184,166,${alpha})" title="n=${cnt}/${row.row_total}, Wilson 95% CI ${(ciLo * 100).toFixed(1)}%–${(ciHi * 100).toFixed(1)}%">
                    ${(cell.rate * 100).toFixed(1)}%
                  </td>`;
                })
                .join("")}
            </tr>`;
          })
          .join("")}
      </tbody>
    </table>
  </div>`;
}

export function bindChartTooltips(rootEl) {
  const nodes = rootEl.querySelectorAll("[data-tip][data-tip-target]");
  for (const node of nodes) {
    const show = () => {
      const target = document.getElementById(node.getAttribute("data-tip-target"));
      if (target) target.textContent = node.getAttribute("data-tip") || "";
    };
    node.addEventListener("mouseenter", show);
    node.addEventListener("focus", show);
  }
}
