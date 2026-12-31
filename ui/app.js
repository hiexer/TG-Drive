'use strict';
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => { const n = Object.assign(document.createElement(tag), props); n.append(...children); return n; };
let folder = 'root';
let step = 'login';
let loadNo = 0;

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
  $('status').textContent = 'Loading…'; $('rows').replaceChildren();
  try {
    const data = await drive.list(target, refresh);
    if (mine !== loadNo) return; // the user has moved on
    render(data);
  } catch (err) {
    if (mine === loadNo) $('status').textContent = err.message;
  }
}
function go(id) { folder = id; load(); }

async function act(fn) {
  $('status').textContent = 'Working…';
  try { await fn(); await load(); }
  catch (err) { $('status').textContent = err.message; }
}
const button = (label, onclick) => el('button', { textContent: label, onclick: (e) => { e.stopPropagation(); onclick(); } });

function render({ trail, folders, files }) {
  const here = folder;
  $('crumbs').replaceChildren(button('Saved Messages', () => go('root')),
    ...trail.flatMap((t) => ['/', button(t.name, () => go(t.id))]));
  const rows = folders.map((f) => el('tr', { className: 'folder' },
    el('td', { className: 'name', textContent: `📁 ${f.name}`, title: f.name, onclick: () => go(f.id) }),
    el('td', { textContent: '' }), el('td', { className: 'date' }),
    el('td', { className: 'actions' },
      button('Rename', async () => { const n = await ask('Rename folder', { value: f.name }); if (n) act(() => drive.renameFolder(f.id, n)); }),
      button('Delete', async () => { if (await ask(`Permanently delete “${f.name}” with everything inside it? This removes the Telegram channels.`, { ok: 'Delete' })) act(() => drive.deleteFolder(f.id)); }))));
  for (const f of files) {
    const name = el('td', { className: 'name', textContent: `📄 ${f.name}`, title: f.name });
    if (!f.complete) name.append(el('span', { className: 'badge bad', textContent: 'incomplete' }));
    else if (f.parts > 1) name.append(el('span', { className: 'badge', textContent: `${f.parts} parts` }));
    rows.push(el('tr', {}, name,
      el('td', { textContent: size(f.size) }),
      el('td', { className: 'date', textContent: new Date(f.date * 1000).toLocaleDateString() }),
      el('td', { className: 'actions' },
        ...(f.complete ? [button('Download', () => drive.download(here, f.id, f.name).catch((e) => ($('status').textContent = e.message)))] : []),
        button('Rename', async () => { const n = await ask('Rename file', { value: f.name }); if (n) act(() => drive.renameFile(here, f.id, n)); }),
        button('Delete', async () => { if (await ask(`Permanently delete “${f.name}” from Telegram?`, { ok: 'Delete' })) act(() => drive.deleteFile(here, f.id)); }))));
  }
  $('rows').replaceChildren(...rows);
  $('status').textContent = rows.length ? '' : 'This folder is empty. Drop files here or press “Upload files”.';
}

$('newFolder').onclick = async () => { const here = folder; const n = await ask('New folder name', { value: '' }); if (n) act(() => drive.createFolder(here, n)); };
$('upload').onclick = () => drive.pickAndUpload(folder).catch((e) => ($('status').textContent = e.message));
$('refresh').onclick = () => load(true);
$('logout').onclick = async () => {
  if (!(await ask('Log out? Running transfers will be cancelled. Your files stay in Telegram.', { ok: 'Log out' }))) return;
  await drive.logout(); $('transferList').replaceChildren(); $('transfers').hidden = true; show('login'); setStep('login');
};

const main = $('main');
window.addEventListener('dragover', (e) => { e.preventDefault(); if (!$('app').hidden) main.classList.add('drop'); });
window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) main.classList.remove('drop'); });
window.addEventListener('drop', (e) => {
  e.preventDefault(); main.classList.remove('drop');
  if (!$('app').hidden && e.dataTransfer.files.length) drive.uploadDropped(folder, e.dataTransfer.files).catch((err) => ($('status').textContent = err.message));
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
