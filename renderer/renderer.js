'use strict';
const $ = (id) => document.getElementById(id);
let tests = [];
const selected = new Set();
let maintenance = [];

const conn = () => ({ realm: $('realm').value.trim(), baseUrlOverride: $('baseUrl').value.trim() });
const demo = () => $('demo').checked;
const log = (m) => { $('log').textContent += `${new Date().toLocaleTimeString()} ${m}\n`; };
const setStatus = (m) => { $('status').textContent = m; };
const utc = (v) => (v ? new Date(v + ':00Z').toISOString() : '');
const fmt = (n, d = 2) => (n === null || n === undefined ? '-' : n.toFixed(d));

let timer = null;
function busy(msg) {
  const t0 = Date.now();
  clearInterval(timer);
  const tick = () => setStatus(`${msg} (${Math.round((Date.now() - t0) / 1000)}s)`);
  tick(); timer = setInterval(tick, 500);
  $('prog').removeAttribute('value'); $('prog').classList.remove('hidden');
  document.body.classList.add('working');
  return (done) => { clearInterval(timer); $('prog').classList.add('hidden'); document.body.classList.remove('working'); setStatus(done || ''); if (done) log(done); };
}
function toast(msg, bad) { const d = $('errors'); d.className = bad ? 'errors' : 'ok'; d.textContent = msg; }

async function call(p) {
  const r = await p;
  if (!r.ok) throw new Error(r.error);
  return r.data;
}

function renderTests() {
  const q = $('filter').value.trim().toLowerCase();
  const body = $('testsTable').tBodies[0];
  body.textContent = '';
  let shown = 0;
  for (const t of tests) {
    const hay = [t.id, t.name, t.type, ...(t.customProperties || []).map((p) => `${p.key}=${p.value}`)].join(' ').toLowerCase();
    if (q && !hay.includes(q)) continue;
    shown++;
    const tr = body.insertRow();
    tr.dataset.id = t.id;
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = selected.has(t.id);
    cb.onchange = () => { cb.checked ? selected.add(t.id) : selected.delete(t.id); updateCount(shown); };
    tr.insertCell().appendChild(cb);
    [t.id, t.name, t.type, t.frequency, t.active ? 'yes' : 'no', t.lastRunStatus || ''].forEach((v) => { tr.insertCell().textContent = v ?? ''; });
  }
  updateCount(shown);
}
const updateCount = (shown) => { $('testCount').textContent = `${shown ?? '?'} shown / ${tests.length} loaded / ${selected.size} selected`; };

function renderMaint() {
  const ul = $('maintList');
  ul.textContent = '';
  maintenance.forEach((m, i) => {
    const li = document.createElement('li');
    li.textContent = `${m.start} -> ${m.end} [${((Date.parse(m.end) - Date.parse(m.start)) / 3600000).toFixed(1)} h] ${businessOverlapMin(Date.parse(m.start), Date.parse(m.end)) > 0 ? '[business hours - exception] ' : ''}${m.note ? '(' + m.note + ') ' : ''}`;
    const b = document.createElement('button');
    b.className = 'secondary';
    b.textContent = 'Remove';
    b.onclick = () => { maintenance.splice(i, 1); renderMaint(); };
    li.appendChild(b);
    ul.appendChild(li);
  });
}

let analysis = null;
const addRow = (tbody, cells, cls = {}) => { const tr = tbody.insertRow(); cells.forEach((v, i) => { const td = tr.insertCell(); td.textContent = v ?? ''; if (cls[i]) td.className = cls[i]; }); return tr; };
const clearBody = (id) => { const b = $(id).tBodies[0]; b.textContent = ''; return b; };
const ts = (iso) => String(iso).replace('T', ' ').replace(/\.\d+Z$/, 'Z');
const availCls = (v) => (v === null ? '' : v >= 99.9 ? 'good' : 'bad');

const GRAN_NAMES = { day: 'Daily', week: 'Weekly', month: 'Monthly', quarter: 'Quarterly', half: 'Half-yearly', year: 'Yearly' };
function renderTrends() {
  const gl = GRAN_NAMES[gran.value];
  hAvail.textContent = ` availability (UTC)`;
  hDown.textContent = ` downtime and planned maintenance`;
  hResp.textContent = ` average response time`;
  granName.textContent = gran.selectedOptions[0].textContent;
  const t = analysis && analysis.perTest[Number($('trendTest').value)];
  $('chAvail').innerHTML = t ? t.charts.availability : '';
  $('chDown').innerHTML = t ? t.charts.downtime : '';
  $('chResp').innerHTML = t ? t.charts.response : '';
}

