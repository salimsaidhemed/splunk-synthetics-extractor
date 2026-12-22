'use strict';
const { GraphClient, SharePointUploader } = require('../../sharepoint');

// Same interface as FolderDelivery / TeamsDelivery: deliver({ month, files:[{name,path}] }).
// Needs a token provider (interactive delegated sign-in in the desktop app); not selectable from the headless
// service config because that has no user to sign in.
class SharePointDelivery {
  constructor({ siteUrl, library, folder, getToken, fetchImpl, sleep, log }) {
    if (!siteUrl) throw new Error('SharePoint site URL is required.');
    this.type = 'sharepoint';
    const client = new GraphClient({ getToken, fetchImpl, sleep, log });
    this.uploader = new SharePointUploader({ siteUrl, library, folder, client });
  }

  async deliver({ files }) {
    const uploaded = await this.uploader.uploadAll(files);
    return { files: uploaded.map((u) => u.name), uploaded };
  }
}

module.exports = { SharePointDelivery };
