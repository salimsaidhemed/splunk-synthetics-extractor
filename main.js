'use strict';
const { app, BrowserWindow, ipcMain, dialog, safeStorage, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const { SplunkClient } = require('./src/splunkClient');
const mock = require('./src/mock');
const { runExtraction } = require('./src/pipeline');
const { exportAll } = require('./src/exporter');
const { analyze } = require('./src/analysis');
const charts = require('./src/charts');
const { buildReportHtml } = require('./src/report');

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

ipcMain.handle('extract:run', wrap(async ({ conn, demo, tests, start, end, maintenance, options }) => {
  cancelled = false;
  const api = demo ? mock : client(conn);
  const periodStart = Date.parse(start);
  const periodEnd = Date.parse(end);
  if (!(periodEnd > periodStart)) throw new Error('End must be after start.');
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

ipcMain.handle('export:pdf', wrap(async ({ title, customer, prefix }) => {
  if (!lastExtraction || !lastExtraction.results.length) throw new Error('Nothing to export yet. Fetch data first.');
  const r = await dialog.showSaveDialog(win, { title: 'Save PDF report', defaultPath: `${(prefix || 'synthetics').replace(/[^\w.-]+/g, '_')}_report.pdf`, filters: [{ name: 'PDF', extensions: ['pdf'] }] });
  if (r.canceled || !r.filePath) return { file: null };
  const html = buildReportHtml(lastExtraction.results, lastExtraction.meta, { title, customer });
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

ipcMain.handle('export:save', wrap(async ({ prefix }) => {
  if (!lastExtraction || !lastExtraction.results.length) throw new Error('Nothing to export yet. Fetch data first.');
  const r = await dialog.showOpenDialog(win, { title: 'Choose export folder', properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled) return { files: [] };
  const safe = (prefix || 'synthetics').replace(/[^\w.-]+/g, '_');
  const files = exportAll(r.filePaths[0], safe, lastExtraction.results, lastExtraction.meta);
  shell.showItemInFolder(files[0]);
  return { files };
}));

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