function renderResults(res) {
  analysis = res.analysis;
  const warnings = [];
  const body = clearBody('results');
  for (const s of res.summaries) {
    const tr = addRow(body, [`${s.testName} (${s.testId})`, fmt(s.totalMinutes), fmt(s.downtimeMinutes), fmt(s.availabilityPct, 4), s.downtimePeriods.length, s.runCount, s.failedRuns, s.dataGaps.length]);
    tr.cells[3].className = availCls(s.availabilityPct);
    s.warnings.forEach((w) => warnings.push(`${s.testName}: ${w}`));
    if (s.periodMinutes > 0 && s.maintenanceMinutes / s.periodMinutes > 0.1) warnings.push(`${s.testName}: maintenance excludes ${(s.maintenanceMinutes / 60).toFixed(1)} h (${((100 * s.maintenanceMinutes) / s.periodMinutes).toFixed(0)}% of the period) - check the windows are correct.`);
    if (s.runCount === 0) warnings.push(`${s.testName}: no runs returned for this period.`);
  }
  $('warnings').textContent = '';
  warnings.forEach((w) => { const d = document.createElement('div'); d.className = 'warn'; d.textContent = w; $('warnings').appendChild(d); });
  $('errors').textContent = res.errors.map((e) => `${e.testName}: ${e.error}`).join('\n');

  const o = analysis.overall;
  const kp = [['Overall availability', o.availabilityPct === null ? '-' : `${fmt(o.availabilityPct, 4)}%`, availCls(o.availabilityPct)], ['Downtime (WD)', `${fmt(o.WD, 1)} min`, ''], ['Total minutes (TM)', fmt(o.TM, 0), ''], ['Incidents', o.incidents, ''], ['Failed runs', `${o.failedRuns} / ${o.runs}`, ''], ['Lowest test', o.worstTest ? `${fmt(o.worstTest.availabilityPct, 3)}%` : '-', '']];
  $('kpis').textContent = '';
  kp.forEach(([l, v, c]) => { const d = document.createElement('div'); d.className = `kpi ${c}`; const b = document.createElement('b'); b.textContent = v; const s = document.createElement('span'); s.textContent = l; d.append(b, s); $('kpis').appendChild(d); });
  $('kpiLine').textContent = `${o.tests} test(s)`;

  const inc = clearBody('incTable'), loc = clearBody('locTable'), err = clearBody('errTable'), fail = clearBody('failTable');
  $('trendTest').textContent = '';
  analysis.perTest.forEach((t, i) => {
    const opt = document.createElement('option'); opt.value = i; opt.textContent = t.testName; $('trendTest').appendChild(opt);
    t.summary.downtimePeriods.forEach((d) => addRow(inc, [t.testName, ts(d.start), ts(d.end), fmt(d.minutes, 1), d.cause, d.errors], { 3: 'n' }));
    t.locations.forEach((l) => addRow(loc, [t.testName, l.location, l.runs, l.failedRuns, fmt(l.successPct, 2), fmt(l.avgDurationMs, 0)], { 2: 'n', 3: 'n', 4: 'n', 5: 'n' }));
    t.errors.forEach((e) => addRow(err, [t.testName, e.message, e.count], { 2: 'n' }));
    t.failures.forEach((f) => { const r = addRow(fail, [t.testName, ts(f.timestamp), f.location, fmt(f.durationMs, 0), f.message], { 3: 'n' }); r.cells[4].className = 'msg'; });
  });
  [[inc, 6, 'No downtime incidents in this period.'], [fail, 5, 'No failed runs.']].forEach(([b, n, m]) => { if (!b.rows.length) { const td = b.insertRow().insertCell(); td.colSpan = n; td.className = 'empty'; td.textContent = m; } });
  renderTrends();
  $('reportCard').classList.remove('hidden');
  $('export').disabled = $('exportPdf').disabled = !res.summaries.length;
}

function showTab(id) {
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === id));
  document.querySelectorAll('.pane').forEach((p) => p.classList.toggle('hidden', p.id !== id));
}
document.querySelectorAll('.tab').forEach((b) => { b.onclick = () => showTab(b.dataset.tab); });
$('trendTest').onchange = renderTrends;
function setMonth() {
  const v = $('month').value;
  if (!v) return;
  const [y, m] = v.split('-').map(Number);
  const pad = (n) => String(n).padStart(2, '0');
  $('start').value = `${y}-${pad(m)}-01T00:00`;
  const ny = m === 12 ? y + 1 : y, nm = m === 12 ? 1 : m + 1;
  $('end').value = `${ny}-${pad(nm)}-01T00:00`;
}

