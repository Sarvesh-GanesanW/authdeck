/** The photo library hands over copies: each goes once its file has arrived or nobody wants it sent any more, and never before. */
import '../native';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { aRecord, FakeTransferModule } from './fakeNative';
import { harness, id, LinkError, MAC, PIN, ScriptedLink, settle, token } from './harness';

const photo = (n: number) => ({ uri: `file:///cache/ImagePicker/${n}.jpg`, name: `${n}.jpg`, size: 100 });
const uris = (...ns: number[]) => ns.map((n) => photo(n).uri);

function takesEvery(): ScriptedLink {
  let n = 0;
  return new ScriptedLink()
    .on('file.offer', ({ name, size }) => ({ transferId: id(++n), token: token(n), port: 47475, spkiSha256: PIN, chunkSize: 16 << 20, name, size }))
    .on('file.cancel', () => ({ port: 47475, spkiSha256: PIN }));
}

function sending(link = takesEvery()) {
  const gone: string[] = [];
  const h = harness({ link, letGo: (files) => gone.push(...files.map((file) => file.uri)) });
  const arrives = (n: number) => h.native.emit('onDone', { transferId: id(n), size: 100, savedName: 'x' });
  return { ...h, gone, arrives };
}

describe('the copies of chosen photos', () => {
  it('go one by one as their files arrive', async () => {
    const { controller, gone, arrives } = sending();
    await controller.start();
    await controller.send([photo(1), photo(2)]);
    assert.deepEqual(gone, []);
    arrives(1);
    assert.deepEqual(gone, uris(1));
    arrives(2);
    assert.deepEqual(gone, uris(1, 2));
  });

  it('stay while a file waits, is on its way or can be tried again', async () => {
    const link = takesEvery();
    const { controller, native, gone } = sending(link);
    await controller.start();
    await controller.send([photo(1), photo(2), photo(3), photo(4)]);
    native.emit('onFailed', { transferId: id(1), code: 'unreachable', message: '' });
    native.emit('onPaused', { transferId: id(2), reason: 'network' });
    link.on('file.offer', () => {
      throw new LinkError('failed', 'The computer could not read or write the file.');
    });
    await controller.send([photo(5)]);
    await settle();
    assert.deepEqual(controller.view().unsent.map((file) => file.name), ['5.jpg']);
    assert.deepEqual(gone, []);
  });

  it('go when the person cancels or removes the file, wherever it stands', async () => {
    const link = takesEvery();
    const { controller, native, gone } = sending(link);
    await controller.start();
    await controller.send([photo(1), photo(2), photo(3), photo(4)]);
    controller.cancelQueuedSend(controller.view().queuedSends[0]!.sendId);
    assert.deepEqual(gone, uris(4));

    await controller.cancel(id(1));
    native.emit('onCancelled', { transferId: id(1) });
    assert.deepEqual(gone, uris(4, 1));

    native.emit('onFailed', { transferId: id(2), code: 'disk_full', message: '' });
    await controller.remove(id(2));
    assert.deepEqual(gone, uris(4, 1, 2));

    link.on('file.offer', () => {
      throw new LinkError('failed', 'The computer could not read or write the file.');
    });
    await controller.send([photo(5)]);
    await controller.removeStopped();
    assert.deepEqual(gone, uris(4, 1, 2, 5));
  });

  it('go with the computer they were for, once the person forgets it', async () => {
    const { controller, native, gone } = sending();
    await controller.start();
    await controller.send([photo(1), photo(2), photo(3), photo(4)]);
    native.emit('onDone', { transferId: id(1), size: 100, savedName: 'x' });
    await settle();
    await controller.forgetComputer(MAC.agentId);
    assert.deepEqual([...new Set(gone)].sort(), uris(1, 2, 3, 4));
  });

  it('stay for a file that is sent afresh because the computer lost its transfer', async () => {
    const link = takesEvery().on('file.token', () => {
      throw new LinkError('not_found', 'gone');
    });
    const { controller, native, gone, arrives } = sending(link);
    await controller.start();
    await controller.send([photo(1)]);
    native.emit('onFailed', { transferId: id(1), code: 'transfer_unknown', message: '' });
    await controller.retry(id(1));
    assert.equal(native.callsOf('startUpload').length, 2);
    assert.deepEqual(gone, []);
    arrives(2);
    assert.deepEqual(gone, uris(1));
  });

  it('go at the next start when their files arrived while the app was closed', async () => {
    const native = new FakeTransferModule();
    native.records = [aRecord({ transferId: id(1), state: 'done' }), aRecord({ transferId: id(2), state: 'failed' })];
    const gone: string[] = [];
    const owners = Object.fromEntries([1, 2].map((n) => [id(n), { agentId: MAC.agentId, sourceUri: photo(n).uri }]));
    const { controller } = harness({ native, link: takesEvery(), saved: { owners }, letGo: (files) => gone.push(...files.map((file) => file.uri)) });
    await controller.start();
    assert.deepEqual(gone, uris(1));
  });
});
