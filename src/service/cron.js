'use strict';
// Minimal 5-field cron (minute hour day-of-month month day-of-week), evaluated in the process time zone (set TZ).
// Supports *, numbers, lists, ranges and steps. Day-of-week: 0 or 7 = Sunday.

const RANGES = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];

function parseField(src, [lo, hi]) {
  const out = new Set();
  for (const part of src.split(',')) {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part);
    if (!m) throw new Error(`Invalid cron field "${src}"`);
    const step = m[2] ? Number(m[2]) : 1;
    if (step < 1) throw new Error(`Invalid cron step in "${src}"`);
    let a = lo, b = hi;
    if (m[1] !== '*') {
      const bits = m[1].split('-').map(Number);
      a = bits[0];
      b = bits.length > 1 ? bits[1] : m[2] ? hi : a;
    }
    if (a < lo || b > hi || a > b) throw new Error(`Cron value out of range in "${src}"`);
    for (let v = a; v <= b; v += step) out.add(v);
  }
  return out;
}

function parseCron(expr) {
  const f = String(expr || '').trim().split(/\s+/);
  if (f.length !== 5) throw new Error(`Cron expression must have 5 fields: "${expr}"`);
  const sets = f.map((s, i) => parseField(s, RANGES[i]));
  if (sets[4].has(7)) sets[4].add(0);
  return { sets, domStar: f[2] === '*', dowStar: f[4] === '*' };
}

function matches(c, d) {
  const [mi, h, dom, mo, dow] = c.sets;
  if (!mi.has(d.getMinutes()) || !h.has(d.getHours()) || !mo.has(d.getMonth() + 1)) return false;
  const domOk = dom.has(d.getDate());
  const dowOk = dow.has(d.getDay());
  if (c.domStar && c.dowStar) return true;
  if (c.domStar) return dowOk;
  if (c.dowStar) return domOk;
  return domOk || dowOk;
}

// Next matching minute strictly after `after` (searches up to ~5 years).
function nextRun(expr, after = new Date()) {
  const c = typeof expr === 'string' ? parseCron(expr) : expr;
  const d = new Date(after.getTime());
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  for (let i = 0; i < 5 * 366 * 24 * 60; i++) {
    if (matches(c, d)) return d;
    d.setMinutes(d.getMinutes() + 1);
  }
  throw new Error(`Cron expression never fires: "${expr}"`);
}

module.exports = { parseCron, nextRun };
