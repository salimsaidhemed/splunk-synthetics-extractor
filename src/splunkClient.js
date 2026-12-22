'use strict';
// Minimal Splunk Observability Cloud Synthetics API client.
// Docs: https://dev.splunk.com/observability/reference/api/synthetics_tests/latest
//   GET {base}/v2/synthetics/tests            (page, perPage, search, ...)
//   GET {base}/v2/synthetics/tests/{id}/runs  (startTime, endTime, page, perPage<=1000, ...)
// Auth: X-SF-TOKEN header (org access token with API permission, or user API token).

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class ApiError extends Error {
  constructor(message, status, body) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
  }
}

function baseUrl({ realm, baseUrlOverride }) {
  if (baseUrlOverride) return baseUrlOverride.replace(/\/+$/, '');
  if (!/^[a-z0-9-]+$/i.test(realm || '')) throw new Error('Realm is required (e.g. us0, us1, eu0, au0).');
  return `https://api.${realm}.observability.splunkcloud.com/v2/synthetics`;
}

class SplunkClient {
  constructor({ realm, token, baseUrlOverride, fetchImpl, maxRetries = 5, maxConcurrent = 6, onLog }) {
    if (!token) throw new Error('API token is required.');
    this.base = baseUrl({ realm, baseUrlOverride });
    this.token = token;
    this.fetch = fetchImpl || globalThis.fetch;
    this.maxRetries = maxRetries;
    this.maxConcurrent = Math.max(1, maxConcurrent);
    this.active = 0;
    this.waiters = [];
    this.log = onLog || (() => {});
  }

  // Caps in-flight HTTP requests across all parallel tests/pages to stay inside API rate limits.
  async acquire() {
    if (this.active < this.maxConcurrent) { this.active++; return; }
    await new Promise((resolve) => this.waiters.push(resolve));
  }

  release() {
    const next = this.waiters.shift();
    if (next) next();
    else this.active--;
  }

  async request(path, params = {}) {
    const url = new URL(this.base + path);
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null || v === '') continue;
      if (Array.isArray(v)) v.forEach((x) => url.searchParams.append(k, x));
      else url.searchParams.set(k, v);
    }
    for (let attempt = 0; ; attempt++) {
      let res, data, text = '', netErr;
      await this.acquire();
      try {
        res = await this.fetch(url, { headers: { 'X-SF-TOKEN': this.token, Accept: 'application/json' } });
        if (res.ok) data = await res.json();
        else text = await res.text().catch(() => '');
      } catch (e) {
        netErr = e;
      } finally {
        this.release();
      }
      if (netErr) {
        const code = netErr.cause?.code || '';
        const fatal = /CERT|SELF_SIGNED|ENOTFOUND/.test(code);
        if (!fatal && attempt < this.maxRetries) {
          await sleep(Math.min(30000, 1000 * 2 ** attempt));
          continue;
        }
        const hint = /CERT/.test(code) ? ' (TLS inspection proxy? For the CLI set NODE_OPTIONS=--use-system-ca)' : '';
        throw new ApiError(`Network error: ${code || netErr.message}${hint}`, 0);
      }
      if (res.ok) return data;
      if ((res.status === 429 || res.status >= 500) && attempt < this.maxRetries) {
        const ra = Number(res.headers.get('retry-after'));
        const wait = Number.isFinite(ra) && ra > 0 ? ra * 1000 : Math.min(30000, 1000 * 2 ** attempt);
        this.log(`HTTP ${res.status}; retrying in ${Math.round(wait / 1000)}s`);
        await sleep(wait);
        continue;
      }
      let msg = `HTTP ${res.status}`;
      if (res.status === 401) msg += ' - invalid or expired token';
      else if (res.status === 403) msg += ' - token lacks permission (needs API access)';
      else if (res.status === 404) msg += ' - not found (check realm / base URL / test id)';
      if (text) msg += `: ${text.slice(0, 300)}`;
      throw new ApiError(msg, res.status, text);
    }
  }

  async listTests({ search, onProgress } = {}) {
    const perPage = 50;
    const tests = [];
    for (let page = 1; ; page++) {
      const data = await this.request('/tests', { page, perPage, search });
      const batch = data.tests || [];
      tests.push(...batch);
      if (onProgress) onProgress(tests.length, data.totalCount);
      const total = Number.isFinite(data.totalCount) ? data.totalCount : null;
      if (!batch.length || (total !== null && tests.length >= total) || (total === null && batch.length < perPage)) break;
    }
    return tests;
  }

  // Page 1 reveals totalCount; the remaining pages are then fetched in parallel (bounded by maxConcurrent).
  async getRuns(testId, { startTime, endTime, onProgress } = {}) {
    const perPage = 1000;
    const fetchPage = (page) => this.request(`/tests/${encodeURIComponent(testId)}/runs`, { startTime, endTime, page, perPage });
    const first = await fetchPage(1);
    const firstBatch = first.runs || [];
    const total = Number.isFinite(first.totalCount) ? first.totalCount : null;
    let count = firstBatch.length;
    if (onProgress) onProgress(count, total);
    const pages = [firstBatch];

    if (total !== null && firstBatch.length && count < total) {
      const lastPage = Math.ceil(total / firstBatch.length);
      const rest = await Promise.all(Array.from({ length: lastPage - 1 }, async (_, i) => {
        const data = await fetchPage(i + 2);
        const batch = data.runs || [];
        count += batch.length;
        if (onProgress) onProgress(count, total);
        return batch;
      }));
      pages.push(...rest);
    } else if (total === null) {
      for (let page = 2; pages[pages.length - 1].length >= perPage; page++) {
        const batch = (await fetchPage(page)).runs || [];
        pages.push(batch);
        count += batch.length;
        if (onProgress) onProgress(count, total);
      }
    }
    return pages.flat();
  }

}

module.exports = { SplunkClient, ApiError, baseUrl };
