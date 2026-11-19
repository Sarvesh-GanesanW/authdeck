/**
 * PoC (review 2): any path that reaches offerToDevice is read and offered, the agent's own key
 * files included.
 *
 * Who: a compromised agent-window renderer. It is sandboxed (main.ts: sandbox, contextIsolation),
 * so it can't read files itself, but IPC.sendFiles takes any absolute paths (transferIpc.ts
 * droppedPaths checks shape only), FileSending.send offers them to the only receiving device
 * without a dialog (fileSending.ts receiverFor), and service.ts offerToDevice reads any file the
 * person can. So the renderer gets the agent to send e.g. `<agent home>/transfer-tls-key.pem` (the
 * transfer port's private key), the link key or ~/.ssh keys to a paired phone; with auto-save on
 * for this computer the phone saves it without a tap. A dropped path only ever comes from a drag,
 * so the main process could hold it, not take it from the renderer.
 * Same entry for `authdeck send` and the tray, where the person names the file: harmless there.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { KEY_FILE } from '../../src/transfer/cert';
import { REVIEW2_PORTS, startRig, type Rig } from './harness';

let rig: Rig | null = null;
after(async () => rig?.stop());

describe('offering a file from the agent home', () => {
  it('is refused (fails while offerToDevice reads any path)', async () => {
    rig = await startRig(REVIEW2_PORTS.record + 5);
    const keyFile = path.join(rig.home, KEY_FILE);
    let refused: string | null = null;
    try {
      const offer = await rig.files.offerToDevice('phone', keyFile);
      console.log(`offered the agent's TLS private key to the phone: "${offer.name}" (${offer.size} bytes)`);
    } catch (err) {
      refused = (err as Error).message;
    }
    assert.ok(refused !== null, 'the agent offered its own private key file to a device');
  });
});
