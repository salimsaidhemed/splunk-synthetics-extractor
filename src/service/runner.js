'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { runExtraction } = require('../pipeline');
const { buildTables, exportAll } = require('../exporter');
const { monthRange, missingMonths } = require('./period');
const { postJson } = require('./delivery/teams');

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function readState(dataDir) {
  try { return JSON.parse(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8')); } catch { return { done: {} }; }
}

function writeState(dataDir, state) {
  fs.mkdirSync(dataDir, { recursive: true });
  const f = path.join(dataDir, 'state.json');
  fs.writeFileSync(f + '.tmp', JSON.stringify(state, null, 2));
  fs.renameSync(f + '.tmp', f);
}

function selectTests(all, sel) {
  if (sel.ids && sel.ids.length) {
    const want = new Set(sel.ids.map(String));
    return all.filter((t) => want.has(String(t.id)));
  }
  if (sel.nameMatch) { const re = new RegExp(sel.nameMatch, 'i'); return all.filter((t) => re.test(t.name)); }
  return all.filter((t) => t.active !== false);
}

// Only windows that touch the month are applied.
function monthMaintenance(windows, range) {
  const s = Date.parse(range.start), e = Date.parse(range.end);
  return (windows || []).filter((w) => Date.parse(w.end) > s && Date.parse(w.start) < e);
}

// Extract one month, write CSV/JSON + manifest locally, then upload (when enabled). Throws on any failure.
async function runMonth(key, { cfg, api, delivery, log, now = () => new Date() }) {
  const range = monthRange(key);
  const periodStart = Date.parse(range.start), periodEnd = Date.parse(range.end);
  log.info('month started', { month: key });

  const tests = selectTests(await api.listTests(), cfg.tests);
  if (cfg.tests.ids && cfg.tests.ids.length) {
    const found = new Set(tests.map((t) => String(t.id)));
    const missing = cfg.tests.ids.map(String).filter((id) => !found.has(id));
    if (missing.length) throw new Error(`Configured test ID(s) not found in Splunk: ${missing.join(', ')}`);
  }
  if (!tests.length) throw new Error('No tests matched the configuration');
  const maintenance = monthMaintenance(cfg.maintenance, range);
  const { results, errors } = await runExtraction({ api, tests, periodStart, periodEnd, maintenance, options: cfg.options });
  if (errors.length) throw new Error(`${errors.length} test(s) failed to fetch: ` + errors.map((e) => `${e.testName}: ${e.error}`).join('; '));

  const dir = path.join(cfg.dataDir, 'exports', key);
  fs.rmSync(dir, { recursive: true, force: true });
  const prefix = `synthetics_${key}`;
  const meta = { realm: cfg.demo ? 'demo' : cfg.realm, demo: !!cfg.demo, start: range.start, end: range.end, maintenance, options: cfg.options };
  const files = exportAll(dir, prefix, results, meta, cfg.granularity);
  const rows = Object.fromEntries(Object.entries(buildTables(results, cfg.granularity)).map(([k, v]) => [k, v.length]));

  const manifest = {
    month: key, generatedAt: now().toISOString(), realm: meta.realm, period: { start: range.start, end: range.end },
    tests: results.map((r) => ({ id: r.test.id, name: r.test.name, runCount: r.summary.runCount, failedRuns: r.summary.failedRuns, availabilityPct: r.summary.availabilityPct, totalMinutes: r.summary.totalMinutes, downtimeMinutes: r.summary.downtimeMinutes, incidents: r.summary.downtimePeriods.length, warnings: r.summary.warnings || [] })),
    totalRuns: results.reduce((a, r) => a + r.summary.runCount, 0),
    rowCounts: rows,
    maintenanceWindows: maintenance,
    files: files.map((f) => { const b = fs.readFileSync(f); return { name: path.basename(f), bytes: b.length, sha256: sha256(b) }; }),
    uploaded: [],
  };
  if (!manifest.totalRuns) log.warn('no runs returned for any test (outside Splunk retention?)', { month: key });

  const manifestName = `synthetics_${key}_manifest.json`;
  const manifestPath = path.join(dir, manifestName);
  manifest.delivery = { type: delivery ? delivery.type : 'none' };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  if (delivery) {
    const all = [...files, manifestPath].map((p) => ({ name: path.basename(p), path: p }));
    const out = await delivery.deliver({ month: key, dir, files: all, manifest });
    manifest.delivery = { type: delivery.type, ...out };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    log.info('delivered', { month: key, type: delivery.type, files: out.files });
  }

  log.info('month done', { month: key, tests: results.length, runs: manifest.totalRuns, delivery: manifest.delivery.type });
  return manifest;
}

async function sendAlert(cfg, fetchImpl, log, text, { title = 'Synthetics extract failed', sleepImpl } = {}) {
  const url = cfg.alert.webhookUrl || (cfg.delivery.type === 'teams' && !cfg.delivery.dryRun ? cfg.teamsWebhookUrl : '');
  if (!url) return false;
  const hint = /CERT|certificate/i.test(text) ? '\n\nHint: the container sits behind a TLS-inspecting proxy. Set NODE_EXTRA_CA_CERTS to the corporate CA bundle (mounted into the container) or NODE_OPTIONS=--use-system-ca.' : '';
  const full = String(text) + hint;
  try {
    const card = {
      $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', type: 'AdaptiveCard', version: '1.4',
      body: [
        { type: 'TextBlock', weight: 'Bolder', size: 'Medium', color: 'Attention', text: title },
        { type: 'TextBlock', wrap: true, text: full.slice(0, 1500) },
        { type: 'FactSet', facts: [{ title: 'Time (UTC)', value: new Date().toISOString() }, { title: 'Host', value: require('os').hostname() }, { title: 'Realm', value: cfg.realm || '-' }] },
      ],
    };
    const body = { kind: 'alert', text: full, type: 'message', attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', contentUrl: null, content: card }] };
    await postJson(url, body, { fetchImpl: fetchImpl || globalThis.fetch, maxRetries: 3, sleepImpl, log: () => {} });
    return true;
  } catch (e) { log.warn('alert webhook failed', { error: e.message }); return false; }
}

// Run the given months in order; successes are recorded in state.json so they are not repeated.
async function runMonths(keys, deps) {
  const { cfg, log } = deps;
  const state = readState(cfg.dataDir);
  const failed = [];
  for (const key of keys) {
    try {
      const m = await runMonth(key, deps);
      state.done[key] = { at: (deps.now || (() => new Date()))().toISOString(), totalRuns: m.totalRuns };
      writeState(cfg.dataDir, state);
    } catch (e) {
      log.error('month failed', { month: key, error: e.message });
      failed.push({ month: key, error: e.message });
      await sendAlert(cfg, deps.fetchImpl, log, `Synthetics extract for ${key} failed: ${e.message}`);
    }
  }
  return { failed };
}

function pendingMonths(cfg, now = new Date()) {
  return missingMonths(now, Object.keys(readState(cfg.dataDir).done), cfg.schedule.catchUpMonths);
}

module.exports = { runMonth, runMonths, pendingMonths, readState, writeState, selectTests, monthMaintenance, sendAlert };
