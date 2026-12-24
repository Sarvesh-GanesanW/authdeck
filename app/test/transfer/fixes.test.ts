/**
 * Targeted regression tests for 0.5.0 file transfer fixes:
 * - async cancel/forget unwinding in forgetComputer() and stoppedAsForgotten()
 * - row/owner registration before startUpload()/startDownload() + rollback & file.cancel on upload start failure
 * - updated endpoint forwarding in refreshAndResume()
 * - isGone failure state preserved across async onCancelled + retryGone() forget/retry
 * - stale onProgress ignored on non-running rows
 * - Android notification Pause/Stop sync with controller state and computer
 * - cold-start offered() awaiting start() and load() preserving concurrent rows
 * - messages.ts validation (chunkSize, file size, file name), incoming cap, and transient pull() retry
 * - serialized/coalesced persist()
 * - Android file:// handling in openReceivedFile(), URIError guard in nameFromUri(), dismissShared()
 */
import '../native';
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

import { isMethodResult, readSessionMessage } from '../../src/net/messages';
import {
  FORGET_SETTLE_TIMEOUT_MS,
  MAX_INCOMING_OFFERS,
  MAX_RUNNING_TRANSFERS,
  type SavedTransfers,
  TransferController,
  EMPTY_SAVED,
} from '../../src/transfer/controller';
import { openReceivedFile } from '../../src/transfer/open';
import { nameFromUri } from '../../src/transfer/pickers';
import { aRecord, FakeTransferModule } from './fakeNative';
import { LinkError, MAC, PIN, ScriptedLink, harness, id, settle, token } from './harness';

const MIB = 1024 * 1024;
const TIB = 2 ** 40;

function offerAccepts(transferId: string) {
  return (params: { name: string; size: number }) => ({
    transferId,
    token: token(1),
    port: 47475,
    spkiSha256: PIN,
    name: params.name,
    size: params.size,
    chunkSize: 16 * MIB,
  });
}

function pullReply(transferId: string, name: string, size: number) {
  return { transferId, token: token(2), port: 47475, spkiSha256: PIN, name, size, chunkSize: 16 * MIB };
}

