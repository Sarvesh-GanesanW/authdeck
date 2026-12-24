/**
 * The phone saves what the person approved: a `file.pull` reply must name the offered file and
 * size, and every file name is cleaned of control, bidi and line-break characters before it is
 * shown or used.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { cleanFileName } from '../../src/transfer/words';
import { aRecord } from './fakeNative';
import { MAC, PIN, harness, id, token } from './harness';

const MB = 1000 * 1000;
const offer = { offerId: id(9), name: 'report.pdf', size: 3 * MB };
const pullReply = { transferId: id(10), token: token(2), port: 47475, spkiSha256: PIN, name: 'report.pdf', size: 3 * MB, chunkSize: 8 * MB };

async function saveWithReply(reply: typeof pullReply, offered: { offerId: string; name: string; size: number } = offer) {
  const h = harness();
  h.link.on('file.pull', () => reply);
  h.link.on('file.cancel', () => ({ port: 47475, spkiSha256: PIN }));
  await h.controller.start();
  await h.controller.offered(offered);
  await h.controller.save(offered.offerId);
  return h;
}

describe('a pull reply against its offer', () => {
  for (const [what, reply] of [
    ['another name', { ...pullReply, name: 'report.pdf.apk' }],
    ['another size', { ...pullReply, size: 3 * MB + 1 }],
  ] as const) {
    it(`with ${what} saves nothing, tells the computer to drop it, and says why`, async () => {
      const h = await saveWithReply(reply);
      assert.equal(h.native.callsOf('startDownload').length, 0);
      assert.equal(h.controller.view().rows.length, 0);
      assert.deepEqual(h.link.sentOf('file.cancel'), [{ transferId: id(10) }]);
      assert.deepEqual(h.notices, [{ tone: 'fail', title: "report.pdf wasn't saved", detail: 'MacBook sent something different from what it offered, so it wasn\'t saved.' }]);
    });
  }

  it('that matches downloads under the offer’s name and size', async () => {
    const h = await saveWithReply(pullReply);
    const [start] = h.native.callsOf('startDownload');
    assert.equal(start!.start.name, 'report.pdf');
    assert.equal(start!.start.size, 3 * MB);
    assert.deepEqual(h.link.sentOf('file.cancel'), []);
  });

  it('matches when the reply carries the same hidden characters the offer did', async () => {
    const tricky = { offerId: id(9), name: 'invoice\u202Egpj.exe', size: 3 * MB };
    const h = await saveWithReply({ ...pullReply, name: tricky.name }, tricky);
    assert.equal(h.native.callsOf('startDownload')[0]!.start.name, 'invoicegpj.exe');
  });
});

describe('file names on the phone', () => {
  it('cleanFileName drops control, bidi, format and line or paragraph separator characters', () => {
    assert.equal(cleanFileName('invoice\u202Egpj.exe'), 'invoicegpj.exe');
    assert.equal(cleanFileName('a\u200Bb\u2066c\u2069\uFEFF.txt'), 'abc.txt');
    assert.equal(cleanFileName('line\nbreak\r\t\u0000\u007F\u0085.txt'), 'linebreak.txt');
    assert.equal(cleanFileName('para\u2028graph\u2029.txt'), 'paragraph.txt');
    assert.equal(cleanFileName('Résumé 2026 (1).pdf'), 'Résumé 2026 (1).pdf');
  });

  it('cleans offered names before the Incoming sheet shows them', async () => {
    const h = harness();
    await h.controller.start();
    await h.controller.offered({ offerId: id(1), name: 'photo\u202Egnp.js', size: 1 });
    assert.equal(h.controller.view().incoming[0]!.name, 'photognp.js');
  });

  it('cleans shared files, native’s records and the names sent and shown for uploads', async () => {
    const h = harness({ saved: { owners: { [id(5)]: { agentId: MAC.agentId } } } });
    h.native.records = [aRecord({ transferId: id(5), name: 'old\u2028name.txt' })];
    h.native.sharedWaiting = [{ uri: 'content://1', name: 'shared\u202Efdp.exe', size: 1, mimeType: null }];
    h.link.on('file.token', (p) => ({ transferId: p.transferId, token: token(5), port: 47475, spkiSha256: PIN }));
    h.link.on('file.offer', (p) => ({ transferId: id(6), token: token(6), port: 47475, spkiSha256: PIN, name: `${p.name}\u200F`, size: p.size, chunkSize: MB }));
    await h.controller.start();
    assert.equal(h.controller.view().rows[0]!.name, 'oldname.txt');
    assert.equal(h.controller.view().shared[0]!.name, 'sharedfdp.exe');

    await h.controller.send([{ uri: 'content://2', name: 'up\u0007load.txt', size: 1 }]);
    assert.deepEqual(h.link.sentOf('file.offer'), [{ name: 'upload.txt', size: 1 }]);
    assert.equal(h.native.callsOf('startUpload')[0]!.start.name, 'upload.txt');
    assert.equal(h.controller.view().rows[0]!.name, 'upload.txt');
  });
});
