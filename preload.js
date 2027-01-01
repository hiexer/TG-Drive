'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const call = (channel) => async (...args) => {
  const r = await ipcRenderer.invoke(channel, ...args);
  if (!r.ok) throw new Error(r.error);
  return r.value;
};
const api = Object.fromEntries(['resume', 'sendCode', 'signIn', 'password', 'logout', 'list', 'createFolder',
  'renameFolder', 'deleteFolder', 'renameFile', 'deleteFile', 'pickAndUpload', 'download', 'cancel', 'window'].map((c) => [c, call(c)]));
api.uploadDropped = (folder, files) => call('upload')(folder, [...files].map((f) => webUtils.getPathForFile(f)).filter(Boolean));
api.onTransfer = (cb) => ipcRenderer.on('transfer', (_e, t) => cb(t));
contextBridge.exposeInMainWorld('drive', api);
