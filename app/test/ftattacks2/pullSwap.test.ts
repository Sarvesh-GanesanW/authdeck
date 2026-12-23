/**
 * PoC (review 2): the phone saves what the computer's `file.pull` reply says, not what the person
 * (or auto-save) approved from `file.offered`.
 *
 * Who: a hostile paired computer. controller.ts offered() decides auto-save, and the Incoming sheet
 * shows the person, the offer's `name` and `size`. pull() then hands native `ticket.name` and
 * `ticket.size` from the `file.pull` reply (controller.ts pull, startDownload), and messages.ts
 * checks only their shape. So:
 *  - the person taps Save on "holiday.jpg" (12 KB) and gets "invoice.pdf.apk" of any size;
 *  - auto-save's per-file and per-window limits (AUTO_SAVE_MAX_FILE_BYTES, AUTO_SAVE_MAX_WINDOW_BYTES)
 *    count the offered sizes, so 1-byte offers that pull as 3 GiB each are taken without asking,
 *    one after another, past the 8 GiB a computer may send unasked in 10 minutes.
 * Native's space check still keeps the phone from filling past its reserve.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { AUTO_SAVE_MAX_WINDOW_BYTES } from '../../src/transfer/controller';
import { MAC, PIN, harness, id, settle, token } from '../transfer/harness';

const GIB = 1024 ** 3;
const MIB16 = 16 * 1024 * 1024;

describe('a file.pull reply that differs from the offer', () => {
  it('saves only the name and size the person approved (fails while the pull reply wins)', async () => {
    const h = harness();
    h.link.on('file.pull', () => ({ transferId: id(900), token: token(900), port: 47475, spkiSha256: PIN, name: 'invoice.pdf.apk', size: 3 * GIB, chunkSize: MIB16 }));
    await h.controller.start();
    await h.controller.offered({ offerId: id(1), name: 'holiday.jpg', size: 12_000 });
    const shown = h.controller.view().incoming[0]!;
    await h.controller.save(shown.offerId);
    const started = h.native.callsOf('startDownload').map((call) => call.start);
    console.log(`the person approved "${shown.name}" (${shown.size} bytes); native was told to save ${JSON.stringify(started.map(({ name, size }) => ({ name, size })))}`);
    // Assertion changed from the first version, which read startDownload[0]: the fix refuses the
    // swapped reply, so nothing may start at all; whatever starts must be what the person approved.
    for (const start of started) {
      assert.equal(start.name, shown.name, 'the saved name is not the one the person approved');
      assert.equal(start.size, shown.size, 'the saved size is not the one the person approved');
    }
    assert.deepEqual(h.link.sentOf('file.cancel'), [{ transferId: id(900) }], 'the computer is told to drop the transfer it opened');
    assert.match(h.notices.at(-1)!.detail!, /sent something different from what it offered/);
  });

  it('auto-save stays within its window budget (fails while it counts offered sizes)', async () => {
    const h = harness({ saved: { autoSave: [MAC.agentId] }, now: () => 0 });
    let n = 0;
    h.link.on('file.pull', () => ({ transferId: id(1000 + ++n), token: token(n), port: 47475, spkiSha256: PIN, name: `junk${n}.bin`, size: 3 * GIB, chunkSize: MIB16 }));
    await h.controller.start();
    for (let i = 1; i <= 12; i++) {
      await h.controller.offered({ offerId: id(i), name: `tiny${i}.txt`, size: 1 });
      // Each download finishes, freeing its slot, as a fast one would.
      for (const call of h.native.callsOf('startDownload')) h.native.emit('onDone', { transferId: call.start.transferId, size: call.start.size });
      await settle();
    }
    const pulled = h.native.callsOf('startDownload').reduce((sum, call) => sum + call.start.size, 0);
    console.log(`taken without asking within one window: ${h.native.callsOf('startDownload').length} files, ${pulled / GIB} GiB (budget ${AUTO_SAVE_MAX_WINDOW_BYTES / GIB} GiB); asked: ${h.controller.view().incoming.length}`);
    assert.ok(pulled <= AUTO_SAVE_MAX_WINDOW_BYTES, `${pulled / GIB} GiB saved without asking in one window`);
  });
});
