'use strict';
// Structured JSON-lines logger with secret redaction.

const secrets = new Set();
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

function addSecret(s) { if (s && String(s).length >= 6) secrets.add(String(s)); }

function redact(text) {
  let out = String(text);
  for (const s of secrets) out = out.split(s).join('***');
  return out;
}

function createLogger({ level = process.env.LOG_LEVEL || 'info', write = (l) => process.stdout.write(l + '\n') } = {}) {
  const min = LEVELS[level] || LEVELS.info;
  const emit = (lvl, msg, fields) => {
    if (LEVELS[lvl] < min) return;
    const f = fields instanceof Error ? { error: fields.message } : fields || {};
    write(redact(JSON.stringify({ ts: new Date().toISOString(), level: lvl, msg, ...f })));
  };
  return { debug: (m, f) => emit('debug', m, f), info: (m, f) => emit('info', m, f), warn: (m, f) => emit('warn', m, f), error: (m, f) => emit('error', m, f) };
}

module.exports = { createLogger, addSecret, redact };
