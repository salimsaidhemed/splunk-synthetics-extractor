'use strict';
// Deterministic demo data so the app can be tried without credentials.

const TESTS = [
  { id: 1001, name: 'HMRC Data Repository - Login page', type: 'browser', active: true, frequency: 5, schedulingStrategy: 'round_robin' },
  { id: 1002, name: 'HMRC Data Repository - API health', type: 'api', active: true, frequency: 5, schedulingStrategy: 'concurrent' },
  { id: 1003, name: 'HMRC Graphical Interface - Dashboard', type: 'browser', active: true, frequency: 10, schedulingStrategy: 'round_robin' },
  { id: 1004, name: 'HMRC Graphical Interface - Home (HTTP)', type: 'http', active: true, frequency: 5, schedulingStrategy: 'concurrent' },
  { id: 1005, name: 'Legacy portal check', type: 'http', active: false, frequency: 15, schedulingStrategy: 'round_robin' },
];
const LOCATIONS = [
  { id: 'aws-eu-west-2', name: 'London, England' },
  { id: 'aws-eu-west-1', name: 'Dublin, Ireland' },
];

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

async function listTests({ search } = {}) {
  const q = (search || '').toLowerCase();
  return TESTS.filter((t) => !q || t.name.toLowerCase().includes(q));
}

async function getRuns(testId, { startTime, endTime }) {
  const test = TESTS.find((t) => t.id === Number(testId));
  if (!test) return [];
  const start = Date.parse(startTime);
  const end = Date.parse(endTime);
  const step = test.frequency * 60000;
  const rand = rng(testId);
  // Two or three fixed-per-test outage windows (pseudo-random but stable per period start).
  const outages = [];
  const outageRand = rng(testId * 7919 + Math.floor(start / 86400000));
  for (let i = 0; i < 3; i++) {
    const s = start + outageRand() * (end - start - 4 * 3600000);
    outages.push([s, s + (20 + outageRand() * 100) * 60000]);
  }
  const runs = [];
  let n = 0;
  for (let t = Math.ceil(start / step) * step; t < end; t += step) {
    for (const loc of LOCATIONS) {
      const down = outages.some(([a, b]) => t >= a && t < b);
      const flaky = rand() < 0.004;
      const ok = !(down || (flaky && loc.id.endsWith('1')));
      runs.push({
        runId: `demo-${testId}-${n++}`,
        testId: test.id,
        testType: test.type,
        locationId: loc.id,
        triggerType: 'scheduled',
        success: ok,
        message: ok ? '' : down ? 'HTTP 503 Service Unavailable' : 'Timeout after 30000ms',
        timestamp: new Date(t + (loc.id.endsWith('1') ? 60000 : 0)).toISOString(),
        artifactsTimestampMs: t,
        autoRetry: false,
        location: loc.name,
        runDurationMs: Math.round(ok ? 800 + rand() * 1500 : 30000),
      });
    }
  }
  return runs;
}

module.exports = { listTests, getRuns };
