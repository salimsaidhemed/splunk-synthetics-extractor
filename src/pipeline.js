'use strict';
const { computeAvailability } = require('./availability');

// Fetch runs for each test and compute summaries. `api` = {getRuns(testId,{startTime,endTime,onProgress})}
async function runExtraction({ api, tests, periodStart, periodEnd, maintenance, options, onProgress, isCancelled }) {
  const results = [];
  const errors = [];
  for (let i = 0; i < tests.length; i++) {
    if (isCancelled && isCancelled()) break;
    const test = tests[i];
    try {
      const runs = await api.getRuns(test.id, {
        startTime: new Date(periodStart).toISOString(),
        endTime: new Date(periodEnd).toISOString(),
        onProgress: (n, total) => onProgress && onProgress({ index: i, count: tests.length, test, fetched: n, total }),
      });
      runs.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
      const intervalMin = Number(options.intervalMin) > 0 ? Number(options.intervalMin) : Number(test.frequency) > 0 ? Number(test.frequency) : 5;
      const summary = computeAvailability({ test, runs, periodStart, periodEnd, maintenance, options: { ...options, intervalMin } });
      results.push({ test, runs, summary });
    } catch (e) {
      errors.push({ testId: test.id, testName: test.name, error: e.message });
    }
  }
  return { results, errors };
}

module.exports = { runExtraction };
