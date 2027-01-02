'use strict';
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => { const n = Object.assign(document.createElement(tag), props); n.append(...children); return n; };
let folder = 'root';
let step = 'login';
let loadNo = 0;
let shown = null; // folder whose rows are on screen

const ICONS = {
  folder: '<path d="M3 6a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="9" cy="9" r="1.6"/><path d="m4 19 6-7 4 4 2-2 4 5"/>',
  video: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m10 9 5 3-5 3z"/>',
  audio: '<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>',
  archive: '<rect x="4" y="3" width="16" height="18" rx="3"/><path d="M12 3v2m0 2v2m0 2v2m-2 3h4v3h-4z"/>',
  file: '<path d="M6 3h8l5 5v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM14 3v5h5M8 13h8M8 17h5"/>',
  download: '<path d="M12 4v11m-4-4 4 4 4-4M5 20h14"/>',
  rename: '<path d="M4 20l1-5L16 4l4 4L9 19zM14 6l4 4"/>',
  delete: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5m4-5v5"/>',
};
const TYPES = { image: /\.(jpe?g|png|gif|webp|bmp|svg|heic)$/i, video: /\.(mp4|mkv|mov|avi|webm)$/i,
  audio: /\.(mp3|wav|flac|ogg|m4a)$/i, archive: /\.(zip|rar|7z|tar|gz|xz|iso)$/i };
const typeOf = (name) => Object.keys(TYPES).find((k) => TYPES[k].test(name)) || 'file';
function icon(name, cls = '') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('class', `i ${cls}`); svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = ICONS[name]; // fixed strings from the table above only
  return svg;
}

document.querySelectorAll('[data-win]').forEach((b) => (b.onclick = () => drive.window(b.dataset.win)));
$('titlebar').ondblclick = (e) => { if (!e.target.closest('button')) drive.window('maximize'); };

const darkQuery = matchMedia('(prefers-color-scheme: dark)');
const setTheme = (t) => (document.documentElement.dataset.theme = t);
let saved = null;
try { saved = localStorage.getItem('theme'); } catch { /* storage unavailable */ }
setTheme(saved || (darkQuery.matches ? 'dark' : 'light'));
$('theme').onclick = () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  setTheme(next);
  try { localStorage.setItem('theme', next); } catch { /* not remembered */ }
};

function show(screen) { for (const s of ['loading', 'login', 'app']) $(s).hidden = s !== screen; }
function setStep(s, info = {}) {
  step = s;
  document.querySelectorAll('[data-step]').forEach((n) => (n.hidden = n.dataset.step !== s));
  $('next').textContent = s === 'login' ? 'Send code' : 'Sign in';
  $('back').hidden = s === 'login';
  if (s === 'code') $('codeHint').textContent = info.viaApp ? 'Sent to your Telegram app.' : 'Sent by SMS.';
  ({ login: $('apiId'), code: $('code'), password: $('pw') })[s].focus();
}
function handleStep(r) {
  if (r.step === 'ready') { $('loginForm').reset(); folder = 'root'; show('app'); load(); }
  else { show('login'); setStep(r.step, r); }
}
$('loginForm').onsubmit = async (e) => {
  e.preventDefault();
  $('next').disabled = true; $('loginError').textContent = '';
  try {
    handleStep(step === 'login'
      ? await drive.sendCode({ apiId: $('apiId').value.trim(), apiHash: $('apiHash').value, phoneNumber: $('phone').value })
      : step === 'code' ? await drive.signIn($('code').value) : await drive.password($('pw').value));
  } catch (err) { $('loginError').textContent = err.message; }
  $('next').disabled = false;
};
$('back').onclick = () => { $('loginError').textContent = ''; setStep('login'); };

/** In-app replacement for prompt()/confirm(). Resolves to text, true, or null. */
function ask(text, { value, ok = 'OK' } = {}) {
  const modal = $('modal'), input = $('modalInput');
  $('modalText').textContent = text; $('modalOk').textContent = ok;
  input.hidden = value === undefined; input.value = value ?? '';
  modal.returnValue = '';
  modal.showModal();
  if (!input.hidden) input.select();
  return new Promise((resolve) => modal.addEventListener('close', () =>
    resolve(modal.returnValue === 'ok' ? (input.hidden ? true : input.value) : null), { once: true }));
}
$('modalInput').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('modal').close('ok'); } };

const size = (n) => { const u = ['B', 'KB', 'MB', 'GB', 'TB']; const i = n ? Math.min(4, Math.floor(Math.log(n) / Math.log(1024))) : 0; return `${(n / 1024 ** i).toFixed(i ? 1 : 0)} ${u[i]}`; };

async function load(refresh = false) {
  const mine = ++loadNo, target = folder;
  if (target !== shown) { $('rows').replaceChildren(); shown = null; }
  $('status').textContent = 'Loading…';
  $('refresh').classList.add('spin');
  try {
    const data = await drive.list(target, refresh);
    if (mine !== loadNo) return; // the user has moved on
    render(data);
  } catch (err) {
    if (mine === loadNo) $('status').textContent = err.message;
  } finally {
    if (mine === loadNo) $('refresh').classList.remove('spin');
  }
}
function go(id) { folder = id; load(); }

async function act(fn) {
  $('status').textContent = 'Working…';
  try { await fn(); await load(); }
  catch (err) { $('status').textContent = err.message; }
}
const button = (label, onclick, glyph) => {
  const b = el('button', { onclick: (e) => { e.stopPropagation(); onclick(); } });
  if (glyph) b.append(icon(glyph));
  b.append(label);
  return b;
};
const nameCell = (kind, name, props = {}) => el('td', { className: 'name', title: name, ...props }, icon(kind, `kind ${kind}`), el('span', { textContent: name }));

