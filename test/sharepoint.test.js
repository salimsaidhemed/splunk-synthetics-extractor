'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { GraphClient, SharePointUploader, parseSiteUrl, cleanFolder, SIMPLE_MAX, CHUNK } = require('../src/sharepoint');
const { deliverToSharePoint } = require('../src/exportDelivery');
const { createCachePlugin } = require('../src/msAuth');

const res = (status, body, headers = {}) => ({
  status, ok: status >= 200 && status < 300, statusText: String(status),
  headers: { get: (k) => headers[k.toLowerCase()] ?? null },
  text: async () => (body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body)),
});
const tmpFile = (name, size) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-test-')); const p = path.join(d, name); fs.writeFileSync(p, Buffer.alloc(size, 7)); return { name, path: p }; };

// Routes calls by method + URL; records them.
function mockGraph(handlers) {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, method: opts.method, headers: opts.headers, body: opts.body });
    for (const [re, fn] of handlers) if (re.test(`${opts.method} ${url}`)) return fn(url, opts, calls);
    throw new Error(`unmocked ${opts.method} ${url}`);
  };
  return { fetchImpl, calls };
}
const baseHandlers = (extra = []) => [
  [/GET .*\/sites\/contoso\.sharepoint\.com:\/sites\/Reports\?/, () => res(200, { id: 'site1' })],
  [/GET .*\/sites\/site1\/drives\?/, () => res(200, { value: [{ id: 'dA', name: 'Other', webUrl: 'https://x/Other' }, { id: 'dB', name: 'Documents', webUrl: 'https://x/Shared%20Documents' }] })],
  ...extra,
];
const mk = (handlers, opts = {}) => {
  const m = mockGraph(handlers);
  const sleeps = [];
  const client = new GraphClient({ getToken: async () => 'tok', fetchImpl: m.fetchImpl, sleep: async (ms) => sleeps.push(ms), ...opts });
  return { ...m, sleeps, client };
};
const SITE = 'https://contoso.sharepoint.com/sites/Reports';

test('parseSiteUrl splits site, library and folder from a pasted URL', () => {
  assert.deepEqual(parseSiteUrl(SITE), { host: 'contoso.sharepoint.com', sitePath: '/sites/Reports', libraryHint: '', folderHint: '' });
  const p = parseSiteUrl(`${SITE}/Shared%20Documents/Monthly/Q1`);
  assert.equal(p.libraryHint, 'Shared Documents');
  assert.equal(p.folderHint, 'Monthly/Q1');
  assert.throws(() => parseSiteUrl('http://contoso.sharepoint.com/sites/x'), /https/);
  assert.throws(() => parseSiteUrl('nope'), /valid URL/);
});

test('cleanFolder normalises and rejects unsafe paths', () => {
  assert.deepEqual(cleanFolder('\\A\\ B /C/'), ['A', 'B', 'C']);
  assert.throws(() => cleanFolder('a/../b'), /\.\./);
  assert.throws(() => cleanFolder('a/b?c'), /not allow/);
});

