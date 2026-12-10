'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { createZip, readZip } = require('../src/service/zip');
const { TeamsDelivery, chunkFile, reassemble, cardMessage, postJson } = require('../src/service/delivery/teams');
const { FolderDelivery, createDelivery } = require('../src/service/delivery');
const { loadConfig, validateConfig } = require('../src/service/config');
const { runMonths } = require('../src/service/runner');
const { createLogger } = require('../src/service/log');
const mock = require('../src/mock');

const res = (status, headers = {}) => ({ ok: status < 400, status, headers: { get: (k) => headers[k.toLowerCase()] ?? null } });
const bytes = (o) => Buffer.byteLength(JSON.stringify(o));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tm-'));

test('zip round-trips and is deterministic', () => {
  const z = createZip([{ name: 'a.csv', data: Buffer.from('x,y\n1,2\n'.repeat(500)) }, { name: 'b.json', data: Buffer.from('{}') }]);
  const back = readZip(z);
  assert.deepEqual(back.map((e) => e.name), ['a.csv', 'b.json']);
  assert.equal(back[1].data.toString(), '{}');
  assert.ok(createZip([{ name: 'a', data: Buffer.from('q') }]).equals(createZip([{ name: 'a', data: Buffer.from('q') }])));
});

test('chunking: every message under the limit, raw chunks multiple of 3, reassembles byte-for-byte (any order)', () => {
  const data = crypto.randomBytes(100003);
  for (const max of [4000, 24000, 27000]) {
    const { meta, messages } = chunkFile({ runId: 'r1', month: '2026-11', name: 'x.zip', data, maxBytes: max });
    assert.ok(messages.length > 1);
    assert.ok(messages.every((m) => bytes(m) <= max), `all under ${max}`);
    assert.ok(messages.slice(0, -1).every((m) => Buffer.from(m.dataBase64, 'base64').length % 3 === 0));
    assert.equal(messages[0].chunk.total, messages.length);
    const shuffled = [...messages].reverse();
    assert.ok(reassemble(shuffled)['x.zip'].equals(data));
    assert.equal(meta.sha256, crypto.createHash('sha256').update(data).digest('hex'));
  }
});

test('reassembly detects missing chunks and corruption', () => {
  const { messages } = chunkFile({ runId: 'r', month: 'm', name: 'f.csv', data: crypto.randomBytes(20000), maxBytes: 4000 });
  assert.throws(() => reassemble(messages.slice(1)), /Missing chunks/);
  const bad = messages.map((m, i) => (i === 1 ? { ...m, dataBase64: Buffer.from('x'.repeat(m.dataBase64.length * 0.75)).toString('base64') } : m));
  assert.throws(() => reassemble(bad), /Checksum mismatch/);
});

test('single small file is one chunk; tiny limit is rejected', () => {
  assert.equal(chunkFile({ runId: 'r', month: 'm', name: 'a.csv', data: Buffer.from('hi') }).messages.length, 1);
  assert.throws(() => chunkFile({ runId: 'r', month: 'm', name: 'a.csv', data: Buffer.from('hi'), maxBytes: 100 }), /too small/);
});

test('adaptive card stays under the limit even with many tests with long names', () => {
  const tests = Array.from({ length: 300 }, (_, i) => ({ id: i, name: `Test number ${i} ` + 'n'.repeat(200), availabilityPct: 99 + (i % 100) / 100, totalMinutes: 43200, downtimeMinutes: i, incidents: 1, runCount: 100, failedRuns: 1 }));
  const manifest = { period: { start: '2026-11-01T00:00:00.000Z', end: '2026-12-01T00:00:00.000Z' }, tests };
  const m = cardMessage({ runId: 'r', month: '2026-11', manifest, status: 'delivered', files: [{ name: 'f' }], skipped: [] }, 24000);
  assert.ok(bytes(m) <= 24000);
  assert.equal(m.type, 'message');
  assert.equal(m.attachments[0].contentType, 'application/vnd.microsoft.card.adaptive');
  const failed = cardMessage({ runId: 'r', month: '2026-11', manifest, status: 'failed', files: [], skipped: [], error: 'HTTP 404' }, 24000);
  assert.match(JSON.stringify(failed), /FAILED: HTTP 404/);
});

test('postJson: retries 429 (Retry-After) and 5xx, fails fast on 4xx with a hint', async () => {
  const seq = [res(429, { 'retry-after': '3' }), res(503), res(202)];
  const waits = [];
  const st = await postJson('https://x', {}, { fetchImpl: async () => seq.shift(), sleepImpl: async (ms) => waits.push(ms) });
  assert.equal(st, 202);
  assert.deepEqual(waits, [3000, 2000]);
  let calls = 0;
  await assert.rejects(() => postJson('https://x', {}, { fetchImpl: async () => { calls++; return res(404); }, sleepImpl: async () => {} }), /expired/);
  assert.equal(calls, 1);
  await assert.rejects(() => postJson('https://x', {}, { maxRetries: 2, fetchImpl: async () => res(500), sleepImpl: async () => {} }), /HTTP 500/);
});

