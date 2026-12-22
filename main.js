'use strict';
const { app, BrowserWindow, ipcMain, dialog, safeStorage, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const { SplunkClient } = require('./src/splunkClient');
const mock = require('./src/mock');
const { runExtraction } = require('./src/pipeline');
const { exportAll } = require('./src/exporter');
const { analyze, GRANULARITIES } = require('./src/analysis');
const { businessHoursOverlapMinutes } = require('./src/availability');
const charts = require('./src/charts');
const { buildReportHtml } = require('./src/report');
const os = require('os');
const { MsAuth, DEFAULT_SCOPES } = require('./src/msAuth');
const { deliverToSharePoint } = require('./src/exportDelivery');
const { GraphClient, SharePointUploader } = require('./src/sharepoint');

// Use the OS trust store (corporate proxy CAs) for Node's fetch.
try { const tls = require('tls'); if (tls.getCACertificates) tls.setDefaultCACertificates([...tls.getCACertificates('default'), ...tls.getCACertificates('system')]); } catch {}

let win;
let lastExtraction = null;
let cancelled = false;
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

function readSettings() {
  try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { return {}; }
}
function writeSettings(s) {
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2));
}
function getToken() {
  if (process.env.SPLUNK_TOKEN) return process.env.SPLUNK_TOKEN;
  const s = readSettings();
  if (!s.tokenEnc || !safeStorage.isEncryptionAvailable()) return null;
  try { return safeStorage.decryptString(Buffer.from(s.tokenEnc, 'base64')); } catch { return null; }
}
function client(conn) {
  const token = getToken();
  if (!token) throw new Error('No API token saved. Enter it under Connection and click Save.');
  return new SplunkClient({ realm: conn.realm, token, baseUrlOverride: conn.baseUrlOverride, onLog: (m) => win.webContents.send('log', m) });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 900, title: 'Splunk Synthetics Extractor',
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

const wrap = (fn) => async (_e, arg) => {
  try { return { ok: true, data: await fn(arg) }; } catch (e) { return { ok: false, error: e.message }; }
};

ipcMain.handle('settings:load', wrap(() => {
  const s = readSettings();
  return { realm: s.realm || 'eu0', baseUrlOverride: s.baseUrlOverride || '', demo: !!s.demo, hasToken: !!getToken(), encryptionAvailable: safeStorage.isEncryptionAvailable() };
}));

ipcMain.handle('settings:save', wrap(({ realm, baseUrlOverride, token, demo }) => {
  const s = readSettings();
  s.demo = !!demo;
  s.realm = (realm || '').trim();
  s.baseUrlOverride = (baseUrlOverride || '').trim();
  if (token) {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('OS secure storage is unavailable; token not saved. Set the SPLUNK_TOKEN environment variable instead.');
    s.tokenEnc = safeStorage.encryptString(token.trim()).toString('base64');
  }
  writeSettings(s);
  return { hasToken: !!getToken() };
}));

ipcMain.handle('settings:clearToken', wrap(() => {
  const s = readSettings();
  delete s.tokenEnc;
  writeSettings(s);
  return { hasToken: !!getToken() };
}));

ipcMain.handle('tests:list', wrap(async ({ conn, demo }) => {
  if (demo) return mock.listTests({});
  return client(conn).listTests({ onProgress: (n, t) => win.webContents.send('log', `Loaded ${n}${t ? '/' + t : ''} tests`) });
}));

function buildView(results, gran) {
  const g = GRANULARITIES.includes(gran) ? gran : 'day';
  const analysis = analyze(results, g);
  analysis.perTest.forEach((t) => { t.charts = { availability: charts.availabilityChart(t.periods), downtime: charts.downtimeChart(t.periods), response: charts.responseChart(t.periods) }; });
  return analysis;
}

ipcMain.handle('report:view', wrap(({ granularity }) => {
  if (!lastExtraction) throw new Error('Nothing fetched yet.');
  return buildView(lastExtraction.results, granularity);
}));

const LOGO_MAX = 1024 * 1024;
ipcMain.handle('report:load', wrap(() => { const s = readSettings(); return { title: '', subtitle: '', customer: '', logo: '', ...(s.report || {}) }; }));
ipcMain.handle('report:save', wrap((r) => {
  const s = readSettings();
  s.report = { title: String(r.title || '').slice(0, 200), subtitle: String(r.subtitle || '').slice(0, 300), customer: String(r.customer || '').slice(0, 200), logo: /^data:image\/(png|jpeg|gif|svg\+xml);base64,/.test(r.logo || '') ? r.logo : '' };
  writeSettings(s);
  return s.report;
}));
ipcMain.handle('report:logo', wrap(async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Choose report icon', properties: ['openFile'], filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'svg'] }] });
  if (r.canceled || !r.filePaths[0]) return { logo: null };
  const p = r.filePaths[0];
  if (fs.statSync(p).size > LOGO_MAX) throw new Error('Icon is larger than 1 MB; choose a smaller image.');
  const ext = path.extname(p).slice(1).toLowerCase();
  const mime = ext === 'svg' ? 'image/svg+xml' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : 'image/' + ext;
  return { logo: `data:${mime};base64,${fs.readFileSync(p).toString('base64')}` };
}));

