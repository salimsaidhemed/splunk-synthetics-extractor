'use strict';
const { computeAvailability } = require('./availability');

const MAX_CONCURRENCY = 8;

// Fetch runs for each test (several tests in parallel) and compute summaries.
// `api` = {getRuns(testId,{startTime,endTime,onProgress})}. Results keep the order of `tests`.
async function runExtraction({ api, tests, periodStart, periodEnd, maintenance, options = {}, onProgress, isCancelled }) {
  const concurrency = Math.max(1, Math.min(MAX_CONCURRENCY, Math.floor(Number(options.concurrency)) || 4));
  const slots = new Array(tests.length);
  let next = 0;
  let completed = 0;
  const emit = (extra) => onProgress && onProgress({ count: tests.length, completed, ...extra });

  async function worker() {
    for (;;) {
      if (isCancelled && isCancelled()) return;
      const i = next++;
      if (i >= tests.length) return;
      const test = tests[i];
      try {
        const runs = await api.getRuns(test.id, {
          startTime: new Date(periodStart).toISOString(),
          endTime: new Date(periodEnd).toISOString(),
          onProgress: (n, total) => emit({ index: i, test, fetched: n, total }),
        });
        runs.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
        const intervalMin = Number(options.intervalMin) > 0 ? Number(options.intervalMin) : Number(test.frequency) > 0 ? Number(test.frequency) : 5;
        const summary = computeAvailability({ test, runs, periodStart, periodEnd, maintenance, options: { ...options, intervalMin } });
        slots[i] = { ok: true, value: { test, runs, summary } };
      } catch (e) {
        slots[i] = { ok: false, value: { testId: test.id, testName: test.name, error: e.message } };
      }
      completed++;
      emit({ index: i, test, finished: true });
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, tests.length) }, worker));
  const done = slots.filter(Boolean);
  return { results: done.filter((s) => s.ok).map((s) => s.value), errors: done.filter((s) => !s.ok).map((s) => s.value) };
}

module.exports = { runExtraction, MAX_CONCURRENCY };