'use strict';
// Service Periods are whole UTC calendar months, keyed "YYYY-MM".

const pad = (n) => String(n).padStart(2, '0');

function monthRange(key) {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(key));
  if (!m) throw new Error(`Invalid month "${key}" (expected YYYY-MM)`);
  const y = Number(m[1]), mo = Number(m[2]) - 1;
  return { key, start: new Date(Date.UTC(y, mo, 1)).toISOString(), end: new Date(Date.UTC(y, mo + 1, 1)).toISOString() };
}

// Completed months before `now`, newest first.
function completedMonths(now, count) {
  const out = [];
  let y = now.getUTCFullYear(), m = now.getUTCMonth();
  for (let i = 0; i < count; i++) {
    m -= 1;
    if (m < 0) { m = 11; y -= 1; }
    out.push(`${y}-${pad(m + 1)}`);
  }
  return out;
}

// The most recent fully completed month.
function previousMonth(now = new Date()) {
  return monthRange(completedMonths(now, 1)[0]);
}

// Completed months (oldest first) among the last `lookback` that are not already done.
function missingMonths(now, doneKeys, lookback = 3) {
  const done = new Set(doneKeys);
  return completedMonths(now, lookback).filter((k) => !done.has(k)).reverse();
}

module.exports = { monthRange, previousMonth, missingMonths };
