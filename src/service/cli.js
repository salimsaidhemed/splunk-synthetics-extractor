#!/usr/bin/env node
'use strict';
// Headless runner: shares the core library (client, pipeline, availability, exporter) with the GUI.
//   node src/service/cli.js serve [--config FILE]            run forever: catch-up at start, then on the cron schedule
//   node src/service/cli.js run [--month YYYY-MM] [--config FILE] [--no-upload]
//   node src/service/cli.js check [--config FILE]            validate config and print the next run time
// Add --demo to use the built-in mock data instead of Splunk.

const { SplunkClient } = require('../splunkClient');
const mock = require('../mock');
const { createDelivery } = require('./delivery');
const { loadConfig, validateConfig } = require('./config');
const { createLogger, addSecret } = require('./log');
const { previousMonth } = require('./period');
const { nextRun } = require('./cron');
const { runMonths, pendingMonths, sendAlert } = require('./runner');

function parseArgs(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) { const k = argv[i].slice(2); a[k] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true; } else a._.push(argv[i]);
  }
  return a;
}

// Optional KEY=VALUE file for local (non-Docker) runs; real environment variables win.
function loadEnvFile(file) {
  let text;
  try { text = require('fs').readFileSync(file, 'utf8'); } catch { return; }
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    const v = m[2].replace(/^(['"])(.*)\1$/, '$2');
    if (process.env[m[1]] === undefined && v !== '') process.env[m[1]] = v;
  }
}

// Trust the OS certificate store too, so a TLS-inspecting proxy's CA works. Node reads this only at start-up, so relaunch once.
function relaunchWithSystemCas() {
  if (process.env.USE_SYSTEM_CA === '0' || process.env.SYNTH_RELAUNCHED) return false;
  if (!process.allowedNodeEnvironmentFlags.has('--use-system-ca')) return false;
  if (/--use-system-ca/.test(process.env.NODE_OPTIONS || '')) return false;
  const { spawn } = require('child_process');
  const child = spawn(process.execPath, process.argv.slice(1), { stdio: 'inherit', env: { ...process.env, SYNTH_RELAUNCHED: '1', NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --use-system-ca`.trim() } });
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => child.kill(s));
  child.on('exit', (code, sig) => process.exit(code === null ? (sig ? 1 : 0) : code));
  return true;
}

function buildDeps(cfg, log, args) {
  const api = cfg.demo ? mock : new SplunkClient({ realm: cfg.realm, token: cfg.splunkToken, baseUrlOverride: cfg.baseUrlOverride, onLog: (m) => log.debug(m) });
  const delivery = args['no-upload'] ? null : createDelivery(cfg, { log, dryRun: !!args['dry-run'] });
  return { cfg, api, delivery, log };
}

async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const cmd = args._[0] || 'serve';
  const log = createLogger();
  loadEnvFile(process.env.ENV_FILE || '.env');
  const cfg = loadConfig(args.config || process.env.CONFIG_FILE || null);
  if (args.demo) cfg.demo = true;
  if (args['dry-run']) cfg.delivery.dryRun = true;
  [cfg.splunkToken, cfg.teamsWebhookUrl].forEach(addSecret);
  validateConfig(cfg);
  const deps = buildDeps(cfg, log, args);
  try { return await run(cmd, args, cfg, deps, log); } catch (e) {
    log.error('fatal error', { error: e.message });
    await sendAlert(cfg, undefined, log, `Synthetics service error: ${e.message}`, { title: 'Synthetics service error' });
    throw e;
  }
}

async function run(cmd, args, cfg, deps, log) {
  if (cmd === 'check') { log.info('configuration ok', { nextRun: nextRun(cfg.schedule.cron).toISOString(), pending: pendingMonths(cfg), delivery: deps.delivery ? deps.delivery.type : 'none' }); return 0; }
  if (cmd === 'run') {
    const key = typeof args.month === 'string' ? args.month : previousMonth().key;
    const { failed } = await runMonths([key], deps);
    return failed.length ? 1 : 0;
  }
  if (cmd !== 'serve') { process.stderr.write('Usage: cli.js serve|run|check [--config FILE] [--month YYYY-MM] [--demo] [--no-upload]\n'); return 2; }

  let stop = false;
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { log.info('shutting down', { signal: s }); stop = true; });
  const retryMs = (Number(cfg.schedule.retryMinutes) || 60) * 60000;
  let failedPending = false;
  let next = nextRun(cfg.schedule.cron);
  log.info('service started', { cron: cfg.schedule.cron, nextRun: next.toISOString(), tz: process.env.TZ || 'UTC' });
  let due = new Date(0); // run catch-up immediately on start
  let scheduled = false;
  while (!stop) {
    if (Date.now() >= due.getTime()) {
      // A cron tick always re-runs the previous month (idempotent overwrite); start-up and retries only do missing months.
      let months = pendingMonths(cfg);
      if (scheduled) { const prev = previousMonth().key; if (!months.includes(prev)) months = [...months, prev]; }
      if (months.length) { log.info('processing months', { months, trigger: scheduled ? 'cron' : 'catch-up' }); failedPending = (await runMonths(months, deps)).failed.length > 0; }
      next = nextRun(cfg.schedule.cron);
      scheduled = !failedPending;
      due = failedPending ? new Date(Math.min(next.getTime(), Date.now() + retryMs)) : next;
      if (failedPending && due.getTime() === next.getTime()) scheduled = true;
      log.info('waiting', { nextAttempt: due.toISOString() });
    }
    await new Promise((r) => setTimeout(r, 30000));
  }
  return 0;
}

if (require.main === module && !relaunchWithSystemCas()) main().then((c) => process.exit(c), (e) => { process.stderr.write(JSON.stringify({ level: 'error', msg: e.message }) + '\n'); process.exit(1); });

module.exports = { main, parseArgs };
