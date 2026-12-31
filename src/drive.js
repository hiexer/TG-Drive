'use strict';
// Storage model (no database: everything needed is stored in Telegram itself)
//  - root folder  = Saved Messages
//  - folder       = private channel; its description records the parent folder
//  - file         = 1..n documents; each caption records which file/part it is
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const TAG = 'tgdrive:v1 ';
const CHUNK = 512 * 1024;
const PART_SIZE = 4000 * CHUNK;      // 2,097,152,000 bytes: the non-Premium per-file cap
const BIG_FILE = 10 * 1024 * 1024;   // above this Telegram requires the "big file" upload calls
const WORKERS = 4;

const caption = (m) => TAG + JSON.stringify(m);
function parseCaption(text) {
  if (!text || !text.startsWith(TAG)) return null;
  try {
    const m = JSON.parse(text.slice(TAG.length));
    return m && typeof m.id === 'string' && typeof m.n === 'string' ? m : null;
  } catch { return null; }
}

function checkAbort(signal) { if (signal?.aborted) throw new Error('Cancelled'); }

/** Runs job(i) for i in [0,count) with a few in flight; stops at the first error. */
async function pool(count, job) {
  let next = 0, failed = null;
  const worker = async () => {
    while (!failed && next < count) {
      const i = next++;
      try { await job(i); } catch (e) { failed = failed || e; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(WORKERS, count) }, worker));
  if (failed) throw failed;
}

class Drive {
  constructor(backend, { partSize = PART_SIZE, chunk = CHUNK, bigFile = BIG_FILE } = {}) {
    Object.assign(this, { backend, partSize, chunk, bigFile });
  }

  // Scanning the chat list is rate-limited by Telegram, so it is cached until something changes.
  async folders(refresh = false) {
    if (this.cache && !refresh) return this.cache;
    const all = await this.backend.listChannels();
    const ids = new Set(all.map((c) => c.id));
    const out = [];
    for (const c of all) {
      const m = /^tgdrive:v1 parent=(\w+)/.exec(c.about || '');
      if (!m) continue;
      // A folder whose parent was removed by hand in Telegram reappears at the top level.
      const parent = m[1] !== 'root' && ids.has(m[1]) ? m[1] : 'root';
      out.push({ id: c.id, name: c.title, parent });
    }
    return (this.cache = out);
  }

  async files(folder) {
    const groups = new Map();
    for (const msg of await this.backend.listDocuments(folder)) {
      const m = parseCaption(msg.caption);
      if (!m) continue;
      let f = groups.get(m.id);
      if (!f) groups.set(m.id, (f = { id: m.id, name: m.n, size: m.s, total: m.t, date: msg.date, parts: new Map(), messageIds: [] }));
      f.messageIds.push(msg.id);
      f.parts.set(m.p, { messageId: msg.id, size: msg.size, meta: m });
      if (m.p === 0) f.name = m.n;
    }
    return [...groups.values()].map((f) => ({ ...f, complete: f.parts.size === f.total }));
  }

