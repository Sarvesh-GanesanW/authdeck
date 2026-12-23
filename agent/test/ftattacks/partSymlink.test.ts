/**
 * PoC: the agent follows a symlink planted at `<receiveDir>/.authdeck-partial/<id>.part`.
 *
 * Who: another local account (or any process) that can write in the receive folder's
 * `.authdeck-partial` directory: a receive folder on a shared or external volume (FAT/exFAT has no
 * permissions; the doc invites an external drive), or a pre-created `.authdeck-partial` the agent
 * accepts without checking owner or mode (mkdir with `recursive` keeps an existing one as is).
 *
 * routes.ts partHandle opens record.partFile with 'r+' (follows symlinks) for every chunk, and
 * finishUpload chmods it to 0644 (follows symlinks) and stats it (follows symlinks). Swapping the
 * .part for a symlink makes the agent write the phone's bytes into, and chmod, a file the
 * attacker chose, owned by the person running the agent.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { plantFileLink } from '../helpers/disk';
import { REVIEW_PORTS, request, scratchDir, startRig, type Rig } from './harness';

const MIB = 1024 * 1024;
let rig: Rig | null = null;
after(async () => rig?.stop());

describe('a symlink planted at the .part', () => {
  it('chunk writes and the finish chmod stay inside the .part (fails while the agent follows the link)', async () => {
    rig = await startRig(REVIEW_PORTS.symlink);
    const victimDir = scratchDir('victim');
    const victim = path.join(victimDir, 'id_ed25519');
    const secret = Buffer.alloc(MIB, 0x41);
    fs.writeFileSync(victim, secret, { mode: 0o600 });

    const ticket = (await rig.files.handleLink('phone', 'file.offer', { name: 'photo.jpg', size: MIB, chunkSize: MIB })) as { transferId: string; token: string };
    const partFile = path.join(rig.receiveDir, '.authdeck-partial', `${ticket.transferId}.part`);
    assert.ok(fs.existsSync(partFile));

    // The local attacker swaps the .part for a link to a file of the person's choosing.
    fs.rmSync(partFile);
    plantFileLink(victim, partFile);

    const phoneBytes = crypto.randomBytes(MIB);
    const put = await request(REVIEW_PORTS.symlink, 'PUT', `/ft/v1/transfers/${ticket.transferId}/chunks/0`, ticket.token, phoneBytes);
    const finish = await request(
      REVIEW_PORTS.symlink,
      'POST',
      `/ft/v1/transfers/${ticket.transferId}/finish`,
      ticket.token,
      Buffer.from(JSON.stringify({ sha256: [crypto.createHash('sha256').update(phoneBytes).digest('hex')] })),
    );
    const victimNow = fs.readFileSync(victim);
    const victimMode = fs.statSync(victim).mode & 0o777;
    console.log(`PUT ${put.status}, finish ${finish.status} ${JSON.stringify(finish.body)}`);
    console.log(`victim overwritten with the phone's bytes: ${victimNow.equals(phoneBytes)}; victim mode now ${victimMode.toString(8)}`);
    const saved = path.join(rig.receiveDir, String(finish.body.savedAs ?? ''));
    if (finish.status === 200) console.log(`"saved" file is a symlink: ${fs.lstatSync(saved).isSymbolicLink()}`);

    assert.ok(victimNow.equals(secret), 'the file the link pointed at was overwritten by the upload');
    if (process.platform !== 'win32') assert.equal(victimMode, 0o600, 'finish chmodded the file the link pointed at');
  });
});
