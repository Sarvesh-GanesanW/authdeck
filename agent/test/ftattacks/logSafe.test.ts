/**
 * Transfer log lines quote what a device sent (its name, a file name). They go through logSafe,
 * like every line the link server logs, so control and format characters can't drive the
 * terminal or forge a line.
 */
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { startRig, type Rig } from './harness';

const LOG_SAFE_PORT = 47760;
let rig: Rig | null = null;
after(async () => rig?.stop());

describe('transfer log lines', () => {
  it('carry no control or format characters from a device', async () => {
    rig = await startRig(LOG_SAFE_PORT, { deviceName: () => 'Phone\u001b[2J\nFake line‮' });
    await rig.files.handleLink('phone', 'file.offer', { name: 'photo.jpg', size: 1 });
    assert.ok(rig.logs.length > 0);
    for (const line of rig.logs) assert.doesNotMatch(line, /[\p{Cc}\p{Cf}]/u, JSON.stringify(line));
  });
});
