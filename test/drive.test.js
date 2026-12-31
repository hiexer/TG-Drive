'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const { Drive, PART_SIZE, parseCaption } = require('../src/drive');

/** In-memory stand-in for Telegram. */
class Fake {
  constructor() { this.chats = new Map([['root', []]]); this.channels = new Map(); this.uploads = new Map(); this.next = 1; this.failSend = 0; }
  async listChannels() { return [...this.channels].map(([id, c]) => ({ id, ...c })); }
  async createChannel(title, about) { const id = String(this.next++); this.channels.set(id, { title, about }); this.chats.set(id, []); return id; }
  async renameChannel(id, title) { this.channels.get(id).title = title; }
  async deleteChannel(id) { this.channels.delete(id); this.chats.delete(id); }
  async listDocuments(f) { return [...this.chats.get(f)].reverse().map((m) => ({ ...m, size: m.data.length, date: 1 })); }
  newUploadId() { return String(this.next++); }
  async savePart({ uploadId, index, bytes }) { if (!this.uploads.has(uploadId)) this.uploads.set(uploadId, []); this.uploads.get(uploadId)[index] = Buffer.from(bytes); }
  async sendDocument(f, { uploadId, count, caption }) {
    if (this.failSend && --this.failSend === 0) throw new Error('network down');
    const chunks = this.uploads.get(uploadId); assert.equal(chunks.length, count);
    const id = this.next++; this.chats.get(f).push({ id, caption, data: Buffer.concat(chunks) }); return id;
  }
  async editCaption(f, id, caption) { this.chats.get(f).find((m) => m.id === id).caption = caption; }
  async deleteMessages(f, ids) { this.chats.set(f, this.chats.get(f).filter((m) => !ids.includes(m.id))); }
  async openDocument(f, id) { const m = this.chats.get(f).find((x) => x.id === id); return { read: async (o, l) => m.data.subarray(o, o + l) }; }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tgd-'));
const make = (name, n) => { const p = path.join(tmp, name); fs.writeFileSync(p, crypto.randomBytes(n)); return p; };
const setup = () => { const tg = new Fake(); return { tg, d: new Drive(tg, { partSize: 1000, chunk: 128, bigFile: 512 }) }; };

test('part size is the non-Premium limit', () => assert.equal(PART_SIZE, 2097152000));

test('split file shows as one entry and downloads byte-identical', async () => {
  for (const n of [1, 999, 1000, 1001, 3500]) {
    const { tg, d } = setup();
    const src = make(`f${n}`, n);
    const id = await d.upload('root', src);
    assert.equal(tg.chats.get('root').length, Math.ceil(n / 1000));
    const { files } = await d.list('root');
    assert.deepEqual(files.map((f) => [f.name, f.size, f.complete]), [[`f${n}`, n, true]]);
    const out = path.join(tmp, `out${n}`);
    await d.download('root', id, out);
    assert.ok(fs.readFileSync(out).equals(fs.readFileSync(src)));
  }
});

test('failed or cancelled upload leaves nothing behind', async () => {
  const { tg, d } = setup();
  tg.failSend = 3;
  await assert.rejects(d.upload('root', make('a', 3500)), /network down/);
  assert.equal(tg.chats.get('root').length, 0);
  const c = new AbortController();
  await assert.rejects(d.upload('root', make('b', 3500), { signal: c.signal, onProgress: (done) => done > 2000 && c.abort() }), /Cancelled/);
  assert.equal(tg.chats.get('root').length, 0);
  await assert.rejects(d.upload('root', make('empty', 0)), /empty/);
});

test('missing part is reported and nothing is written', async () => {
  const { tg, d } = setup();
  const id = await d.upload('root', make('c', 2500));
  tg.chats.get('root').splice(1, 1);
  assert.equal((await d.list('root')).files[0].complete, false);
  await assert.rejects(d.download('root', id, path.join(tmp, 'never')), /incomplete/);
  assert.ok(!fs.existsSync(path.join(tmp, 'never')));
});

test('rename, delete and unrelated messages', async () => {
  const { tg, d } = setup();
  tg.chats.get('root').push({ id: 999, caption: 'holiday photo', data: Buffer.from('x') });
  const id = await d.upload('root', make('d', 2500));
  await d.renameFile('root', id, 'renamed.bin');
  assert.equal((await d.list('root')).files[0].name, 'renamed.bin');
  assert.ok(tg.chats.get('root').slice(1).every((m) => parseCaption(m.caption).n === 'renamed.bin'));
  await d.deleteFile('root', id);
  assert.deepEqual(tg.chats.get('root').map((m) => m.id), [999]);
});

test('nested folders: listing, breadcrumbs, recursive delete', async () => {
  const { tg, d } = setup();
  const a = await d.createFolder('root', 'Photos'), b = await d.createFolder(a, '2026');
  const other = await d.createFolder('root', 'Keep');
  tg.channels.set('77', { title: 'My own channel', about: 'news' }); tg.chats.set('77', []);
  await d.upload(b, make('e', 10));
  assert.deepEqual((await d.list('root')).folders.map((f) => f.name), ['Keep', 'Photos']);
  const inside = await d.list(b);
  assert.deepEqual(inside.trail.map((t) => t.name), ['Photos', '2026']);
  assert.equal(inside.files.length, 1);
  await d.deleteFolder(a);
  assert.deepEqual([...tg.channels.keys()].sort(), [other, '77'].sort());
});
