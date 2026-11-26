'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const call = (ch) => (arg) => ipcRenderer.invoke(ch, arg);
contextBridge.exposeInMainWorld('api', {
  loadSettings: call('settings:load'),
  saveSettings: call('settings:save'),
  clearToken: call('settings:clearToken'),
  listTests: call('tests:list'),
  runExtraction: call('extract:run'),
  cancel: call('extract:cancel'),
  exportFiles: call('export:save'),
  exportPdf: call('export:pdf'),
  onProgress: (cb) => ipcRenderer.on('progress', (_e, p) => cb(p)),
  onLog: (cb) => ipcRenderer.on('log', (_e, m) => cb(m)),
});