  async list(folder, refresh = false) {
    const folders = await this.folders(refresh);
    const trail = [];
    const seen = new Set();
    for (let id = folder; id !== 'root' && !seen.has(id);) {
      seen.add(id);
      const f = folders.find((x) => x.id === id);
      if (!f) throw new Error('This folder no longer exists');
      trail.unshift({ id: f.id, name: f.name });
      id = f.parent;
    }
    const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true });
    return {
      trail,
      folders: folders.filter((f) => f.parent === folder).sort(byName),
      files: (await this.files(folder))
        .map((f) => ({ id: f.id, name: f.name, size: f.size, date: f.date, parts: f.total, complete: f.complete }))
        .sort(byName),
    };
  }

  cleanName(name) {
    const n = String(name || '').trim();
    if (!n) throw new Error('Name cannot be empty');
    if ([...n].length > 128) throw new Error('Name is too long (128 characters maximum)');
    return n;
  }

  async createFolder(parent, name) {
    const id = await this.backend.createChannel(this.cleanName(name), `tgdrive:v1 parent=${parent}`);
    this.cache = null;
    return id;
  }

  async renameFolder(id, name) { await this.backend.renameChannel(id, this.cleanName(name)); this.cache = null; }

  async deleteFolder(id) {
    const folders = await this.folders(true);
    const doomed = [];
    const visit = (x) => {
      if (doomed.includes(x)) return;
      folders.filter((f) => f.parent === x).forEach((f) => visit(f.id));
      doomed.push(x); // children first, so an interruption never orphans them
    };
    visit(id);
    try {
      for (const x of doomed) await this.backend.deleteChannel(x);
    } finally {
      this.cache = null;
    }
  }

  async find(folder, fileId) {
    const f = (await this.files(folder)).find((x) => x.id === fileId);
    if (!f) throw new Error('File not found. Press Refresh.');
    return f;
  }

  async deleteFile(folder, fileId) {
    await this.backend.deleteMessages(folder, (await this.find(folder, fileId)).messageIds);
  }

  async renameFile(folder, fileId, name) {
    const n = this.cleanName(name);
    const f = await this.find(folder, fileId);
    // Part 0 decides the shown name, so editing it first makes the rename take effect at once.
    for (const [, part] of [...f.parts].sort((a, b) => a[0] - b[0])) {
      await this.backend.editCaption(folder, part.messageId, caption({ ...part.meta, n }));
    }
  }

  async upload(folder, filePath, { onProgress = () => {}, signal } = {}) {
    const stat = await fs.promises.stat(filePath);
    if (!stat.isFile()) throw new Error('Only files can be uploaded. Use "New folder" for folders.');
    if (stat.size === 0) throw new Error('Telegram cannot store empty files');
    const name = path.basename(filePath);
    const total = Math.ceil(stat.size / this.partSize);
    const id = crypto.randomUUID();
    const sent = [];
    let done = 0;
    const handle = await fs.promises.open(filePath, 'r');
    try {
      for (let p = 0; p < total; p++) {
        const start = p * this.partSize;
        const length = Math.min(this.partSize, stat.size - start);
        const chunks = Math.ceil(length / this.chunk);
        const big = length > this.bigFile;
        const uploadId = this.backend.newUploadId();
        await pool(chunks, async (i) => {
          checkAbort(signal);
          const buf = Buffer.alloc(Math.min(this.chunk, length - i * this.chunk));
          const { bytesRead } = await handle.read(buf, 0, buf.length, start + i * this.chunk);
          if (bytesRead !== buf.length) throw new Error('The file changed while it was being uploaded');
          await this.backend.savePart({ uploadId, index: i, count: chunks, big, bytes: buf });
          done += buf.length;
          onProgress(done, stat.size);
        });
        checkAbort(signal);
        const fileName = total > 1 ? `${name}.part${String(p + 1).padStart(3, '0')}` : name;
        sent.push(await this.backend.sendDocument(folder, {
          uploadId, count: chunks, big, fileName,
          caption: caption({ id, n: name, s: stat.size, p, t: total }),
        }));
      }
      const after = await handle.stat();
      if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) throw new Error('The file changed while it was being uploaded');
    } catch (e) {
      if (sent.length) await this.backend.deleteMessages(folder, sent).catch(() => {});
      throw e;
    } finally {
      await handle.close();
    }
    return id;
  }

  async download(folder, fileId, destination, { onProgress = () => {}, signal } = {}) {
    const f = await this.find(folder, fileId);
    if (!f.complete) throw new Error('This file is incomplete: some parts are missing in Telegram');
    const parts = [...f.parts.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]);
    if (parts.reduce((n, p) => n + p.size, 0) !== f.size) throw new Error('Part sizes do not match the original file');
    const temp = `${destination}.${crypto.randomBytes(4).toString('hex')}.tgpart`;
    const handle = await fs.promises.open(temp, 'wx');
    let done = 0, start = 0;
    try {
      for (const part of parts) {
        const reader = await this.backend.openDocument(folder, part.messageId);
        const base = start;
        await pool(Math.ceil(part.size / this.chunk), async (i) => {
          checkAbort(signal);
          const offset = i * this.chunk;
          const bytes = await reader.read(offset, this.chunk);
          if (bytes.length !== Math.min(this.chunk, part.size - offset)) throw new Error('Telegram returned incomplete data');
          await handle.write(bytes, 0, bytes.length, base + offset);
          done += bytes.length;
          onProgress(done, f.size);
        });
        start += part.size;
      }
      await handle.close();
      await fs.promises.rename(temp, destination);
    } catch (e) {
      await handle.close().catch(() => {});
      await fs.promises.rm(temp, { force: true });
      throw e;
    }
  }
}

module.exports = { Drive, PART_SIZE, CHUNK, parseCaption };
