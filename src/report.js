'use strict';
const { analyze, GRAN_LABEL } = require('./analysis');
const { availabilityChart, downtimeChart, responseChart, esc } = require('./charts');

const f = (n, d = 2) => (n === null || n === undefined ? '-' : Number(n).toFixed(d));
const ts = (iso) => esc(String(iso).replace('T', ' ').replace(/\.\d+Z$/, 'Z'));

const CSS = `
@page{size:A4;margin:16mm 14mm}
*{box-sizing:border-box}body{font:11px/1.45 "Segoe UI",Arial,sans-serif;color:#1d2735;margin:0}
h1{font-size:24px;margin:0 0 2px;color:#0f1b2d}h2{font-size:15px;margin:22px 0 8px;color:#0f1b2d;border-bottom:2px solid #1565c0;padding-bottom:3px}
h3{font-size:12px;margin:14px 0 4px}.sub{color:#6b778a;margin:0 0 14px}
.cover{background:#0f1b2d;color:#fff;padding:18px 22px;border-radius:8px;margin-bottom:16px}.cover{display:flex;align-items:center;gap:16px}.cover .logo{max-height:56px;max-width:140px;background:#fff;border-radius:6px;padding:4px}.cover h1{color:#fff}.cover .sub{color:#b8c6dc;margin:4px 0 0}
.kpis{display:flex;gap:10px;margin:12px 0}.kpi{flex:1;border:1px solid #dde3ec;border-radius:8px;padding:10px 12px;background:#f7f9fc}
.kpi b{display:block;font-size:20px;color:#0f1b2d}.kpi span{color:#6b778a;font-size:10px;text-transform:uppercase;letter-spacing:.4px}
table{border-collapse:collapse;width:100%;margin:4px 0}th,td{border-bottom:1px solid #e3e8f0;padding:4px 6px;text-align:left;vertical-align:top}
th{background:#f0f3f8;font-size:9.5px;text-transform:uppercase;color:#4a566a}td.n,th.n{text-align:right}
.test{page-break-before:always}.good{color:#1b873f;font-weight:700}.bad{color:#c62828;font-weight:700}
.note{background:#f7f9fc;border:1px solid #dde3ec;border-radius:6px;padding:8px 10px;color:#3b4658}
.foot{margin-top:18px;color:#6b778a;font-size:9.5px}svg{max-height:200px}
`;

