'use strict';
// Dependency-free SVG charts (presentation attributes only, so they work under a strict CSP and in PDFs).
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function frame({ labels, values, type, color = '#1565c0', yMin, yMax, fmt = (v) => v.toFixed(0), width = 720, height = 220, barColor, legend, extra, stacks }) {
  const m = { l: 52, r: 12, t: legend ? 30 : 12, b: 28 };
  const w = width - m.l - m.r, h = height - m.t - m.b;
  const nums = [...values, ...(extra || [])].filter((v) => v !== null && Number.isFinite(v));
  if (!nums.length) return `<svg viewBox="0 0 ${width} ${height}" width="100%" role="img"><text x="${width / 2}" y="${height / 2}" text-anchor="middle" fill="#6b778a" font-size="13">No data</text></svg>`;
  let lo = yMin ?? Math.min(0, ...nums);
  let hi = yMax ?? Math.max(...nums);
  if (hi <= lo) hi = lo + 1;
  const y = (v) => m.t + h - ((v - lo) / (hi - lo)) * h;
  const step = w / values.length;
  const x = (i) => m.l + step * i + step / 2;
  let g = '';
  for (let i = 0; i <= 4; i++) {
    const v = lo + ((hi - lo) * i) / 4;
    g += `<line x1="${m.l}" x2="${width - m.r}" y1="${y(v)}" y2="${y(v)}" stroke="#e3e8f0"/><text x="${m.l - 6}" y="${y(v) + 4}" text-anchor="end" font-size="10" fill="#6b778a">${esc(fmt(v))}</text>`;
  }
  const every = Math.ceil(values.length / 12);
  labels.forEach((l, i) => { if (i % every === 0) g += `<text x="${x(i)}" y="${height - 8}" text-anchor="middle" font-size="10" fill="#6b778a">${esc(l)}</text>`; });
  if (type === 'bar' && stacks) {
    const bw = Math.max(1, step * 0.7);
    stacks.forEach((segs, i) => {
      let base = 0;
      for (const s of segs) {
        if (!(s.v > 0)) continue;
        g += `<rect x="${x(i) - bw / 2}" y="${y(base + s.v)}" width="${bw}" height="${Math.max(0.5, y(base) - y(base + s.v))}" fill="${s.color}"><title>${esc(labels[i])} ${esc(s.label)}: ${esc(s.text)}</title></rect>`;
        base += s.v;
      }
    });
  } else if (type === 'bar') {
    const bw = Math.max(1, step * 0.7);
    values.forEach((v, i) => {
      if (v === null || !Number.isFinite(v)) return;
      const c = barColor ? barColor(i, v) : color;
      const bwi = extra ? bw / 2 : bw;
      g += `<rect x="${x(i) - bw / 2}" y="${y(Math.max(v, lo))}" width="${bwi}" height="${Math.max(1, y(lo) - y(Math.max(v, lo)))}" fill="${c}"><title>${esc(labels[i])}: ${esc(fmt(v))}</title></rect>`;
    });
    (extra || []).forEach((v, i) => {
      if (!v) return;
      g += `<rect x="${x(i)}" y="${y(v)}" width="${bw / 2}" height="${Math.max(1, y(lo) - y(v))}" fill="#f59e0b"><title>${esc(labels[i])} maintenance: ${esc(fmt(v))}</title></rect>`;
    });
  } else {
    const pts = values.map((v, i) => (v === null || !Number.isFinite(v) ? null : `${x(i)},${y(v)}`)).filter(Boolean);
    g += `<polyline points="${pts.join(' ')}" fill="none" stroke="${color}" stroke-width="2"/>`;
    values.forEach((v, i) => { if (v !== null && Number.isFinite(v)) g += `<circle cx="${x(i)}" cy="${y(v)}" r="2.5" fill="${color}"><title>${esc(labels[i])}: ${esc(fmt(v))}</title></circle>`; });
  }
  let lg = '';
  (legend || []).reduce((lx, [c, label]) => {
    lg += `<rect x="${lx}" y="8" width="11" height="11" rx="2" fill="${c}"/><text x="${lx + 16}" y="18" font-size="11" fill="#3b4658">${esc(label)}</text>`;
    return lx + 26 + label.length * 6;
  }, m.l);
  return `<svg viewBox="0 0 ${width} ${height}" width="100%" role="img">${lg}${g}</svg>`;
}

const shortDate = (d) => d.slice(5);

const C_NODATA = '#cbd2dc';
const C_UP = '#1b873f', C_DOWN = '#c62828', C_MAINT = '#f59e0b';
const fmtMin = (m) => (m >= 60 ? `${Math.floor(m / 60)}h ${Math.round(m % 60)}m` : `${Math.round(m)}m`);

// One bar per period (daily rows or aggregated periods; 100% = every minute of the period): available / planned maintenance / downtime stacked.
function availabilityChart(daily) {
  const stacks = daily.map((d) => {
    if (d.runs === 0) return [{ v: 100, color: C_NODATA, label: 'No data', text: 'no runs' }];
    const down = d.downtimeMinutes || 0, maint = d.maintenanceMinutes || 0;
    const cap = (d.days || 1) * 1440;
    const up = Math.max(0, cap - down - maint);
    const pct = (m) => (m / cap) * 100;
    return [
      { v: pct(up), color: C_UP, label: 'Available', text: fmtMin(up) },
      { v: pct(maint), color: C_MAINT, label: 'Planned maintenance', text: fmtMin(maint) },
      { v: pct(down), color: C_DOWN, label: 'Downtime', text: fmtMin(down) },
    ];
  });
  return frame({ labels: daily.map((d) => (d.label || shortDate(d.date))), values: daily.map(() => 100), stacks, type: 'bar', yMin: 0, yMax: 100, fmt: (v) => `${v.toFixed(0)}%`, legend: [[C_UP, 'Available'], [C_MAINT, 'Planned maintenance (excluded)'], [C_DOWN, 'Downtime'], [C_NODATA, 'No data (no runs)']] });
}

// Stacked minutes per day: downtime and planned maintenance.
function downtimeChart(daily) {
  const stacks = daily.map((d) => [
    { v: d.downtimeMinutes || 0, color: C_DOWN, label: 'Downtime', text: fmtMin(d.downtimeMinutes || 0) },
    { v: d.maintenanceMinutes || 0, color: C_MAINT, label: 'Planned maintenance', text: fmtMin(d.maintenanceMinutes || 0) },
  ]);
  const max = Math.max(60, ...stacks.map((s) => s[0].v + s[1].v));
  return frame({ labels: daily.map((d) => (d.label || shortDate(d.date))), values: stacks.map((s) => s[0].v + s[1].v), stacks, type: 'bar', yMin: 0, yMax: max, fmt: (v) => (v >= 120 ? `${(v / 60).toFixed(0)}h` : `${v.toFixed(0)}m`), legend: [[C_DOWN, 'Downtime'], [C_MAINT, 'Planned maintenance (excluded)']] });
}
const responseChart = (daily) => frame({ labels: daily.map((d) => (d.label || shortDate(d.date))), values: daily.map((d) => d.avgDurationMs), type: 'line', yMin: 0, fmt: (v) => `${v.toFixed(0)}ms`, color: '#1565c0' });

module.exports = { availabilityChart, downtimeChart, responseChart, esc };
