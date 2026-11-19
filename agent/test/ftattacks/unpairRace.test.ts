/**
 * PoC: a file.offer still running when its device is unpaired creates an upload after the unpair.
 *
 * service.ts deviceUnpaired() ends the device's offers and transfers that exist at that moment.
 * offerUpload() is queued (serialized) and awaits the free-space lookup and the .part creation;
 * when it resumes it adds the record and issues a token for the unpaired device. The record keeps
 * a preallocated .part and counts as promised bytes in every later space check until the
 * 10-minute unstarted sweep, so a device unpaired mid-offer still blocks other devices' uploads.
 * Who: a paired phone about to be unpaired (it queues large offers just before), or plain bad
 * timing.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, describe, it } from 'node:test';
import { REVIEW_PORTS, startRig, type Rig } from './harness';

const GIB = 1024 ** 3;
let rig: Rig | null = null;
after(async () => rig?.stop());

describe('unpairing while an offer is in flight', () => {
  it('leaves no upload, token or reservation for the unpaired device (fails while one is left)', async () => {
    let releaseFreeSpace: (bytes: number) => void = () => {};
    let lookups = 0;
    rig = await startRig(REVIEW_PORTS.unpair, {
      freeBytes: () => {
        lookups++;
        // The first lookup (the phone's offer) is slow; later ones answer at once.
        if (lookups === 1) return new Promise<number>((resolve) => (releaseFreeSpace = resolve));
        return Promise.resolve(10 * GIB);
      },
    });
    const offer = rig.files.handleLink('phone', 'file.offer', { name: 'big.bin', size: 9 * GIB });
    await new Promise((resolve) => setImmediate(resolve));
    // The person unpairs the phone in AuthDeck Agent while its offer waits on the disk.
    rig.paired.delete('phone');
    rig.files.deviceUnpaired('phone');
    releaseFreeSpace(10 * GIB);
    const reply = (await offer) as { transferId?: string; token?: string };
    const partFiles = fs.readdirSync(`${rig.receiveDir}/.authdeck-partial`);
    console.log(`offer answered after unpair with transferId=${reply.transferId !== undefined}, token=${reply.token !== undefined}; .part files left: ${partFiles.length}`);

    // Another, still paired device now tries to send 2 GiB with 10 GiB free.
    const tablet = (await rig.files.handleLink('tablet', 'file.offer', { name: 'video.mov', size: 2 * GIB })) as { refused?: string; needed?: number; free?: number };
    console.log(`tablet's 2 GiB offer with 10 GiB free: ${JSON.stringify(tablet.refused ? tablet : 'accepted')}`);

    assert.equal(partFiles.length, 0, 'an upload was created for a device that had just been unpaired');
    assert.equal(tablet.refused, undefined, 'the unpaired device\'s ghost upload still reserves the space');
  });
});
