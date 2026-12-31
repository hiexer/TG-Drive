'use strict';
const fs = require('fs');
const bigInt = require('big-integer');
const { TelegramClient, Api } = require('telegram');
const { StringSession } = require('telegram/sessions');
const { LogLevel } = require('telegram/extensions/Logger');

const randomLong = () => {
  const b = require('crypto').randomBytes(8).toString('hex');
  return bigInt(b, 16).minus(bigInt.one.shiftLeft(63));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Retries requests that are safe to repeat (chunk transfers). */
async function retry(fn, attempts = 5) {
  for (let i = 1; ; i++) {
    try { return await fn(); } catch (e) {
      const permanent = e.code >= 400 && e.code < 500 && !e.seconds;
      if (permanent || i >= attempts || e.seconds > 900) throw e;
      await sleep((e.seconds || i * 2) * 1000);
    }
  }
}

function createClient(apiId, apiHash, session = '') {
  const client = new TelegramClient(new StringSession(session), apiId, apiHash, {
    connectionRetries: 5,
    deviceModel: 'TG Drive',
    appVersion: '1.0.0',
  });
  client.floodSleepThreshold = 300;
  client.setLogLevel(LogLevel.ERROR);
  return client;
}

/** Everything Drive needs from Telegram. Folder "root" is Saved Messages. */
class TelegramBackend {
  constructor(client, cacheFile) {
    this.client = client;
    this.cacheFile = cacheFile;
    this.channels = new Map(); // id -> InputChannel data
    this.about = {};
    try { this.about = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch { /* first run */ }
  }

  saveCache() {
    if (this.cacheFile) fs.writeFileSync(this.cacheFile, JSON.stringify(this.about), { mode: 0o600 });
  }

  input(id) {
    const hash = this.channels.get(id);
    if (!hash) throw new Error('This folder no longer exists');
    return new Api.InputChannel({ channelId: bigInt(id), accessHash: hash });
  }

  peer(folder) {
    if (folder === 'root') return new Api.InputPeerSelf();
    const c = this.input(folder);
    return new Api.InputPeerChannel({ channelId: c.channelId, accessHash: c.accessHash });
  }

  async listChannels() {
    const found = new Map();
    for (const archived of [false, true]) { // users may archive folder channels
      for await (const d of this.client.iterDialogs({ archived })) {
        const c = d.entity;
        if (c?.className === 'Channel' && c.creator && c.broadcast && !c.username && !c.left) found.set(String(c.id), c);
      }
    }
    this.channels = new Map([...found].map(([id, c]) => [id, c.accessHash]));
    const out = [];
    for (const [id, c] of found) {
      // The description never changes after creation, so it is fetched once per channel.
      if (this.about[id] === undefined) {
        const full = await this.client.invoke(new Api.channels.GetFullChannel({ channel: this.input(id) }));
        this.about[id] = full.fullChat.about || '';
        this.saveCache();
      }
      out.push({ id, title: c.title, about: this.about[id] });
    }
    return out;
  }

  async createChannel(title, about) {
    const res = await this.client.invoke(new Api.channels.CreateChannel({ title, about, broadcast: true }));
    const c = res.chats[0];
    const id = String(c.id);
    this.channels.set(id, c.accessHash);
    this.about[id] = about;
    this.saveCache();
    return id;
  }

  async renameChannel(id, title) {
    await this.client.invoke(new Api.channels.EditTitle({ channel: this.input(id), title }));
  }

  async deleteChannel(id) {
    await this.client.invoke(new Api.channels.DeleteChannel({ channel: this.input(id) }));
    this.channels.delete(id);
    delete this.about[id];
    this.saveCache();
  }

  async listDocuments(folder) {
    const out = [];
    for await (const m of this.client.iterMessages(this.peer(folder), {})) {
      const doc = m.media?.document;
      if (doc) out.push({ id: m.id, caption: m.message, size: Number(doc.size), date: m.date });
    }
    return out;
  }

  newUploadId() { return randomLong(); }

  async savePart({ uploadId, index, count, big, bytes }) {
    const request = big
      ? new Api.upload.SaveBigFilePart({ fileId: uploadId, filePart: index, fileTotalParts: count, bytes })
      : new Api.upload.SaveFilePart({ fileId: uploadId, filePart: index, bytes });
    await retry(() => this.client.invoke(request));
  }

  async sendDocument(folder, { uploadId, count, big, fileName, caption }) {
    const file = big
      ? new Api.InputFileBig({ id: uploadId, parts: count, name: fileName })
      : new Api.InputFile({ id: uploadId, parts: count, name: fileName, md5Checksum: '' });
    const res = await this.client.invoke(new Api.messages.SendMedia({
      peer: this.peer(folder),
      media: new Api.InputMediaUploadedDocument({
        file,
        mimeType: 'application/octet-stream',
        forceFile: true,
        attributes: [new Api.DocumentAttributeFilename({ fileName })],
      }),
      message: caption,
      randomId: randomLong(),
    }));
    const update = res.updates?.find((u) => u.className === 'UpdateMessageID');
    if (!update) throw new Error('Telegram did not confirm the upload');
    return update.id;
  }

  async editCaption(folder, id, caption) {
    await this.client.invoke(new Api.messages.EditMessage({ peer: this.peer(folder), id, message: caption }));
  }

  async deleteMessages(folder, ids) {
    for (let i = 0; i < ids.length; i += 100) {
      await this.client.deleteMessages(this.peer(folder), ids.slice(i, i + 100), { revoke: true });
    }
  }

  async openDocument(folder, messageId) {
    const fetch = async () => {
      const [m] = await this.client.getMessages(this.peer(folder), { ids: [messageId] });
      const doc = m?.media?.document;
      if (!doc) throw new Error('A part of this file was deleted from Telegram');
      return doc;
    };
    let doc = await fetch();
    let dc = doc.dcId;
    return {
      read: (offset, limit) => retry(async () => {
        const used = doc;
        const request = new Api.upload.GetFile({
          location: new Api.InputDocumentFileLocation({
            id: used.id, accessHash: used.accessHash, fileReference: used.fileReference, thumbSize: '',
          }),
          offset: bigInt(offset),
          limit,
        });
        try {
          const sender = await this.client.getSender(dc);
          return (await this.client.invokeWithSender(request, sender)).bytes;
        } catch (e) {
          // Long downloads outlive the file reference; a moved file names its new data centre.
          if (String(e.errorMessage).startsWith('FILE_REFERENCE')) { if (doc === used) doc = await fetch(); }
          else if (e.newDc) dc = e.newDc;
          else throw e;
          const again = new Error('retry'); again.seconds = 1; throw again;
        }
      }),
    };
  }
}

module.exports = { TelegramBackend, createClient, Api };
