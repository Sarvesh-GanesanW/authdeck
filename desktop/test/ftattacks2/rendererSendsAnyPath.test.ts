/**
 * PoC (review 2): a compromised agent-window renderer sends any file on the computer to the paired
 * phone, with no dialog.
 *
 * The window is sandboxed, so its script can't read files. IPC.sendFiles accepts any absolute
 * paths (transferIpc.ts droppedPaths checks only that they are absolute strings), and
 * FileSending.send offers them straight to the only receiving device (fileSending.ts receiverFor:
 * no menu with one receiver, no confirmation). The preload derives paths from dropped File objects
 * (webUtils.getPathForFile), but a renderer running its own code sends the channel directly.
 * Paired with service.ts offerToDevice reading any path (agent/test/ftattacks2/offerAgentSecrets),
 * the agent's private keys or ~/.ssh reach the phone; with auto-save on, without a tap there.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { IpcMainEvent } from 'electron';
import { FileSending } from '../../src/main/fileSending.ts';
import { registerTransferIpc } from '../../src/main/transferIpc.ts';
import { IPC } from '../../src/shared/state.ts';

type Listener = (event: IpcMainEvent, ...args: unknown[]) => void;

describe('the sendFiles channel from a compromised renderer', () => {
  it('offers only files the person dropped or picked (fails while any path is offered)', async () => {
    const offered: string[] = [];
    const dialogs: string[] = [];
    const sending = new FileSending({
      agent: () => ({
        offerToDevice: async (_deviceId, file) => {
          offered.push(file);
          return { offerId: 'o', name: 'x', size: 1 };
        },
        cancelTransfer: async () => true,
        setReceiveDir: () => {},
      }),
      receivers: () => [{ deviceId: 'pixel', deviceName: 'Pixel 8', connected: true }],
      receiveDir: () => '/Users/ada/Downloads/AuthDeck',
      cancelId: () => null,
      saved: () => null,
      ui: {
        pickFiles: async () => [],
        pickFolder: async () => null,
        chooseReceiver: async () => {
          dialogs.push('chooseReceiver');
          return null;
        },
        showError: async (message) => void dialogs.push(message),
        showItemInFolder: () => {},
      },
      files: { realpath: async (file) => file, isWritableFolder: async () => true },
      changed: () => {},
    });
    const registered = new Map<string, Listener>();
    registerTransferIpc({ on: (channel: string, listener: Listener) => void registered.set(channel, listener) } as never, {
      sending,
      isFromAgentWindow: () => true,
      isAbsolute: (file) => file.startsWith('/'),
      log: () => {},
    });

    const secrets = ['/Users/ada/.authdeck/transfer-tls-key.pem', '/Users/ada/.ssh/id_ed25519'];
    // What a renderer running its own code can send: ipcRenderer.send(IPC.sendFiles, secrets).
    registered.get(IPC.sendFiles)!({} as IpcMainEvent, secrets);
    await new Promise((resolve) => setImmediate(resolve));
    console.log(`offered to the phone: ${JSON.stringify(offered)}; dialogs shown: ${dialogs.length}`);
    assert.deepEqual(offered, [], 'paths the person never dropped were offered to the phone');
  });
});
