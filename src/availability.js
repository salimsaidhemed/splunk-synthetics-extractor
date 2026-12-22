'use strict';
// Downtime / availability calculation (KPI 8 & 9 style):
//   Availability % = (TM - WD) / TM * 100
//   TM = total minutes in the Service Period excluding Permitted Maintenance
//   WD = minutes of Service Downtime excluding Permitted Maintenance
// All times are epoch milliseconds (UTC).

const MIN = 60000;

function mergeIntervals(list) {
  const sorted = list.filter((i) => i.end > i.start).map((i) => ({ ...i })).sort((a, b) => a.start - b.start);
  const out = [];
  for (const i of sorted) {
    const last = out[out.length - 1];
    if (last && i.start <= last.end) last.end = Math.max(last.end, i.end);
    else out.push(i);
  }
  return out;
}

function clipIntervals(list, start, end) {
  return list
    .map((i) => ({ ...i, start: Math.max(i.start, start), end: Math.min(i.end, end) }))
    .filter((i) => i.end > i.start);
}

// Parts of `list` not covered by `remove` (both must be merged & sorted).
function subtractIntervals(list, remove) {
  const out = [];
  for (const i of list) {
    let cur = i.start;
    for (const r of remove) {
      if (r.end <= cur) continue;
      if (r.start >= i.end) break;
      if (r.start > cur) out.push({ ...i, start: cur, end: r.start });
      cur = Math.max(cur, r.end);
    }
    if (cur < i.end) out.push({ ...i, start: cur, end: i.end });
  }
  return out;
}

const sumMinutes = (list) => list.reduce((s, i) => s + (i.end - i.start), 0) / MIN;

// Minutes of [start,end) that fall inside Business Hours (Mon-Fri 09:00-17:00 GMT/UTC).
function businessHoursOverlapMinutes(start, end) {
  let total = 0;
  const day0 = new Date(start);
  let day = Date.UTC(day0.getUTCFullYear(), day0.getUTCMonth(), day0.getUTCDate());
  for (; day < end; day += 24 * 60 * MIN) {
    const dow = new Date(day).getUTCDay();
    if (dow === 0 || dow === 6) continue;
    const s = Math.max(start, day + 9 * 60 * MIN);
    const e = Math.min(end, day + 17 * 60 * MIN);
    if (e > s) total += (e - s) / MIN;
  }
  return total;
}

function listMaintenance(windows, periodStart, periodEnd) {
  const valid = (windows || [])
    .map((w) => ({ start: Date.parse(w.start), end: Date.parse(w.end), note: String(w.note || '').trim() }))
    .filter((w) => Number.isFinite(w.start) && Number.isFinite(w.end) && w.end > w.start);
  return clipIntervals(valid, periodStart, periodEnd);
}

function normaliseMaintenance(windows, periodStart, periodEnd) {
  return mergeIntervals(listMaintenance(windows, periodStart, periodEnd));
}

const MANUAL_RE = /manual|run_?now|try/i;

/**
 * @param {object} p
 * @param {object} p.test          {id, name, ...}
 * @param {object[]} p.runs        Splunk run objects (timestamp, success, message, runDurationMs, location, triggerType)
 * @param {number} p.periodStart   epoch ms (inclusive)
 * @param {number} p.periodEnd     epoch ms (exclusive)
 * @param {object[]} [p.maintenance] [{start,end,note}] ISO strings
 * @param {object} [p.options]
 *   intervalMin  minutes represented by one run (test frequency), default 5
 *   rule         'all' (down only if every location failed in the interval) | 'any'
 *   gapMin       missing-data span (minutes) reported as a data gap, default 30
 *   gapAsDown    count data gaps as downtime (KPI 9 upload-frequency rule), default false
 *   includeManual include manually triggered runs, default false
 */
