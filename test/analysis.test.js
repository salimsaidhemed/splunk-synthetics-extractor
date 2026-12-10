'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { splitByDay, analyze, bucketDaily } = require('../src/analysis');
const { buildReportHtml } = require('../src/report');
const { runExtraction } = require('../src/pipeline');
const mock = require('../src/mock');

test('splitByDay splits an incident across UTC midnight', () => {
  const d = splitByDay([{ start: '2026-10-01T23:30:00.000Z', end: '2026-10-02T00:45:00.000Z' }]);
  assert.equal(d['2026-10-01'], 30);
  assert.equal(d['2026-10-02'], 45);
});

test('analysis + PDF report HTML build from mock data', async () => {
  const tests = (await mock.listTests({})).slice(0, 2);
  const start = Date.parse('2026-10-01T00:00:00Z');
  const end = Date.parse('2026-10-08T00:00:00Z');
  const { results } = await runExtraction({ api: mock, tests, periodStart: start, periodEnd: end, maintenance: [], options: { rule: 'all', gapMin: 30 } });
  const a = analyze(results);
  assert.equal(a.perTest.length, 2);
  assert.equal(a.perTest[0].daily.length, 7);
  const tm = a.overall.TM, wd = a.overall.WD;
  assert.ok(Math.abs(a.overall.availabilityPct - ((tm - wd) / tm) * 100) < 1e-9);
  const html = buildReportHtml(results, { start: '2026-10-01T00:00:00Z', end: '2026-10-08T00:00:00Z', demo: true, maintenance: [] }, { title: 'T <b>', customer: 'ACME' });
  assert.match(html, /<svg/);
  assert.match(html, /ACME/);
  assert.ok(!html.includes('T <b>'));
});

const dayRow = (date, down = 0) => ({ date, totalMinutes: 1440, downtimeMinutes: down, maintenanceMinutes: 0, runs: 10, failedRuns: down ? 1 : 0, avgDurationMs: 100, maxDurationMs: 200 });
function daysOf(from, n) {
  return Array.from({ length: n }, (_, i) => dayRow(new Date(Date.parse(from + 'T00:00:00Z') + i * 86400000).toISOString().slice(0, 10)));
}

test('bucketDaily groups by week, month, quarter, half-year and year', () => {
  const d = daysOf('2025-12-29', 14); // Mon 29 Dec 2025 .. Sun 11 Jan 2026
  assert.equal(bucketDaily(d, 'day').length, 14);
  assert.deepEqual(bucketDaily(d, 'week').map((p) => p.days), [7, 7]);
  assert.deepEqual(bucketDaily(d, 'month').map((p) => [p.label, p.days]), [['2025-12', 3], ['2026-01', 11]]);
  assert.deepEqual(bucketDaily(d, 'quarter').map((p) => p.label), ['2025 Q4', '2026 Q1']);
  assert.deepEqual(bucketDaily(d, 'half').map((p) => p.label), ['2025 H2', '2026 H1']);
  assert.deepEqual(bucketDaily(d, 'year').map((p) => p.label), ['2025', '2026']);
});

test('bucketDaily sums TM/WD so availability is not an average of daily percentages', () => {
  const d = [dayRow('2026-04-01', 144), dayRow('2026-04-02')];
  const [p] = bucketDaily(d, 'month');
  assert.equal(p.totalMinutes, 2880);
  assert.equal(p.downtimeMinutes, 144);
  assert.ok(Math.abs(p.availabilityPct - 95) < 1e-9);
});

test('runExtraction runs tests in parallel but keeps input order', async () => {
  let active = 0, peak = 0;
  const api = { async getRuns(id) { active++; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 30 - id * 3)); active--; return []; } };
  const tests = [1, 2, 3, 4, 5].map((id) => ({ id, name: `t${id}`, frequency: 5 }));
  const out = await runExtraction({ api, tests, periodStart: Date.parse('2026-04-01T00:00:00Z'), periodEnd: Date.parse('2026-04-02T00:00:00Z'), maintenance: [], options: { concurrency: 3 } });
  assert.deepEqual(out.results.map((r) => r.test.id), [1, 2, 3, 4, 5]);
  assert.equal(peak, 3);
});