function table(head, rows, numFrom = 99) {
  return `<table><thead><tr>${head.map((h, i) => `<th class="${i >= numFrom ? 'n' : ''}">${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<td class="${i >= numFrom ? 'n' : ''}">${c}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${head.length}">None</td></tr>`}</tbody></table>`;
}
const pct = (v) => (v === null ? '-' : `<span class="${v >= 99.9 ? 'good' : 'bad'}">${f(v, 4)}%</span>`);

function buildReportHtml(results, meta = {}, opts = {}) {
  const gran = GRAN_LABEL[opts.granularity] ? opts.granularity : 'day';
  const gl = GRAN_LABEL[gran];
  const a = analyze(results, gran);
  const logo = /^data:image\/(png|jpeg|gif|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(opts.logo || '') ? opts.logo : '';
  const o = a.overall;
  const title = esc(opts.title || 'Service Availability Report');
  const kpis = [
    ['Overall availability', o.availabilityPct === null ? '-' : `${f(o.availabilityPct, 4)}%`],
    ['Downtime (WD)', `${f(o.WD, 1)} min`],
    ['Total minutes (TM)', f(o.TM, 0)],
    ['Incidents', o.incidents],
    ['Failed runs', `${o.failedRuns} / ${o.runs}`],
  ];
  const summaryRows = a.perTest.map((t) => { const s = t.summary; return [esc(s.testName), f(s.totalMinutes, 0), f(s.downtimeMinutes, 1), pct(s.availabilityPct), s.downtimePeriods.length, f(t.longestIncidentMinutes, 0), `${s.failedRuns}/${s.runCount}`, f(s.avgDurationMs, 0)]; });
  const sections = a.perTest.map((t) => {
    const s = t.summary;
    return `<section class="test"><h2>${esc(s.testName)} <small>(ID ${esc(s.testId)})</small></h2>
<div class="kpis"><div class="kpi"><span>Availability</span><b>${s.availabilityPct === null ? '-' : f(s.availabilityPct, 4) + '%'}</b></div><div class="kpi"><span>WD</span><b>${f(s.downtimeMinutes, 1)} min</b></div><div class="kpi"><span>TM</span><b>${f(s.totalMinutes, 0)}</b></div><div class="kpi"><span>Incidents</span><b>${s.downtimePeriods.length}</b></div></div>
<h3>${gl} availability (UTC)</h3>${availabilityChart(t.periods)}
<h3>${gl} downtime and planned maintenance</h3>${downtimeChart(t.periods)}
<h3>${gl} availability by period</h3>${table(['Period', 'From', 'To', 'TM (min)', 'WD (min)', 'Maintenance (min)', 'Availability', 'Failed runs', 'Avg ms'], t.periods.map((p) => [esc(p.label), esc(p.from), esc(p.to), f(p.totalMinutes, 0), f(p.downtimeMinutes, 1), f(p.maintenanceMinutes, 0), pct(p.availabilityPct), `${p.failedRuns}/${p.runs}`, f(p.avgDurationMs, 0)]), 3)}
<h3>${gl} average response time</h3>${responseChart(t.periods)}
<h3>Downtime incidents</h3>${table(['Start (UTC)', 'End (UTC)', 'Minutes', 'Cause', 'Errors'], s.downtimePeriods.slice(0, 60).map((d) => [ts(d.start), ts(d.end), f(d.minutes, 1), esc(d.cause), esc(d.errors)]), 2)}
${s.downtimePeriods.length > 60 ? `<p class="foot">Showing first 60 of ${s.downtimePeriods.length} incidents; see CSV for all.</p>` : ''}
<h3>Locations</h3>${table(['Location', 'Runs', 'Failed', 'Success %', 'Avg ms'], t.locations.map((l) => [esc(l.location), l.runs, l.failedRuns, f(l.successPct, 2), f(l.avgDurationMs, 0)]), 1)}
${t.errors.length ? `<h3>Top errors</h3>${table(['Error', 'Count'], t.errors.map((e) => [esc(e.message), e.count]), 1)}` : ''}
${s.warnings.length ? `<div class="note">${s.warnings.map(esc).join('<br>')}</div>` : ''}</section>`;
  }).join('');
  const maint = (meta.maintenance || []);
  const bhMin = (m) => require('./availability').businessHoursOverlapMinutes(Date.parse(m.start), Date.parse(m.end));
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>${CSS}</style></head><body>
<div class="cover">${logo ? `<img class="logo" alt="" src="${esc(logo)}">` : ''}<div><h1>${title}</h1>${opts.subtitle ? `<p class="sub" style="font-size:14px;color:#fff">${esc(opts.subtitle)}</p>` : ''}<p class="sub">${opts.customer ? `Prepared for ${esc(opts.customer)} &middot; ` : ''}Period ${ts(meta.start || '')} to ${ts(meta.end || '')} (UTC) &middot; Source: Splunk Observability Synthetics${meta.demo ? ' (DEMO DATA)' : ''} &middot; Breakdown: ${esc(gl.toLowerCase())}</p></div></div>
<div class="kpis">${kpis.map(([l, v]) => `<div class="kpi"><span>${esc(l)}</span><b>${esc(v)}</b></div>`).join('')}</div>
<h2>Summary by test</h2>${table(['Test', 'TM (min)', 'WD (min)', 'Availability', 'Incidents', 'Longest (min)', 'Failed runs', 'Avg ms'], summaryRows, 1)}
<h2>Method</h2><div class="note">Availability % = (TM &minus; WD) / TM &times; 100, where TM is the total minutes in the Service Period excluding Permitted Maintenance and WD is the minutes of Service Downtime excluding Permitted Maintenance. Downtime is derived from Splunk Synthetics run results: an interval (the test frequency${meta.options && meta.options.intervalMin ? `, overridden to ${esc(meta.options.intervalMin)} min` : ''}) is counted as down when ${meta.options && meta.options.rule === 'any' ? 'any location' : 'all locations'} failed; consecutive down intervals are merged into incidents. ${meta.options && meta.options.gapAsDown ? 'Periods without data longer than the gap threshold are counted as downtime.' : 'Days with no run data (for example before a test existed or beyond Splunk retention) are unmonitored: they are excluded from TM and shown as No data, not as available.'}
${maint.length ? `<br>Permitted Maintenance excluded: ${maint.map((m) => `${ts(m.start)} to ${ts(m.end)}${m.note ? ' (' + esc(m.note) + ')' : ''}`).join('; ')}.` : '<br>No Permitted Maintenance windows were excluded.'}
${maint.some((m) => bhMin(m) > 0) ? `<br><b>Exceptions &ndash; maintenance inside Business Hours (Mon-Fri 09:00-17:00 GMT), excluded with justification:</b><ul>${maint.filter((m) => bhMin(m) > 0).map((m) => `<li>${ts(m.start)} to ${ts(m.end)}: ${esc(m.note || 'NO JUSTIFICATION PROVIDED')}</li>`).join('')}</ul>` : ''}</div>
${sections}
<p class="foot">Generated ${new Date().toISOString()} by Synthetics Extractor.</p></body></html>`;
}

module.exports = { buildReportHtml };
