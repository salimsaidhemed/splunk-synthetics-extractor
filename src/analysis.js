'use strict';
const MIN = 60000;
const DAY = 86400000;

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

function analyzeTest({ test, runs, summary }) {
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
  const maint = splitByDay(summary.maintenanceWindows || []);
  for (const k of Object.keys(down)) ensure(k);
  for (const t = { v: Date.parse(summary.periodStart) }; t.v < Date.parse(summary.periodEnd); t.v += DAY) ensure(dayKey(t.v));
  const daily = Object.values(days).sort((a, b) => a.date.localeCompare(b.date)).map((d) => {
    const downMin = down[d.date] || 0;
    const tm = Math.max(0, 1440 - (maint[d.date] || 0));
    return {
      date: d.date, runs: d.runs, failedRuns: d.failed, avgDurationMs: d.durN ? d.durSum / d.durN : null, maxDurationMs: d.durN ? d.maxMs : null,
      downtimeMinutes: downMin, totalMinutes: tm, availabilityPct: tm > 0 ? ((tm - downMin) / tm) * 100 : null,
    };
  });
  return {
    testId: test.id, testName: test.name, summary, daily,
    locations: Object.values(locs).map((l) => ({ location: l.location, runs: l.runs, failedRuns: l.failed, successPct: l.runs ? (1 - l.failed / l.runs) * 100 : null, avgDurationMs: l.durN ? l.durSum / l.durN : null })).sort((a, b) => b.failedRuns - a.failedRuns),
    errors: Object.entries(errs).map(([message, count]) => ({ message, count })).sort((a, b) => b.count - a.count).slice(0, 15),
    failures: failures.slice(0, 500),
    failureCount: failures.length,
    longestIncidentMinutes: summary.downtimePeriods.reduce((m, d) => Math.max(m, d.minutes), 0),
  };
}

function analyze(results) {
  const perTest = results.map(analyzeTest);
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

module.exports = { analyze, analyzeTest, splitByDay };
