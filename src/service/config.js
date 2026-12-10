'use strict';
const fs = require('fs');
const { parseCron } = require('./cron');
const { businessHoursOverlapMinutes } = require('../availability');

// Secrets come from env vars or Docker secrets (<NAME>_FILE), never from the config file.
function secret(name, env = process.env) {
  if (env[name]) return env[name].trim();
  if (env[name + '_FILE']) return fs.readFileSync(env[name + '_FILE'], 'utf8').trim();
  return '';
}

const DEFAULTS = {
  realm: '',
  demo: false,
  tests: { all: true },
  schedule: { cron: '0 2 2 * *', catchUpMonths: 3 },
  options: { rule: 'all', gapAsDown: false, concurrency: 4 },
  maintenance: [],
  granularity: 'day',
  dataDir: '/data',
  delivery: { type: 'none', teams: {}, folder: {}, dryRun: false },
  alert: { webhookUrl: '' },
};

function loadConfig(file, env = process.env) {
  const raw = file ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  const cfg = {
    ...DEFAULTS, ...raw,
    tests: { ...DEFAULTS.tests, ...(raw.tests || {}) },
    schedule: { ...DEFAULTS.schedule, ...(raw.schedule || {}) },
    options: { ...DEFAULTS.options, ...(raw.options || {}) },
    delivery: { ...DEFAULTS.delivery, ...(raw.delivery || {}) },
    alert: { ...DEFAULTS.alert, ...(raw.alert || {}) },
  };
  if (env.DATA_DIR) cfg.dataDir = env.DATA_DIR;
  if (env.SPLUNK_REALM) cfg.realm = env.SPLUNK_REALM;
  if (env.ALERT_WEBHOOK_URL) cfg.alert.webhookUrl = env.ALERT_WEBHOOK_URL;
  cfg.splunkToken = secret('SPLUNK_TOKEN', env);
  cfg.teamsWebhookUrl = secret('TEAMS_WEBHOOK_URL', env);
  if (env.SCHEDULE_CRON) cfg.schedule.cron = env.SCHEDULE_CRON;
  if (env.CATCH_UP_MONTHS) cfg.schedule.catchUpMonths = Number(env.CATCH_UP_MONTHS);
  if (env.DELIVERY_TYPE) cfg.delivery.type = env.DELIVERY_TYPE;
  if (env.TEST_IDS && env.TEST_IDS.trim()) {
    cfg.tests = { ids: env.TEST_IDS.split(',').map((s) => s.trim()).filter(Boolean) };
  }
  if (cfg.delivery.teams && cfg.delivery.teams.dryRun) cfg.delivery.dryRun = true;
  return cfg;
}

function validateConfig(cfg) {
  const errs = [];
  parseCron(cfg.schedule.cron);
  if (!cfg.demo) {
    if (!cfg.realm && !cfg.baseUrlOverride) errs.push('realm is required');
    if (!cfg.splunkToken) errs.push('SPLUNK_TOKEN (or SPLUNK_TOKEN_FILE) is not set');
  }
  const t = cfg.tests;
  if (!t.all && !(t.ids && t.ids.length) && !t.nameMatch) errs.push('tests: set "all", "ids" or "nameMatch"');
  for (const w of cfg.maintenance || []) {
    const s = Date.parse(w.start), e = Date.parse(w.end);
    if (!(e > s)) errs.push(`maintenance window ${w.start} - ${w.end} is invalid`);
    else if (businessHoursOverlapMinutes(s, e) > 0 && !String(w.note || '').trim()) errs.push(`maintenance window ${w.start} - ${w.end} is within Business Hours and needs a "note" justification`);
  }
  const d = cfg.delivery;
  if (!['none', 'teams', 'folder'].includes(d.type)) errs.push(`delivery.type "${d.type}" must be teams, folder or none`);
  if (d.type === 'teams' && !d.dryRun && !/^https:\/\//i.test(cfg.teamsWebhookUrl)) errs.push('TEAMS_WEBHOOK_URL (or TEAMS_WEBHOOK_URL_FILE) must be set to the workflow https URL (not in the config file)');
  if (d.type === 'teams' && d.teams && d.teams.maxPayloadBytes !== undefined && !(d.teams.maxPayloadBytes >= 2000 && d.teams.maxPayloadBytes <= 27000)) errs.push('delivery.teams.maxPayloadBytes must be between 2000 and 27000');
  if (d.type === 'folder' && !(d.folder && d.folder.path)) errs.push('delivery.folder.path is required');
  if (errs.length) throw new Error('Invalid configuration:\n - ' + errs.join('\n - '));
  return cfg;
}

module.exports = { loadConfig, validateConfig, secret };
