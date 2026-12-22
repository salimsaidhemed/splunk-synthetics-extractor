'use strict';
const fs = require('fs');
const path = require('path');

const DEFAULT_SCOPES = ['Sites.ReadWrite.All'];

// MSAL token cache persisted encrypted with Electron safeStorage (store = { available, encrypt, decrypt }).
// Without secure storage the cache stays in memory only (sign in again after a restart).
function createCachePlugin(cachePath, store) {
  if (!store || !store.available) return undefined;
  return {
    async beforeCacheAccess(ctx) {
      try { ctx.tokenCache.deserialize(store.decrypt(Buffer.from(fs.readFileSync(cachePath, 'utf8'), 'base64'))); } catch { /* no cache yet or unreadable */ }
    },
    async afterCacheAccess(ctx) {
      if (!ctx.cacheHasChanged) return;
      fs.mkdirSync(path.dirname(cachePath), { recursive: true });
      fs.writeFileSync(cachePath, store.encrypt(ctx.tokenCache.serialize()).toString('base64'), { mode: 0o600 });
    },
  };
}

const PAGE = (title, body) => `<html><body style="font-family:sans-serif;text-align:center;margin-top:15vh"><h2>${title}</h2><p>${body}</p></body></html>`;

class MsAuth {
  constructor({ clientId, tenantId, scopes, cachePath, store, openBrowser, msal } = {}) {
    if (!clientId) throw new Error('Microsoft app (client) ID is not set. Add it under Settings > Default export destination.');
    this.clientId = clientId.trim();
    this.tenantId = (tenantId || 'organizations').trim();
    this.scopes = scopes && scopes.length ? scopes : DEFAULT_SCOPES;
    this.cachePath = cachePath;
    this.store = store;
    this.openBrowser = openBrowser;
    this.msal = msal || null;
    this.pca = null;
  }

  _client() {
    if (this.pca) return this.pca;
    const msal = this.msal || (this.msal = require('@azure/msal-node'));
    this.pca = new msal.PublicClientApplication({
      auth: { clientId: this.clientId, authority: `https://login.microsoftonline.com/${encodeURIComponent(this.tenantId)}` },
      cache: { cachePlugin: createCachePlugin(this.cachePath, this.store) },
    });
    return this.pca;
  }

  async _account() {
    const accounts = await this._client().getTokenCache().getAllAccounts();
    return accounts[0] || null;
  }

  async status() {
    const a = await this._account();
    return { signedIn: !!a, username: a ? a.username : '' };
  }

  async signIn() {
    const r = await this._client().acquireTokenInteractive({
      scopes: this.scopes,
      redirectUri: 'http://localhost',
      openBrowser: async (url) => this.openBrowser(url),
      successTemplate: PAGE('Signed in', 'You can close this tab and return to Synthetics Extractor.'),
      errorTemplate: PAGE('Sign-in failed', 'Return to Synthetics Extractor for details.'),
    });
    return { username: r.account ? r.account.username : '', token: r.accessToken };
  }

  // Silent first (cached / refresh token); falls back to the browser only when `interactive` is true.
  async getToken({ interactive = false, forceRefresh = false } = {}) {
    const account = await this._account();
    if (account) {
      try {
        const r = await this._client().acquireTokenSilent({ account, scopes: this.scopes, forceRefresh });
        return r.accessToken;
      } catch (e) {
        if (!interactive) throw new Error(`Microsoft sign-in expired or was refused (${e.errorCode || e.message}). Sign in again under Settings.`);
      }
    } else if (!interactive) {
      throw new Error('Not signed in to Microsoft. Click "Sign in" under Settings > Default export destination.');
    }
    return (await this.signIn()).token;
  }

  async signOut() {
    const a = await this._account();
    if (a) await this._client().getTokenCache().removeAccount(a);
    if (this.cachePath) { try { fs.unlinkSync(this.cachePath); } catch { /* none */ } }
  }
}

module.exports = { MsAuth, createCachePlugin, DEFAULT_SCOPES };
