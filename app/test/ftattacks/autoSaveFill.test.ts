/**
 * PoC: with "Save files from <computer> without asking" on, a hostile (or compromised) paired
 * computer can fill the phone's storage.
 *
 * controller.ts offered() used to pull every file.offered event with a new offerId at once, with no
 * cap on how many run together and no sum of their sizes. Each native download then checked free
 * space alone and ignored the bytes the other downloads still owe (Android DownloadSaver.kt
 * `free < size + 256 MiB`; iOS TransferJob.swift `size - bytesDone + 64 MiB`), and the target is
 * sparse until written. So N offers of (free − reserve) bytes each all passed and together wrote N
 * times the free space. "Save all" on the incoming sheet did the same without auto-save.
 *
 * Now: at most MAX_RUNNING_TRANSFERS run at once (the rest queue), auto-save asks about a file over
 * AUTO_SAVE_MAX_FILE_BYTES or past AUTO_SAVE_MAX_WINDOW_BYTES from one computer in
 * AUTO_SAVE_WINDOW_MS, and native counts what the open downloads still owe.
 *
 * Numbers changed from the first PoC (50 offers of 20 GB): 20 GB is over the per-file limit, so
 * that case is now "nothing starts, all are asked"; the flood is also tried with 3 GB files, the
 * largest auto-save takes, against the same 25 GB phone.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { AUTO_SAVE_MAX_FILE_BYTES, AUTO_SAVE_WINDOW_MS, MAX_RUNNING_TRANSFERS } from '../../src/transfer/controller';
import { MAC, PIN, harness, id, settle, token } from '../transfer/harness';

const GB = 1000 ** 3;
const PHONE_FREE = 25 * GB;
const OFFERS = 50;

function hostile(size: number, clock = () => 0) {
  const h = harness({ saved: { autoSave: [MAC.agentId] }, now: clock });
  let n = 0;
  // The reply names the offered file (offer i is junk<i>.bin): the phone refuses a pull that differs from its offer.
  h.link.on('file.pull', (p) => ({ transferId: id(1000 + ++n), token: token(n), port: 47475, spkiSha256: PIN, name: `junk${parseInt(p.offerId, 16)}.bin`, size, chunkSize: 16 * 1024 * 1024 }));
  return h;
}

const promised = (h: ReturnType<typeof hostile>) => h.native.callsOf('startDownload').reduce((sum, call) => sum + call.start.size, 0);

describe('auto-save from a hostile computer', () => {
  it('saves no file over the auto-save limit without asking', async () => {
    const h = hostile(20 * GB);
    await h.controller.start();
    for (let i = 1; i <= OFFERS; i++) await h.controller.offered({ offerId: id(i), name: `junk${i}.bin`, size: 20 * GB });

    assert.equal(h.native.callsOf('startDownload').length, 0);
    assert.equal(h.controller.view().incoming.length, OFFERS, 'every one waits for the person');
  });

  it('never hands native more downloads at once than the cap, nor more bytes than the phone has', async () => {
    const size = 3 * GB;
    assert.ok(size <= AUTO_SAVE_MAX_FILE_BYTES);
    const h = hostile(size);
    await h.controller.start();
    for (let i = 1; i <= OFFERS; i++) await h.controller.offered({ offerId: id(i), name: `junk${i}.bin`, size });

    const started = h.native.callsOf('startDownload');
    console.log(`downloads started without a tap: ${started.length}, bytes promised together: ${promised(h) / GB} GB`);
    assert.ok(started.length <= MAX_RUNNING_TRANSFERS);
    assert.ok(promised(h) <= PHONE_FREE, `${promised(h) / GB} GB of downloads started at once on a phone with 25 GB free`);
    assert.ok(h.controller.view().incoming.length > 0, 'past the 10-minute budget the rest are asked about');
  });

  it('keeps asking past the budget even as downloads finish, until the window has passed', async () => {
    let now = 0;
    const size = 3 * GB;
    const h = hostile(size, () => now);
    await h.controller.start();
    for (let i = 1; i <= OFFERS; i++) await h.controller.offered({ offerId: id(i), name: `junk${i}.bin`, size });
    for (const call of h.native.callsOf('startDownload')) h.native.emit('onDone', { transferId: call.start.transferId, size });
    await settle();
    const savedSilently = h.native.callsOf('startDownload').length;
    assert.ok(savedSilently * size <= PHONE_FREE);

    now += AUTO_SAVE_WINDOW_MS + 1;
    await h.controller.offered({ offerId: id(OFFERS + 1), name: `junk${OFFERS + 1}.bin`, size });
    assert.equal(h.native.callsOf('startDownload').length, savedSilently + 1, 'a new window saves again');
  });
});
