'use strict';
const { app, BrowserWindow, ipcMain, dialog, safeStorage, session } = require('electron');
const fs = require('fs');
const path = require('path');
const { Drive } = require('./src/drive');
const { TelegramBackend, createClient, Api } = require('./src/telegram');

let win, client, drive, creds, phone, phoneCodeHash;
const transfers = new Map(); // id -> AbortController
let queue = Promise.resolve();

const sessionFile = () => path.join(app.getPath('userData'), 'session.bin');
const cacheFile = () => path.join(app.getPath('userData'), 'folders.json');

function saveSession() {
  const json = JSON.stringify({ ...creds, session: client.session.save() });
  const data = safeStorage.isEncryptionAvailable()
    ? Buffer.concat([Buffer.from('E'), safeStorage.encryptString(json)])
    : Buffer.from('P' + json);
  fs.writeFileSync(sessionFile(), data, { mode: 0o600 });
}
function loadSession() {
  try {
    const data = fs.readFileSync(sessionFile());
    const body = data.subarray(1);
    return JSON.parse(data[0] === 69 ? safeStorage.decryptString(body) : body.toString());
  } catch { return null; }
}

async function connect(apiId, apiHash, session) {
  if (client) await client.destroy().catch(() => {});
  creds = { apiId, apiHash };
  client = createClient(apiId, apiHash, session);
  if (!(await client.connect())) throw new Error('Could not connect to Telegram. Check your internet connection.');
}
function signedIn() {
  saveSession();
  drive = new Drive(new TelegramBackend(client, cacheFile()));
  return { step: 'ready' };
}
async function forget() {
  drive = null;
  fs.rmSync(sessionFile(), { force: true });
  fs.rmSync(cacheFile(), { force: true });
  if (client) await client.destroy().catch(() => {});
  client = null;
}

function handle(channel, fn) {
  ipcMain.handle(channel, async (_e, ...args) => {
    try { return { ok: true, value: await fn(...args) }; }
    catch (e) { return { ok: false, error: e.errorMessage || e.message || String(e) }; }
  });
}
const need = () => { if (!drive) throw new Error('Not signed in'); return drive; };

function transfer(kind, name, run) {
  const id = require('crypto').randomUUID();
  const abort = new AbortController();
  transfers.set(id, abort);
  const send = (extra) => win && !win.isDestroyed() && win.webContents.send('transfer', { id, kind, name, ...extra });
  send({ state: 'queued', progress: 0 });
  let last = 0;
  const onProgress = (done, total) => {
    if (Date.now() - last > 200 || done === total) { last = Date.now(); send({ state: 'active', progress: done / total }); }
  };
  // One file at a time: parallel files would only trigger Telegram's rate limits sooner.
  queue = queue.then(async () => {
    try {
      if (abort.signal.aborted) throw new Error('Cancelled');
      send({ state: 'active', progress: 0 });
      await run({ onProgress, signal: abort.signal });
      send({ state: 'done', progress: 1 });
    } catch (e) {
      send({ state: 'error', error: e.errorMessage || e.message });
    } finally {
      transfers.delete(id);
    }
  });
}

handle('resume', async () => {
  const s = loadSession();
  if (!s) return { step: 'login' };
  await connect(s.apiId, s.apiHash, s.session);
  try {
    await client.invoke(new Api.updates.GetState());
    return signedIn();
  } catch (e) {
    // Only a revoked session is discarded; a network hiccup must not log the user out.
    if (e.code !== 401) throw e;
  }
  await forget();
  return { step: 'login' };
});
handle('sendCode', async ({ apiId, apiHash, phoneNumber }) => {
  const id = Number(apiId);
  if (!Number.isInteger(id) || id <= 0) throw new Error('API ID must be a number');
  await connect(id, String(apiHash).trim(), '');
  phone = String(phoneNumber).replace(/[^\d+]/g, '');
  const res = await client.sendCode(creds, phone);
  phoneCodeHash = res.phoneCodeHash;
  return { step: 'code', viaApp: res.isCodeViaApp };
});
handle('signIn', async (code) => {
  try {
    const res = await client.invoke(new Api.auth.SignIn({ phoneNumber: phone, phoneCodeHash, phoneCode: String(code).trim() }));
    if (res.className === 'auth.AuthorizationSignUpRequired') throw new Error('No Telegram account uses this number');
  } catch (e) {
    if (e.errorMessage === 'SESSION_PASSWORD_NEEDED') return { step: 'password' };
    throw e;
  }
  return signedIn();
});
handle('password', async (password) => {
  let failure;
  try {
    await client.signInWithPassword(creds, {
      password: async () => password,
      onError: async (e) => { failure = e; return true; },
    });
  } catch (e) { throw failure || e; }
  return signedIn();
});
handle('logout', async () => {
  transfers.forEach((a) => a.abort());
  await client?.invoke(new Api.auth.LogOut()).catch(() => {});
  await forget();
});

handle('list', (folder, refresh) => need().list(folder, refresh));
handle('createFolder', (parent, name) => need().createFolder(parent, name));
handle('renameFolder', (id, name) => need().renameFolder(id, name));
handle('deleteFolder', (id) => need().deleteFolder(id));
handle('renameFile', (folder, id, name) => need().renameFile(folder, id, name));
handle('deleteFile', (folder, id) => need().deleteFile(folder, id));
handle('upload', (folder, paths) => {
  const d = need();
  for (const p of paths) transfer('upload', path.basename(p), (o) => d.upload(folder, p, o));
});
handle('pickAndUpload', async (folder) => {
  const d = need();
  const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'] });
  for (const p of r.filePaths) transfer('upload', path.basename(p), (o) => d.upload(folder, p, o));
});
handle('download', async (folder, id, name) => {
  const d = need();
  const safe = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^\.+$/, '_');
  const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('downloads'), safe) });
  if (!r.canceled) transfer('download', name, (o) => d.download(folder, id, r.filePath, o));
});
handle('cancel', (id) => transfers.get(id)?.abort());

handle('window', (action) => {
  if (action === 'minimize') win.minimize();
  else if (action === 'maximize') win.isMaximized() ? win.unmaximize() : win.maximize();
  else if (action === 'close') win.close();
});

function createWindow() {
  win = new BrowserWindow({
    width: 1000, height: 700, minWidth: 640, minHeight: 440, title: 'TG Drive', autoHideMenuBar: true, frame: false,
    icon: path.join(__dirname, 'ui', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
  });
  win.removeMenu();
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    session.defaultSession.setSpellCheckerLanguages([]); // no dictionary downloads
    createWindow();
  });
  app.on('window-all-closed', () => app.quit());
}
