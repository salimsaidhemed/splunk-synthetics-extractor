'use strict';
const fs = require('fs');

const GRAPH = 'https://graph.microsoft.com/v1.0';
const SIMPLE_MAX = 4 * 1024 * 1024; // Graph simple upload limit
const CHUNK = 12 * 320 * 1024; // upload-session chunks must be multiples of 320 KiB (3.75 MiB)
const RETRY_STATUS = new Set([429, 500, 502, 503, 504]);

class GraphError extends Error {
  constructor(message, status) { super(message); this.name = 'GraphError'; this.status = status; }
}

// Accepts a site URL ("https://contoso.sharepoint.com/sites/Reports") or a pasted library/folder URL
// ("https://contoso.sharepoint.com/sites/Reports/Shared%20Documents/Monthly") and splits it up.
function parseSiteUrl(input) {
  let u;
  try { u = new URL(String(input || '').trim()); } catch { throw new Error('SharePoint site URL is not a valid URL (e.g. https://contoso.sharepoint.com/sites/Reports).'); }
  if (u.protocol !== 'https:') throw new Error('SharePoint site URL must start with https://');
  const segs = u.pathname.split('/').filter(Boolean).map((s) => decodeURIComponent(s));
  let sitePath = '';
  let rest = segs;
  if (segs.length >= 2 && /^(sites|teams)$/i.test(segs[0])) { sitePath = `/${segs[0]}/${segs[1]}`; rest = segs.slice(2); }
  return { host: u.hostname, sitePath, libraryHint: rest[0] || '', folderHint: rest.slice(1).join('/') };
}

