'use strict';
// Delivery via a Microsoft Teams Workflows (Power Automate) "When a Teams webhook request is received" URL.
// Messages sent per month, in order: 1 summary (JSON), N file chunks (base64), 1 Adaptive Card message.
// Every request is kept under maxPayloadBytes (the webhook accepts ~28 KB).

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { createZip } = require('../zip');

const SCHEMA = 'synthetics-extract/v1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const size = (o) => Buffer.byteLength(JSON.stringify(o), 'utf8');
const CONTENT_TYPES = { '.csv': 'text/csv', '.json': 'application/json', '.zip': 'application/zip' };

class DeliveryError extends Error {
  constructor(message, status) { super(message); this.name = 'DeliveryError'; this.status = status; }
}

function assertWithin(obj, max, what) {
  const n = size(obj);
  if (n > max) throw new DeliveryError(`${what} is ${n} bytes, over the ${max} byte webhook limit`);
  return n;
}

// Split a file into messages that each fit under maxBytes. Raw chunk sizes are multiples of 3 so the
// base64 pieces can simply be concatenated by the receiving flow before decoding.
function chunkFile({ runId, month, name, data, maxBytes = 24000 }) {
  const meta = { name, contentType: CONTENT_TYPES[path.extname(name)] || 'application/octet-stream', size: data.length, sha256: sha256(data) };
  const envelope = (index, total, b64) => ({ schema: SCHEMA, kind: 'chunk', runId, month, file: meta, chunk: { index, total }, dataBase64: b64 });
  const overhead = size(envelope(99999, 99999, ''));
  const rawPer = Math.floor(((maxBytes - overhead) / 4)) * 3;
  if (rawPer < 3) throw new DeliveryError('maxPayloadBytes is too small for a chunk');
  const total = Math.max(1, Math.ceil(data.length / rawPer));
  const messages = [];
  for (let i = 0; i < total; i++) {
    const m = envelope(i, total, data.subarray(i * rawPer, (i + 1) * rawPer).toString('base64'));
    assertWithin(m, maxBytes, `chunk ${i + 1}/${total} of ${name}`);
    messages.push(m);
  }
  return { meta, messages };
}

// Reference reassembly (same algorithm the flow follows): order by index, concatenate base64, decode, verify.
function reassemble(messages) {
  const byFile = new Map();
  for (const m of messages.filter((x) => x.kind === 'chunk')) {
    const k = `${m.runId}/${m.file.name}`;
    if (!byFile.has(k)) byFile.set(k, []);
    byFile.get(k).push(m);
  }
  const out = {};
  for (const [, list] of byFile) {
    list.sort((a, b) => a.chunk.index - b.chunk.index);
    const { file, chunk } = list[0];
    if (list.length !== chunk.total || list.some((m, i) => m.chunk.index !== i)) throw new DeliveryError(`Missing chunks for ${file.name}`);
    const buf = Buffer.from(list.map((m) => m.dataBase64).join(''), 'base64');
    if (buf.length !== file.size || sha256(buf) !== file.sha256) throw new DeliveryError(`Checksum mismatch for ${file.name}`);
    out[file.name] = buf;
  }
  return out;
}

const pctText = (p) => (p === null || p === undefined ? 'No data' : `${Number(p).toFixed(4)}%`);

function overall(tests) {
  const TM = tests.reduce((a, t) => a + (t.totalMinutes || 0), 0);
  const WD = tests.reduce((a, t) => a + (t.downtimeMinutes || 0), 0);
  return { tests: tests.length, TM, WD, availabilityPct: TM > 0 ? ((TM - WD) / TM) * 100 : null, incidents: tests.reduce((a, t) => a + (t.incidents || 0), 0), runs: tests.reduce((a, t) => a + t.runCount, 0), failedRuns: tests.reduce((a, t) => a + t.failedRuns, 0) };
}

function summaryMessage({ runId, month, manifest, files, skipped }, maxBytes) {
  const tests = manifest.tests.map((t) => ({ id: t.id, name: t.name, availabilityPct: t.availabilityPct, totalMinutes: t.totalMinutes, downtimeMinutes: t.downtimeMinutes, incidents: t.incidents, runCount: t.runCount, failedRuns: t.failedRuns }));
  const msg = { schema: SCHEMA, kind: 'summary', runId, month, period: manifest.period, generatedAt: manifest.generatedAt, realm: manifest.realm, overall: overall(manifest.tests), tests, files, skipped };
  if (size(msg) > maxBytes) msg.tests = tests.map((t) => ({ id: t.id, name: String(t.name).slice(0, 50), availabilityPct: t.availabilityPct, downtimeMinutes: t.downtimeMinutes }));
  assertWithin(msg, maxBytes, 'summary message');
  return msg;
}

