'use strict';
// Dependency-free SVG charts (presentation attributes only, so they work under a strict CSP and in PDFs).
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function frame({ labels, values, type, color = '#1565c0', yMin, yMax, fmt = (v) => v.toFixed(0), width = 720, height = 220, redBelow }) {
  const m = { l: 52, r: 12, t: 12, b: 28 };
  const w = width - m.l - m.r, h = height - m.t - m.b;
  const nums = values.filter((v) => v !== null && Number.isFinite(v));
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
  if (type === 'bar') {
    const bw = Math.max(1, step * 0.7);
    values.forEach((v, i) => {
      if (v === null || !Number.isFinite(v)) return;
      const c = redBelow !== undefined && v < redBelow ? '#c62828' : color;
      g += `<rect x="${x(i) - bw / 2}" y="${y(Math.max(v, lo))}" width="${bw}" height="${Math.max(1, y(lo) - y(Math.max(v, lo)))}" fill="${c}"><title>${esc(labels[i])}: ${esc(fmt(v))}</title></rect>`;
    });
  } else {
    const pts = values.map((v, i) => (v === null || !Number.isFinite(v) ? null : `${x(i)},${y(v)}`)).filter(Boolean);
    g += `<polyline points="${pts.join(' ')}" fill="none" stroke="${color}" stroke-width="2"/>`;
    values.forEach((v, i) => { if (v !== null && Number.isFinite(v)) g += `<circle cx="${x(i)}" cy="${y(v)}" r="2.5" fill="${color}"><title>${esc(labels[i])}: ${esc(fmt(v))}</title></circle>`; });
  }
  return `<svg viewBox="0 0 ${width} ${height}" width="100%" role="img">${g}</svg>`;
}

const shortDate = (d) => d.slice(5);

function availabilityChart(daily) {
  const vals = daily.map((d) => d.availabilityPct);
  const nums = vals.filter((v) => v !== null);
  const lo = nums.length ? Math.max(0, Math.floor(Math.min(...nums) / 5) * 5 - 5) : 0;
  return frame({ labels: daily.map((d) => shortDate(d.date)), values: vals, type: 'bar', yMin: Math.min(lo, 95), yMax: 100, fmt: (v) => `${v.toFixed(1)}%`, color: '#1b873f', redBelow: 99.9 });
}
const downtimeChart = (daily) => frame({ labels: daily.map((d) => shortDate(d.date)), values: daily.map((d) => d.downtimeMinutes), type: 'bar', yMin: 0, fmt: (v) => `${v.toFixed(0)}m`, color: '#c62828' });
const responseChart = (daily) => frame({ labels: daily.map((d) => shortDate(d.date)), values: daily.map((d) => d.avgDurationMs), type: 'line', yMin: 0, fmt: (v) => `${v.toFixed(0)}ms`, color: '#1565c0' });

module.exports = { availabilityChart, downtimeChart, responseChart, esc };
