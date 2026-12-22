'use strict';
const MIN = 60000;
const DAY = 86400000;
const { mergeIntervals } = require('./availability');

const dayKey = (ms) => new Date(ms).toISOString().slice(0, 10);

// Split [start,end) ISO intervals across UTC days; returns {dayKey: minutes}.
function splitByDay(periods, into = {}) {
  for (const p of periods) {
    let s = Date.parse(p.start);
    const e = Date.parse(p.end);
    while (s < e) {
      const next = Math.min(e, Math.floor(s / DAY) * DAY + DAY);
      const k = dayKey(s);
      into[k] = (into[k] || 0) + (next - s) / MIN;
      s = next;
    }
  }
  return into;
}

const GRANULARITIES = ['day', 'week', 'month', 'quarter', 'half', 'year'];
const GRAN_LABEL = { day: 'Daily', week: 'Weekly', month: 'Monthly', quarter: 'Quarterly', half: 'Half-yearly', year: 'Yearly' };

// UTC bucket key + label for a YYYY-MM-DD day. Weeks start on Monday.
function bucketOf(date, gran) {
  const [y, m, d] = date.split('-').map(Number);
  if (gran === 'week') {
    const t = Date.UTC(y, m - 1, d);
    const monday = t - ((new Date(t).getUTCDay() + 6) % 7) * DAY;
    const k = dayKey(monday);
    return { key: k, label: `Wk ${k.slice(5)}` };
  }
  if (gran === 'month') return { key: date.slice(0, 7), label: date.slice(0, 7) };
  if (gran === 'quarter') { const q = Math.floor((m - 1) / 3) + 1; return { key: `${y}-Q${q}`, label: `${y} Q${q}` }; }
  if (gran === 'half') { const h = m <= 6 ? 1 : 2; return { key: `${y}-H${h}`, label: `${y} H${h}` }; }
  if (gran === 'year') return { key: String(y), label: String(y) };
  return { key: date, label: date.slice(5) };
}

// Aggregate daily rows into periods. TM/WD are summed, so each period's availability = (TM - WD) / TM.
function bucketDaily(daily, gran = 'day') {
  const out = new Map();
  for (const d of daily) {
    const b = bucketOf(d.date, gran);
    let p = out.get(b.key);
    if (!p) { p = { period: b.key, label: b.label, from: d.date, to: d.date, days: 0, totalMinutes: 0, downtimeMinutes: 0, maintenanceMinutes: 0, runs: 0, failedRuns: 0, durSum: 0, durRuns: 0, maxDurationMs: null }; out.set(b.key, p); }
    p.to = d.date;
    p.days++;
    p.totalMinutes += d.totalMinutes;
    p.downtimeMinutes += d.downtimeMinutes;
    p.maintenanceMinutes += d.maintenanceMinutes || 0;
    p.runs += d.runs;
    p.failedRuns += d.failedRuns;
    if (d.avgDurationMs !== null) { p.durSum += d.avgDurationMs * d.runs; p.durRuns += d.runs; }
    if (d.maxDurationMs !== null) p.maxDurationMs = Math.max(p.maxDurationMs ?? 0, d.maxDurationMs);
  }
  return [...out.values()].sort((a, b) => a.from.localeCompare(b.from)).map((p) => ({
    period: p.period, label: p.label, from: p.from, to: p.to, days: p.days,
    totalMinutes: p.totalMinutes, downtimeMinutes: p.downtimeMinutes, maintenanceMinutes: p.maintenanceMinutes,
    availabilityPct: p.totalMinutes > 0 && p.runs > 0 ? ((p.totalMinutes - p.downtimeMinutes) / p.totalMinutes) * 100 : null,
    runs: p.runs, failedRuns: p.failedRuns, avgDurationMs: p.durRuns ? p.durSum / p.durRuns : null, maxDurationMs: p.maxDurationMs,
  }));
}