// Adaptive Card wrapped in the "message" envelope the Teams "Post card" action consumes.
function cardMessage({ runId, month, manifest, status, files, skipped, error }, maxBytes = 24000) {
  const o = overall(manifest.tests);
  const ok = status === 'delivered';
  const worst = [...manifest.tests].sort((a, b) => (a.availabilityPct ?? 101) - (b.availabilityPct ?? 101));
  const build = (rows) => {
    const body = [
      { type: 'TextBlock', size: 'Large', weight: 'Bolder', text: `Synthetics availability report - ${month}`, wrap: true },
      { type: 'TextBlock', isSubtle: true, spacing: 'None', wrap: true, text: `Service Period ${manifest.period.start.slice(0, 10)} to ${manifest.period.end.slice(0, 10)} (end exclusive), UTC` },
      { type: 'FactSet', facts: [
        { title: 'Overall availability', value: pctText(o.availabilityPct) },
        { title: 'Tests', value: String(o.tests) },
        { title: 'Downtime (WD)', value: `${o.WD.toFixed(1)} min of ${o.TM.toFixed(0)} min monitored (TM)` },
        { title: 'Incidents', value: String(o.incidents) },
        { title: 'Failed runs', value: `${o.failedRuns} of ${o.runs}` },
        { title: 'File delivery', value: ok ? `Delivered (${files.length} file(s))` : `FAILED: ${String(error || 'unknown').slice(0, 200)}` },
      ] },
    ];
    if (skipped.length) body.push({ type: 'TextBlock', wrap: true, isSubtle: true, text: `Not sent over the webhook (too large): ${skipped.map((s) => s.name).join(', ')}. Available from the service's data volume / fallback folder.` });
    body.push({ type: 'TextBlock', weight: 'Bolder', spacing: 'Medium', text: 'Per test (lowest availability first)' });
    for (const t of worst.slice(0, rows)) {
      body.push({ type: 'ColumnSet', spacing: 'Small', columns: [
        { type: 'Column', width: 'stretch', items: [{ type: 'TextBlock', wrap: true, text: String(t.name).slice(0, 80) }] },
        { type: 'Column', width: 'auto', items: [{ type: 'TextBlock', text: pctText(t.availabilityPct), color: t.availabilityPct === null ? 'Default' : t.availabilityPct < 99.9 ? 'Attention' : 'Good' }] },
      ] });
    }
    if (worst.length > rows) body.push({ type: 'TextBlock', isSubtle: true, text: `...and ${worst.length - rows} more (see the attached summary files).` });
    body.push({ type: 'TextBlock', isSubtle: true, size: 'Small', wrap: true, text: `Run ${runId}. Availability = (TM - WD) / TM x 100; Permitted Maintenance and days with no run data are excluded from TM.` });
    return { kind: 'card', runId, month, type: 'message', attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', contentUrl: null, content: { $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', type: 'AdaptiveCard', version: '1.4', body } }] };
  };
  let rows = worst.length, msg = build(rows);
  while (size(msg) > maxBytes && rows > 0) msg = build(--rows);
  assertWithin(msg, maxBytes, 'card message');
  return msg;
}

// POST with retries: 429/5xx/network errors back off (Retry-After honoured); other 4xx fail immediately.
async function postJson(url, body, { fetchImpl = globalThis.fetch, maxRetries = 5, sleepImpl = sleep, log = () => {} } = {}) {
  const payload = JSON.stringify(body);
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload });
    } catch (e) {
      if (attempt < maxRetries) { await sleepImpl(Math.min(30000, 1000 * 2 ** attempt)); continue; }
      throw new DeliveryError(`Network error: ${e.cause?.code || e.message}`, 0);
    }
    if (res.status >= 200 && res.status < 300) return res.status;
    if ((res.status === 429 || res.status >= 500) && attempt < maxRetries) {
      const ra = Number(res.headers && res.headers.get && res.headers.get('retry-after'));
      const wait = Number.isFinite(ra) && ra > 0 ? ra * 1000 : Math.min(30000, 1000 * 2 ** attempt);
      log(`Teams webhook HTTP ${res.status}; retrying in ${Math.round(wait / 1000)}s`);
      await sleepImpl(wait);
      continue;
    }
    let hint = '';
    if (res.status === 401 || res.status === 403) hint = ' - webhook URL rejected (flow disabled, owner changed, or URL regenerated?)';
    if (res.status === 404) hint = ' - webhook URL not found (flow deleted or URL expired)';
    if (res.status === 413) hint = ' - payload too large; lower delivery.teams.maxPayloadBytes';
    throw new DeliveryError(`Teams webhook HTTP ${res.status}${hint}`, res.status);
  }
}