describe('forgetComputer and stoppedAsForgotten wait for native unwind before forget', () => {
  for (const errorCode of ['not_allowed', 'bad_input'] as const) {
    it(`forgetComputer retries forget() after onCancelled when native rejects with ${errorCode}`, async () => {
      const h = harness({ saved: { owners: { [id(1)]: { agentId: MAC.agentId } } } });
      h.native.records = [aRecord({ transferId: id(1), state: 'running' })];
      let stopped = false;
      const origCancel = h.native.cancel.bind(h.native);
      const origForget = h.native.forget.bind(h.native);
      h.native.cancel = async (transferId) => {
        await origCancel(transferId);
        // Simulate async worker unwind emitting onCancelled after cancel() resolved.
        setTimeout(() => {
          stopped = true;
          h.native.emit('onCancelled', { transferId });
        }, 5);
      };
      h.native.forget = async (transferId) => {
        if (!stopped) throw Object.assign(new Error('still running'), { code: errorCode });
        return origForget(transferId);
      };

      await h.controller.start();
      await h.controller.forgetComputer(MAC.agentId);

      assert.equal(h.controller.view().rows.length, 0);
      assert.deepEqual(h.saved().owners, {});
      assert.deepEqual(h.notices, []);
      assert.deepEqual(h.link.sentOf('file.cancel'), [], 'never sends file.cancel to a forgotten computer');
      assert.deepEqual(h.native.callsOf('forget').map((c) => c.transferId), [id(1)]);
    });
  }

  it('forgetComputer gives up cleanly after the settle timeout if native never stops', async (t) => {
    mock.timers.enable({ apis: ['setTimeout'] });
    t.after(() => mock.timers.reset());
    const h = harness({ saved: { owners: { [id(1)]: { agentId: MAC.agentId } } } });
    h.native.records = [aRecord({ transferId: id(1), state: 'running' })];
    h.native.forget = async () => {
      throw Object.assign(new Error('still running'), { code: 'not_allowed' });
    };

    await h.controller.start();
    const forgetting = h.controller.forgetComputer(MAC.agentId);
    await settle();
    mock.timers.tick(FORGET_SETTLE_TIMEOUT_MS);
    await forgetting;

    assert.deepEqual(h.controller.view().rows.map((r) => r.transferId), [id(1)]);
    assert.ok(h.saved().owners[id(1)]);
    assert.match(h.notices.at(-1)!.title, /Couldn't stop a transfer/);
  });

  it('stoppedAsForgotten waits for native unwind and cleans up saved.owners without error notices', async () => {
    const h = harness();
    h.link.on('file.offer', offerAccepts(id(1)));
    let finishStart: (() => void) | null = null;
    h.native.startUpload = async () =>
      new Promise<void>((resolve) => {
        finishStart = resolve;
      });
    let stopped = false;
    const origCancel = h.native.cancel.bind(h.native);
    const origForget = h.native.forget.bind(h.native);
    h.native.cancel = async (transferId) => {
      await origCancel(transferId);
      setTimeout(() => {
        stopped = true;
        h.native.emit('onCancelled', { transferId });
      }, 5);
    };
    h.native.forget = async (transferId) => {
      if (!stopped) throw Object.assign(new Error('still stopping'), { code: 'bad_input' });
      return origForget(transferId);
    };

    await h.controller.start();
    const sending = h.controller.send([{ uri: 'content://1', name: 'a.bin', size: 100 }]);
    await settle();
    // Forget while native.startUpload is still in flight.
    await h.controller.forgetComputer(MAC.agentId);
    finishStart!();
    await sending;

    assert.equal(h.controller.view().rows.length, 0);
    assert.deepEqual(h.saved().owners, {});
    assert.deepEqual(h.notices, []);
    assert.deepEqual(h.link.sentOf('file.cancel'), []);
    assert.deepEqual(h.native.callsOf('cancel').map((c) => c.transferId), [id(1)]);
    assert.deepEqual(h.native.callsOf('forget').map((c) => c.transferId), [id(1)]);
  });
});

describe('row and owner registration before native start + rollback on failure', () => {
  it('offerUpload preserves fast onProgress and onDone emitted before startUpload resolves', async () => {
    const h = harness();
    h.link.on('file.offer', offerAccepts(id(1)));
    const origStart = h.native.startUpload.bind(h.native);
    h.native.startUpload = async (start) => {
      await origStart(start);
      h.native.emit('onProgress', { transferId: start.transferId, bytesDone: 50, bytesTotal: 100, bytesPerSecond: 1000 });
      h.native.emit('onDone', { transferId: start.transferId, size: 100, savedName: 'a (1).txt' });
    };

    await h.controller.start();
    await h.controller.send([{ uri: 'content://1', name: 'a.txt', size: 100 }]);

    const row = h.controller.view().rows[0]!;
    assert.equal(row.state, 'done');
    assert.equal(row.bytesDone, 100);
    assert.equal(row.savedName, 'a (1).txt');
    assert.deepEqual(h.saved().owners[id(1)], { agentId: MAC.agentId, sourceUri: 'content://1' });
  });

  it('pull preserves fast onProgress and onDone emitted before startDownload resolves', async () => {
    const h = harness();
    h.link.on('file.pull', () => pullReply(id(10), 'doc.pdf', 200));
    const origStart = h.native.startDownload.bind(h.native);
    h.native.startDownload = async (start) => {
      await origStart(start);
      h.native.emit('onProgress', { transferId: start.transferId, bytesDone: 100, bytesTotal: 200, bytesPerSecond: 2000 });
      h.native.emit('onDone', { transferId: start.transferId, size: 200, savedUri: 'content://downloads/1', savedName: 'doc.pdf' });
    };

    await h.controller.start();
    await h.controller.offered({ offerId: id(9), name: 'doc.pdf', size: 200 });
    await h.controller.save(id(9));

    const row = h.controller.view().rows[0]!;
    assert.equal(row.state, 'done');
    assert.equal(row.savedUri, 'content://downloads/1');
    assert.deepEqual(h.saved().owners[id(10)], { agentId: MAC.agentId });
  });

  it('offerUpload rolls back row/owner and cancels on computer when native.startUpload rejects', async () => {
    const h = harness();
    h.link.on('file.offer', offerAccepts(id(1))).on('file.cancel', () => ({ port: 47475, spkiSha256: PIN }));
    h.native.startUpload = async () => {
      throw Object.assign(new Error('unreadable source'), { code: 'source_unreadable' });
    };

    await h.controller.start();
    await h.controller.send([{ uri: 'content://gone', name: 'gone.mov', size: 100 }]);

    assert.equal(h.controller.view().rows.length, 0);
    assert.deepEqual(h.saved().owners, {});
    assert.deepEqual(h.link.sentOf('file.cancel'), [{ transferId: id(1) }]);
    assert.match(h.notices.at(-1)!.title, /Couldn't send gone\.mov/);
  });

  it('pull rolls back row/owner when native.startDownload rejects without double-counting owed bytes', async () => {
    const h = harness();
    h.link.on('file.pull', () => pullReply(id(10), 'big.iso', 2_000_000_000)).on('file.cancel', () => ({ port: 47475, spkiSha256: PIN }));
    h.native.startDownload = async () => {
      throw Object.assign(new Error('no room'), { code: 'insufficient_space' });
    };

    await h.controller.start();
    await h.controller.offered({ offerId: id(9), name: 'big.iso', size: 2_000_000_000 });
    await h.controller.save(id(9));

    assert.equal(h.controller.view().rows.length, 0);
    assert.deepEqual(h.saved().owners, {});
    assert.match(h.notices.at(-1)!.detail!, /needs 2 GB free/);
    assert.deepEqual(h.link.sentOf('file.cancel'), [], 'it can be tried again');
    await h.controller.removeStopped();
    assert.deepEqual(h.link.sentOf('file.cancel'), [{ transferId: id(10) }]);
  });

  it('does not double-count a transfer slot while startUpload is awaiting', async () => {
    const h = harness();
    let n = 0;
    h.link.on('file.offer', (p) => offerAccepts(id(++n))(p));
    const releases: (() => void)[] = [];
    const origStart = h.native.startUpload.bind(h.native);
    h.native.startUpload = async (start) => {
      await origStart(start);
      await new Promise<void>((resolve) => releases.push(resolve));
    };

    await h.controller.start();
    const sending = h.controller.send([
      { uri: 'content://1', name: 'f1', size: 10 },
      { uri: 'content://2', name: 'f2', size: 10 },
      { uri: 'content://3', name: 'f3', size: 10 },
      { uri: 'content://4', name: 'f4', size: 10 },
    ]);
    // Release #1, #2, #3 one by one; all MAX_RUNNING_TRANSFERS (3) must start.
    for (let i = 0; i < MAX_RUNNING_TRANSFERS; i++) {
      await settle();
      releases[i]!();
    }
    await sending;
    assert.equal(h.native.callsOf('startUpload').length, MAX_RUNNING_TRANSFERS);
    assert.equal(h.controller.view().queuedSends.length, 1);
  });
});

describe('refreshAndResume endpoint forwarding and isGone handling', () => {
  const NEW_PIN = 'cd'.repeat(32);

  it('passes updated host, port, and spkiSha256 to provideToken and resume', async () => {
    const h = harness({ saved: { owners: { [id(1)]: { agentId: MAC.agentId }, [id(2)]: { agentId: MAC.agentId } } }, computer: null });
    h.native.records = [
      aRecord({ transferId: id(1), state: 'running' }),
      aRecord({ transferId: id(2), state: 'paused' }),
    ];
    h.link.on('file.token', (p) => ({ transferId: p.transferId, token: token(9), port: 51234, spkiSha256: NEW_PIN }));

    await h.controller.start();
    h.setComputer({ ...MAC, host: '10.0.0.42' });
    await h.controller.computerChanged();
    h.native.emit('onNeedsToken', { transferId: id(1) });
    await settle();

    assert.deepEqual(h.native.callsOf('resume'), [
      { method: 'resume', transferId: id(2), token: token(9), endpoint: { host: '10.0.0.42', port: 51234, spkiSha256: NEW_PIN } },
    ]);
    assert.deepEqual(h.native.callsOf('provideToken'), [
      { method: 'provideToken', transferId: id(1), token: token(9), endpoint: { host: '10.0.0.42', port: 51234, spkiSha256: NEW_PIN } },
    ]);
  });

  it('keeps failed state and gone message when native emits async onCancelled after isGone', async () => {
    const h = harness({ saved: { owners: { [id(1)]: { agentId: MAC.agentId } } } });
    h.native.records = [aRecord({ transferId: id(1), state: 'waiting-token', direction: 'download' })];
    h.link.on('file.token', () => {
      throw new LinkError('not_found', 'gone');
    });
    const origCancel = h.native.cancel.bind(h.native);
    h.native.cancel = async (transferId) => {
      await origCancel(transferId);
      setTimeout(() => h.native.emit('onCancelled', { transferId }), 5);
    };

    await h.controller.start();
    await new Promise((r) => setTimeout(r, 20));

    const row = h.controller.view().rows[0]!;
    assert.equal(row.state, 'failed');
    assert.match(row.failure!.message, /no longer has this transfer/);
    assert.deepEqual(h.link.sentOf('file.cancel'), [], 'does not send file.cancel for an already-gone transfer');
  });

  it('retryGone waits for native unwind before forgetting and resending an upload', async () => {
    const h = harness({ saved: { owners: { [id(1)]: { agentId: MAC.agentId, sourceUri: 'content://pick/1' } } } });
    h.native.records = [aRecord({ transferId: id(1), state: 'failed', error: 'unreachable', name: 'clip.mov', size: 100 })];
    h.link
      .on('file.token', () => {
        throw new LinkError('not_found', 'gone');
      })
      .on('file.offer', offerAccepts(id(2)));

    let unwound = false;
    const origCancel = h.native.cancel.bind(h.native);
    const origForget = h.native.forget.bind(h.native);
    h.native.cancel = async (transferId) => {
      await origCancel(transferId);
      setTimeout(() => {
        unwound = true;
        h.native.emit('onCancelled', { transferId });
      }, 5);
    };
    h.native.forget = async (transferId) => {
      if (!unwound) throw Object.assign(new Error('unwinding'), { code: 'not_allowed' });
      return origForget(transferId);
    };

    await h.controller.start();
    await h.controller.retry(id(1));

    assert.deepEqual(h.native.callsOf('forget').map((c) => c.transferId), [id(1)]);
    assert.deepEqual(h.controller.view().rows.map((r) => r.transferId), [id(2)]);
    assert.equal(h.native.callsOf('startUpload')[0]!.start.sourceUri, 'content://pick/1');
  });
});

describe('stale onProgress events are ignored on non-running rows', () => {
  for (const state of ['done', 'failed', 'cancelled', 'paused', 'waiting-token'] as const) {
    it(`ignores onProgress when the row is ${state}`, async () => {
      const h = harness({ saved: { owners: { [id(1)]: { agentId: MAC.agentId } } }, computer: null });
      h.native.records = [aRecord({ transferId: id(1), state, bytesDone: 40, size: 100 })];
      await h.controller.start();

      h.native.emit('onProgress', { transferId: id(1), bytesDone: 80, bytesTotal: 100, bytesPerSecond: 500 });

      const row = h.controller.view().rows[0]!;
      assert.equal(row.state, state);
      assert.equal(row.bytesDone, 40);
      assert.equal(row.bytesPerSecond, 0);
    });
  }
});

describe('Android notification Pause and Stop buttons sync with controller', () => {
  it('persists pausedByPerson on person-reason onPaused so reconnect does not auto-resume', async () => {
    const h = harness();
    h.link.on('file.offer', offerAccepts(id(1))).on('file.token', () => ({ transferId: id(1), token: token(4), port: 47475, spkiSha256: PIN }));
    await h.controller.start();
    await h.controller.send([{ uri: 'content://1', name: 'n.bin', size: 100 }]);

    // Notification Pause emits onPaused('person') without controller.pause() being called.
    h.native.emit('onPaused', { transferId: id(1), reason: 'person' });
    await settle();
    assert.deepEqual(h.saved().pausedByPerson, [id(1)]);

    h.setComputer(null);
    h.setComputer(MAC);
    await h.controller.computerChanged();
    assert.equal(h.native.callsOf('resume').length, 0);
    assert.equal(h.controller.view().rows[0]!.state, 'paused');
  });

  it('sends file.cancel when notification Stop emits onCancelled directly while online', async () => {
    const h = harness();
    h.link.on('file.offer', offerAccepts(id(1))).on('file.cancel', () => ({ port: 47475, spkiSha256: PIN }));
    await h.controller.start();
    await h.controller.send([{ uri: 'content://1', name: 'n.bin', size: 100 }]);

    h.native.emit('onCancelled', { transferId: id(1) });
    await settle();
    assert.equal(h.controller.view().rows[0]!.state, 'cancelled');
    assert.deepEqual(h.link.sentOf('file.cancel'), [{ transferId: id(1) }]);
  });

  it('queues file.cancel in saved.cancels when notification Stop emits onCancelled while offline', async () => {
    const h = harness({ saved: { owners: { [id(1)]: { agentId: MAC.agentId } } }, computer: null });
    h.native.records = [aRecord({ transferId: id(1), state: 'running' })];
    await h.controller.start();

    h.native.emit('onCancelled', { transferId: id(1) });
    await settle();
    assert.deepEqual(h.saved().cancels, [{ agentId: MAC.agentId, transferId: id(1) }]);

    h.link.on('file.cancel', () => ({ port: 47475, spkiSha256: PIN }));
    h.setComputer(MAC);
    await h.controller.computerChanged();
    assert.deepEqual(h.link.sentOf('file.cancel'), [{ transferId: id(1) }]);
    assert.deepEqual(h.saved().cancels, []);
  });

  it('does not send duplicate file.cancel when controller.cancel() is followed by async onCancelled', async () => {
    const h = harness();
    h.link.on('file.offer', offerAccepts(id(1))).on('file.cancel', () => ({ port: 47475, spkiSha256: PIN }));
    await h.controller.start();
    await h.controller.send([{ uri: 'content://1', name: 'n.bin', size: 100 }]);

    await h.controller.cancel(id(1));
    h.native.emit('onCancelled', { transferId: id(1) });
    await settle();
    assert.deepEqual(h.link.sentOf('file.cancel'), [{ transferId: id(1) }]);
  });
});

describe('cold-start race in offered() and load()', () => {
  it('offered() arriving before load() finishes awaits start() and honors autoSave', async () => {
    const native = new FakeTransferModule();
    const link = new ScriptedLink();
    link.on('file.pull', () => pullReply(id(10), 'photo.jpg', 100));
    let releaseStorage: (() => void) | null = null;
    const saved: SavedTransfers = { ...EMPTY_SAVED, autoSave: [MAC.agentId] };
    const controller = new TransferController({
      native,
      link,
      computer: () => MAC,
      chosenComputer: () => MAC,
      computerName: () => MAC.name,
      storage: {
        load: () => new Promise<SavedTransfers>((resolve) => (releaseStorage = () => resolve(saved))),
        save: async () => undefined,
      },
      beforeTransfer: async () => undefined,
      say: () => undefined,
    });

    const starting = controller.start();
    const arriving = controller.offered({ offerId: id(9), name: 'photo.jpg', size: 100 });
    await settle();
    releaseStorage!();
    await Promise.all([starting, arriving]);

    assert.equal(controller.view().incoming.length, 0);
    assert.equal(native.callsOf('startDownload').length, 1);
  });

  it('load() preserves rows added before listTransfers() resolves', async () => {
    const native = new FakeTransferModule();
    native.records = [aRecord({ transferId: id(1), state: 'done', name: 'old.txt' })];
    let releaseList: (() => void) | null = null;
    native.listTransfers = () =>
      new Promise((resolve) => {
        releaseList = () => resolve(native.records.map((r) => ({ ...r })));
      });
    const link = new ScriptedLink();
    link.on('file.offer', offerAccepts(id(2)));
    const controller = new TransferController({
      native,
      link,
      computer: () => MAC,
      chosenComputer: () => MAC,
      computerName: () => MAC.name,
      storage: { load: async () => EMPTY_SAVED, save: async () => undefined },
      beforeTransfer: async () => undefined,
      say: () => undefined,
    });

    const starting = controller.start();
    await settle();
    await controller.send([{ uri: 'content://new', name: 'new.txt', size: 10 }]);
    releaseList!();
    await starting;

    assert.deepEqual(controller.view().rows.map((r) => r.transferId), [id(2), id(1)]);
  });
});

describe('validation gaps in messages.ts and controller.ts', () => {
  const ticket = { transferId: id(1), token: token(1), port: 47475, spkiSha256: PIN };

  it('enforces 1 MiB–64 MiB chunkSize, 1 TiB max file size, and safe file names', () => {
    assert.ok(isMethodResult('file.pull', { ...ticket, name: 'ok.bin', size: TIB, chunkSize: MIB }));
    assert.ok(isMethodResult('file.pull', { ...ticket, name: 'ok.bin', size: 0, chunkSize: 64 * MIB }));
    assert.ok(!isMethodResult('file.pull', { ...ticket, name: 'ok.bin', size: 1, chunkSize: 1024 }));
    assert.ok(!isMethodResult('file.pull', { ...ticket, name: 'ok.bin', size: 1, chunkSize: MIB - 1 }));
    assert.ok(!isMethodResult('file.pull', { ...ticket, name: 'ok.bin', size: 1, chunkSize: 64 * MIB + 1 }));
    assert.ok(!isMethodResult('file.pull', { ...ticket, name: 'ok.bin', size: TIB + 1, chunkSize: MIB }));
    // Disk space counts in insufficient_space refusals may legitimately exceed 1 TiB.
    assert.ok(isMethodResult('file.offer', { port: 47475, spkiSha256: PIN, refused: 'insufficient_space', needed: TIB + 256 * MIB, free: 4 * TIB }));

    const badNames = [
      '',
      '.',
      '..',
      'a/b',
      'a\\b',
      'a\0b',
      'a'.repeat(256),
      'é'.repeat(128), // 256 UTF-8 bytes
      '😀'.repeat(64), // 256 UTF-8 bytes
      '\u200B\u202E\uFEFF',
      '\n\r\t',
      '.\u200B',
      '..\u202E',
    ];
    for (const name of badNames) {
      assert.equal(isMethodResult('file.pull', { ...ticket, name, size: 10, chunkSize: MIB }), false, `expected reject for ${JSON.stringify(name)}`);
      assert.equal(readSessionMessage(JSON.stringify({ event: 'file.offered', data: { offerId: id(2), name, size: 10 } })).kind, 'malformed');
    }
    for (const goodName of ['a'.repeat(255), 'é'.repeat(127), '😀'.repeat(63), '.gitignore', 'invoice\u202Egpj.exe']) {
      assert.equal(isMethodResult('file.pull', { ...ticket, name: goodName, size: 10, chunkSize: MIB }), true, `expected accept for ${JSON.stringify(goodName)}`);
    }
  });

  it('caps incoming offers at MAX_INCOMING_OFFERS without permanently suppressing dropped ones', async () => {
    const h = harness();
    await h.controller.start();
    for (let i = 1; i <= MAX_INCOMING_OFFERS + 10; i++) {
      await h.controller.offered({ offerId: id(i), name: `f${i}.txt`, size: 10 });
    }
    assert.equal(h.controller.view().incoming.length, MAX_INCOMING_OFFERS);

    h.link.on('file.cancel', () => ({ port: 47475, spkiSha256: PIN }));
    await h.controller.decline(id(1));
    assert.equal(h.controller.view().incoming.length, MAX_INCOMING_OFFERS - 1);

    // An offer dropped while at cap can arrive again once space frees up.
    await h.controller.offered({ offerId: id(MAX_INCOMING_OFFERS + 1), name: 'later.txt', size: 10 });
    assert.equal(h.controller.view().incoming.length, MAX_INCOMING_OFFERS);
    assert.ok(h.controller.view().incoming.some((o) => o.offerId === id(MAX_INCOMING_OFFERS + 1)));
  });

  it('keeps a saved offer waiting when its pull breaks off (offline or timeout), so a resend on reconnect does not ask again', async () => {
    for (const code of ['offline', 'timeout'] as const) {
      const h = harness();
      h.link.on('file.pull', () => {
        throw new LinkError(code, 'temporary failure');
      });
      await h.controller.start();
      await h.controller.offered({ offerId: id(1), name: 'a.pdf', size: 100 });
      await h.controller.save(id(1));
      assert.equal(h.controller.view().incoming.length, 0);

      // On reconnect the computer re-sends the same offerId; the person said yes to it already.
      await h.controller.offered({ offerId: id(1), name: 'a.pdf', size: 100 });
      assert.equal(h.controller.view().incoming.length, 0);
      assert.deepEqual(h.controller.view().queued.map((o) => o.offerId), [id(1)]);
    }
  });
});

describe('persist() serializes and coalesces concurrent storage writes', () => {
  it('never runs concurrent saves, coalesces to the latest state, and recovers after a write error', async () => {
    const native = new FakeTransferModule();
    const link = new ScriptedLink();
    let inFlight = 0;
    let maxInFlight = 0;
    const committed: SavedTransfers[] = [];
    const resolvers: (() => void)[] = [];
    let failFirst = true;

    const controller = new TransferController({
      native,
      link,
      computer: () => MAC,
      chosenComputer: () => MAC,
      computerName: () => MAC.name,
      storage: {
        load: async () => EMPTY_SAVED,
        save: (next) =>
          new Promise<void>((resolve, reject) => {
            inFlight++;
            maxInFlight = Math.max(maxInFlight, inFlight);
            const snapshot = structuredClone(next);
            resolvers.push(() => {
              inFlight--;
              if (failFirst) {
                failFirst = false;
                reject(new Error('disk busy'));
                return;
              }
              committed.push(snapshot);
              resolve();
            });
          }),
      },
      beforeTransfer: async () => undefined,
      say: () => undefined,
    });

    await controller.start();

    // First write starts and hangs; while it's in flight, queue two more updates.
    const first = controller.setAutoSave('agent-a', true);
    await settle();
    assert.equal(resolvers.length, 1);

    const second = controller.setAutoSave('agent-b', true);
    const third = controller.setAutoSave('agent-a', false);
    assert.equal(resolvers.length, 1, 'second write waits for the first to finish');

    // First write fails; second+third coalesced write must still run and commit only ['agent-b'].
    resolvers.shift()!();
    await assert.rejects(first, /disk busy/);
    await settle();
    assert.equal(resolvers.length, 1, 'coalesced write starts after first settles');
    resolvers.shift()!();
    await Promise.all([second, third]);

    assert.equal(maxInFlight, 1, 'storage.save is strictly serialized');
    assert.equal(committed.length, 1, 'intermediate updates coalesced into one write');
    assert.deepEqual(committed[0]!.autoSave, ['agent-b']);
  });
});

describe('openReceivedFile, nameFromUri, and dismissShared', () => {
  it('openReceivedFile converts file:// URIs to content:// on Android and falls back to Sharing on failure', async () => {
    // 1. file:// converted successfully -> IntentLauncher receives content://
    const launched1: { data: string; type: string; flags: number }[] = [];
    const shared1: { uri: string; mimeType?: string; dialogTitle: string }[] = [];
    await openReceivedFile('file:///storage/emulated/0/Download/a.pdf', 'a.pdf', {
      platform: 'android',
      toContentUri: async () => 'content://dev.authdeck.app.FileSystemFileProvider/expo_files/a.pdf',
      launchView: async (data, type, flags) => void launched1.push({ data, type, flags }),
      share: async (uri, opts) => void shared1.push({ uri, ...opts }),
    });
    assert.deepEqual(launched1, [{ data: 'content://dev.authdeck.app.FileSystemFileProvider/expo_files/a.pdf', type: 'application/pdf', flags: 1 }]);
    assert.deepEqual(shared1, []);

    // 2. file:// conversion throws (Android 7-9 external files dir) -> falls back to Sharing, never passes file:// to IntentLauncher
    const launched2: { data: string; type: string; flags: number }[] = [];
    const shared2: { uri: string; mimeType?: string; dialogTitle: string }[] = [];
    await openReceivedFile('file:///storage/emulated/0/Android/data/dev.authdeck.app/files/Download/AuthDeck/b.jpg', 'b.jpg', {
      platform: 'android',
      toContentUri: async () => {
        throw new Error('Failed to find configured root');
      },
      launchView: async (data, type, flags) => void launched2.push({ data, type, flags }),
      share: async (uri, opts) => void shared2.push({ uri, ...opts }),
    });
    assert.deepEqual(launched2, []);
    assert.deepEqual(shared2, [{ uri: 'file:///storage/emulated/0/Android/data/dev.authdeck.app/files/Download/AuthDeck/b.jpg', mimeType: 'image/jpeg', dialogTitle: 'b.jpg' }]);

    // 3. content:// URI on Android 10+ -> goes straight to IntentLauncher without toContentUri
    const launched3: { data: string; type: string; flags: number }[] = [];
    const shared3: { uri: string; mimeType?: string; dialogTitle: string }[] = [];
    let convertedCalls = 0;
    await openReceivedFile('content://media/external/downloads/42', 'c.png', {
      platform: 'android',
      toContentUri: async (u) => {
        convertedCalls++;
        return u;
      },
      launchView: async (data, type, flags) => void launched3.push({ data, type, flags }),
      share: async (uri, opts) => void shared3.push({ uri, ...opts }),
    });
    assert.equal(convertedCalls, 0);
    assert.deepEqual(launched3, [{ data: 'content://media/external/downloads/42', type: 'image/png', flags: 1 }]);
    assert.deepEqual(shared3, []);

    // 4. iOS -> uses Sharing directly
    const launched4: { data: string; type: string; flags: number }[] = [];
    const shared4: { uri: string; mimeType?: string; dialogTitle: string }[] = [];
    await openReceivedFile('file:///var/mobile/Documents/d.txt', 'd.txt', {
      platform: 'ios',
      toContentUri: async (u) => u,
      launchView: async (data, type, flags) => void launched4.push({ data, type, flags }),
      share: async (uri, opts) => void shared4.push({ uri, ...opts }),
    });
    assert.deepEqual(launched4, []);
    assert.deepEqual(shared4, [{ uri: 'file:///var/mobile/Documents/d.txt', dialogTitle: 'd.txt' }]);
  });

  it('nameFromUri guards against malformed percent-encoding without throwing URIError', () => {
    assert.equal(nameFromUri('content://provider/my%20photo.jpg?size=10'), 'my photo.jpg');
    assert.equal(nameFromUri('file:///tmp/100%off.pdf'), '100%off.pdf');
    assert.equal(nameFromUri('content://doc/%E0%A4%A'), '%E0%A4%A');
    assert.equal(nameFromUri('file:///tmp/'), 'file');
    assert.equal(nameFromUri(''), 'file');
  });

  it('dismissShared forwards URIs to native.dismissShared best-effort and skips empty list', async () => {
    const h = harness();
    await h.controller.start();

    h.controller.dismissShared();
    assert.deepEqual(h.native.callsOf('dismissShared'), []);

    h.native.emit('onShared', {
      items: [
        { uri: 'file:///inbox/a.jpg', name: 'a.jpg', size: 10, mimeType: 'image/jpeg' },
        { uri: 'file:///inbox/b.jpg', name: 'b.jpg', size: 20, mimeType: 'image/jpeg' },
      ],
    });
    h.native.dismissShared = async (uris) => {
      h.native.calls.push({ method: 'dismissShared', uris });
      throw new Error('best-effort cleanup failed');
    };
    h.controller.dismissShared();
    await settle();
    assert.deepEqual(h.controller.view().shared, []);
    assert.deepEqual(h.native.callsOf('dismissShared'), [{ method: 'dismissShared', uris: ['file:///inbox/a.jpg', 'file:///inbox/b.jpg'] }]);
  });
});
