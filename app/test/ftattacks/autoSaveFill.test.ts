/**
 * PoC: with "Save files from <computer> without asking" on, a hostile (or compromised) paired
 * computer can fill the phone's storage.
 *
 * controller.ts offered(): every file.offered event with a new offerId is pulled at once, with no
 * cap on how many run together and no sum of their sizes. Each native download then checks free
 * space alone and ignores the bytes the other downloads still owe (Android DownloadSaver.kt:36-44
 * `free < size + 256 MiB`; iOS TransferJob.swift:276-283 `size - bytesDone + 64 MiB`), and the
 * target is sparse until written (iOS ftruncate, TransferJob.swift:240-243; Android MediaStore
 * pending item). So N offers of (free − reserve) bytes each all pass and together write N times
 * the free space. The agent solved the same problem for uploads (space.ts promisedBytes); the
 * phone did not. "Save all" on the incoming sheet does the same without auto-save.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { MAC, PIN, harness, id, token } from '../transfer/harness';

const GB = 1000 ** 3;

describe('auto-save from a hostile computer', () => {
  it('never hands native more downloads at once than the phone has room for (fails while every offer is pulled)', async () => {
    const h = harness({ saved: { autoSave: [MAC.agentId] } });
    let n = 0;
    h.link.on('file.pull', () => ({ transferId: id(1000 + ++n), token: token(n), port: 47475, spkiSha256: PIN, name: `junk${n}.bin`, size: 20 * GB, chunkSize: 16 * 1024 * 1024 }));
    await h.controller.start();

    // Phone has, say, 25 GB free: each 20 GB file alone passes the native 256 MiB / 64 MiB reserve check.
    const offers = 50;
    for (let i = 1; i <= offers; i++) await h.controller.offered({ offerId: id(i), name: `junk${i}.bin`, size: 20 * GB });

    const started = h.native.callsOf('startDownload');
    const bytes = started.reduce((sum, call) => sum + (call.start as { size: number }).size, 0);
    console.log(`downloads started without a tap: ${started.length}, bytes promised together: ${bytes / GB} GB`);
    assert.ok(bytes <= 25 * GB, `${bytes / GB} GB of downloads started at once on a phone with 25 GB free`);
  });
});