async function runDemo(delivery, extra = {}) {
  const dataDir = tmp();
  const cfg = loadConfig(null, {});
  Object.assign(cfg, { demo: true, dataDir, tests: { ids: [1001, 1002, 1003] }, ...extra });
  const log = createLogger({ write: () => {} });
  const out = await runMonths(['2026-10'], { cfg, api: mock, delivery, log, fetchImpl: extra.fetchImpl });
  return { out, dataDir };
}

test('teams delivery (mocked HTTP): summary, chunks, then card; all under limit; bundle reassembles to the CSVs', async () => {
  const sent = [];
  const fetchImpl = async (url, o) => { sent.push(JSON.parse(o.body)); return res(202); };
  const d = new TeamsDelivery({ url: 'https://flow.example/hook', maxPayloadBytes: 8000, delayMs: 0, fetchImpl, sleepImpl: async () => {} });
  const { out } = await runDemo(d);
  assert.deepEqual(out.failed, []);
  assert.equal(sent[0].kind, 'summary');
  assert.equal(sent[0].tests.length, 3);
  assert.equal(sent[sent.length - 1].kind, 'card');
  assert.ok(sent.every((m) => bytes(m) <= 8000));
  const chunks = sent.filter((m) => m.kind === 'chunk');
  assert.ok(chunks.length >= 1 && chunks.every((m) => m.runId === sent[0].runId));
  const zip = reassemble(sent)[`synthetics_2026-10_report-data.zip`];
  const names = readZip(zip).map((e) => e.name);
  assert.ok(names.includes('synthetics_2026-10_summary.csv') && names.includes('synthetics_2026-10_manifest.json'));
  assert.ok(!names.some((n) => n.endsWith('_runs.csv')));
});

test('teams delivery: re-run of the same month gives the same runId (idempotent)', async () => {
  const ids = [];
  const fetchImpl = async (u, o) => { ids.push(JSON.parse(o.body).runId); return res(202); };
  for (let i = 0; i < 2; i++) await runDemo(new TeamsDelivery({ url: 'https://f/h', delayMs: 0, fetchImpl, sleepImpl: async () => {} }));
  assert.equal(ids[0], ids[ids.length - 1]);
  assert.equal(new Set(ids.slice(0, ids.length / 2)).size, 1);
  assert.equal(ids[0], ids[ids.length / 2]);
});

test('teams delivery: failure still posts the card, month is not marked done, alert is sent', async () => {
  const sent = [];
  let n = 0;
  const fetchImpl = async (u, o) => { const b = JSON.parse(o.body); sent.push(b.kind); return b.kind === 'chunk' || ++n < 0 ? res(404) : res(202); };
  const d = new TeamsDelivery({ url: 'https://f/h', delayMs: 0, fetchImpl, sleepImpl: async () => {} });
  const { out, dataDir } = await runDemo(d, { alert: { webhookUrl: 'https://alert/h' }, fetchImpl });
  assert.equal(out.failed.length, 1);
  assert.match(out.failed[0].error, /Teams webhook HTTP 404/);
  assert.ok(sent.includes('card'), 'card posted despite file failure');
  assert.ok(sent.includes('alert'));
  assert.deepEqual(require('../src/service/runner').readState(dataDir).done, {});
});

test('teams dry run writes the messages to the outbox and makes no HTTP calls', async () => {
  const outbox = tmp();
  const d = new TeamsDelivery({ dryRun: true, outboxDir: outbox, delayMs: 0, fetchImpl: async () => { throw new Error('no network'); } });
  const { out } = await runDemo(d);
  assert.deepEqual(out.failed, []);
  const dirs = fs.readdirSync(outbox);
  const files = fs.readdirSync(path.join(outbox, dirs[0]));
  assert.match(files[0], /0000-summary\.json$/);
  assert.match(files[files.length - 1], /-card\.json$/);
});

test('folder delivery copies each month into YYYY-MM and overwrites on re-run', async () => {
  const root = tmp();
  for (let i = 0; i < 2; i++) await runDemo(new FolderDelivery({ path: root }));
  const dest = path.join(root, '2026-10');
  assert.ok(fs.existsSync(path.join(dest, 'synthetics_2026-10_summary.csv')));
  assert.ok(fs.existsSync(path.join(dest, 'synthetics_2026-10_manifest.json')));
  assert.ok(!fs.readdirSync(dest).some((f) => f.endsWith('.tmp')));
});

test('config: teams URL comes from env/_FILE only and is required unless dry-run; type is validated', () => {
  const cfg = loadConfig(null, { TEAMS_WEBHOOK_URL: 'https://flow.example/x' });
  cfg.demo = true;
  cfg.delivery.type = 'teams';
  assert.doesNotThrow(() => validateConfig(cfg));
  assert.ok(createDelivery(cfg) instanceof TeamsDelivery);
  const bare = loadConfig(null, {});
  bare.demo = true;
  bare.delivery.type = 'teams';
  assert.throws(() => validateConfig(bare), /TEAMS_WEBHOOK_URL/);
  bare.delivery.dryRun = true;
  assert.doesNotThrow(() => validateConfig(bare));
  bare.delivery.type = 'ftp';
  assert.throws(() => validateConfig(bare), /delivery\.type/);
});
