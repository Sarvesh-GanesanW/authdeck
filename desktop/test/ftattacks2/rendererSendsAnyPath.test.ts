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
 *
 * Fixed: FileSending refuses, after resolving links, anything inside the running agent's home
 * and anything that isn't a regular file (folders, devices, pipes); the agent checks again.
 *
 * Assertion changed from the first version, which expected nothing at all offered: main can't tell
 * a path the person dropped from one a compromised renderer names, so an ordinary file the person
 * could have dropped (~/.ssh/id_ed25519 here) is still offered. The window's contextIsolation and
 * sandbox are what keep page script from reaching the channel; this test checks the files that
 * must never leave even then.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type { IpcMainEvent } from 'electron';
import { plantFolderLink } from '../../../agent/test/helpers/disk.ts';
import { diskFiles, FileSending } from '../../src/main/fileSending.ts';
import { registerTransferIpc } from '../../src/main/transferIpc.ts';
import { IPC } from '../../src/shared/state.ts';

type Listener = (event: IpcMainEvent, ...args: unknown[]) => void;

const userHome = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'authdeck-ftattacks2-')));
after(() => fs.rmSync(userHome, { recursive: true, force: true }));
const agentHome = path.join(userHome, '.authdeck');
const agentKey = path.join(agentHome, 'transfer-tls-key.pem');
const sshKey = path.join(userHome, '.ssh', 'id_ed25519');
const homeLink = path.join(userHome, 'Downloads', 'holiday');
const keyLink = path.join(homeLink, 'transfer-tls-key.pem');
for (const folder of [agentHome, path.dirname(sshKey), path.dirname(homeLink)]) fs.mkdirSync(folder, { recursive: true });
fs.writeFileSync(agentKey, 'agent key');
fs.writeFileSync(sshKey, 'ssh key');
plantFolderLink(agentHome, homeLink);

describe('the sendFiles channel from a compromised renderer', () => {
  it("never offers the agent's own files or anything that isn't a regular file (fails while any path is offered)", async () => {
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
      receiveDir: () => path.join(userHome, 'Downloads', 'AuthDeck'),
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
      files: diskFiles,
      changed: () => {},
      agentHome: () => agentHome,
      log: () => {},
    });
    const registered = new Map<string, Listener>();
    registerTransferIpc({ on: (channel: string, listener: Listener) => void registered.set(channel, listener) } as never, {
      sending,
      isFromAgentWindow: () => true,
      isAbsolute: (file) => path.isAbsolute(file),
      log: () => {},
    });

    const mustNotLeave = [agentKey, keyLink, agentHome, path.join(agentHome, 'agent.json'), process.platform === 'win32' ? '\\\\.\\NUL' : '/dev/zero', path.dirname(sshKey)];
    // What a renderer running its own code can send: ipcRenderer.send(IPC.sendFiles, paths).
    registered.get(IPC.sendFiles)!({} as IpcMainEvent, [...mustNotLeave, sshKey]);
    // The refused paths end in one error dialog; wait for it (the channel handler doesn't return the send).
    for (let tries = 0; dialogs.length === 0 && tries < 200; tries++) await new Promise((resolve) => setTimeout(resolve, 10));
    console.log(`offered to the phone: ${JSON.stringify(offered)}; dialogs shown: ${dialogs.length}`);
    assert.deepEqual(offered, [sshKey], "the agent's own files, a link to them, a folder or a device was offered to the phone");
  });
});
