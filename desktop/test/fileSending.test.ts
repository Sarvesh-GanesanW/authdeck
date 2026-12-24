/**
 * Sending files from the window and the tray, Cancel, Show in Finder and the receive folder, with
 * the agent, dialogs, menus and shell stubbed: nothing shows on screen.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { forbidWriting, needsFileLinks, plantFolderLink } from '../../agent/test/helpers/disk.ts';
import { diskFiles, FileSending, isInsideFolder, isWritableFolder, MAX_FILES_AT_ONCE, type FileSendingDeps } from '../src/main/fileSending.ts';
import type { ReceiverView } from '../src/shared/state.ts';

const pixel: ReceiverView = { deviceId: 'pixel', deviceName: 'Pixel 8', connected: true };
const ipad: ReceiverView = { deviceId: 'ipad', deviceName: 'iPad mini', connected: false };

const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'authdeck-desktop-ft-')));
after(() => fs.rmSync(temp, { recursive: true, force: true }));

// Real files to send: FileSending refuses paths that aren't regular files.
const picked = path.join(temp, 'a');
const one = path.join(picked, 'one.txt');
const two = path.join(picked, 'two.txt');
const album = path.join(picked, 'album');
const agentHome = path.join(temp, 'agent-home');
fs.mkdirSync(album, { recursive: true });
fs.mkdirSync(agentHome);
fs.writeFileSync(one, '1');
fs.writeFileSync(two, '2');
fs.writeFileSync(path.join(agentHome, 'transfer-tls-key.pem'), 'key');

function setUp(options: { logs?: string[]; receivers?: ReceiverView[]; pick?: ReceiverView | null; files?: string[]; folder?: string | null; refuse?: string[]; agent?: boolean; saved?: { path: string; folder: string } | null; cancelIds?: string[]; setReceiveDirError?: Error } = {}) {
  const calls: unknown[][] = [];
  const deps: FileSendingDeps = {
    agent: () =>
      options.agent === false
        ? null
        : {
            offerToDevice: async (deviceId, file) => {
              calls.push(['offer', deviceId, file]);
              if (options.refuse?.includes(file)) throw new Error(`${path.basename(file)} is not a file that can be read. Pick a file, not a folder.`);
              return { offerId: 'o', name: path.basename(file), size: 1 };
            },
            cancelTransfer: async (id) => {
              calls.push(['cancel', id]);
              return true;
            },
            setReceiveDir: (folder) => {
              calls.push(['setReceiveDir', folder]);
              if (options.setReceiveDirError) throw options.setReceiveDirError;
            },
          },
    receivers: () => options.receivers ?? [pixel],
    receiveDir: () => '/Users/ada/Downloads/AuthDeck',
    cancelIds: () => options.cancelIds ?? [],
    saved: () => options.saved ?? null,
    ui: {
      pickFiles: async () => options.files ?? [],
      pickFolder: async (current) => {
        calls.push(['pickFolder', current]);
        return options.folder ?? null;
      },
      chooseReceiver: async (receivers, count) => {
        calls.push(['menu', receivers.map((r) => r.deviceName), count]);
        return options.pick ?? null;
      },
      showError: async (message, detail) => void calls.push(['error', message, detail]),
      showItemInFolder: (file) => void calls.push(['show', file]),
    },
    files: { ...diskFiles, isWritableFolder: async (folder) => fs.existsSync(folder) && fs.statSync(folder).isDirectory() },
    changed: () => void calls.push(['changed']),
    agentHome: () => agentHome,
    log: (line) => void options.logs?.push(line),
  };
  return { sending: new FileSending(deps), calls };
}

describe('sending files', () => {
  it('a drop goes straight to the only device that can receive', async () => {
    const { sending, calls } = setUp();
    await sending.send([one, two]);
    assert.deepEqual(calls, [['offer', 'pixel', one], ['offer', 'pixel', two]]);
  });

  it('with two devices, a menu asks which one first; dismissing it sends nothing', async () => {
    const chosen = setUp({ receivers: [pixel, ipad], pick: ipad });
    await chosen.sending.send([one, two]);
    assert.deepEqual(chosen.calls, [['menu', ['Pixel 8', 'iPad mini'], 2], ['offer', 'ipad', one], ['offer', 'ipad', two]]);
    const dismissed = setUp({ receivers: [pixel, ipad], pick: null });
    await dismissed.sending.send([one]);
    assert.deepEqual(dismissed.calls, [['menu', ['Pixel 8', 'iPad mini'], 1]]);
  });

  it('with no device, says how to get one; an offline one still gets the files (they wait for it)', async () => {
    const none = setUp({ receivers: [] });
    await none.sending.send([one]);
    assert.deepEqual(none.calls, [['error', 'No phone or tablet can receive files', 'Pair a phone or tablet, or open AuthDeck on one so it connects, then try again.']]);
    const offline = setUp({ receivers: [ipad] });
    await offline.sending.send([one]);
    assert.deepEqual(offline.calls, [['offer', 'ipad', one]]);
  });

  it('Send files… opens the dialog and sends what was picked; the tray names the device, so no menu', async () => {
    const { sending, calls } = setUp({ receivers: [pixel, ipad], files: [one] });
    await sending.pickAndSend('ipad');
    assert.deepEqual(calls, [['offer', 'ipad', one]]);
    const cancelled = setUp({ files: [] });
    await cancelled.sending.pickAndSend();
    assert.deepEqual(cancelled.calls, []);
  });

  it('lists the files the agent refused, and still sends the rest', async () => {
    const { sending, calls } = setUp({ refuse: [one] });
    await sending.send([one, two]);
    assert.deepEqual(calls.at(-1), ['error', 'Could not send a file to Pixel 8', 'one.txt is not a file that can be read. Pick a file, not a folder.']);
    assert.ok(calls.some((call) => call[0] === 'offer' && call[2] === two));
  });

  it('never offers a folder, a missing path or a device, says which, and logs no path', async () => {
    const logs: string[] = [];
    const { sending, calls } = setUp({ logs });
    await sending.send([album, path.join(picked, 'gone.txt'), '/dev/null', two]);
    assert.deepEqual(calls, [
      ['offer', 'pixel', two],
      ['error', 'Could not send 3 files to Pixel 8', ['album', 'gone.txt', 'null'].map((name) => `${name} is not a file AuthDeck can send. Pick a file, not a folder.`).join('\n')],
    ]);
    assert.equal(logs.length, 3);
    assert.ok(logs.every((line) => !line.includes(temp) && !line.includes('/dev')));
  });

  it("never offers the agent's own files, even through a link to their folder", async () => {
    const folder = path.join(picked, 'holiday');
    plantFolderLink(agentHome, folder);
    const { sending, calls } = setUp();
    await sending.send([path.join(folder, 'transfer-tls-key.pem'), folder]);
    assert.deepEqual(calls, [['error', 'Could not send 2 files', ['transfer-tls-key.pem', 'holiday'].map((name) => `${name} is one of AuthDeck Agent's own files, which never leave this computer.`).join('\n')]]);
  });

  it("never offers the agent's own files, even through a link from elsewhere", needsFileLinks, async () => {
    const link = path.join(picked, 'holiday.jpg');
    fs.symlinkSync(path.join(agentHome, 'transfer-tls-key.pem'), link);
    const { sending, calls } = setUp();
    await sending.send([path.join(agentHome, 'transfer-tls-key.pem'), link, agentHome]);
    assert.deepEqual(calls, [['error', 'Could not send 3 files', ['transfer-tls-key.pem', 'holiday.jpg', 'agent-home'].map((name) => `${name} is one of AuthDeck Agent's own files, which never leave this computer.`).join('\n')]]);
  });

  it('offers the resolved path of a file reached through a linked folder', async () => {
    const folder = path.join(temp, 'linked');
    plantFolderLink(picked, folder);
    const { sending, calls } = setUp();
    await sending.send([path.join(folder, 'one.txt')]);
    assert.deepEqual(calls, [['offer', 'pixel', one]]);
  });

  it('offers the resolved path of a link to an ordinary file', needsFileLinks, async () => {
    const link = path.join(picked, 'shortcut.txt');
    fs.symlinkSync(one, link);
    const { sending, calls } = setUp();
    await sending.send([link]);
    assert.deepEqual(calls, [['offer', 'pixel', one]]);
  });

  it('takes a hundred files at once, and says so before it sends any of too many', async () => {
    const hundred = setUp();
    await hundred.sending.send(Array(100).fill(one));
    assert.equal(hundred.calls.length, 100);
    const tooMany = setUp({ files: Array(MAX_FILES_AT_ONCE + 240).fill(one) });
    await tooMany.sending.pickAndSend();
    assert.deepEqual(tooMany.calls, [['error', 'AuthDeck sends up to 1,000 files at a time', 'These are 1,240, and none was sent. Send them in smaller groups.']]);
  });

  it('keeps the list of what was refused short', async () => {
    const { sending, calls } = setUp();
    const gone = Array.from({ length: 40 }, (_, i) => path.join(picked, `gone-${i}.txt`));
    await sending.send(gone);
    const [, message, detail] = calls.at(-1)!;
    assert.equal(message, 'Could not send 40 files');
    const lines = (detail as string).split('\n');
    assert.equal(lines.length, 11);
    assert.match(lines[0]!, /^gone-0\.txt is not a file/);
    assert.equal(lines.at(-1), 'and 30 more.');
  });

  it('says so when the agent is not running', async () => {
    const { sending, calls } = setUp({ agent: false });
    await sending.send([one]);
    assert.equal(calls[0]![0], 'error');
  });
});

describe('Cancel', () => {
  it('cancels the row by the id the agent knows it by, and does nothing for a row that is over', async () => {
    const open = setUp({ cancelIds: ['t1'] });
    await open.sending.cancel('o1');
    assert.deepEqual(open.calls, [['cancel', 't1']]);
    const over = setUp({ cancelIds: [] });
    await over.sending.cancel('o1');
    assert.deepEqual(over.calls, []);
  });
});

describe('Show in Finder', () => {
  const folder = path.join(temp, 'AuthDeck');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'scan.pdf'), 'pdf');
  const outside = path.join(temp, 'elsewhere.txt');
  fs.writeFileSync(outside, 'x');

  it('shows a received file that is still in its folder', async () => {
    const { sending, calls } = setUp({ saved: { path: path.join(folder, 'scan.pdf'), folder } });
    await sending.showReceived('t1');
    assert.deepEqual(calls, [['show', fs.realpathSync(path.join(folder, 'scan.pdf'))]]);
  });

  it('refuses a path outside the receive folder, one that leaves it through a link, and one that is gone', async () => {
    plantFolderLink(picked, path.join(folder, 'link'));
    if (!needsFileLinks.skip) fs.symlinkSync(outside, path.join(folder, 'link.txt'));
    for (const file of [outside, path.join(folder, 'link', 'one.txt'), path.join(folder, 'link.txt'), path.join(folder, '..', 'elsewhere.txt'), path.join(folder, 'gone.pdf')]) {
      const { sending, calls } = setUp({ saved: { path: file, folder } });
      await sending.showReceived('t1');
      assert.equal(calls.length, 1, file);
      assert.equal(calls[0]![0], 'error', file);
      assert.match(String(calls[0]![2]), /no longer in the folder it was saved to/);
    }
  });

  it('isInsideFolder: only below the folder, never the folder itself or a look-alike sibling', () => {
    assert.equal(isInsideFolder('/r/AuthDeck/a.txt', '/r/AuthDeck'), true);
    assert.equal(isInsideFolder('/r/AuthDeck/sub/a.txt', '/r/AuthDeck'), true);
    assert.equal(isInsideFolder('/r/AuthDeck', '/r/AuthDeck'), false);
    assert.equal(isInsideFolder('/r/AuthDeck2/a.txt', '/r/AuthDeck'), false);
    assert.equal(isInsideFolder('/r/a.txt', '/r/AuthDeck'), false);
    assert.equal(isInsideFolder('/r/AuthDeck/..a.txt', '/r/AuthDeck'), true, 'a name starting with two dots is still inside');
  });
});

describe('Save received files to', () => {
  it('starts the picker at the current folder and saves a writable choice', async () => {
    const { sending, calls } = setUp({ folder: temp });
    await sending.chooseReceiveDir();
    assert.deepEqual(calls, [['pickFolder', '/Users/ada/Downloads/AuthDeck'], ['setReceiveDir', temp], ['changed']]);
  });

  it('keeps the old folder when the picker is cancelled or the folder cannot be written', async () => {
    const cancelled = setUp({ folder: null });
    await cancelled.sending.chooseReceiveDir();
    assert.deepEqual(cancelled.calls, [['pickFolder', '/Users/ada/Downloads/AuthDeck']]);
    const missing = setUp({ folder: path.join(temp, 'missing') });
    await missing.sending.chooseReceiveDir();
    assert.equal(missing.calls.at(-1)![0], 'error');
    assert.ok(!missing.calls.some((call) => call[0] === 'setReceiveDir'));
  });

  it('reports setReceiveDir errors via showError instead of rejecting and skips changed()', async () => {
    const failing = setUp({ folder: temp, setReceiveDirError: new Error('ENOSPC: no space left') });
    await failing.sending.chooseReceiveDir();
    assert.deepEqual(failing.calls.map((c) => c[0]), ['pickFolder', 'setReceiveDir', 'error']);
    assert.match(String(failing.calls[2]![2]), /ENOSPC: no space left/);
  });
});

describe('isWritableFolder', () => {
  it('on win32 probes directory writability with a temporary file and removes the probe', async () => {
    const writable = path.join(temp, 'win-probe-ok');
    fs.mkdirSync(writable);
    assert.equal(await isWritableFolder(writable, 'win32'), true);
    assert.deepEqual(fs.readdirSync(writable), [], 'probe file must be deleted after checking');
    assert.equal(await isWritableFolder(one, 'win32'), false, 'regular file is not a writable folder');
    assert.equal(await isWritableFolder(path.join(temp, 'does-not-exist'), 'win32'), false);
  });

  it('on win32 returns false for a folder it may not write in, without leaving probe files', async () => {
    if (process.getuid?.() === 0) return;
    const readOnly = path.join(temp, 'win-probe-ro');
    fs.mkdirSync(readOnly);
    const allowAgain = forbidWriting(readOnly);
    try {
      assert.equal(await isWritableFolder(readOnly, 'win32'), false);
      assert.deepEqual(fs.readdirSync(readOnly), []);
    } finally {
      allowAgain();
    }
  });
});