function analyzeTest({ test, runs, summary }, gran = 'day') {
  const days = {};
  const ensure = (k) => (days[k] ||= { date: k, runs: 0, failed: 0, durSum: 0, durN: 0, maxMs: 0 });
  const locs = {};
  const errs = {};
  const failures = [];
  for (const r of runs) {
    const ts = Date.parse(r.timestamp);
    if (!Number.isFinite(ts)) continue;
    const d = ensure(dayKey(ts));
    d.runs++;
    const dur = Number(r.runDurationMs);
    if (Number.isFinite(dur)) { d.durSum += dur; d.durN++; d.maxMs = Math.max(d.maxMs, dur); }
    const l = (locs[r.location || r.locationId || 'unknown'] ||= { location: r.location || r.locationId || 'unknown', runs: 0, failed: 0, durSum: 0, durN: 0 });
    l.runs++;
    if (Number.isFinite(dur)) { l.durSum += dur; l.durN++; }
    if (r.success === false) {
      d.failed++; l.failed++;
      const m = (r.message || 'No error message').slice(0, 200);
      errs[m] = (errs[m] || 0) + 1;
      failures.push({ timestamp: r.timestamp, location: r.location, durationMs: dur, message: r.message || '' });
    }
  }
  const down = splitByDay(summary.downtimePeriods);
  const maintMerged = mergeIntervals((summary.maintenanceWindows || []).map((w) => ({ start: Date.parse(w.start), end: Date.parse(w.end) })))
    .map((w) => ({ start: new Date(w.start).toISOString(), end: new Date(w.end).toISOString() }));
  const maint = splitByDay(maintMerged);
  for (const k of Object.keys(down)) ensure(k);
  for (const t = { v: Date.parse(summary.periodStart) }; t.v < Date.parse(summary.periodEnd); t.v += DAY) ensure(dayKey(t.v));
  const daily = Object.values(days).sort((a, b) => a.date.localeCompare(b.date)).map((d) => {
    const downMin = down[d.date] || 0;
    const tm = d.runs === 0 && !summary.gapAsDown ? 0 : Math.max(0, 1440 - (maint[d.date] || 0));
    return {
      date: d.date, runs: d.runs, failedRuns: d.failed, avgDurationMs: d.durN ? d.durSum / d.durN : null, maxDurationMs: d.durN ? d.maxMs : null,
      downtimeMinutes: downMin, maintenanceMinutes: maint[d.date] || 0, totalMinutes: tm, availabilityPct: tm > 0 ? ((tm - downMin) / tm) * 100 : null,
    };
  });
  return {
    testId: test.id, testName: test.name, summary, daily, periods: bucketDaily(daily, gran), granularity: gran,
    locations: Object.values(locs).map((l) => ({ location: l.location, runs: l.runs, failedRuns: l.failed, successPct: l.runs ? (1 - l.failed / l.runs) * 100 : null, avgDurationMs: l.durN ? l.durSum / l.durN : null })).sort((a, b) => b.failedRuns - a.failedRuns),
    errors: Object.entries(errs).map(([message, count]) => ({ message, count })).sort((a, b) => b.count - a.count).slice(0, 15),
    failures: failures.slice(0, 500),
    failureCount: failures.length,
    longestIncidentMinutes: summary.downtimePeriods.reduce((m, d) => Math.max(m, d.minutes), 0),
  };
}

function analyze(results, gran = 'day') {
  const perTest = results.map((r) => analyzeTest(r, gran));
  const sum = (f) => perTest.reduce((a, t) => a + f(t.summary), 0);
  const TM = sum((s) => s.totalMinutes);
  const WD = sum((s) => s.downtimeMinutes);
  const withData = results.filter((r) => r.summary.availabilityPct !== null);
  const worst = withData.length ? withData.reduce((a, b) => (b.summary.availabilityPct < a.summary.availabilityPct ? b : a)).summary : null;
  return {
    overall: {
      tests: perTest.length, TM, WD,
      availabilityPct: TM > 0 ? ((TM - WD) / TM) * 100 : null,
      runs: sum((s) => s.runCount), failedRuns: sum((s) => s.failedRuns),
      incidents: sum((s) => s.downtimePeriods.length),
      worstTest: worst ? { name: worst.testName, availabilityPct: worst.availabilityPct } : null,
    },
    perTest,
  };
}

module.exports = { analyze, analyzeTest, splitByDay, bucketDaily, GRANULARITIES, GRAN_LABEL };