test('small file: simple PUT with replace, encoded path, bearer token, library matched by name', async () => {
  const f = tmpFile('a b.csv', 100);
  const { client, calls } = mk(baseHandlers([[/PUT .*\/drives\/dB\/root:\//, () => res(201, { webUrl: 'https://sp/a' })]]));
  const up = new SharePointUploader({ siteUrl: SITE, library: 'Documents', folder: 'Synth/My Folder', client });
  const r = await up.uploadFile(f);
  const put = calls.find((c) => c.method === 'PUT');
  assert.match(put.url, /\/drives\/dB\/root:\/Synth\/My%20Folder\/a%20b\.csv:\/content\?@microsoft\.graph\.conflictBehavior=replace$/);
  assert.equal(put.headers.Authorization, 'Bearer tok');
  assert.equal(put.body.length, 100);
  assert.equal(r.webUrl, 'https://sp/a');
});

test('library can be matched by URL segment (Shared Documents)', async () => {
  const { client } = mk(baseHandlers());
  const up = new SharePointUploader({ siteUrl: SITE, library: 'Shared Documents', folder: '', client });
  assert.equal(await up.resolveDrive(), 'dB');
  const bad = new SharePointUploader({ siteUrl: SITE, library: 'Nope', folder: '', client });
  await assert.rejects(bad.resolveDrive(), /Nope.*not found.*Other, Documents/);
});

test('large file: upload session with 320KiB-multiple chunks and Content-Range, no auth on chunk PUTs', async () => {
  const size = SIMPLE_MAX + 1;
  const f = tmpFile('big.json', size);
  const { client, calls } = mk(baseHandlers([
    [/POST .*createUploadSession$/, () => res(200, { uploadUrl: 'https://upload.example/s1' })],
    [/PUT https:\/\/upload\.example/, (u, o, cs) => res(cs.filter((c) => c.url === u && c.method === 'PUT').length * CHUNK >= size ? 201 : 202, { webUrl: 'https://sp/big' })],
  ]));
  const up = new SharePointUploader({ siteUrl: SITE, library: 'Documents', folder: 'F', client });
  const r = await up.uploadFile(f);
  const posts = calls.filter((c) => c.method === 'POST');
  assert.deepEqual(JSON.parse(posts[0].body), { item: { '@microsoft.graph.conflictBehavior': 'replace' } });
  const chunks = calls.filter((c) => c.url === 'https://upload.example/s1');
  assert.equal(chunks.length, Math.ceil(size / CHUNK));
  assert.equal(chunks[0].headers['Content-Range'], `bytes 0-${CHUNK - 1}/${size}`);
  assert.equal(chunks.at(-1).headers['Content-Range'], `bytes ${CHUNK * (chunks.length - 1)}-${size - 1}/${size}`);
  assert.equal(CHUNK % (320 * 1024), 0);
  assert.ok(chunks.every((c) => !c.headers.Authorization));
  assert.equal(r.webUrl, 'https://sp/big');
});

test('429 honours Retry-After and 5xx backs off exponentially, then succeeds', async () => {
  const f = tmpFile('r.csv', 10);
  let n = 0;
  const { client, sleeps } = mk(baseHandlers([[/PUT /, () => { n++; return n === 1 ? res(429, {}, { 'retry-after': '7' }) : n === 2 ? res(503, {}) : res(200, { webUrl: 'u' }); }]]));
  const up = new SharePointUploader({ siteUrl: SITE, library: 'Documents', folder: '', client });
  await up.uploadFile(f);
  assert.equal(n, 3);
  assert.deepEqual(sleeps, [7000, 1000]);
});

test('gives up after max retries with a clear error', async () => {
  const f = tmpFile('r.csv', 10);
  const { client, calls } = mk(baseHandlers([[/PUT /, () => res(500, { error: { message: 'boom' } })]]), { maxRetries: 2 });
  const up = new SharePointUploader({ siteUrl: SITE, library: 'Documents', folder: '', client });
  await assert.rejects(up.uploadFile(f), /500.*boom/);
  assert.equal(calls.filter((c) => c.method === 'PUT').length, 3);
});

test('401 triggers one forced token refresh; 403 fails immediately with Graph message', async () => {
  const seen = [];
  const m = mockGraph([[/GET/, (u, o) => (o.headers.Authorization === 'Bearer fresh' ? res(200, { ok: 1 }) : res(401, {}))]]);
  const c = new GraphClient({ getToken: async ({ forceRefresh }) => { seen.push(forceRefresh); return forceRefresh ? 'fresh' : 'stale'; }, fetchImpl: m.fetchImpl, sleep: async () => {} });
  assert.deepEqual((await c.request('https://graph/x')).json, { ok: 1 });
  assert.deepEqual(seen, [false, true]);
  const m2 = mockGraph([[/GET/, () => res(403, { error: { code: 'accessDenied', message: 'Access denied' } })]]);
  const c2 = new GraphClient({ getToken: async () => 't', fetchImpl: m2.fetchImpl, sleep: async () => {} });
  await assert.rejects(c2.request('https://graph/x'), /403.*Access denied/);
  assert.equal(m2.calls.length, 1);
});

test('deliverToSharePoint reports success without local fallback', async () => {
  const f = tmpFile('ok.csv', 10);
  const { fetchImpl } = mockGraph(baseHandlers([[/PUT /, () => res(201, { webUrl: 'https://sp/ok' })]]));
  const r = await deliverToSharePoint({ files: [f], sp: { siteUrl: SITE, library: 'Documents', folder: 'x' }, getToken: async () => 't', fallbackDir: path.join(os.tmpdir(), 'never-used'), fetchImpl, sleep: async () => {} });
  assert.equal(r.ok, true);
  assert.equal(r.fellBack, false);
  assert.equal(r.uploaded[0].webUrl, 'https://sp/ok');
});

test('deliverToSharePoint falls back to a local copy when upload fails (e.g. auth/site error)', async () => {
  const f = tmpFile('fail.csv', 10);
  const fallbackDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sp-fb-')), 'out');
  const { fetchImpl } = mockGraph([[/GET .*sites/, () => res(404, { error: { message: 'Site not found' } })]]);
  const r = await deliverToSharePoint({ files: [f], sp: { siteUrl: SITE, library: 'Documents', folder: '' }, getToken: async () => 't', fallbackDir, fetchImpl, sleep: async () => {} });
  assert.equal(r.ok, false);
  assert.equal(r.fellBack, true);
  assert.match(r.error, /404.*Site not found/);
  assert.ok(fs.existsSync(path.join(fallbackDir, 'fail.csv')));

  const noToken = await deliverToSharePoint({ files: [f], sp: { siteUrl: SITE }, getToken: async () => { throw new Error('Not signed in'); }, fallbackDir, fetchImpl, sleep: async () => {} });
  assert.match(noToken.error, /Not signed in/);
  assert.equal(noToken.fellBack, true);
  const badSite = await deliverToSharePoint({ files: [f], sp: { siteUrl: '' }, getToken: async () => 't', fallbackDir, fetchImpl, sleep: async () => {} });
  assert.equal(badSite.fellBack, true);
});

test('token cache plugin persists encrypted, never plaintext; disabled without secure storage', async () => {
  const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sp-cache-')), 'c.bin');
  const store = { available: true, encrypt: (s) => Buffer.from(s).reverse(), decrypt: (b) => Buffer.from(b).reverse().toString() };
  const plugin = createCachePlugin(p, store);
  let loaded = null;
  await plugin.afterCacheAccess({ cacheHasChanged: true, tokenCache: { serialize: () => 'SECRET-REFRESH-TOKEN' } });
  assert.ok(!fs.readFileSync(p, 'utf8').includes('SECRET'));
  await plugin.beforeCacheAccess({ tokenCache: { deserialize: (s) => { loaded = s; } } });
  assert.equal(loaded, 'SECRET-REFRESH-TOKEN');
  assert.equal(createCachePlugin(p, { available: false }), undefined);
});
