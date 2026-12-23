/**
 * PoC (review 2): finish never re-reads the `.part`, so bytes changed in place after a chunk was
 * hashed end up in the "verified" file.
 *
 * Who: another account on a volume without permissions (FAT, exFAT: macOS mounts them `noowners`,
 * so every account may open any file there read-write), which the docs name as a supported receive
 * folder, and where the threat model says the identity checks "are what protect the upload". They
 * stop a swap or a link, not a write through the same inode: routes.ts receiveChunk hashes the
 * bytes as they arrive, finishUpload compares the phone's manifest with those stored hashes, checks
 * the size and places the file. Nothing compares the bytes on disk. The phone and the agent then
 * both report a hash-checked transfer of a file whose content the other account chose.
 *
 * Set FT_EXFAT_DIR to a folder on a mounted exFAT image to run it there (as in the report);
 * without it the same steps run in a normal folder, which shows the missing check the same way.
 *
 * Fixed: finish re-hashes the `.part` wherever the partial folder could not be shown private. In a
 * normal POSIX folder that passed the owner and 0700 check only the agent's own user can write the
 * `.part`, so no re-hash runs there by design; the normal-folder run therefore stands in for such
 * a volume with platform "windows", where the check never runs (the edit is made as the same
 * user, which is what a permission-less volume allows any account).
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { REVIEW2_PORTS, request, scratchDir, sha256, startRig, type Rig } from './harness';

const MIB = 1024 * 1024;
let rig: Rig | null = null;
const exfat = process.env.FT_EXFAT_DIR;
const exfatMade: string[] = [];
after(async () => {
  await rig?.stop();
  for (const dir of exfatMade) fs.rmSync(dir, { recursive: true, force: true });
});

function receiveFolder(): string {
  if (!exfat) return path.join(scratchDir('inplace'), 'Received');
  const dir = fs.mkdtempSync(path.join(exfat, 'recv-'));
  exfatMade.push(dir);
  return dir;
}

describe('a .part changed in place before finish', () => {
  it('the saved file is what the phone sent (fails while finish trusts the stored hashes)', async () => {
    const receiveDir = receiveFolder();
    rig = await startRig(REVIEW2_PORTS.inPlace, { receiveDir: () => receiveDir, ...(exfat ? {} : { platform: 'windows' as const }) });
    const ticket = (await rig.files.handleLink('phone', 'file.offer', { name: 'contract.pdf', size: MIB, chunkSize: MIB })) as { transferId: string; token: string };
    const phoneBytes = crypto.randomBytes(MIB);
    const put = await request(REVIEW2_PORTS.inPlace, 'PUT', `/ft/v1/transfers/${ticket.transferId}/chunks/0`, ticket.token, phoneBytes);

    // The other account opens the agent's .part (no permissions on this volume) and edits it.
    const partFile = path.join(receiveDir, '.authdeck-partial', `${ticket.transferId}.part`);
    const mode = (fs.statSync(partFile).mode & 0o777).toString(8);
    const fd = fs.openSync(partFile, 'r+');
    fs.writeSync(fd, Buffer.from('%PDF-1.7 attacker content'), 0, 25, 0);
    fs.closeSync(fd);

    const finishPath = `/ft/v1/transfers/${ticket.transferId}/finish`;
    const manifest = Buffer.from(JSON.stringify({ sha256: [sha256(phoneBytes)] }));
    const finish = await request(REVIEW2_PORTS.inPlace, 'POST', finishPath, ticket.token, manifest);
    console.log(`volume: ${exfat ? 'exFAT' : 'normal'}; .part mode as reported ${mode}; PUT ${put.status}; finish ${finish.status} ${JSON.stringify(finish.body)}`);
    if (finish.status === 200) {
      const saved = fs.readFileSync(path.join(receiveDir, String(finish.body.savedAs)));
      console.log(`saved file equals the phone's bytes: ${saved.equals(phoneBytes)}; starts with: ${JSON.stringify(saved.subarray(0, 25).toString('latin1'))}`);
      assert.ok(saved.equals(phoneBytes), 'finish placed and reported a file the phone never sent');
      return;
    }
    // Refused: the phone is told which chunk to send again, and the resend finishes cleanly.
    assert.equal(finish.status, 409);
    assert.equal(finish.body.error, 'chunk_mismatch');
    assert.deepEqual(finish.body.chunks, [0]);
    const resend = await request(REVIEW2_PORTS.inPlace, 'PUT', `/ft/v1/transfers/${ticket.transferId}/chunks/0`, ticket.token, phoneBytes);
    const again = await request(REVIEW2_PORTS.inPlace, 'POST', finishPath, ticket.token, manifest);
    assert.equal(resend.status, 200);
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.ok(fs.readFileSync(path.join(receiveDir, String(again.body.savedAs))).equals(phoneBytes));
  });
});
