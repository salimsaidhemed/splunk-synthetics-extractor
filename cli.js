#!/usr/bin/env node
'use strict';
// Headless alternative to the GUI.
//   set SPLUNK_TOKEN=...   (never put the token on the command line)
//   node cli.js --realm eu0 --tests 24186,24187 --start 2026-10-01 --end 2026-11-01 --out ./exports [--demo] [--list]
const { SplunkClient } = require('./src/splunkClient');
const mock = require('./src/mock');
const { runExtraction } = require('./src/pipeline');
const { exportAll } = require('./src/exporter');

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith('--')) args[a.slice(2)] = process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[++i] : true;
}

(async () => {
  const api = args.demo ? mock : new SplunkClient({ realm: args.realm || 'eu0', token: process.env.SPLUNK_TOKEN, baseUrlOverride: args.baseUrl });
  const all = await api.listTests({});
  if (args.list) { all.forEach((t) => console.log(`${t.id}\t${t.type}\t${t.frequency}\t${t.name}`)); return; }
  const ids = String(args.tests || '').split(',').filter(Boolean).map(Number);
  const tests = all.filter((t) => ids.includes(t.id));
  if (!tests.length || !args.start || !args.end) throw new Error('Usage: --tests id,id --start YYYY-MM-DD --end YYYY-MM-DD [--out dir]');
  const periodStart = Date.parse(args.start + (args.start.length === 10 ? 'T00:00:00Z' : ''));
  const periodEnd = Date.parse(args.end + (args.end.length === 10 ? 'T00:00:00Z' : ''));
  const options = { rule: args.rule || 'all', gapAsDown: !!args.gapAsDown };
  const { results, errors } = await runExtraction({ api, tests, periodStart, periodEnd, maintenance: [], options, onProgress: (p) => process.stderr.write(`\r${p.test.name}: ${p.fetched}/${p.total ?? '?'}   `) });
  console.error('');
  for (const r of results) console.log(`${r.test.name}: runs=${r.summary.runCount} downtime=${r.summary.downtimeMinutes}min availability=${r.summary.availabilityPct?.toFixed(4)}%`);
  errors.forEach((e) => console.error('ERROR', e.testName, e.error));
  if (args.out) console.log(exportAll(args.out, 'synthetics_cli', results, { realm: args.realm, start: args.start, end: args.end }).join('\n'));
})().catch((e) => { console.error(e.message); process.exit(1); });
