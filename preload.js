'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const call = (channel) => async (...args) => {
  const r = await ipcRenderer.invoke(channel, ...args);
  if (!r.ok) throw new Error(r.error);
  return r.value;
};
const api = Object.fromEntries(['resume', 'sendCode', 'signIn', 'password', 'logout', 'list', 'createFolder',
  'renameFolder', 'deleteFolder', 'renameFile', 'deleteFile', 'pickAndUpload', 'download', 'cancel', 'window'].map((c) => [c, call(c)]));
api.uploadDropped = async (folder, files) => {
  const paths = files.map((f) => webUtils.getPathForFile(f)).filter(Boolean);
  if (!paths.length) throw new Error('Could not read the dropped files. Use “Upload files” instead.');
  return call('upload')(folder, paths);
};
api.onTransfer = (cb) => ipcRenderer.on('transfer', (_e, t) => cb(t));
contextBridge.exposeInMainWorld('drive', api);