$('month').onchange = setMonth;
$('filter').oninput = renderTests;
$('selAll').onclick = () => { document.querySelectorAll('#testsTable tbody tr').forEach((tr) => selected.add(Number(tr.dataset.id))); renderTests(); };
$('selNone').onclick = () => { selected.clear(); renderTests(); };
$('demo').onchange = () => { $('modeBadge').classList.toggle('hidden', !demo()); updateChip(); tests = []; selected.clear(); renderTests(); };

let hasToken = false;
const ICON = {
  zap: '<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/>',
  off: '<path d="M10.513 4.856 13.12 2.17a.5.5 0 0 1 .86.46l-1.377 4.317"/><path d="M15.656 10H20a1 1 0 0 1 .78 1.63l-1.72 1.773"/><path d="M16.273 16.273 10.88 21.83a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14H4a1 1 0 0 1-.78-1.63l4.507-4.643"/><path d="m2 2 20 20"/>',
  flask: '<path d="M10 2v7.527a2 2 0 0 1-.211.896L4.72 20.55a1 1 0 0 0 .9 1.45h12.76a1 1 0 0 0 .9-1.45l-5.069-10.127A2 2 0 0 1 14 9.527V2"/><path d="M8.5 2h7"/>',
};
function updateChip() {
  const c = $('connChip');
  const ok = demo() || hasToken;
  c.className = `chip ${ok ? 'ok' : 'warn'}`;
  const text = demo() ? 'Demo data' : hasToken ? `Connected \u00b7 ${conn().realm || '?'}` : 'Disconnected \u00b7 open Settings';
  c.innerHTML = `<svg class="ico" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICON[demo() ? 'flask' : hasToken ? 'zap' : 'off']}</svg><span></span>`;
  c.lastChild.textContent = text;
}
$('openSettings').onclick = () => $('settings').showModal();
$('closeSettings').onclick = () => $('settings').close();
$('saveConn').onclick = async () => {
  try {
    const r = await call(window.api.saveSettings({ ...conn(), token: $('token').value, demo: demo() }));
    $('token').value = '';
    hasToken = r.hasToken;
    $('connStatus').textContent = r.hasToken ? 'Saved.' : 'Saved (no token yet).';
    updateChip();
  } catch (e) { $('connStatus').textContent = e.message; }
};
$('clearToken').onclick = async () => {
  const r = await call(window.api.clearToken());
  hasToken = r.hasToken;
  $('connStatus').textContent = 'Token removed.';
  updateChip();
};
$('loadTests').onclick = async () => {
  toast('');
  const end = busy('Loading tests from Splunk');
  $('loadTests').disabled = true;
  try {
    if (!demo() && !hasToken) { $('settings').showModal(); throw new Error('Add your API token in Settings first.'); }
    tests = await call(window.api.listTests({ conn: conn(), demo: demo() }));
    renderTests();
    end(`Loaded ${tests.length} tests. Tick the ones to extract.`);
  } catch (e) { end(); toast(e.message, true); log(`ERROR ${e.message}`); }
  $('loadTests').disabled = false;
};

// Mon-Fri 09:00-17:00 GMT (UTC) - keep in sync with src/availability.js
function businessOverlapMin(start, end) {
  let total = 0;
  for (let day = Math.floor(start / 86400000) * 86400000; day < end; day += 86400000) {
    const dow = new Date(day).getUTCDay();
    if (dow === 0 || dow === 6) continue;
    const s = Math.max(start, day + 9 * 3600000), e = Math.min(end, day + 17 * 3600000);
    if (e > s) total += (e - s) / 60000;
  }
  return total;
}
$('addMaint').onclick = () => {
  if (!$('mStart').value || !$('mEnd').value) return;
  const m = { start: utc($('mStart').value), end: utc($('mEnd').value), note: $('mNote').value };
  if (Date.parse(m.end) <= Date.parse(m.start)) { toast('Maintenance end must be after start.', true); return; }
  const ps = Date.parse(utc($('start').value)), pe = Date.parse(utc($('end').value));
  if (Date.parse(m.end) > pe || Date.parse(m.start) < ps) { toast('Maintenance window must sit inside the Service Period (check the year when typing dates).', true); return; }
  const bh = businessOverlapMin(Date.parse(m.start), Date.parse(m.end));
  m.note = m.note.trim();
  if (bh > 0 && !m.note) { toast('This window overlaps Business Hours (Mon-Fri 09:00-17:00 GMT) by ' + (bh / 60).toFixed(1) + ' h. Enter a justification (e.g. Planned deployment, change ref) to permit it; it will be attached to the report.', true); $('mNote').focus(); return; }
  const hrs = (Date.parse(m.end) - Date.parse(m.start)) / 3600000;
  toast(hrs > 24 ? `Added a ${hrs.toFixed(1)} hour window - please check the dates are correct.` : '', false);
  maintenance.push(m);
  renderMaint();
};

