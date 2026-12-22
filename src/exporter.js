'use strict';
const fs = require('fs');
const path = require('path');
const { analyze } = require('./analysis');

function csvCell(v) {
  if (v === null || v === undefined) return '';
  let s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  // Neutralise spreadsheet formula injection from remote text.
  if (/^[=+@]/.test(s) || (/^-/.test(s) && !/^-?\d+(\.\d+)?$/.test(s))) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(columns, rows) {
  const lines = [columns.join(',')];
  for (const r of rows) lines.push(columns.map((c) => csvCell(r[c])).join(','));
  return '\ufeff' + lines.join('\r\n') + '\r\n';
}

const round = (n, d = 4) => (n === null || n === undefined ? '' : Number(n.toFixed(d)));

function buildTables(results, gran = 'day') {
  const runs = [];
  const summary = [];
  const downtime = [];
  for (const { test, runs: rs, summary: s } of results) {
    for (const r of rs) {
      runs.push({
        testId: test.id, testName: test.name, runId: r.runId, timestamp: r.timestamp,
        location: r.location, locationId: r.locationId, triggerType: r.triggerType,
        success: r.success, durationMs: r.runDurationMs, message: r.message || '',
        testType: r.testType, autoRetry: r.autoRetry,
      });
    }
    summary.push({
      testId: s.testId, testName: s.testName, periodStart: s.periodStart, periodEnd: s.periodEnd,
      periodMinutes: round(s.periodMinutes, 2), maintenanceMinutes_excluded: round(s.maintenanceMinutes, 2), unmonitoredMinutes_excluded: round(s.unmonitoredMinutes || 0, 2),
      TM_totalMinutes: round(s.totalMinutes, 2), WD_downtimeMinutes: round(s.downtimeMinutes, 2),
      failedRunDowntimeMinutes: round(s.failedDowntimeMinutes, 2), noDataDowntimeMinutes: round(s.noDataDowntimeMinutes, 2),
      availabilityPct: round(s.availabilityPct, 4), downtimeIncidents: s.downtimePeriods.length,
      runCount: s.runCount, failedRuns: s.failedRuns, runSuccessPct: round(s.runSuccessPct, 3),
      avgDurationMs: round(s.avgDurationMs, 1), maxDurationMs: round(s.maxDurationMs, 1),
      dataGaps: s.dataGaps.length, intervalMin: s.intervalMin, downRule: s.rule, gapAsDown: s.gapAsDown,
      warnings: s.warnings.join(' ; '),
    });
    for (const d of s.downtimePeriods) downtime.push({ testId: s.testId, testName: s.testName, ...d, minutes: round(d.minutes, 2) });
  }
  const daily = [];
  const periods = [];
  for (const t of analyze(results, gran).perTest) {
    for (const p of t.periods) periods.push({ testId: t.testId, testName: t.testName, granularity: gran, ...p, downtimeMinutes: round(p.downtimeMinutes, 2), availabilityPct: round(p.availabilityPct, 4), avgDurationMs: round(p.avgDurationMs, 1) });
    for (const d of t.daily) daily.push({ testId: t.testId, testName: t.testName, ...d, downtimeMinutes: round(d.downtimeMinutes, 2), availabilityPct: round(d.availabilityPct, 4), avgDurationMs: round(d.avgDurationMs, 1) });
  }
  return { runs, summary, downtime, daily, periods };
}

const COLS = {
  runs: ['testId', 'testName', 'runId', 'timestamp', 'location', 'locationId', 'triggerType', 'success', 'durationMs', 'message', 'testType', 'autoRetry'],
  summary: ['testId', 'testName', 'periodStart', 'periodEnd', 'periodMinutes', 'maintenanceMinutes_excluded', 'unmonitoredMinutes_excluded', 'TM_totalMinutes', 'WD_downtimeMinutes', 'failedRunDowntimeMinutes', 'noDataDowntimeMinutes', 'availabilityPct', 'downtimeIncidents', 'runCount', 'failedRuns', 'runSuccessPct', 'avgDurationMs', 'maxDurationMs', 'dataGaps', 'intervalMin', 'downRule', 'gapAsDown', 'warnings'],
  downtime: ['testId', 'testName', 'start', 'end', 'minutes', 'cause', 'errors'],
  periods: ['testId', 'testName', 'granularity', 'period', 'from', 'to', 'days', 'totalMinutes', 'downtimeMinutes', 'maintenanceMinutes', 'availabilityPct', 'runs', 'failedRuns', 'avgDurationMs', 'maxDurationMs'],
  daily: ['testId', 'testName', 'date', 'totalMinutes', 'downtimeMinutes', 'maintenanceMinutes', 'availabilityPct', 'runs', 'failedRuns', 'avgDurationMs', 'maxDurationMs'],
};

function exportAll(dir, prefix, results, meta, gran = 'day') {
  fs.mkdirSync(dir, { recursive: true });
  const t = buildTables(results, gran);
  const files = [];
  for (const k of ['runs', 'summary', 'downtime', 'daily', 'periods']) {
    const f = path.join(dir, `${prefix}_${k}.csv`);
    fs.writeFileSync(f, toCsv(COLS[k], t[k]));
    files.push(f);
  }
  const jf = path.join(dir, `${prefix}.json`);
  fs.writeFileSync(jf, JSON.stringify({ exportedAt: new Date().toISOString(), ...meta, granularity: gran, tests: results.map((r, i) => ({ test: r.test, summary: r.summary, periods: t.periods.filter((p) => p.testId === r.test.id), runs: r.runs })) }, null, 2));
  files.push(jf);
  return files;
}

module.exports = { toCsv, csvCell, buildTables, exportAll };
