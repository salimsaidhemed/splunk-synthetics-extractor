'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const call = (ch) => (arg) => ipcRenderer.invoke(ch, arg);
contextBridge.exposeInMainWorld('api', {
  loadSettings: call('settings:load'),
  saveSettings: call('settings:save'),
  clearToken: call('settings:clearToken'),
  listTests: call('tests:list'),
  runExtraction: call('extract:run'),
  viewReport: call('report:view'),
  loadReportSettings: call('report:load'),
  saveReportSettings: call('report:save'),
  pickLogo: call('report:logo'),
  cancel: call('extract:cancel'),
  exportFiles: call('export:save'),
  loadDest: call('dest:load'),
  saveDest: call('dest:save'),
  destSignIn: call('dest:signin'),
  destSignOut: call('dest:signout'),
  destTest: call('dest:test'),
  exportPdf: call('export:pdf'),
  onProgress: (cb) => ipcRenderer.on('progress', (_e, p) => cb(p)),
  onLog: (cb) => ipcRenderer.on('log', (_e, m) => cb(m)),
});