$('fetch').onclick = async () => {
  $('errors').textContent = '';
  const chosen = tests.filter((t) => selected.has(t.id));
  if (!chosen.length) { $('errors').textContent = 'Select at least one test.'; return; }
  if (!$('start').value || !$('end').value) { $('errors').textContent = 'Choose a Service Period (month or start/end).'; return; }
  $('fetch').disabled = true; $('export').disabled = true; $('exportPdf').disabled = true; $('cancel').classList.remove('hidden');
  $('prog').removeAttribute('value'); $('prog').classList.remove('hidden');
  document.body.classList.add('working'); setStatus('Starting extraction...'); log(`Fetching ${chosen.length} test(s)`);
  try {
    const res = await call(window.api.runExtraction({
      conn: conn(), demo: demo(), tests: chosen, start: utc($('start').value), end: utc($('end').value), maintenance,
      options: { rule: $('rule').value, intervalMin: $('intervalMin').value, gapMin: $('gapMin').value, granularity: $('gran').value, concurrency: $('conc').value, gapAsDown: $('gapAsDown').checked, includeManual: $('includeManual').checked },
    }));
    renderResults(res);
    const msg = res.cancelled ? 'Cancelled (partial results).' : `Done: ${res.summaries.length} test(s) processed${res.errors.length ? `, ${res.errors.length} failed` : ''}. Ready to export.`;
    setStatus(msg); log(msg);
  } catch (e) { toast(e.message, true); setStatus(''); log(`ERROR ${e.message}`); }
  clearInterval(timer); document.body.classList.remove('working');
  $('fetch').disabled = false; $('cancel').classList.add('hidden'); $('prog').classList.add('hidden');
};
$('cancel').onclick = () => window.api.cancel();

function exportStatus(msg, cls) { const d = $('exportStatus'); d.className = cls || 'muted'; d.textContent = msg; }
const fmtExport = (r) => {
  if (r.destination !== 'sharepoint') return r.files.length ? { t: `Saved ${r.files.length} files to ${r.files[0].replace(/[\\/][^\\/]*$/, '')}`, c: 'good' } : { t: 'Export cancelled.', c: 'muted' };
  if (r.ok) return { t: `SharePoint upload OK: ${r.uploaded.length} files uploaded.\n${r.uploaded.map((u) => `${u.name}${u.webUrl ? ' - ' + u.webUrl : ''}`).join('\n')}`, c: 'good' };
  if (r.fellBack) return { t: `SharePoint upload FAILED: ${r.error}\nSaved locally instead: ${r.localDir}`, c: 'warnmsg' };
  return { t: `SharePoint upload FAILED: ${r.error}\nLocal fallback also failed: ${r.fallbackError || 'unknown error'}`, c: 'bad' };
};
$('export').onclick = async () => {
  const dest = $('exportDest').value;
  const end = busy(dest === 'local' || (dest === 'default' && destDefault === 'local') ? 'Exporting' : 'Exporting and uploading to SharePoint');
  exportStatus('');
  try {
    const month = $('month').value || 'period';
    const r = await call(window.api.exportFiles({ granularity: $('gran').value, prefix: `synthetics_${month}`, destination: dest }));
    const f = fmtExport(r);
    end(f.t.split('\n')[0]);
    exportStatus(f.t, f.c);
    r.files.forEach((x) => log(typeof x === 'string' ? x : x.name));
  } catch (e) { end(); toast(e.message, true); exportStatus(e.message, 'bad'); }
};

$('exportPdf').onclick = async () => {
  const end = busy('Rendering PDF report');
  try {
    const r = await call(window.api.exportPdf({ granularity: $('gran').value, prefix: `synthetics_${$('month').value || 'period'}` }));
    end(r.file ? `PDF saved: ${r.file}` : 'PDF export cancelled.');
  } catch (e) { end(); toast(e.message, true); }
};
const inflight = new Map();
window.api.onProgress((p) => {
  if (p.finished) inflight.delete(p.index); else inflight.set(p.index, { name: p.test.name, f: p.total ? Math.min(1, p.fetched / p.total) : 0, fetched: p.fetched, total: p.total });
  let part = 0;
  inflight.forEach((v) => { part += v.f; });
  $('prog').max = p.count; $('prog').value = p.completed + part;
  const first = inflight.values().next().value;
  setStatus(`/${p.count} done${inflight.size ? `, ${inflight.size} in progress (e.g. ${first.name}: ${first.fetched}${first.total ? '/' + first.total : ''} runs)` : ''}`);
});