function render({ trail, folders, files }) {
  const here = folder;
  const entering = shown !== here; // animate only when a folder opens, not on every reload
  shown = here;
  $('crumbs').replaceChildren(button('Saved Messages', () => go('root')),
    ...trail.flatMap((t) => ['/', button(t.name, () => go(t.id))]));
  const rows = folders.map((f) => el('tr', { className: 'folder' },
    nameCell('folder', f.name, { onclick: () => go(f.id) }),
    el('td', { textContent: '' }), el('td', { className: 'date' }),
    el('td', { className: 'actions' },
      button('Rename', async () => { const n = await ask('Rename folder', { value: f.name }); if (n) act(() => drive.renameFolder(f.id, n)); }, 'rename'),
      button('Delete', async () => { if (await ask(`Permanently delete “${f.name}” with everything inside it? This removes the Telegram channels.`, { ok: 'Delete' })) act(() => drive.deleteFolder(f.id)); }, 'delete'))));
  for (const f of files) {
    const name = nameCell(typeOf(f.name), f.name);
    if (!f.complete) name.append(el('span', { className: 'badge bad', textContent: 'incomplete' }));
    else if (f.parts > 1) name.append(el('span', { className: 'badge', textContent: `${f.parts} parts` }));
    rows.push(el('tr', {}, name,
      el('td', { textContent: size(f.size) }),
      el('td', { className: 'date', textContent: new Date(f.date * 1000).toLocaleDateString() }),
      el('td', { className: 'actions' },
        ...(f.complete ? [button('Download', () => drive.download(here, f.id, f.name).catch((e) => ($('status').textContent = e.message)), 'download')] : []),
        button('Rename', async () => { const n = await ask('Rename file', { value: f.name }); if (n) act(() => drive.renameFile(here, f.id, n)); }, 'rename'),
        button('Delete', async () => { if (await ask(`Permanently delete “${f.name}” from Telegram?`, { ok: 'Delete' })) act(() => drive.deleteFile(here, f.id)); }, 'delete'))));
  }
  if (entering) rows.forEach((r, i) => { r.classList.add('enter'); r.style.animationDelay = `${Math.min(i, 12) * 35}ms`; });
  $('rows').replaceChildren(...rows);
  $('status').textContent = rows.length ? '' : 'This folder is empty. Drop files here or press “Upload files”.';
}

$('newFolder').onclick = async () => { const here = folder; const n = await ask('New folder name', { value: '' }); if (n) act(() => drive.createFolder(here, n)); };
$('upload').onclick = () => drive.pickAndUpload(folder).catch((e) => ($('status').textContent = e.message));
$('refresh').onclick = () => load(true);
$('logout').onclick = async () => {
  if (!(await ask('Log out? Running transfers will be cancelled. Your files stay in Telegram.', { ok: 'Log out' }))) return;
  await drive.logout(); shown = null; $('rows').replaceChildren(); $('transferList').replaceChildren(); $('transfers').hidden = true; show('login'); setStep('login');
};

// dragenter/dragleave fire for every child element, so count them to know when the drag truly leaves.
let depth = 0;
const accepts = (e) => !$('app').hidden && !$('modal').open && e.dataTransfer.types.includes('Files');
const dropping = (on) => { if (!on) depth = 0; $('main').classList.toggle('drop', on); };
window.addEventListener('dragenter', (e) => {
  e.preventDefault();
  if (!accepts(e)) return;
  depth++;
  const crumb = $('crumbs').lastElementChild.textContent;
  $('dropTarget').textContent = `Files will be added to “${crumb}”`;
  dropping(true);
});
window.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = accepts(e) ? 'copy' : 'none'; });
window.addEventListener('dragleave', () => { if (depth && --depth === 0) dropping(false); });
window.addEventListener('drop', (e) => {
  e.preventDefault(); dropping(false);
  if (accepts(e) && e.dataTransfer.files.length) drive.uploadDropped(folder, [...e.dataTransfer.files]) .catch((err) => ($('status').textContent = err.message)); // a FileList cannot cross into preload, so pass an array
});

const items = new Map();
drive.onTransfer((t) => {
  let item = items.get(t.id);
  if (!item?.li.isConnected) {
    const li = el('li'), label = el('span'), bar = el('progress', { max: 1 }), cancel = button('Cancel', () => drive.cancel(t.id));
    li.append(label, bar, cancel); $('transferList').prepend(li);
    item = { li, label, bar, cancel }; items.set(t.id, item);
  }
  $('transfers').hidden = false;
  const arrow = t.kind === 'upload' ? '↑' : '↓';
  const note = { queued: 'waiting', active: `${Math.floor((t.progress || 0) * 100)}%`, done: 'done', error: t.error }[t.state];
  item.label.textContent = item.label.title = `${arrow} ${t.name} — ${note}`;
  if (t.progress !== undefined) item.bar.value = t.progress;
  if (t.state === 'done' || t.state === 'error') {
    item.cancel.hidden = true; item.li.dataset.finished = '1';
    if (t.state === 'done' && t.kind === 'upload') load();
  }
});
$('clear').onclick = () => {
  document.querySelectorAll('#transferList li[data-finished]').forEach((n) => n.remove());
  $('transfers').hidden = !$('transferList').children.length;
};

drive.resume().then(handleStep).catch((err) => { show('login'); setStep('login'); $('loginError').textContent = err.message; });