ipcMain.handle('extract:run', wrap(async ({ conn, demo, tests, start, end, maintenance, options }) => {
  cancelled = false;
  const api = demo ? mock : client(conn);
  const periodStart = Date.parse(start);
  const periodEnd = Date.parse(end);
  if (!(periodEnd > periodStart)) throw new Error('End must be after start.');
  for (const w of maintenance || []) {
    if (businessHoursOverlapMinutes(Date.parse(w.start), Date.parse(w.end)) > 0 && !String(w.note || '').trim()) throw new Error(`Maintenance window ${w.start} - ${w.end} overlaps Business Hours (Mon-Fri 09:00-17:00 GMT); a justification is required.`);
  }
  const out = await runExtraction({
    api, tests, periodStart, periodEnd, maintenance, options,
    isCancelled: () => cancelled,
    onProgress: (p) => win.webContents.send('progress', { index: p.index, count: p.count, name: p.test.name, fetched: p.fetched, total: p.total }),
  });
  lastExtraction = { ...out, meta: { realm: demo ? 'demo' : conn.realm, demo: !!demo, start, end, maintenance, options } };
  const analysis = analyze(out.results);
  analysis.perTest.forEach((t) => { t.charts = { availability: charts.availabilityChart(t.daily), downtime: charts.downtimeChart(t.daily), response: charts.responseChart(t.daily) }; });
  return { summaries: out.results.map((r) => r.summary), errors: out.errors, cancelled, analysis };
}));

ipcMain.handle('export:pdf', wrap(async ({ granularity, prefix }) => {
  if (!lastExtraction || !lastExtraction.results.length) throw new Error('Nothing to export yet. Fetch data first.');
  const r = await dialog.showSaveDialog(win, { title: 'Save PDF report', defaultPath: `${(prefix || 'synthetics').replace(/[^\w.-]+/g, '_')}_report.pdf`, filters: [{ name: 'PDF', extensions: ['pdf'] }] });
  if (r.canceled || !r.filePath) return { file: null };
  const html = buildReportHtml(lastExtraction.results, lastExtraction.meta, { ...(readSettings().report || {}), granularity });
  const pw = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, javascript: false } });
  try {
    await pw.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    const pdf = await pw.webContents.printToPDF({ printBackground: true, pageSize: 'A4', preferCSSPageSize: true });
    fs.writeFileSync(r.filePath, pdf);
  } finally { pw.destroy(); }
  shell.showItemInFolder(r.filePath);
  return { file: r.filePath };
}));

ipcMain.handle('extract:cancel', wrap(() => { cancelled = true; }));

