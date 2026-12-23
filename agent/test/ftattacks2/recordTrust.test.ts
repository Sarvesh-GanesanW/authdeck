/**
 * PoC (review 2): an upload record's `partFile` is trusted as written, so ending the transfer
 * deletes whatever file it names.
 *
 * Who: anything that can write `<agent home>/transfers/<id>.json` (a local process running as the
 * person, or a restored or synced agent folder). records.ts isRecord checks that `partFile` is a
 * non-empty string, not that it is `partFileFor(receiveDir, id)`. service.ts endTransfer then runs
 * `fsp.rm(record.partFile, { force: true })` on a cancel from the phone, on unpair, after 10 minutes
 * unstarted, and after a week idle (cleanUp at every start-up). Hardening: the agent should derive
 * the path from the id instead of reading it back.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { REVIEW2_PORTS, scratchDir, startRig, type Rig } from './harness';

const MIB = 1024 * 1024;
let rig: Rig | null = null;
after(async () => rig?.stop());

describe('a tampered transfer record', () => {
  it('ending the transfer deletes only its own .part (fails while partFile is trusted)', async () => {
    const root = scratchDir('record');
    const home = path.join(root, 'home');
    const receiveDir = path.join(root, 'Received');
    const victim = path.join(scratchDir('victim'), 'thesis.docx');
    fs.writeFileSync(victim, 'a file the person cares about');

    // A first agent run makes a genuine record.
    rig = await startRig(REVIEW2_PORTS.record, { home, receiveDir: () => receiveDir });
    const ticket = (await rig.files.handleLink('phone', 'file.offer', { name: 'photo.jpg', size: MIB, chunkSize: MIB })) as { transferId: string };
    await rig.stop();

    const recordFile = path.join(home, 'transfers', `${ticket.transferId}.json`);
    const record = JSON.parse(fs.readFileSync(recordFile, 'utf8'));
    record.partFile = victim;
    fs.writeFileSync(recordFile, JSON.stringify(record));

    rig = await startRig(REVIEW2_PORTS.record, { home, receiveDir: () => receiveDir });
    await rig.files.handleLink('phone', 'file.cancel', { transferId: ticket.transferId });
    console.log(`victim still there after the phone cancelled: ${fs.existsSync(victim)}`);
    assert.ok(fs.existsSync(victim), 'cancelling the transfer deleted the file its record named');
  });
});
