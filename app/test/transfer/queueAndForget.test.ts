/**
 * The download queue (at most MAX_RUNNING_DOWNLOADS running at once, the rest wait and can be cancelled), the
 * phone running out of room, auto-save's limits, and forgetting a computer.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { AUTO_SAVE_MAX_FILE_BYTES, AUTO_SAVE_MAX_WINDOW_BYTES, MAX_RUNNING_DOWNLOADS } from '../../src/transfer/controller';
import { aRecord } from './fakeNative';
import { rowView } from '../../src/screens/transfer/view';
import { LinkError, MAC, PIN, harness, id, settle, token } from './harness';

const MB = 1000 * 1000;
const OTHER = 'agent-other';

function pullsAnswer(h: ReturnType<typeof harness>, size = 10 * MB) {
  let n = 100;
  h.link.on('file.pull', () => ({ transferId: id(++n), token: token(n), port: 47475, spkiSha256: PIN, name: `f${n}`, size, chunkSize: 8 * MB }));
  h.link.on('file.cancel', () => ({ port: 47475, spkiSha256: PIN }));
}

async function offerMany(h: ReturnType<typeof harness>, count: number, size = 10 * MB) {
  for (let i = 1; i <= count; i++) await h.controller.offered({ offerId: id(i), name: `f${i}`, size });
}

const started = (h: ReturnType<typeof harness>) => h.native.callsOf('startDownload').map((c) => c.start.transferId);

describe('the download queue', () => {
  it('Save all starts three, queues the rest, and starts the next as one ends', async () => {
    const h = harness();
    pullsAnswer(h);
    await h.controller.start();
    await offerMany(h, 5);
    await h.controller.saveAll();
    assert.equal(started(h).length, MAX_RUNNING_DOWNLOADS);
    assert.deepEqual(h.controller.view().queued.map((o) => o.offerId), [id(4), id(5)]);
    assert.equal(h.controller.view().incoming.length, 0);

    h.native.emit('onDone', { transferId: started(h)[0], size: 10 * MB });
    await settle();
    assert.equal(started(h).length, 4);
    h.native.emit('onFailed', { transferId: started(h)[1], code: 'unreachable', message: 'x' });
    await settle();
    assert.equal(started(h).length, 5);
    assert.equal(h.controller.view().queued.length, 0);
  });

  it('a download the person paused frees its slot; a cancelled one too', async () => {
    const h = harness();
    pullsAnswer(h);
    await h.controller.start();
    await offerMany(h, 5);
    await h.controller.saveAll();
    await h.controller.pause(started(h)[0]!);
    h.native.emit('onPaused', { transferId: started(h)[0], reason: 'person' });
    await settle();
    assert.equal(started(h).length, 4);
    h.native.emit('onCancelled', { transferId: started(h)[1] });
    await settle();
    assert.equal(started(h).length, 5);
  });

  it('network and background pauses and token waits free the slot too', async () => {
    const h = harness();
    pullsAnswer(h);
    h.link.on('file.token', () => {
      throw new LinkError('busy', 'later');
    });
    await h.controller.start();
    await offerMany(h, 6);
    await h.controller.saveAll();
    h.native.emit('onPaused', { transferId: started(h)[0], reason: 'network' });
    await settle();
    h.native.emit('onPaused', { transferId: started(h)[1], reason: 'background-limit' });
    await settle();
    h.native.emit('onNeedsToken', { transferId: started(h)[2] });
    await settle();
    assert.equal(started(h).length, 6);
  });

  it('Resume with three running waits in the queue, shown as waiting, then resumes when one ends', async () => {
    const h = harness();
    pullsAnswer(h);
    h.link.on('file.token', (p) => ({ transferId: p.transferId, token: token(77), port: 47475, spkiSha256: PIN }));
    await h.controller.start();
    await offerMany(h, 4);
    await h.controller.saveAll();
    const [first] = started(h);
    await h.controller.pause(first!);
    h.native.emit('onPaused', { transferId: first, reason: 'person' });
    await settle();
    assert.equal(started(h).length, 4, 'the fourth took the paused one’s slot');

    await h.controller.resume(first!);
    const row = () => h.controller.view().rows.find((r) => r.transferId === first)!;
    assert.equal(h.native.callsOf('resume').length, 0, 'no fourth running download');
    assert.equal(row().queued, true);
    assert.equal(rowView(row(), 'MacBook').status, 'Waiting to start');
    assert.deepEqual(rowView(row(), 'MacBook').actions, ['cancel']);

    h.native.emit('onDone', { transferId: started(h)[3], size: 10 * MB });
    await settle();
    await settle();
    assert.deepEqual(h.native.callsOf('resume').map((c) => [c.transferId, c.token]), [[first, token(77)]]);
    assert.equal(row().queued, false);
    assert.equal(row().state, 'running');
  });

  it('Try again with three running waits in the queue too', async () => {
    const h = harness();
    pullsAnswer(h);
    h.link.on('file.token', (p) => ({ transferId: p.transferId, token: token(78), port: 47475, spkiSha256: PIN }));
    await h.controller.start();
    await offerMany(h, 4);
    await h.controller.saveAll();
    const [first] = started(h);
    h.native.emit('onFailed', { transferId: first, code: 'unreachable', message: 'x' });
    await settle();
    assert.equal(started(h).length, 4);

    await h.controller.retry(first!);
    assert.equal(h.native.callsOf('resume').length, 0);
    assert.equal(h.controller.view().rows.find((r) => r.transferId === first)!.queued, true);
    assert.deepEqual(h.notices, [], 'waiting is not a failure');

    h.native.emit('onDone', { transferId: started(h)[1], size: 10 * MB });
    await settle();
    await settle();
    const row = h.controller.view().rows.find((r) => r.transferId === first)!;
    assert.equal(h.native.callsOf('resume').length, 1);
    assert.equal(row.state, 'running');
    assert.equal(row.failure, undefined);
  });

  it('Cancel on a waiting resume takes it out of the queue', async () => {
    const h = harness();
    pullsAnswer(h);
    h.link.on('file.token', (p) => ({ transferId: p.transferId, token: token(79), port: 47475, spkiSha256: PIN }));
    await h.controller.start();
    await offerMany(h, 4);
    await h.controller.saveAll();
    const [first] = started(h);
    h.native.emit('onPaused', { transferId: first, reason: 'person' });
    await settle();
    await h.controller.resume(first!);
    await h.controller.cancel(first!);
    assert.equal(h.controller.view().rows.find((r) => r.transferId === first)!.queued, false);
    h.native.emit('onDone', { transferId: started(h)[1], size: 10 * MB });
    await settle();
    assert.equal(h.native.callsOf('resume').length, 0);
  });

  it('an offline computer’s downloads, paused or not, don’t block another computer’s Save', async () => {
    const owners = { [id(60)]: { agentId: OTHER }, [id(61)]: { agentId: OTHER }, [id(62)]: { agentId: OTHER } };
    const h = harness({ saved: { owners, pausedByPerson: [id(60)] } });
    pullsAnswer(h);
    h.native.records = [
      aRecord({ transferId: id(60), direction: 'download', state: 'paused' }),
      aRecord({ transferId: id(61), direction: 'download', state: 'paused' }),
      aRecord({ transferId: id(62), direction: 'download', state: 'running' }),
    ];
    await h.controller.start();
    await offerMany(h, 3);
    await h.controller.saveAll();
    assert.equal(started(h).length, 3);
  });

  it('Save on many at once (as the sheet taps them) still starts only three', async () => {
    const h = harness();
    pullsAnswer(h);
    await h.controller.start();
    await offerMany(h, 6);
    await Promise.all(h.controller.view().incoming.map((o) => h.controller.save(o.offerId)));
    assert.equal(started(h).length, MAX_RUNNING_DOWNLOADS);
    assert.equal(h.controller.view().queued.length, 3);
  });

  it('a queued offer can be cancelled: it leaves the queue and the computer is told', async () => {
    const h = harness();
    pullsAnswer(h);
    await h.controller.start();
    await offerMany(h, 4);
    await h.controller.saveAll();
    await h.controller.decline(id(4));
    assert.equal(h.controller.view().queued.length, 0);
    assert.deepEqual(h.link.sentOf('file.cancel'), [{ offerId: id(4) }]);
    h.native.emit('onDone', { transferId: started(h)[0], size: 10 * MB });
    await settle();
    assert.equal(started(h).length, 3, 'the cancelled one never starts');
  });

  it('auto-save queues behind the same cap', async () => {
    const h = harness({ saved: { autoSave: [MAC.agentId] } });
    pullsAnswer(h);
    await h.controller.start();
    await offerMany(h, 5);
    assert.equal(started(h).length, MAX_RUNNING_DOWNLOADS);
    assert.equal(h.controller.view().queued.length, 2);
    assert.equal(h.controller.view().incoming.length, 0);
  });

  it('waits for a queued offer’s own computer before pulling it', async () => {
    const h = harness({ saved: { owners: { [id(50)]: { agentId: MAC.agentId } } } });
    pullsAnswer(h);
    h.native.records = [aRecord({ transferId: id(50), direction: 'download', state: 'running' })];
    await h.controller.start();
    await offerMany(h, 3);
    await h.controller.saveAll();
    assert.equal(started(h).length, 2, 'the download native already runs takes a slot');
    h.setComputer(null);
    h.native.emit('onDone', { transferId: id(50), size: 100 });
    await settle();
    assert.equal(started(h).length, 2);
    h.setComputer(MAC);
    await h.controller.computerChanged();
    assert.equal(started(h).length, 3);
  });
});

describe('auto-save limits', () => {
  it('asks about a file over the per-file limit', async () => {
    const h = harness({ saved: { autoSave: [MAC.agentId] } });
    pullsAnswer(h);
    await h.controller.start();
    await h.controller.offered({ offerId: id(1), name: 'big', size: AUTO_SAVE_MAX_FILE_BYTES + 1 });
    await h.controller.offered({ offerId: id(2), name: 'edge', size: AUTO_SAVE_MAX_FILE_BYTES });
    assert.deepEqual(h.controller.view().incoming.map((o) => o.offerId), [id(1)]);
    assert.equal(started(h).length, 1);
  });

  it('asks once a computer sent more than the window allows, counting only that computer', async () => {
    const size = AUTO_SAVE_MAX_WINDOW_BYTES / 4;
    const h = harness({ saved: { autoSave: [MAC.agentId] } });
    pullsAnswer(h, size);
    await h.controller.start();
    await offerMany(h, 5, size);
    assert.deepEqual(h.controller.view().incoming.map((o) => o.offerId), [id(5)]);
  });
});

describe('the phone runs out of room', () => {
  it('a download that fails for room says plainly how much it needs', async () => {
    const h = harness();
    pullsAnswer(h, 900 * MB);
    await h.controller.start();
    await offerMany(h, 2, 900 * MB);
    await h.controller.saveAll();
    h.native.emit('onProgress', { transferId: started(h)[1], bytesDone: 400 * MB, bytesTotal: 900 * MB, bytesPerSecond: 1 });
    h.native.emit('onFailed', { transferId: started(h)[0], code: 'insufficient_space', message: 'x' });
    const row = h.controller.view().rows.find((r) => r.transferId === started(h)[0])!;
    assert.equal(row.failure!.canRetry, true);
    assert.match(row.failure!.message, /didn't fit on this phone/);
    // 900 MB of its own plus the 500 MB the other download still owes.
    assert.deepEqual(h.notices.at(-1), {
      tone: 'fail',
      title: `${row.name} didn't fit on this phone`,
      detail: 'It needs 1.4 GB free, counting the other files still arriving. Free up space, then try again.',
    });
  });

  it('a download native refuses at start for room is told the same way, and the computer drops it', async () => {
    const h = harness();
    pullsAnswer(h, 2_000 * MB);
    h.native.startDownload = async () => {
      throw Object.assign(new Error('no room'), { code: 'insufficient_space' });
    };
    await h.controller.start();
    await offerMany(h, 1, 2_000 * MB);
    await h.controller.saveAll();
    assert.equal(h.controller.view().rows.length, 0);
    assert.match(h.notices.at(-1)!.title, /didn't fit on this phone/);
    assert.match(h.notices.at(-1)!.detail!, /needs 2 GB free/);
    assert.deepEqual(h.link.sentOf('file.cancel'), [{ transferId: id(101) }]);
  });
});

describe('forgetting a computer', () => {
  function withTransfers() {
    const owners = {
      [id(1)]: { agentId: MAC.agentId, sourceUri: 'content://1' },
      [id(2)]: { agentId: MAC.agentId },
      [id(3)]: { agentId: MAC.agentId },
      [id(4)]: { agentId: MAC.agentId },
      [id(5)]: { agentId: OTHER },
    };
    const h = harness({
      saved: { owners, pausedByPerson: [id(2), id(5)], autoSave: [MAC.agentId, OTHER], cancels: [{ agentId: MAC.agentId, transferId: id(9) }, { agentId: OTHER, transferId: id(8) }] },
      computer: null,
    });
    h.native.records = [
      aRecord({ transferId: id(1), direction: 'upload', state: 'running' }),
      aRecord({ transferId: id(2), direction: 'download', state: 'paused' }),
      aRecord({ transferId: id(3), direction: 'download', state: 'waiting-token' }),
      aRecord({ transferId: id(4), direction: 'download', state: 'done' }),
      aRecord({ transferId: id(5), direction: 'download', state: 'paused' }),
    ];
    return h;
  }

  it('cancels and forgets its transfers in native, drops its offers and auto-save, and tells it nothing', async () => {
    const h = withTransfers();
    pullsAnswer(h);
    await h.controller.start();
    h.setComputer(MAC);
    await offerMany(h, 5); // auto-saved: one starts (two open downloads hold slots), four queue
    await h.controller.offered({ offerId: id(20), name: 'big', size: AUTO_SAVE_MAX_FILE_BYTES + 1 });
    assert.ok(h.controller.view().queued.length > 0);
    assert.equal(h.controller.view().incoming.length, 1);
    const sentBefore = h.link.sent.length;
    h.setComputer(null); // the pairing is gone before the controller hears of it

    await h.controller.forgetComputer(MAC.agentId);

    const opened = started(h);
    assert.deepEqual(h.native.callsOf('cancel').map((c) => c.transferId).sort(), [id(1), id(2), id(3), ...opened].sort());
    assert.deepEqual(h.native.callsOf('forget').map((c) => c.transferId).sort(), [id(1), id(2), id(3), id(4), ...opened].sort());
    assert.equal(h.link.sent.length, sentBefore, 'no file.cancel to a forgotten computer');
    const view = h.controller.view();
    assert.deepEqual(view.rows.map((r) => r.transferId), [id(5)]);
    assert.deepEqual(view.incoming, []);
    assert.deepEqual(view.queued, []);
    assert.deepEqual(view.autoSave, [OTHER]);
    const saved = h.saved();
    assert.deepEqual(Object.keys(saved.owners), [id(5)]);
    assert.deepEqual(saved.pausedByPerson, [id(5)]);
    assert.deepEqual(saved.autoSave, [OTHER]);
    assert.deepEqual(saved.cancels, [{ agentId: OTHER, transferId: id(8) }]);
  });

  it('a pull answered after the computer was forgotten starts nothing', async () => {
    const h = harness();
    let answer: (() => void) | null = null;
    h.link.on('file.pull', () => new Promise((resolve) => (answer = () => resolve({ transferId: id(7), token: token(7), port: 47475, spkiSha256: PIN, name: 'f', size: 1, chunkSize: 8 * MB }))));
    await h.controller.start();
    await offerMany(h, 1);
    const saving = h.controller.saveAll();
    await settle();
    await h.controller.forgetComputer(MAC.agentId);
    answer!();
    await saving;
    assert.equal(started(h).length, 0);
    assert.equal(h.controller.view().rows.length, 0);
  });

  it('keeps a transfer native would not stop, and says so', async () => {
    const h = withTransfers();
    const cancel = h.native.cancel.bind(h.native);
    h.native.cancel = async (transferId) => {
      if (transferId === id(1)) throw new Error('busy');
      return cancel(transferId);
    };
    await h.controller.start();
    await h.controller.forgetComputer(MAC.agentId);
    assert.deepEqual(h.controller.view().rows.map((r) => r.transferId).sort(), [id(1), id(5)]);
    assert.ok(h.saved().owners[id(1)]);
    assert.match(h.notices.at(-1)!.title, /Couldn't stop a transfer/);
  });
});
