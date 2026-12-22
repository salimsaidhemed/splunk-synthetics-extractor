'use strict';
const fs = require('fs');
const path = require('path');
const { TeamsDelivery } = require('./teams');
const { SharePointDelivery } = require('./sharepoint');

// Fallback: copy the month's files to a local / mounted folder (e.g. an SMB or OneDrive-synced volume).
class FolderDelivery {
  constructor({ path: root }) {
    if (!root) throw new Error('delivery.folder.path is required for delivery type "folder"');
    this.root = root;
    this.type = 'folder';
  }

  async deliver({ month, files }) {
    const dest = path.join(this.root, month);
    fs.mkdirSync(dest, { recursive: true });
    for (const f of files) {
      const tmp = path.join(dest, f.name + '.tmp');
      fs.copyFileSync(f.path, tmp);
      fs.renameSync(tmp, path.join(dest, f.name)); // overwrite = idempotent
    }
    return { folder: dest, files: files.map((f) => f.name) };
  }
}

// `dryRun` (CLI --dry-run or delivery.dryRun) writes what would be sent to <dataDir>/outbox instead of calling the network.
function createDelivery(cfg, { log, dryRun = false, fetchImpl } = {}) {
  const d = cfg.delivery;
  const logFn = (m) => log && log.debug(m);
  switch (d.type) {
    case 'none': return null;
    case 'folder': return new FolderDelivery(d.folder || {});
    case 'teams': return new TeamsDelivery({ ...(d.teams || {}), url: cfg.teamsWebhookUrl, dryRun: dryRun || !!d.dryRun, outboxDir: require('path').join(cfg.dataDir, 'outbox'), fetchImpl, log: logFn });
    default: throw new Error(`Unknown delivery.type "${d.type}" (use teams, folder or none)`);
  }
}

module.exports = { createDelivery, FolderDelivery, SharePointDelivery };
