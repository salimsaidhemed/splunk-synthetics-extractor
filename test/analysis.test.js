'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { splitByDay, analyze } = require('../src/analysis');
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
