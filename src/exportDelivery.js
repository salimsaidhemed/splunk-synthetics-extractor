'use strict';
const fs = require('fs');
const path = require('path');
const { SharePointDelivery } = require('./service/delivery/sharepoint');

// Delivers exported files to SharePoint; on any failure copies them to `fallbackDir` so nothing is lost.
// Returns { destination:'sharepoint', ok, uploaded?, error?, fellBack, localDir?, files }.
async function deliverToSharePoint({ files, sp, getToken, fallbackDir, fetchImpl, sleep, log }) {
  const names = files.map((f) => f.name);
  try {
    const d = new SharePointDelivery({ siteUrl: sp.siteUrl, library: sp.library, folder: sp.folder, getToken, fetchImpl, sleep, log });
    const r = await d.deliver({ files });
    return { destination: 'sharepoint', ok: true, fellBack: false, uploaded: r.uploaded, files: names };
  } catch (e) {
    const out = { destination: 'sharepoint', ok: false, fellBack: false, error: e.message, files: names };
    try {
      fs.mkdirSync(fallbackDir, { recursive: true });
      for (const f of files) fs.copyFileSync(f.path, path.join(fallbackDir, f.name));
      out.fellBack = true;
      out.localDir = fallbackDir;
    } catch (e2) { out.fallbackError = e2.message; }
    return out;
  }
}

module.exports = { deliverToSharePoint };