const BUNDLE_TABLES = ['summary', 'downtime', 'periods', 'daily'];

class TeamsDelivery {
  constructor({ url, includeRuns = false, maxPayloadBytes = 24000, maxChunksPerFile = 200, delayMs = 500, dryRun = false, outboxDir, fetchImpl, sleepImpl = sleep, log = () => {} }) {
    if (!dryRun && !/^https:\/\//i.test(url || '')) throw new Error('TEAMS_WEBHOOK_URL (or TEAMS_WEBHOOK_URL_FILE) must be an https URL');
    Object.assign(this, { url, includeRuns, maxPayloadBytes, maxChunksPerFile, delayMs, dryRun, outboxDir, fetchImpl, sleepImpl, log });
    this.type = 'teams';
  }

  async send(msg, seq) {
    if (this.dryRun) {
      const dir = path.join(this.outboxDir, msg.runId);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `${String(seq).padStart(4, '0')}-${msg.kind}.json`), JSON.stringify(msg, null, 2));
      return;
    }
    await postJson(this.url, msg, { fetchImpl: this.fetchImpl, sleepImpl: this.sleepImpl, log: this.log });
    if (this.delayMs) await this.sleepImpl(this.delayMs);
  }

  // ctx: { month, dir, files: [{name, path}], manifest }
  async deliver({ month, dir, files, manifest }) {
    const byName = Object.fromEntries(files.map((f) => [f.name, f.path]));
    const csvShas = manifest.files.filter((f) => f.name.endsWith('.csv')).map((f) => f.sha256).join('');
    const runId = `${month}-${sha256(Buffer.from(csvShas)).slice(0, 8)}`;
    const wanted = files.filter((f) => BUNDLE_TABLES.some((t) => f.name.endsWith(`_${t}.csv`)) || f.name.endsWith('_manifest.json') || (this.includeRuns && (f.name.endsWith('_runs.csv') || f.name === `synthetics_${month}.json`)));
    const bundleName = `synthetics_${month}_report-data.zip`;
    const bundle = createZip(wanted.map((f) => ({ name: f.name, data: fs.readFileSync(byName[f.name]) })));
    fs.writeFileSync(path.join(dir, bundleName), bundle);

    const skipped = [], sendFiles = [];
    for (const [name, data] of [[bundleName, bundle]]) {
      const c = chunkFile({ runId, month, name, data, maxBytes: this.maxPayloadBytes });
      if (c.messages.length > this.maxChunksPerFile) skipped.push({ name, size: data.length, chunks: c.messages.length, reason: 'too many chunks' });
      else sendFiles.push(c);
    }
    const fileMeta = sendFiles.map((c) => ({ ...c.meta, chunks: c.messages.length }));
    let seq = 0, status = 'delivered', error;
    try {
      await this.send(summaryMessage({ runId, month, manifest, files: fileMeta, skipped }, this.maxPayloadBytes), seq++);
      for (const c of sendFiles) for (const m of c.messages) { await this.send(m, seq++); }
      this.log(`teams: sent ${seq} message(s) for ${month}${this.dryRun ? ' (dry run)' : ''}`);
    } catch (e) { status = 'failed'; error = e.message; }
    // The card goes out even when file delivery failed, so the result is still visible in the channel.
    try { await this.send(cardMessage({ runId, month, manifest, status, files: fileMeta, skipped, error }, this.maxPayloadBytes), seq++); } catch (e) { error = error || e.message; status = 'failed'; }
    if (status !== 'delivered') throw new DeliveryError(`Teams delivery failed: ${error}`);
    return { runId, files: fileMeta.map((f) => f.name), messages: seq, skipped };
  }
}

module.exports = { TeamsDelivery, chunkFile, reassemble, cardMessage, summaryMessage, postJson, DeliveryError, SCHEMA };