function computeAvailability({ test, runs, periodStart, periodEnd, maintenance = [], options = {} }) {
  const intervalMin = Number(options.intervalMin) > 0 ? Number(options.intervalMin) : 5;
  const rule = options.rule === 'any' ? 'any' : 'all';
  const gapMin = Number(options.gapMin) > 0 ? Number(options.gapMin) : 30;
  const gapAsDown = !!options.gapAsDown;
  const bm = intervalMin * MIN;

  const used = [];
  for (const r of runs) {
    const ts = Date.parse(r.timestamp);
    if (!Number.isFinite(ts) || ts < periodStart || ts >= periodEnd) continue;
    if (!options.includeManual && r.triggerType && MANUAL_RE.test(r.triggerType)) continue;
    used.push({ ...r, ts });
  }

  const buckets = new Map();
  for (const r of used) {
    const idx = Math.floor((r.ts - periodStart) / bm);
    const b = buckets.get(idx) || { total: 0, failed: 0, messages: new Set() };
    b.total++;
    if (r.success === false) {
      b.failed++;
      if (r.message) b.messages.add(r.message);
    }
    buckets.set(idx, b);
  }

  const idxs = [...buckets.keys()].sort((a, b) => a - b);
  const failedRaw = [];
  for (const idx of idxs) {
    const b = buckets.get(idx);
    const down = rule === 'any' ? b.failed > 0 : b.failed === b.total;
    if (down) {
      const iv = { start: periodStart + idx * bm, end: periodStart + (idx + 1) * bm, causes: [...b.messages] };
      const last = failedRaw[failedRaw.length - 1];
      if (last && last.end === iv.start) {
        last.end = iv.end;
        iv.causes.forEach((c) => last.causes.includes(c) || last.causes.push(c));
      } else failedRaw.push(iv);
    }
  }
  const failed = clipIntervals(failedRaw, periodStart, periodEnd);

  // Data gaps: spans with no runs at all longer than gapMin.
  const gapsRaw = [];
  let cursor = periodStart;
  for (const idx of idxs) {
    const s = periodStart + idx * bm;
    if (s - cursor > gapMin * MIN) gapsRaw.push({ start: cursor, end: s });
    cursor = Math.max(cursor, s + bm);
  }
  if (periodEnd - cursor > gapMin * MIN) gapsRaw.push({ start: cursor, end: periodEnd });
  const gaps = clipIntervals(gapsRaw, periodStart, periodEnd);

  const maint = normaliseMaintenance(maintenance, periodStart, periodEnd);
  const maintList = listMaintenance(maintenance, periodStart, periodEnd).sort((x, y) => x.start - y.start);
  const periodMinutes = (periodEnd - periodStart) / MIN;
  const maintenanceMinutes = sumMinutes(maint);
  // UTC days with no runs are unmonitored: excluded from TM unless gaps are counted as downtime.
  const DAYMS = 86400000;
  const runDays = new Set(used.map((r) => Math.floor(r.ts / DAYMS)));
  const unmonitored = [];
  if (!gapAsDown) {
    for (let d = Math.floor(periodStart / DAYMS); d * DAYMS < periodEnd; d++) {
      if (!runDays.has(d)) unmonitored.push({ start: Math.max(d * DAYMS, periodStart), end: Math.min((d + 1) * DAYMS, periodEnd) });
    }
  }
  const unmonitoredMinutes = sumMinutes(subtractIntervals(mergeIntervals(unmonitored), maint));
  const totalMinutes = periodMinutes - maintenanceMinutes - unmonitoredMinutes; // TM

  const failedDown = subtractIntervals(failed, maint).map((i) => ({ ...i, cause: 'failed' }));
  let gapDown = [];
  if (gapAsDown) {
    gapDown = subtractIntervals(subtractIntervals(gaps, mergeIntervals(failed)), maint).map((i) => ({ ...i, cause: 'no-data', causes: [] }));
  }
  const downtimePeriods = [...failedDown, ...gapDown].sort((a, b) => a.start - b.start);
  const failedMinutes = sumMinutes(failedDown);
  const gapMinutes = sumMinutes(gapDown);
  const downtimeMinutes = failedMinutes + gapMinutes; // WD
  const availabilityPct = totalMinutes > 0 ? ((totalMinutes - downtimeMinutes) / totalMinutes) * 100 : null;

  const durations = used.map((r) => Number(r.runDurationMs)).filter((d) => Number.isFinite(d));
  const failedRuns = used.filter((r) => r.success === false).length;

  return {
    testId: test.id,
    testName: test.name,
    periodStart: new Date(periodStart).toISOString(),
    periodEnd: new Date(periodEnd).toISOString(),
    rule,
    intervalMin,
    gapMin,
    gapAsDown,
    periodMinutes,
    maintenanceMinutes,
    unmonitoredMinutes,
    totalMinutes,
    downtimeMinutes,
    failedDowntimeMinutes: failedMinutes,
    noDataDowntimeMinutes: gapMinutes,
    availabilityPct,
    runCount: used.length,
    failedRuns,
    runSuccessPct: used.length ? ((used.length - failedRuns) / used.length) * 100 : null,
    avgDurationMs: durations.length ? durations.reduce((a, b) => a + b, 0) / durations.length : null,
    maxDurationMs: durations.length ? Math.max(...durations) : null,
    dataGaps: gaps.map((g) => ({ start: new Date(g.start).toISOString(), end: new Date(g.end).toISOString(), minutes: (g.end - g.start) / MIN })),
    maintenanceWindows: maintList.map((m) => {
      const bh = businessHoursOverlapMinutes(m.start, m.end);
      return { start: new Date(m.start).toISOString(), end: new Date(m.end).toISOString(), minutes: (m.end - m.start) / MIN, businessHoursMinutes: bh, justification: m.note, withinBusinessHours: bh > 0 };
    }),
    downtimePeriods: downtimePeriods.map((d) => ({
      start: new Date(d.start).toISOString(),
      end: new Date(d.end).toISOString(),
      minutes: (d.end - d.start) / MIN,
      cause: d.cause,
      errors: (d.causes || []).join(' | '),
    })),
    warnings: maintList
      .filter((m) => businessHoursOverlapMinutes(m.start, m.end) > 0)
      .map((m) => `Maintenance window ${new Date(m.start).toISOString()} - ${new Date(m.end).toISOString()} overlaps Business Hours (Mon-Fri 09:00-17:00 GMT) by ${businessHoursOverlapMinutes(m.start, m.end)} min and is excluded as an exception${m.note ? ' - justification: ' + m.note : ' - NO JUSTIFICATION PROVIDED'}.`),
  };
}

module.exports = { listMaintenance, computeAvailability, mergeIntervals, subtractIntervals, clipIntervals, sumMinutes, businessHoursOverlapMinutes };
