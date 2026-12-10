'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { computeAvailability, businessHoursOverlapMinutes } = require('../src/availability');
const { toCsv, csvCell } = require('../src/exporter');
const { SplunkClient } = require('../src/splunkClient');

const P0 = Date.parse('2026-10-01T00:00:00Z');
const P1 = Date.parse('2026-10-02T00:00:00Z'); // 1440 min
const mkRuns = (failFrom, failTo, stepMin = 5, locs = 2) => {
  const runs = [];
  for (let t = P0; t < P1; t += stepMin * 60000) {
    for (let l = 0; l < locs; l++) {
      const m = (t - P0) / 60000;
      runs.push({ timestamp: new Date(t).toISOString(), success: !(m >= failFrom && m < failTo), message: 'HTTP 503', location: 'L' + l, triggerType: 'scheduled', runDurationMs: '100' });
    }
  }
  return runs;
};
const base = { test: { id: 1, name: 'T' }, periodStart: P0, periodEnd: P1 };

test('100% availability with no failures', () => {
  const r = computeAvailability({ ...base, runs: mkRuns(0, 0) });
  assert.equal(r.availabilityPct, 100);
  assert.equal(r.totalMinutes, 1440);
  assert.equal(r.downtimeMinutes, 0);
});

test('availability = (TM-WD)/TM*100', () => {
  const r = computeAvailability({ ...base, runs: mkRuns(60, 90) }); // 30 min down
  assert.equal(r.downtimeMinutes, 30);
  assert.equal(r.downtimePeriods.length, 1);
  assert.equal(r.downtimePeriods[0].errors, 'HTTP 503');
  assert.ok(Math.abs(r.availabilityPct - (1410 / 1440) * 100) < 1e-9);
});

test('maintenance is removed from both TM and WD', () => {
  const r = computeAvailability({
    ...base, runs: mkRuns(60, 120), // 60 min down
    maintenance: [{ start: '2026-10-01T01:30:00Z', end: '2026-10-01T03:30:00Z' }], // covers 30 min of downtime
  });
  assert.equal(r.maintenanceMinutes, 120);
  assert.equal(r.totalMinutes, 1320);
  assert.equal(r.downtimeMinutes, 30);
  assert.ok(Math.abs(r.availabilityPct - (1290 / 1320) * 100) < 1e-9);
});

test('rule all vs any when only one location fails', () => {
  const runs = mkRuns(0, 0);
  for (const r of runs) if (r.location === 'L1' && Date.parse(r.timestamp) < P0 + 20 * 60000) r.success = false;
  assert.equal(computeAvailability({ ...base, runs, options: { rule: 'all' } }).downtimeMinutes, 0);
  assert.equal(computeAvailability({ ...base, runs, options: { rule: 'any' } }).downtimeMinutes, 20);
});

test('data gaps reported, counted as downtime only when enabled', () => {
  const runs = mkRuns(0, 0).filter((r) => { const m = (Date.parse(r.timestamp) - P0) / 60000; return m < 600 || m >= 700; }); // 100 min gap
  const off = computeAvailability({ ...base, runs });
  assert.equal(off.dataGaps.length, 1);
  assert.equal(off.dataGaps[0].minutes, 100);
  assert.equal(off.downtimeMinutes, 0);
  const on = computeAvailability({ ...base, runs, options: { gapAsDown: true } });
  assert.equal(on.downtimeMinutes, 100);
  assert.equal(on.noDataDowntimeMinutes, 100);
});

test('hourly round-robin test (one run per hour) works with matching interval', () => {
  const runs = [];
  for (let h = 0; h < 24; h++) runs.push({ timestamp: new Date(P0 + (h * 60 + 42) * 60000).toISOString(), success: h !== 5, message: 'x' });
  const r = computeAvailability({ ...base, runs, options: { intervalMin: 60, gapAsDown: true } });
  assert.equal(r.downtimeMinutes, 60);
  assert.equal(r.dataGaps.length, 0);
});

test('days with no runs are excluded from TM unless gaps count as downtime', () => {
  const r = computeAvailability({ ...base, runs: [], options: {} });
  assert.equal(r.totalMinutes, 0);
  assert.equal(r.availabilityPct, null);
  const g = computeAvailability({ ...base, runs: [], options: { gapAsDown: true } });
  assert.ok(g.totalMinutes > 0);
});

test('manual runs ignored by default; runs outside period ignored', () => {
  const runs = [
    { timestamp: new Date(P0 + 1000).toISOString(), success: false, triggerType: 'manual' },
    { timestamp: new Date(P1 + 1000).toISOString(), success: false, triggerType: 'scheduled' },
  ];
  assert.equal(computeAvailability({ ...base, runs }).runCount, 0);
});

test('business hours overlap and warning', () => {
  const j = computeAvailability({
    test: { id: 1, name: 't', frequency: 5 }, runs: [],
    periodStart: Date.parse('2026-10-01T00:00:00Z'), periodEnd: Date.parse('2026-10-02T00:00:00Z'),
    maintenance: [{ start: '2026-10-01T08:00:00Z', end: '2026-10-01T10:00:00Z', note: 'Release 42' }],
  });
  assert.equal(j.maintenanceWindows[0].justification, 'Release 42');
  assert.equal(j.maintenanceWindows[0].businessHoursMinutes, 60);
  assert.match(j.warnings[0], /justification: Release 42/);
  // Thu 2026-10-01 08:00-10:00 UTC overlaps 60 min
  assert.equal(businessHoursOverlapMinutes(Date.parse('2026-10-01T08:00:00Z'), Date.parse('2026-10-01T10:00:00Z')), 60);
  // Saturday is free
  assert.equal(businessHoursOverlapMinutes(Date.parse('2026-10-03T08:00:00Z'), Date.parse('2026-10-03T18:00:00Z')), 0);
  const r = computeAvailability({ ...base, runs: mkRuns(0, 0), maintenance: [{ start: '2026-10-01T08:00:00Z', end: '2026-10-01T10:00:00Z' }] });
  assert.equal(r.warnings.length, 1);
});

test('CSV escaping and formula neutralising', () => {
  assert.equal(csvCell('a,"b"'), '"a,""b"""');
  assert.equal(csvCell('=1+1'), "'=1+1");
  assert.equal(csvCell(-5), '-5');
  assert.match(toCsv(['a', 'b'], [{ a: 1, b: 'x' }]), /a,b\r\n1,x\r\n/);
});

test('client paginates runs and retries on 429', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    const page = Number(new URL(url).searchParams.get('page'));
    if (calls.length === 1) return { ok: false, status: 429, headers: { get: () => '0.01' }, text: async () => '' };
    const runs = page === 1 ? [{ runId: 'a' }, { runId: 'b' }] : [{ runId: 'c' }];
    return { ok: true, status: 200, json: async () => ({ runs, totalCount: 3 }) };
  };
  const c = new SplunkClient({ realm: 'eu0', token: 'x', fetchImpl });
  const runs = await c.getRuns(5, { startTime: 's', endTime: 'e' });
  assert.equal(runs.length, 3);
  assert.equal(calls.length, 3);
  assert.match(calls[0], /api\.eu0\.observability\.splunkcloud\.com\/v2\/synthetics\/tests\/5\/runs/);
});

test('client reports auth errors clearly', async () => {
  const fetchImpl = async () => ({ ok: false, status: 401, headers: { get: () => null }, text: async () => 'nope' });
  const c = new SplunkClient({ realm: 'eu0', token: 'x', fetchImpl });
  await assert.rejects(() => c.listTests(), /401 - invalid or expired token/);
});