const SIGNIN_TIMEOUT_MS = 3 * 60 * 1000;
function destSettings() {
  const d = readSettings().exportDest || {};
  return {
    destination: d.destination === 'sharepoint' ? 'sharepoint' : 'local',
    siteUrl: d.siteUrl || '', library: d.library || '', folder: d.folder || '',
    clientId: process.env.MS_CLIENT_ID || d.clientId || '',
    tenantId: process.env.MS_TENANT_ID || d.tenantId || 'organizations',
    scopes: d.scopes || DEFAULT_SCOPES.join(' '),
  };
}
let msAuth = null;
let msAuthKey = '';
function auth() {
  const d = destSettings();
  const key = [d.clientId, d.tenantId, d.scopes].join('|');
  if (!msAuth || key !== msAuthKey) {
    msAuth = new MsAuth({
      clientId: d.clientId, tenantId: d.tenantId, scopes: d.scopes.split(/[\s,]+/).filter(Boolean),
      cachePath: path.join(app.getPath('userData'), 'ms-token-cache.bin'),
      store: { available: safeStorage.isEncryptionAvailable(), encrypt: (s) => safeStorage.encryptString(s), decrypt: (b) => safeStorage.decryptString(b) },
      openBrowser: (url) => shell.openExternal(url),
    });
    msAuthKey = key;
  }
  return msAuth;
}
// Opens the system browser for sign-in only when there is no usable cached sign-in; gives up after a few minutes.
const graphToken = async (o = {}) => {
  let timer;
  const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('Microsoft sign-in timed out.')), SIGNIN_TIMEOUT_MS); });
  try { return await Promise.race([auth().getToken({ interactive: true, forceRefresh: !!o.forceRefresh }), timeout]); } finally { clearTimeout(timer); }
};

ipcMain.handle('dest:load', wrap(async () => {
  const d = destSettings();
  let st = { signedIn: false, username: '' };
  if (d.clientId) { try { st = await auth().status(); } catch { /* not signed in */ } }
  return { ...d, ...st, encryptionAvailable: safeStorage.isEncryptionAvailable() };
}));
ipcMain.handle('dest:save', wrap((d) => {
  const s = readSettings();
  s.exportDest = {
    destination: d.destination === 'sharepoint' ? 'sharepoint' : 'local',
    siteUrl: String(d.siteUrl || '').trim(), library: String(d.library || '').trim(), folder: String(d.folder || '').trim(),
    clientId: String(d.clientId || '').trim(), tenantId: String(d.tenantId || '').trim() || 'organizations',
    scopes: String(d.scopes || '').trim() || DEFAULT_SCOPES.join(' '),
  };
  writeSettings(s);
  return destSettings();
}));
ipcMain.handle('dest:signin', wrap(async () => { const r = await auth().signIn(); return { username: r.username }; }));
ipcMain.handle('dest:signout', wrap(async () => { await auth().signOut(); return {}; }));
ipcMain.handle('dest:test', wrap(async () => {
  const d = destSettings();
  const up = new SharePointUploader({ siteUrl: d.siteUrl, library: d.library, folder: d.folder, client: new GraphClient({ getToken: graphToken, log: (m) => win.webContents.send('log', m) }) });
  await up.resolveDrive();
  return { library: up.library || '(default library)', folder: '/' + up.folderParts.join('/') };
}));

ipcMain.handle('export:save', wrap(async ({ prefix, granularity, destination }) => {
  if (!lastExtraction || !lastExtraction.results.length) throw new Error('Nothing to export yet. Fetch data first.');
  const safe = (prefix || 'synthetics').replace(/[^\w.-]+/g, '_');
  const gran = GRANULARITIES.includes(granularity) ? granularity : 'day';
  const d = destSettings();
  const target = destination === 'local' || destination === 'sharepoint' ? destination : d.destination;
  if (target === 'sharepoint') {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'synth-export-'));
    try {
      const files = exportAll(tmp, safe, lastExtraction.results, lastExtraction.meta, gran).map((p) => ({ name: path.basename(p), path: p }));
      const r = await deliverToSharePoint({
        files, sp: d, getToken: graphToken, log: (m) => win.webContents.send('log', m),
        fallbackDir: path.join(app.getPath('documents'), 'Synthetics Exports', safe),
      });
      if (r.fellBack) shell.openPath(r.localDir);
      return r;
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }
  const r = await dialog.showOpenDialog(win, { title: 'Choose export folder', properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled) return { destination: 'local', files: [] };
  const files = exportAll(r.filePaths[0], safe, lastExtraction.results, lastExtraction.meta, gran);
  shell.showItemInFolder(files[0]);
  return { destination: 'local', ok: true, files };
}));

if (process.platform === 'win32') app.setAppUserModelId('com.example.synthetics-extractor');
app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
