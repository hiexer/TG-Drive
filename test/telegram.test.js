'use strict';
// Runs every Telegram request through GramJS's real serializer, so wrong field names or types fail here.
const test = require('node:test');
const assert = require('node:assert');
const bigInt = require('big-integer');
const { TelegramBackend, Api } = require('../src/telegram');

test('all requests serialize and responses are read correctly', async () => {
  const sent = [];
  const channel = { className: 'Channel', id: bigInt('1234567890123'), accessHash: bigInt('-987654321'), creator: true, broadcast: true, title: 'Docs' };
  const serialize = async (r) => {
    await r.resolve({ getInputEntity: async (x) => x }, { getInputPeer: (x) => x, getInputChannel: (x) => x, getInputMedia: (x) => x, getInputMessage: (x) => x });
    r.getBytes(); sent.push(r.className);
  };
  const doc = { id: bigInt(5), accessHash: bigInt(6), fileReference: Buffer.from('r'), dcId: 2, size: bigInt(3) };
  const client = {
    async invoke(r) {
      await serialize(r);
      if (r.className === 'channels.GetFullChannel') return { fullChat: { about: 'tgdrive:v1 parent=root' } };
      if (r.className === 'channels.CreateChannel') return { chats: [{ ...channel, id: bigInt(55) }] };
      if (r.className === 'messages.SendMedia') return { updates: [{ className: 'UpdateMessageID', id: 42 }] };
      return true;
    },
    async *iterDialogs() { yield { entity: channel }; yield { entity: { ...channel, id: bigInt(2), creator: false } }; },
    async *iterMessages() { yield { id: 1, message: 'c', date: 9, media: { document: doc } }; yield { id: 2, message: 'text' }; },
    async getMessages() { return [{ media: { document: doc } }]; },
    async deleteMessages() {},
    async getSender() { return {}; },
    async invokeWithSender(r) { await serialize(r); return { bytes: Buffer.from('abc') }; },
  };
  const b = new TelegramBackend(client, null);
  assert.deepEqual(await b.listChannels(), [{ id: '1234567890123', title: 'Docs', about: 'tgdrive:v1 parent=root' }]);
  assert.equal(await b.createChannel('New', 'tgdrive:v1 parent=root'), '55');
  await b.renameChannel('55', 'x');
  for (const big of [true, false]) {
    const uploadId = b.newUploadId();
    await b.savePart({ uploadId, index: 0, count: 1, big, bytes: Buffer.from('abc') });
    for (const folder of ['root', '55']) assert.equal(await b.sendDocument(folder, { uploadId, count: 1, big, fileName: 'a', caption: 'c' }), 42);
  }
  await b.editCaption('55', 42, 'new');
  assert.equal((await b.listDocuments('root')).length, 1);
  assert.equal((await (await b.openDocument('root', 1)).read(0, 524288)).toString(), 'abc');
  await b.deleteMessages('root', [1]);
  await b.deleteChannel('55');
  assert.ok(sent.includes('upload.GetFile') && sent.includes('channels.DeleteChannel'));
});
