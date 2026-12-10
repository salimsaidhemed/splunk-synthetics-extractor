'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseCron, nextRun } = require('../src/service/cron');
const { monthRange, previousMonth, missingMonths } = require('../src/service/period');
const { loadConfig, validateConfig } = require('../src/service/config');
const { runMonths, pendingMonths, monthMaintenance, readState } = require('../src/service/runner');
const { createLogger, addSecret } = require('../src/service/log');
const mock = require('../src/mock');

test('cron: monthly 02:00 on the 2nd; steps and invalid input', () => {
  const n = nextRun('0 2 2 * *', new Date(2026, 10, 2, 2, 0, 0));
  assert.deepEqual([n.getFullYear(), n.getMonth(), n.getDate(), n.getHours()], [2026, 11, 2, 2]);
  const m = nextRun('*/15 * * * *', new Date(2026, 0, 1, 10, 7));
  assert.equal(m.getMinutes(), 15);
  assert.throws(() => parseCron('0 2 2 *'));
  assert.throws(() => parseCron('61 * * * *'));
});

test('period: previous calendar month handles year boundary; ranges are UTC and exclusive', () => {
  assert.equal(previousMonth(new Date(Date.UTC(2026, 0, 2))).key, '2025-12');
  const r = monthRange('2026-02');
  assert.equal(r.start, '2026-02-01T00:00:00.000Z');
  assert.equal(r.end, '2026-03-01T00:00:00.000Z');
  assert.throws(() => monthRange('2026-13'));
});

test('catch-up: missing completed months, oldest first, skipping done ones', () => {
  const now = new Date(Date.UTC(2026, 11, 2, 2));
  assert.deepEqual(missingMonths(now, ['2026-10'], 3), ['2026-09', '2026-11']);
  assert.deepEqual(missingMonths(now, ['2026-11', '2026-10', '2026-09'], 3), []);
});

test('maintenance windows are filtered to the month', () => {
  const r = monthRange('2026-11');
  const w = [{ start: '2026-10-10T00:00:00Z', end: '2026-10-10T01:00:00Z' }, { start: '2026-11-07T20:00:00Z', end: '2026-11-07T22:00:00Z' }];
  assert.equal(monthMaintenance(w, r).length, 1);
});

test('config: secrets only from env/_FILE; business-hours maintenance needs justification', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-')), 'c.json');
  fs.writeFileSync(f, JSON.stringify({ realm: 'eu0', maintenance: [{ start: '2026-11-04T10:00:00Z', end: '2026-11-04T11:00:00Z' }] }));
  const secretFile = f + '.secret';
  fs.writeFileSync(secretFile, 'abc123456\n');
  const cfg = loadConfig(f, { SPLUNK_TOKEN_FILE: secretFile });
  assert.equal(cfg.splunkToken, 'abc123456');
  assert.throws(() => validateConfig(cfg), /Business Hours/);
  cfg.maintenance[0].note = 'Deployment';
  assert.doesNotThrow(() => validateConfig(cfg));
  cfg.delivery.type = 'teams';
  assert.throws(() => validateConfig(cfg), /TEAMS_WEBHOOK_URL/);
  const envCfg = loadConfig(f, { SCHEDULE_CRON: '0 3 3 * *', SPLUNK_REALM: 'us1', TEAMS_WEBHOOK_URL: 'https://x' });
  assert.equal(envCfg.schedule.cron, '0 3 3 * *');
  assert.equal(envCfg.realm, 'us1');
});

test('logger redacts registered secrets', () => {
  const lines = [];
  addSecret('supersecret1');
  createLogger({ write: (l) => lines.push(l) }).error('boom supersecret1', { detail: 'x supersecret1' });
  assert.ok(!lines[0].includes('supersecret1'));
});

test('TEST_IDS env is parsed as a comma-separated list; unknown IDs fail the run', async () => {
  const cfg = loadConfig(null, { TEST_IDS: ' 1001, 1002 ,,' });
  assert.deepEqual(cfg.tests, { ids: ['1001', '1002'] });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'svc-'));
  Object.assign(cfg, { demo: true, dataDir, tests: { ids: ['1001', '999999'] } });
  const delivery = { type: 'mock', deliver: async () => ({ files: [] }) };
  const log = createLogger({ write: () => {} });
  const out = await runMonths(['2026-10'], { cfg, api: mock, delivery, log, now: () => new Date(Date.UTC(2026, 10, 27)) });
  assert.ok(JSON.stringify(out).includes('999999'));
});

test('runMonths (demo, mocked upload): writes manifest, uploads by month, records state, skips done months', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'svc-'));
  const cfg = loadConfig(null, {});
  Object.assign(cfg, { demo: true, dataDir, tests: { ids: [1001, 1002] } });
  const uploaded = [];
  const delivery = { type: 'mock', deliver: async ({ month, files }) => { files.forEach((f) => uploaded.push(`${month}/${f.name}`)); return { files: files.map((f) => f.name) }; } };
  const lines = [];
  const log = createLogger({ write: (l) => lines.push(l) });
  const now = () => new Date(Date.UTC(2026, 10, 27));
  const out = await runMonths(['2026-10'], { cfg, api: mock, delivery, log, now });
  assert.deepEqual(out.failed, []);
  assert.ok(uploaded.includes('2026-10/synthetics_2026-10_runs.csv'));
  assert.ok(uploaded.includes('2026-10/synthetics_2026-10_manifest.json'));
  const manifest = JSON.parse(fs.readFileSync(path.join(dataDir, 'exports', '2026-10', 'synthetics_2026-10_manifest.json'), 'utf8'));
  assert.deepEqual(manifest.tests.map((t) => t.id), [1001, 1002]);
  assert.match(manifest.files[0].sha256, /^[0-9a-f]{64}$/);
  assert.ok(readState(dataDir).done['2026-10']);
  assert.ok(!pendingMonths(cfg, new Date(Date.UTC(2026, 10, 27))).includes('2026-10'));
});

test('runMonths: upload failure is not recorded as done and triggers the alert webhook', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'svc-'));
  const cfg = loadConfig(null, {});
  Object.assign(cfg, { demo: true, dataDir, tests: { ids: [1001] }, alert: { webhookUrl: 'https://hook.example/x' } });
  const hooks = [];
  const fetchImpl = async (u, o) => { hooks.push(JSON.parse(o.body).text); return res(200, {}); };
  const delivery = { type: 'mock', deliver: async () => { throw new Error('graph down'); } };
  const log = createLogger({ write: () => {} });
  const out = await runMonths(['2026-10'], { cfg, api: mock, delivery, log, fetchImpl });
  assert.equal(out.failed.length, 1);
  assert.deepEqual(readState(dataDir).done, {});
  assert.match(hooks[0], /2026-10 failed: graph down/);
});
