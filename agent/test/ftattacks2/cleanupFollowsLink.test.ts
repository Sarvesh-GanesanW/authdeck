/**
 * PoC (review 2): the daily clean-up follows a `.authdeck-partial` that is a symlink.
 *
 * Who: another local account (or process) that can write in the receive folder: a shared or
 * external folder, the case the `.part` fix was made for. Upload creation refuses a linked
 * `.authdeck-partial` (records.ts ensurePartialDir), but cleanup.ts removeStaleParts does
 * `readdir(<receiveDir>/.authdeck-partial)` and `rm` on each `*.part` older than a week, all by
 * path, so with `.authdeck-partial -> /some/dir/of/the/person` the agent deletes the person's own
 * week-old `*.part` files there (Firefox and many download tools name partial downloads `.part`).
 * service.ts cleanUp runs this at start-up and daily, for the receive folder and every record's.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { plantFolderLink } from '../helpers/disk';
import { REVIEW2_PORTS, scratchDir, startRig, type Rig } from './harness';

const DAY_MS = 24 * 60 * 60 * 1000;
let rig: Rig | null = null;
after(async () => rig?.stop());

describe('clean-up and a linked .authdeck-partial', () => {
  it('never deletes files outside a real partial folder (fails while clean-up follows the link)', async () => {
    const victimDir = scratchDir('victim');
    const victim = path.join(victimDir, 'big-download.iso.part');
    fs.writeFileSync(victim, 'the person\'s own half-finished download');
    // Named like the agent's own, so only the link keeps it from being taken for one.
    const alike = path.join(victimDir, `${'a'.repeat(32)}.part`);
    fs.writeFileSync(alike, 'something of theirs');
    const weekAgo = new Date(Date.now() - 8 * DAY_MS);
    for (const file of [victim, alike]) fs.utimesSync(file, weekAgo, weekAgo);

    const shared = scratchDir('shared');
    const receiveDir = path.join(shared, 'Received');
    fs.mkdirSync(receiveDir);
    // The other account plants the link before the agent's clean-up runs.
    plantFolderLink(victimDir, path.join(receiveDir, '.authdeck-partial'));

    rig = await startRig(REVIEW2_PORTS.cleanup, { receiveDir: () => receiveDir });
    await rig.files.cleanUp();
    console.log(`victim still there: ${fs.existsSync(victim)}; agent log: ${JSON.stringify(rig.logs)}`);
    assert.ok(fs.existsSync(alike) && fs.existsSync(victim), 'the clean-up deleted a .part file in the folder the planted link points at');
  });
});