$('gran').onchange = async () => {
  if (!analysis) return;
  try { analysis = await call(window.api.viewReport({ granularity: $('gran').value })); renderTrends(); } catch (e) { toast(e.message, true); }
};

let logo = '';
const showLogo = () => { $('logoState').textContent = logo ? 'Icon set' : 'No icon'; };
$('repSettings').onclick = () => $('reportDlg').showModal();
$('closeRep').onclick = () => $('reportDlg').close();
$('pickLogo').onclick = async () => { try { const r = await call(window.api.pickLogo()); if (r.logo) { logo = r.logo; showLogo(); } } catch (e) { $('logoState').textContent = e.message; } };
$('clearLogo').onclick = () => { logo = ''; showLogo(); };
$('saveRep').onclick = async () => {
  try { await call(window.api.saveReportSettings({ title: $('repTitle').value, subtitle: $('repSubtitle').value, customer: $('repCustomer').value, logo })); $('reportDlg').close(); toast('Report header saved.', false); } catch (e) { $('logoState').textContent = e.message; }
};
window.api.onLog(log);

// ---- Default export destination ----
let destDefault = 'local';
const destForm = () => ({ destination: $('destType').value, siteUrl: $('spSite').value, library: $('spLibrary').value, folder: $('spFolder').value, clientId: $('msClient').value, tenantId: $('msTenant').value, scopes: $('msScopes').value });
const destMsg = (m, bad) => { $('destStatus').textContent = m; $('destStatus').className = bad ? 'errors' : 'muted'; };
function applyDest(d) {
  destDefault = d.destination;
  $('destType').value = d.destination; $('spSite').value = d.siteUrl; $('spLibrary').value = d.library; $('spFolder').value = d.folder;
  $('msClient').value = d.clientId; $('msTenant').value = d.tenantId === 'organizations' ? '' : d.tenantId; $('msScopes').value = d.scopes;
  $('spFields').classList.toggle('hidden', d.destination !== 'sharepoint');
  $('exportDest').options[0].textContent = `Default (${d.destination === 'sharepoint' ? 'SharePoint' : 'Local folder'})`;
  if (d.signedIn) destMsg(`Signed in as ${d.username}.`);
  else if (d.destination === 'sharepoint') destMsg(d.clientId ? 'Not signed in - you will be asked when you export.' : 'Enter the Azure AD client ID, then sign in.');
}
$('destType').onchange = () => $('spFields').classList.toggle('hidden', $('destType').value !== 'sharepoint');
$('saveDest').onclick = async () => {
  try { applyDest({ ...(await call(window.api.saveDest(destForm()))), signedIn: false }); const s = await call(window.api.loadDest()); applyDest(s); destMsg('Saved. ' + $('destStatus').textContent); } catch (e) { destMsg(e.message, true); }
};
$('msSignIn').onclick = async () => {
  try { await call(window.api.saveDest(destForm())); destMsg('Complete the sign-in in your browser...'); const r = await call(window.api.destSignIn()); destMsg(`Signed in as ${r.username}.`); } catch (e) { destMsg(e.message, true); }
};
$('msSignOut').onclick = async () => { try { await call(window.api.destSignOut()); destMsg('Signed out.'); } catch (e) { destMsg(e.message, true); } };
$('spTest').onclick = async () => {
  try { await call(window.api.saveDest(destForm())); destMsg('Checking location...'); const r = await call(window.api.destTest()); destMsg(`OK: library "${r.library}", folder ${r.folder}`); } catch (e) { destMsg(e.message, true); }
};

(async () => {
  try {
    const s = await call(window.api.loadSettings());
    $('realm').value = s.realm; $('baseUrl').value = s.baseUrlOverride; $('demo').checked = s.demo; $('modeBadge').classList.toggle('hidden', !s.demo); hasToken = s.hasToken;
    $('connStatus').textContent = s.hasToken ? 'Token saved.' : s.encryptionAvailable ? 'No token saved.' : 'OS secure storage unavailable - use SPLUNK_TOKEN env var.';
  } catch (e) { log(e.message); }
  try { applyDest(await call(window.api.loadDest())); } catch (e) { log(e.message); }
  updateChip();
  try { const r = await call(window.api.loadReportSettings()); $('repTitle').value = r.title; $('repSubtitle').value = r.subtitle; $('repCustomer').value = r.customer; logo = r.logo; showLogo(); } catch (e) { log(e.message); }
  const d = new Date();
  d.setUTCMonth(d.getUTCMonth() - 1);
  $('month').value = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  setMonth();
})();