function cleanFolder(folder) {
  const parts = String(folder || '').replace(/\\/g, '/').split('/').map((s) => s.trim()).filter(Boolean);
  for (const p of parts) {
    if (p === '.' || p === '..') throw new Error('Folder path must not contain "." or ".." segments.');
    if (/["*:<>?|]/.test(p)) throw new Error(`Folder name "${p}" contains characters SharePoint does not allow ( " * : < > ? | ).`);
  }
  return parts;
}

const encPath = (parts) => parts.map(encodeURIComponent).join('/');
const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

class GraphClient {
  // getToken({ forceRefresh }) -> Promise<string>
  constructor({ getToken, fetchImpl, sleep, maxRetries = 5, log } = {}) {
    if (typeof getToken !== 'function') throw new Error('GraphClient needs a getToken function');
    this.getToken = getToken;
    this.fetch = fetchImpl || ((...a) => fetch(...a));
    this.sleep = sleep || defaultSleep;
    this.maxRetries = maxRetries;
    this.log = log || (() => {});
  }

  // Retries 429/5xx and network errors with Retry-After / exponential back-off; refreshes the token once on 401.
  async request(url, { method = 'GET', headers = {}, body, auth = true } = {}) {
    let refreshed = false;
    for (let attempt = 0; ; attempt++) {
      const h = { ...headers };
      if (auth) h.Authorization = `Bearer ${await this.getToken({ forceRefresh: refreshed })}`;
      let res;
      try {
        res = await this.fetch(url, { method, headers: h, body });
      } catch (e) {
        if (attempt >= this.maxRetries) throw new GraphError(`Network error: ${e.message}`, 0);
        await this._wait(attempt, null, `network error (${e.message})`);
        continue;
      }
      if (res.status === 401 && auth && !refreshed) { refreshed = true; attempt--; continue; }
      if (RETRY_STATUS.has(res.status) && attempt < this.maxRetries) {
        await this._wait(attempt, res.headers && res.headers.get && res.headers.get('retry-after'), `HTTP ${res.status}`);
        continue;
      }
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON body */ }
      if (!res.ok && res.status !== 202) {
        const msg = (json && json.error && (json.error.message || json.error.code)) || text.slice(0, 200) || res.statusText;
        throw new GraphError(`Graph ${method} failed (${res.status}): ${msg}`, res.status);
      }
      return { status: res.status, json };
    }
  }

  async _wait(attempt, retryAfter, why) {
    const ra = retryAfter === null || retryAfter === undefined || retryAfter === '' ? NaN : Number(retryAfter);
    const ms = Number.isFinite(ra) && ra >= 0 ? Math.min(ra * 1000, 120000) : Math.min(500 * 2 ** attempt, 30000);
    this.log(`SharePoint: ${why}; retrying in ${Math.round(ms / 100) / 10}s`);
    await this.sleep(ms);
  }
}

class SharePointUploader {
  constructor({ siteUrl, library, folder, client }) {
    const p = parseSiteUrl(siteUrl);
    this.host = p.host;
    this.sitePath = p.sitePath;
    this.library = (library || p.libraryHint || '').trim();
    this.folderParts = cleanFolder(folder || p.folderHint);
    this.client = client;
    this.driveId = null;
  }

  async resolveDrive() {
    if (this.driveId) return this.driveId;
    const c = this.client;
    const site = await c.request(`${GRAPH}/sites/${this.sitePath ? `${this.host}:/${encPath(this.sitePath.split('/').filter(Boolean))}` : this.host}?$select=id`);
    if (!site.json || !site.json.id) throw new Error('SharePoint site not found - check the site URL.');
    if (!this.library) {
      const d = await c.request(`${GRAPH}/sites/${site.json.id}/drive?$select=id`);
      this.driveId = d.json.id;
      return this.driveId;
    }
    let url = `${GRAPH}/sites/${site.json.id}/drives?$select=id,name,webUrl`;
    const names = [];
    const want = this.library.toLowerCase();
    while (url) {
      const r = await c.request(url);
      for (const d of (r.json && r.json.value) || []) {
        names.push(d.name);
        const last = decodeURIComponent(String(d.webUrl || '').split('/').filter(Boolean).pop() || '').toLowerCase();
        if (String(d.name).toLowerCase() === want || last === want) { this.driveId = d.id; return d.id; }
      }
      url = r.json && r.json['@odata.nextLink'];
    }
    throw new Error(`Document library "${this.library}" not found on the site. Available: ${names.join(', ') || 'none'}.`);
  }

  itemPath(name) { return encPath([...this.folderParts, name]); }

  // Uploads one local file (overwriting any existing file); returns { name, webUrl, size }.
  async uploadFile(file) {
    const driveId = await this.resolveDrive();
    const size = fs.statSync(file.path).size;
    const base = `${GRAPH}/drives/${driveId}/root:/${this.itemPath(file.name)}:`;
    if (size <= SIMPLE_MAX) {
      const r = await this.client.request(`${base}/content?@microsoft.graph.conflictBehavior=replace`, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: fs.readFileSync(file.path) });
      return { name: file.name, webUrl: r.json && r.json.webUrl, size };
    }
    const s = await this.client.request(`${base}/createUploadSession`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ item: { '@microsoft.graph.conflictBehavior': 'replace' } }) });
    if (!s.json || !s.json.uploadUrl) throw new Error('Graph did not return an upload session URL.');
    const fd = fs.openSync(file.path, 'r');
    try {
      let last = null;
      for (let start = 0; start < size; start += CHUNK) {
        const len = Math.min(CHUNK, size - start);
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, start);
        last = await this.client.request(s.json.uploadUrl, { method: 'PUT', auth: false, headers: { 'Content-Range': `bytes ${start}-${start + len - 1}/${size}`, 'Content-Type': 'application/octet-stream' }, body: buf });
      }
      return { name: file.name, webUrl: last && last.json && last.json.webUrl, size };
    } catch (e) {
      // Best effort: free the server-side session.
      this.client.request(s.json.uploadUrl, { method: 'DELETE', auth: false }).catch(() => {});
      throw e;
    } finally { fs.closeSync(fd); }
  }

  async uploadAll(files) {
    const uploaded = [];
    for (const f of files) uploaded.push(await this.uploadFile(f));
    return uploaded;
  }
}

module.exports = { GraphClient, GraphError, SharePointUploader, parseSiteUrl, cleanFolder, SIMPLE_MAX, CHUNK, GRAPH };
