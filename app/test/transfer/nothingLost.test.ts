/**
 * No file is lost on its way (docs/file-transfer.md, "Waiting and trying again"): what the computer,
 * the connection or the phone holds back waits in the queue and goes on by itself; what can't be
 * moved stays in the list with its reason; and both are still there after a restart of the app.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock, type TestContext } from 'node:test';

import { rowView } from '../../src/screens/transfer/view';
import { MAX_RUNNING_TRANSFERS, SYSTEM_PAUSE_RETRY_MS } from '../../src/transfer/controller';
import { readSavedTransfers } from '../../src/transfer/saved';
import { readWaiting, type SavedWaiting, waitingText } from '../../src/transfer/waiting';
import { aRecord, FakeTransferModule } from './fakeNative';
import { type Harness, LinkError, MAC, PIN, harness, id, settle, token } from './harness';

const MB = 1000 * 1000;
const GB = 1000 * MB;
const CHUNK = 16 * 1024 * 1024;
const OTHER = 'agent-other';

/** The refusal for too many requests; a computer before 0.6.1 doesn't say how long to wait. */
const tooMany = (retryAfterMs?: number) =>
  Object.assign(new LinkError('rate_limited', 'This device is sending file requests too fast. Wait a moment and try again.'), retryAfterMs === undefined ? {} : { retryAfterMs });

const nativeRefusal = (code: string, message = code) => Object.assign(new Error(message), { code });

const files = (count: number, size = MB) => Array.from({ length: count }, (_, i) => ({ uri: `content://${i + 1}`, name: `u${i + 1}`, size }));

/** A computer that takes and offers any file. `refuse` answers a request with an error while it returns one. */
function computer(h: Harness, refuse: (method: string) => Error | null = () => null) {
  let n = 100;
  const offered = new Map<string, { name: string; size: number }>();
  const check = (method: string) => {
    const err = refuse(method);
    if (err) throw err;
  };
  const ticket = (transferId: string) => ({ transferId, token: token(++n), port: 47475, spkiSha256: PIN });
  h.link.on('file.offer', (p) => {
    check('file.offer');
    return { ...ticket(id(++n)), name: p.name, size: p.size, chunkSize: CHUNK };
  });
  h.link.on('file.pull', (p) => {
    check('file.pull');
    return { ...ticket(id(++n)), ...offered.get(p.offerId)!, chunkSize: CHUNK };
  });
  h.link.on('file.token', (p) => {
    check('file.token');
    return ticket(p.transferId);
  });
  h.link.on('file.cancel', () => {
    check('file.cancel');
    return { port: 47475, spkiSha256: PIN };
  });
  return {
    async offers(count: number, size = MB, from = 1) {
      for (let i = from; i < from + count; i++) {
        offered.set(id(i), { name: `d${i}`, size });
        await h.controller.offered({ offerId: id(i), name: `d${i}`, size });
      }
    },
  };
}

const uploads = (h: Harness) => h.native.callsOf('startUpload').map((c) => c.start);
const downloads = (h: Harness) => h.native.callsOf('startDownload').map((c) => c.start);
const waitingNames = (h: Harness) => [...h.controller.view().queued.map((o) => o.name), ...h.controller.view().queuedSends.map((q) => q.file.name)];

/** Ends every running transfer well, round after round, as a fast network does. */
async function finishAll(h: Harness, rounds = 1) {
  for (let i = 0; i < rounds; i++) {
    for (const row of h.controller.view().rows.filter((r) => r.state === 'running')) h.native.emit('onDone', { transferId: row.transferId, size: row.size });
    await settle();
    await settle();
  }
}

/** Lets the timers and the clock run on by [ms]. */
async function pass(ms: number) {
  mock.timers.tick(ms);
  await settle();
  await settle();
}

/** Time passes while Android keeps the app in the background: JavaScript's timers stand still. */
const passInBackground = (ms: number) => mock.timers.setTime(Date.now() + ms);

function clock(t: TestContext) {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_800_000_000_000 });
  t.after(() => mock.timers.reset());
}

describe('the computer says "too many"', () => {
  beforeEach((t) => clock(t as TestContext));

  it('a file sent waits in its place, without a notice, and goes on after the time it told', async () => {
    const h = harness();
    let left = 4;
    computer(h, (method) => (method === 'file.offer' && left-- <= 0 ? tooMany(700) : null));
    await h.controller.start();
    await h.controller.send(files(8));
    await finishAll(h);
    assert.deepEqual(uploads(h).map((u) => u.name), ['u1', 'u2', 'u3', 'u4']);
    assert.deepEqual(waitingNames(h), ['u5', 'u6', 'u7', 'u8'], 'they wait, in order');
    assert.deepEqual(h.notices, []);
    assert.equal(h.controller.view().rows.some((r) => r.state === 'failed'), false);

    left = 100;
    await pass(699);
    assert.equal(uploads(h).length, 4);
    await pass(1);
    await finishAll(h, 3);
    assert.deepEqual(uploads(h).map((u) => u.name), ['u1', 'u2', 'u3', 'u4', 'u5', 'u6', 'u7', 'u8']);
    assert.deepEqual(h.notices, []);
  });

  it('one that keeps saying no is quoted while the files wait, and no longer once it takes one', async () => {
    for (const told of [5_000, undefined]) {
      const h = harness();
      let isFull = true;
      const words = 'This device already has 16 transfers open. Finish or cancel some first.';
      computer(h, (method) => (isFull && method === 'file.offer' ? Object.assign(new LinkError('rate_limited', words), told ? { retryAfterMs: told } : {}) : null));
      await h.controller.start();
      await h.controller.send(files(1));
      assert.equal(h.controller.view().held, null, 'a short wait needs no word');
      for (let i = 0; i < 4; i++) await pass(5_000);
      assert.deepEqual(h.controller.view().held, { agentId: MAC.agentId, words });
      assert.deepEqual(h.notices, []);
      isFull = false;
      for (let i = 0; i < 6; i++) await pass(5_000);
      assert.equal(uploads(h).length, 1);
      assert.equal(h.controller.view().held, null);
      h.controller.stop();
    }
  });

  it('a connection that breaks off is not quoted: the screen shows it anyway', async () => {
    const h = harness();
    computer(h, () => new LinkError('offline', 'The connection to the computer dropped.'));
    await h.controller.start();
    await h.controller.send(files(1));
    for (let i = 0; i < 8; i++) await pass(30_000);
    assert.equal(h.controller.view().held, null);
  });

  it('a file coming in waits the same way', async () => {
    const h = harness();
    let left = 3;
    const mac = computer(h, (method) => (method === 'file.pull' && left-- <= 0 ? tooMany(250) : null));
    await h.controller.start();
    await mac.offers(6);
    await h.controller.saveAll();
    await finishAll(h);
    assert.equal(downloads(h).length, 3);
    assert.deepEqual(waitingNames(h), ['d4', 'd5', 'd6']);
    left = 100;
    await pass(250);
    await finishAll(h, 2);
    assert.deepEqual(downloads(h).map((d) => d.name), ['d1', 'd2', 'd3', 'd4', 'd5', 'd6']);
    assert.deepEqual(h.notices, []);
  });

  it('a computer that does not say how long is asked again after a second, then less and less often, until it takes one', async () => {
    const h = harness();
    let refuse = true;
    computer(h, (method) => (method === 'file.offer' && refuse ? tooMany() : null));
    await h.controller.start();
    await h.controller.send(files(1));
    const asked = () => h.link.sentOf('file.offer').length;
    assert.equal(asked(), 1);
    await pass(1_000);
    assert.equal(asked(), 2);
    await pass(1_000);
    assert.equal(asked(), 2, 'the second wait is longer');
    await pass(1_000);
    assert.equal(asked(), 3);
    for (let i = 0; i < 20; i++) await pass(30_000);
    assert.equal(asked(), 23, 'never less often than every half minute');
    refuse = false;
    await pass(30_000);
    assert.equal(uploads(h).length, 1);
  });

  it('all of a thousand files get there past a computer that takes 64 and then four a second (0.6.0)', async () => {
    const h = harness();
    let tokens = 64;
    let refilledAt = Date.now();
    computer(h, () => {
      tokens = Math.min(64, tokens + (Date.now() - refilledAt) / 250);
      refilledAt = Date.now();
      if (tokens < 1) return tooMany();
      tokens--;
      return null;
    });
    await h.controller.start();
    await h.controller.send(files(200));
    for (let i = 0; i < 400 && uploads(h).length < 200; i++) {
      await finishAll(h);
      await pass(250);
    }
    assert.equal(new Set(uploads(h).map((u) => u.name)).size, 200);
    assert.deepEqual(h.notices, []);
  });

  it('while Android keeps timers still in the background, the next sign from a running transfer goes on', async () => {
    const h = harness();
    let left = 2;
    computer(h, (method) => (method === 'file.offer' && left-- <= 0 ? tooMany(500) : null));
    await h.controller.start();
    await h.controller.send(files(4));
    assert.equal(uploads(h).length, 2);
    left = 100;
    passInBackground(499);
    h.native.emit('onProgress', { transferId: uploads(h)[0]!.transferId, bytesDone: 1, bytesTotal: MB, bytesPerSecond: 1 });
    await settle();
    assert.equal(uploads(h).length, 2);
    passInBackground(1);
    h.native.emit('onProgress', { transferId: uploads(h)[0]!.transferId, bytesDone: 2, bytesTotal: MB, bytesPerSecond: 1 });
    await settle();
    assert.equal(uploads(h).length, 3);
  });

  it('a computer that tells no time at all to wait is not asked without a pause', async () => {
    const h = harness();
    computer(h, (method) => (method === 'file.offer' ? tooMany(0) : null));
    await h.controller.start();
    await h.controller.send(files(1));
    assert.equal(h.link.sentOf('file.offer').length, 1);
    await pass(1_000);
    assert.ok(h.link.sentOf('file.offer').length <= 21, `${h.link.sentOf('file.offer').length} requests in a second`);
  });

  it('a clock set back does not hold the files for hours', async () => {
    const h = harness();
    let left = 0;
    computer(h, (method) => (method === 'file.offer' && left-- <= 0 ? tooMany(500) : null));
    await h.controller.start();
    await h.controller.send(files(1));
    left = 100;
    mock.timers.setTime(Date.now() - 6 * 60 * 60 * 1000);
    await h.controller.cameToFront();
    await settle();
    assert.equal(uploads(h).length, 1);
  });

  it('a transfer whose fresh go-ahead is refused waits too, and gets it later', async () => {
    const h = harness();
    let refuse = true;
    computer(h, (method) => (method === 'file.token' && refuse ? tooMany(400) : null));
    await h.controller.start();
    await h.controller.send(files(1));
    const { transferId } = uploads(h)[0]!;
    h.native.emit('onNeedsToken', { transferId });
    await settle();
    assert.equal(h.native.callsOf('provideToken').length, 0);
    refuse = false;
    await pass(400);
    assert.deepEqual(h.native.callsOf('provideToken').map((c) => c.transferId), [transferId]);
    assert.equal(h.controller.view().rows[0]!.state, 'running');
    assert.equal(h.controller.view().rows[0]!.queued ?? false, false);
  });

  it('stops when the person cancels: one, or all that wait', async () => {
    const h = harness();
    let left = 3;
    const mac = computer(h, (method) => (method !== 'file.cancel' && left-- <= 0 ? tooMany(500) : null));
    await h.controller.start();
    await mac.offers(3);
    await h.controller.send(files(6));
    await h.controller.saveAll();
    await finishAll(h);
    assert.deepEqual(waitingNames(h), ['d1', 'd2', 'd3', 'u4', 'u5', 'u6']);
    h.controller.cancelQueuedSend(h.controller.view().queuedSends[0]!.sendId);
    await h.controller.decline(id(1));
    assert.deepEqual(waitingNames(h), ['d2', 'd3', 'u5', 'u6']);
    await h.controller.cancelWaiting();
    assert.deepEqual(waitingNames(h), []);
    assert.deepEqual(h.link.sentOf('file.cancel'), [{ offerId: id(1) }, { offerId: id(2) }, { offerId: id(3) }], 'the computer hears of the offers');
    left = 100;
    await pass(60_000);
    assert.equal(uploads(h).length, 3);
    assert.equal(downloads(h).length, 0);
  });
});

describe('the connection breaks in the first request', () => {
  beforeEach((t) => clock(t as TestContext));

  for (const code of ['offline', 'timeout'] as const) {
    it(`a file sent waits and goes once the computer is back (${code})`, async () => {
      const h = harness();
      let broken = true;
      computer(h, () => (broken ? new LinkError(code, 'The connection to the computer dropped.') : null));
      await h.controller.start();
      await h.controller.send(files(5));
      assert.deepEqual(waitingNames(h), ['u1', 'u2', 'u3', 'u4', 'u5']);
      assert.deepEqual(h.notices, []);
      h.setComputer(null);
      await pass(60_000);
      broken = false;
      h.setComputer(MAC);
      await h.controller.computerChanged();
      assert.deepEqual(uploads(h).map((u) => u.name), ['u1', 'u2', 'u3']);
    });

    it(`a file the person saved is fetched once the computer is back, without asking again (${code})`, async () => {
      const h = harness();
      let broken = true;
      const mac = computer(h, () => (broken ? new LinkError(code, 'The connection to the computer dropped.') : null));
      await h.controller.start();
      await mac.offers(1);
      await h.controller.save(id(1));
      assert.deepEqual(waitingNames(h), ['d1']);
      assert.deepEqual(h.notices, []);
      broken = false;
      await h.controller.computerChanged();
      // The computer sends what still waits again on every sign-in.
      await mac.offers(1);
      await settle();
      assert.equal(h.controller.view().incoming.length, 0);
      assert.deepEqual(downloads(h).map((d) => d.name), ['d1']);
    });
  }

  it('a file asked about again is named as the same one, also after a restart of the app, and no other file is', async () => {
    const h = harness();
    const mac = computer(h, () => new LinkError('offline', 'The connection to the computer dropped.'));
    await h.controller.start();
    await h.controller.send(files(2));
    await h.controller.computerChanged();
    const asked = h.link.sentOf('file.offer') as { name: string; requestId: string }[];
    assert.deepEqual(asked.map((a) => a.name), ['u1', 'u1']);
    assert.match(asked[0]!.requestId, /^.{12,64}$/);
    assert.equal(asked[1]!.requestId, asked[0]!.requestId);
    h.controller.stop();
    await settle();

    const again = harness({ waiting: readWaiting(waitingText(h.waiting()!)) });
    computer(again);
    void mac;
    await again.controller.start();
    await again.controller.send(files(1));
    const later = again.link.sentOf('file.offer') as { name: string; requestId: string }[];
    assert.deepEqual(later.map((a) => a.name), ['u1', 'u2', 'u1']);
    assert.equal(later[0]!.requestId, asked[0]!.requestId);
    assert.equal(new Set(later.map((a) => a.requestId)).size, 3, 'the same file sent once more is another request');
  });

  it('goes on by itself when the computer never seemed gone', async () => {
    const h = harness();
    let broken = true;
    computer(h, () => (broken ? new LinkError('timeout', 'The computer took too long to answer.') : null));
    await h.controller.start();
    await h.controller.send(files(1));
    broken = false;
    await pass(1_000);
    assert.equal(uploads(h).length, 1);
  });

  it('cancelled while the computer still answers: it is told to drop what it opened', async () => {
    const h = harness();
    computer(h);
    let answer: (() => void) | null = null;
    h.link.on('file.offer', (p) => new Promise((resolve) => (answer = () => resolve({ transferId: id(7), token: token(7), port: 47475, spkiSha256: PIN, name: p.name, size: p.size, chunkSize: CHUNK }))));
    await h.controller.start();
    const sending = h.controller.send(files(1));
    await settle();
    assert.deepEqual(waitingNames(h), ['u1'], 'still in the list while it is asked about');
    await h.controller.cancelWaiting();
    answer!();
    await sending;
    assert.equal(uploads(h).length, 0);
    assert.deepEqual(h.link.sentOf('file.cancel'), [{ transferId: id(7) }]);
    assert.deepEqual(h.controller.view().rows, []);
  });

  it('what broke off on the way goes on once the computer is back, once for each time it comes back', async () => {
    const h = harness();
    computer(h);
    await h.controller.start();
    await h.controller.send(files(2));
    const [first, second] = uploads(h).map((u) => u.transferId);
    h.native.emit('onFailed', { transferId: first, code: 'unreachable', message: 'x' });
    h.native.emit('onFailed', { transferId: second, code: 'too_many_retries', message: 'x' });
    await settle();
    assert.equal(h.native.callsOf('resume').length, 0, 'not in a loop');
    await h.controller.computerChanged();
    assert.deepEqual(h.native.callsOf('resume').map((c) => c.transferId).sort(), [first, second].sort());
    assert.ok(h.controller.view().rows.every((r) => r.state === 'running' && r.failure === undefined));
  });
});

describe('the way for the files breaks while the computer still answers', () => {
  beforeEach((t) => clock(t as TestContext));

  it('the file goes on by itself after a while, and stops for good only when that never helps', async () => {
    const h = harness();
    computer(h);
    await h.controller.start();
    await h.controller.send(files(1));
    const { transferId } = uploads(h)[0]!;
    const breaks = () => h.native.emit('onFailed', { transferId, code: 'unreachable', message: 'x' });
    const resumes = () => h.native.callsOf('resume').length;
    breaks();
    assert.equal(h.controller.view().rows[0]!.state, 'failed');
    await pass(SYSTEM_PAUSE_RETRY_MS[0]);
    assert.equal(resumes(), 1);
    assert.equal(h.controller.view().rows[0]!.state, 'running');
    breaks();
    await pass(SYSTEM_PAUSE_RETRY_MS[1]);
    breaks();
    await pass(SYSTEM_PAUSE_RETRY_MS[2]);
    breaks();
    await pass(10 * 60_000);
    assert.equal(resumes(), 3, 'a way that is closed is not tried for ever');
    assert.equal(h.controller.view().rows[0]!.failure!.canRetry, true);

    await h.controller.retry(transferId);
    h.native.emit('onProgress', { transferId, bytesDone: 5, bytesTotal: MB, bytesPerSecond: 5 });
    breaks();
    await pass(SYSTEM_PAUSE_RETRY_MS[0]);
    assert.equal(resumes(), 5, 'once something moved it begins anew');
  });

  it('but not when the person took it off the list, or the fault is another', async () => {
    const h = harness();
    computer(h);
    await h.controller.start();
    await h.controller.send(files(2));
    const [first, second] = uploads(h).map((u) => u.transferId) as [string, string];
    h.native.emit('onFailed', { transferId: first, code: 'unreachable', message: 'x' });
    h.native.emit('onFailed', { transferId: second, code: 'disk_full', message: 'x' });
    await h.controller.remove(first);
    await pass(10 * 60_000);
    assert.equal(h.native.callsOf('resume').length, 0);
  });
});

describe('the numbers of a running file', () => {
  beforeEach((t) => clock(t as TestContext));

  it('claim no speed and no time left once nothing has moved for a moment', async () => {
    const h = harness();
    computer(h);
    await h.controller.start();
    await h.controller.send(files(1));
    const { transferId } = uploads(h)[0]!;
    const shown = () => rowView(h.controller.view().rows[0]!, 'MacBook', 'android');
    const moves = (bytesDone: number) => h.native.emit('onProgress', { transferId, bytesDone, bytesTotal: MB, bytesPerSecond: 50_000 });
    moves(100_000);
    await pass(2_000);
    moves(200_000);
    await pass(2_000);
    assert.deepEqual([shown().speed, shown().timeLeft], ['50 KB/s', '16 s left']);
    // The Wi-Fi is gone. The phone tries again for half a minute before it says so.
    await pass(1_500);
    assert.deepEqual([shown().status, shown().speed, shown().timeLeft], ['200 KB of 1 MB', null, null]);
    moves(300_000);
    assert.equal(shown().speed, '50 KB/s');
    h.native.emit('onDone', { transferId, size: MB });
    await pass(5_000);
    assert.equal(shown().status, 'Sent, 1 MB');
  });
});

describe('a file that waits for the way in', () => {
  beforeEach((t) => clock(t as TestContext));

  it('asks again after a while when it did not get it, though the link never dropped', async () => {
    for (const fault of ['the phone', 'the computer'] as const) {
      const h = harness();
      let isBroken = true;
      computer(h, (method) => (isBroken && fault === 'the computer' && method === 'file.token' ? new LinkError('failed', 'The agent hit an error.') : null));
      const provide = h.native.provideToken.bind(h.native);
      h.native.provideToken = async (...given) => {
        if (isBroken && fault === 'the phone') throw nativeRefusal('internal', 'No.');
        await provide(...given);
      };
      await h.controller.start();
      await h.controller.send(files(1));
      h.native.emit('onNeedsToken', { transferId: uploads(h)[0]!.transferId });
      await settle();
      assert.equal(h.controller.view().rows[0]!.state, 'waiting-token');
      isBroken = false;
      await pass(SYSTEM_PAUSE_RETRY_MS[0]);
      assert.equal(h.controller.view().rows[0]!.state, 'running', `${fault} refused once`);
      h.controller.stop();
    }
  });
});

describe('a file from the computer', () => {
  beforeEach((t) => clock(t as TestContext));

  it('is on the phone\'s list on disk before the computer hears that it is wanted, in few writes', async () => {
    const h = harness();
    const mac = computer(h);
    let writes = 0;
    const save = h.controller['deps'].waiting!.save;
    h.controller['deps'].waiting!.save = async (list) => {
      writes++;
      await settle();
      await save(list);
    };
    const unknown: string[] = [];
    const link = h.link.request.bind(h.link);
    h.link.request = (async (method: 'file.pull', params: { offerId: string }) => {
      if (method === 'file.pull' && !h.waiting()?.saves.some((o) => o.offerId === params.offerId)) unknown.push(params.offerId);
      return link(method, params);
    }) as typeof h.link.request;
    await h.controller.start();
    await h.controller.setAutoSave(MAC.agentId, true);
    await mac.offers(40);
    for (let i = 0; i < 60; i++) await settle();
    assert.ok(h.link.sentOf('file.pull').length >= MAX_RUNNING_TRANSFERS);
    assert.deepEqual(unknown, []);
    assert.ok(writes <= 8, `${writes} writes`);
  });
});

describe('a file cancelled in the moment the computer opens it', () => {
  it('is dropped there too, at the next connection when the Wi-Fi goes in that moment', async () => {
    const h = harness();
    const mac = computer(h);
    const lost = () => {
      throw new LinkError('offline', 'The connection to the computer dropped.');
    };
    h.link.on('file.cancel', lost);
    await h.controller.start();
    await mac.offers(1);
    const saving = h.controller.save(id(1));
    await h.controller.cancelWaiting();
    await saving;
    await settle();
    assert.equal(h.native.callsOf('startDownload').length, 0);
    h.setComputer(null);
    const heard: unknown[] = [];
    h.link.on('file.cancel', (what) => {
      heard.push(what);
      return {} as never;
    });
    h.setComputer(MAC);
    await h.controller.computerChanged();
    assert.ok(heard.some((what) => (what as { transferId?: string }).transferId), `told: ${JSON.stringify(heard)}`);
  });
});

describe('Android starts nothing while the app is not on screen', () => {
  beforeEach((t) => clock(t as TestContext));

  /** `asleep` makes native refuse every new transfer, as Android 14 does behind a locked screen. */
  function phone() {
    const h = harness();
    const state = { asleep: false };
    const { startUpload, startDownload } = h.native;
    const check = () => {
      if (state.asleep) throw nativeRefusal('not_allowed', 'Android only starts a transfer while AuthDeck is on screen. Open AuthDeck and try again.');
    };
    h.native.startUpload = async (start) => {
      check();
      return startUpload.call(h.native, start);
    };
    h.native.startDownload = async (start) => {
      check();
      return startDownload.call(h.native, start);
    };
    return { h, state };
  }

  it('files sent wait, the computer keeps nothing open for them, and all go when it is in front again', async () => {
    const { h, state } = phone();
    computer(h);
    await h.controller.start();
    await h.controller.send(files(20));
    state.asleep = true;
    await finishAll(h);
    assert.equal(uploads(h).length, MAX_RUNNING_TRANSFERS);
    assert.equal(waitingNames(h).length, 17);
    assert.deepEqual(waitingNames(h).slice(0, 2), ['u4', 'u5'], 'in their old order');
    const refused = h.link.sentOf('file.offer').length - MAX_RUNNING_TRANSFERS;
    assert.ok(refused >= 1 && refused <= MAX_RUNNING_TRANSFERS, `${refused} asked in vain`);
    assert.equal(h.link.sentOf('file.cancel').length, refused);
    assert.deepEqual(h.notices, []);
    assert.equal(h.controller.view().rows.length, MAX_RUNNING_TRANSFERS);

    state.asleep = false;
    await h.controller.cameToFront();
    await finishAll(h, 6);
    assert.deepEqual(uploads(h).map((u) => u.name), files(20).map((f) => f.name));
  });

  it('files coming in wait, and what the computer opened for them is used', async () => {
    const { h, state } = phone();
    const mac = computer(h);
    await h.controller.start();
    await mac.offers(5);
    await h.controller.saveAll();
    state.asleep = true;
    await finishAll(h);
    assert.deepEqual(waitingNames(h), ['d4', 'd5']);
    assert.deepEqual(h.link.sentOf('file.cancel'), []);
    assert.deepEqual(h.notices, []);
    state.asleep = false;
    await h.controller.cameToFront();
    assert.deepEqual(downloads(h).map((d) => d.name), ['d1', 'd2', 'd3', 'd4', 'd5']);
    const pulls = h.link.sentOf('file.pull').map((p) => (p as { offerId: string }).offerId);
    assert.equal(new Set(pulls).size, pulls.length, 'an offer is pulled once');
  });

  it('a file cancelled while it waits like that is dropped on the computer too', async () => {
    const { h, state } = phone();
    const mac = computer(h);
    await h.controller.start();
    await mac.offers(1);
    state.asleep = true;
    await h.controller.saveAll();
    assert.deepEqual(waitingNames(h), ['d1']);
    await h.controller.decline(id(1));
    const [cancel] = h.link.sentOf('file.cancel') as { transferId?: string }[];
    assert.ok(cancel?.transferId, 'by the transfer it opened');
  });
});

describe('Android refuses to start a file although the app is on screen', () => {
  it('the person hears of it after a few tries instead of a file that waits for ever', async (t) => {
    clock(t);
    const h = harness({ onScreen: () => true });
    computer(h);
    h.native.startUpload = async () => {
      throw nativeRefusal('not_allowed', "Android didn't start the transfer. Open AuthDeck and try again.");
    };
    await h.controller.start();
    await h.controller.send(files(1));
    assert.deepEqual([waitingNames(h), h.notices], [['u1'], []]);
    for (let i = 0; i < 4; i++) await pass(30_000);
    assert.deepEqual(h.controller.view().unsent.map((f) => [f.name, f.reason, f.canRetry]), [['u1', "Android didn't start the transfer. Open AuthDeck and try again.", true]]);
    assert.equal(h.notices.length, 1);
    assert.equal(h.link.sentOf('file.offer').length, 3);
    assert.equal(h.link.sentOf('file.cancel').length, 3, 'the computer keeps nothing open');
  });
});

describe('what can not be moved', () => {
  it('stays in the list with its reason, and one button tries all of it again', async () => {
    const h = harness();
    let full = true;
    let n = 0;
    computer(h);
    h.link.on('file.offer', (p) =>
      full && p.size > MB
        ? { port: 47475, spkiSha256: PIN, refused: 'insufficient_space', needed: p.size + 300 * MB, free: 5 * MB }
        : { transferId: id(500 + ++n), token: token(n), port: 47475, spkiSha256: PIN, name: p.name, size: p.size, chunkSize: CHUNK },
    );
    const { startUpload } = h.native;
    let unreadable = 'content://gone';
    h.native.startUpload = async (start) => {
      if (start.sourceUri === unreadable) throw nativeRefusal('source_unreadable', 'The file is gone or cannot be opened. Pick it again.');
      return startUpload.call(h.native, start);
    };
    await h.controller.start();
    await h.controller.send([
      { uri: 'content://a', name: 'a.mov', size: 3 * GB },
      { uri: 'content://gone', name: 'gone.txt', size: MB },
      { uri: 'content://c', name: 'c.txt', size: MB },
      { uri: 'content://b', name: 'b.mov', size: 2 * GB },
    ]);
    assert.deepEqual(uploads(h).map((u) => u.name), ['c.txt']);
    const unsent = h.controller.view().unsent;
    assert.deepEqual(unsent.map((f) => [f.name, f.size, f.direction, f.computerName, f.canRetry]), [
      ['a.mov', 3 * GB, 'upload', 'MacBook', true],
      ['gone.txt', MB, 'upload', 'MacBook', true],
      ['b.mov', 2 * GB, 'upload', 'MacBook', true],
    ]);
    assert.match(unsent[0]!.reason, /MacBook needs 3\.3 GB free.*has 5 MB/);
    assert.match(unsent[1]!.reason, /Pick it again/);
    assert.equal(h.notices.length, 2, 'one notice for each kind, not one for each file');

    full = false;
    unreadable = '';
    await h.controller.tryAllAgain();
    await finishAll(h, 2);
    assert.deepEqual(h.controller.view().unsent, []);
    assert.deepEqual(uploads(h).map((u) => u.name), ['c.txt', 'a.mov', 'gone.txt', 'b.mov']);
  });

  it('the same button tries the transfers again that stopped on their way', async () => {
    const h = harness();
    computer(h);
    await h.controller.start();
    await h.controller.send(files(3));
    const [first, second, third] = uploads(h).map((u) => u.transferId);
    h.native.emit('onFailed', { transferId: first, code: 'disk_full', message: 'x' });
    h.native.emit('onFailed', { transferId: second, code: 'pin_mismatch', message: 'x' });
    await settle();
    await h.controller.tryAllAgain();
    await settle();
    assert.deepEqual(h.native.callsOf('resume').map((c) => c.transferId), [first], 'not one that needs pairing, not one that runs');
    assert.equal(h.controller.view().rows.find((r) => r.transferId === third)!.state, 'running');
  });

  it('many that fail alike are told in one notice', async () => {
    const h = harness();
    computer(h, (method) => (method === 'file.offer' ? new LinkError('failed', "The folder for received files can't be written.") : null));
    await h.controller.start();
    await h.controller.send(files(40));
    assert.equal(h.controller.view().unsent.length, 40);
    assert.equal(h.notices.length, 1);
    assert.match(h.notices[0]!.title, /Couldn't send 40 of the files/);
    assert.equal(h.controller.view().unsent[0]!.reason, "The folder for received files can't be written.");
  });

  it('one of them, or all, can be taken off the list', async () => {
    const h = harness();
    const mac = computer(h, (method) => (method === 'file.offer' ? new LinkError('failed', 'No.') : null));
    await h.controller.start();
    await h.controller.send(files(3));
    const { unsent } = h.controller.view();
    await h.controller.removeUnsent(unsent[1]!.key);
    assert.deepEqual(h.controller.view().unsent.map((f) => f.name), ['u1', 'u3']);
    await h.controller.removeStopped();
    assert.deepEqual(h.controller.view().unsent, []);
    await mac.offers(1);
    assert.equal(h.controller.view().incoming.length, 1, 'the computer goes on as before');
  });

  it('a transfer that stopped leaves its place on the computer when it is taken off the list', async () => {
    const h = harness();
    computer(h);
    await h.controller.start();
    await h.controller.send(files(4));
    const [first, second, third, fourth] = [...uploads(h), ...(await finishAll(h), uploads(h).slice(3))].map((u) => u.transferId);
    h.native.emit('onFailed', { transferId: fourth, code: 'too_many_retries', message: 'x' });
    await settle();
    await h.controller.remove(first!);
    assert.deepEqual(h.link.sentOf('file.cancel'), [], 'one that arrived has no place any more');
    await h.controller.remove(fourth!);
    assert.deepEqual(h.link.sentOf('file.cancel'), [{ transferId: fourth }], 'or 16 of them would keep every other file waiting');
    assert.deepEqual(h.controller.view().rows.map((r) => r.transferId).sort(), [second, third].sort());
  });

  it('is not cleared away with the finished ones, and goes in one step of its own', async () => {
    const h = harness();
    const mac = computer(h);
    let refuse = false;
    h.link.on('file.offer', (p) => {
      if (refuse) throw new LinkError('failed', 'No.');
      return { transferId: id(700 + h.link.sent.length), token: token(1), port: 47475, spkiSha256: PIN, name: p.name, size: p.size, chunkSize: CHUNK };
    });
    await h.controller.start();
    await h.controller.send(files(3));
    const [done, failed, forgotten] = uploads(h).map((u) => u.transferId);
    h.native.emit('onDone', { transferId: done, size: MB });
    h.native.emit('onFailed', { transferId: failed, code: 'disk_full', message: 'x' });
    h.native.emit('onFailed', { transferId: forgotten, code: 'transfer_unknown', message: 'x' });
    refuse = true;
    await h.controller.send(files(5).slice(3));
    await h.controller.clearFinished();
    assert.deepEqual(h.controller.view().rows.map((r) => r.state), ['failed', 'failed']);
    assert.equal(h.controller.view().unsent.length, 2);

    await mac.offers(1);
    await h.controller.removeStopped();
    assert.deepEqual([h.controller.view().rows, h.controller.view().unsent], [[], []]);
    assert.deepEqual(h.link.sentOf('file.cancel'), [{ transferId: failed }], 'the computer forgot the other one itself');
    assert.equal(h.controller.view().incoming.length, 1);
  });

  it('a full phone is seen before the file is asked for, so it can still be had later', async () => {
    let room = 5 * MB;
    const h = harness({ roomHere: () => room });
    const mac = computer(h);
    await h.controller.start();
    await mac.offers(3, 4 * MB);
    await h.controller.saveAll();
    // The first takes 4 of the 5 MB; what it still has to write is counted.
    assert.deepEqual(downloads(h).map((d) => d.name), ['d1']);
    assert.equal(h.link.sentOf('file.pull').length, 1);
    assert.deepEqual(h.link.sentOf('file.cancel'), []);
    assert.deepEqual(h.controller.view().unsent.map((f) => [f.name, f.direction, f.canRetry]), [['d2', 'download', true], ['d3', 'download', true]]);
    assert.match(h.controller.view().unsent[0]!.reason, /needs 8 MB free on this phone/);
    assert.equal(h.notices.length, 1);
    assert.match(h.notices[0]!.title, /2 of the files didn't fit on this phone/);

    // The computer sends its offers again on sign-in; these are known.
    await mac.offers(3, 4 * MB);
    assert.equal(h.controller.view().incoming.length, 0);
    room = 100 * MB;
    await h.controller.tryAllAgain();
    assert.deepEqual(downloads(h).map((d) => d.name), ['d1', 'd2', 'd3']);
  });

  it('where only the phone itself knows its room, one file finds out for the others, and it can be tried again too', async () => {
    const h = harness();
    const mac = computer(h);
    const { startDownload } = h.native;
    let isFull = true;
    h.native.startDownload = async (start) => {
      if (isFull && start.size > MB) throw nativeRefusal('insufficient_space', 'The phone needs more room.');
      return startDownload.call(h.native, start);
    };
    await h.controller.start();
    await mac.offers(3, 4 * MB);
    await mac.offers(1, MB, 4);
    await h.controller.saveAll();
    assert.deepEqual(downloads(h).map((d) => d.name), ['d4'], 'a small one still fits');
    assert.deepEqual(h.controller.view().unsent.map((f) => [f.name, f.canRetry]), [['d1', true], ['d2', true], ['d3', true]]);
    assert.match(h.controller.view().unsent[0]!.reason, /needs 4 MB free on this phone/);
    assert.deepEqual(h.link.sentOf('file.pull'), [{ offerId: id(1) }, { offerId: id(4) }], 'the others stay as they are on the computer');
    assert.deepEqual(h.link.sentOf('file.cancel'), []);

    isFull = false;
    await h.controller.tryAllAgain();
    await finishAll(h, 2);
    assert.deepEqual(downloads(h).map((d) => d.name), ['d4', 'd1', 'd2', 'd3']);
    assert.deepEqual(h.controller.view().unsent, []);
  });

  it('few of them keep their place on the computer, or no other file could start', async () => {
    const h = harness();
    const mac = computer(h);
    h.native.startDownload = async () => {
      throw nativeRefusal('insufficient_space');
    };
    await h.controller.start();
    // Each is smaller than the last, so each may fit.
    for (let i = 1; i <= 8; i++) await mac.offers(1, (20 - i) * MB, i);
    await h.controller.saveAll();
    assert.deepEqual(h.controller.view().unsent.map((f) => f.canRetry), [true, true, true, true, false, false, false, false]);
    assert.match(h.controller.view().unsent[7]!.reason, /needs 12 MB free.*Send it again from there/);
    assert.equal(h.link.sentOf('file.cancel').length, 4);
  });

  it('and one that is taken off the list instead is dropped on the computer', async () => {
    const h = harness();
    const mac = computer(h);
    h.native.startDownload = async () => {
      throw nativeRefusal('insufficient_space');
    };
    await h.controller.start();
    await mac.offers(2);
    await h.controller.saveAll();
    await h.controller.removeStopped();
    const [first, second] = h.link.sentOf('file.cancel') as { transferId?: string; offerId?: string }[];
    assert.ok(first!.transferId, 'the one the computer has opened, by its transfer');
    assert.deepEqual(second, { offerId: id(2) });
  });

  it('a file the computer no longer has is said so, and is not asked for in vain', async () => {
    const h = harness();
    const mac = computer(h, (method) => (method === 'file.pull' ? new LinkError('not_found', 'gone') : null));
    await h.controller.start();
    await mac.offers(1);
    await h.controller.saveAll();
    const [file] = h.controller.view().unsent;
    assert.equal(file!.canRetry, false);
    assert.match(file!.reason, /no longer has this transfer/);
    await h.controller.tryAllAgain();
    assert.equal(h.link.sentOf('file.pull').length, 1);
    assert.equal(h.controller.view().unsent.length, 1);
  });

  it('an upload the computer dropped can be sent afresh from the list', async () => {
    const h = harness();
    let gone = false;
    computer(h, (method) => (method === 'file.token' && gone ? new LinkError('not_found', 'gone') : null));
    await h.controller.start();
    await h.controller.send(files(1));
    const { transferId } = uploads(h)[0]!;
    gone = true;
    h.native.emit('onFailed', { transferId, code: 'transfer_unknown', message: 'x' });
    await settle();
    assert.equal(h.controller.view().rows[0]!.failure!.canRetry, true);
    await h.controller.tryAllAgain();
    await settle();
    assert.deepEqual(uploads(h).map((u) => u.sourceUri), ['content://1', 'content://1']);
    assert.equal(h.controller.view().rows.length, 1);
  });
});

describe('Try again, tapped twice', () => {
  it('sends the file once, whatever it stopped for and however long the phone takes to let go of the old transfer', async () => {
    for (const code of ['source_changed', 'transfer_unknown'] as const) {
      const h = harness();
      computer(h, (method) => (method === 'file.token' ? new LinkError('not_found', 'The computer has no such transfer.') : null));
      await h.controller.start();
      await h.controller.send(files(1));
      const { transferId } = uploads(h)[0]!;
      h.native.emit('onFailed', { transferId, code, message: 'x' });
      const forget = h.native.forget.bind(h.native);
      h.native.forget = async (gone) => {
        for (let i = 0; i < 3; i++) await settle();
        await forget(gone);
      };
      const first = h.controller.retry(transferId);
      const second = settle().then(() => h.controller.retry(transferId));
      const third = settle().then(() => h.controller.tryAllAgain());
      await Promise.all([first, second, third]);
      for (let i = 0; i < 5; i++) await settle();
      assert.equal(uploads(h).length, 2, `${code}: the first time, and once more`);
      assert.deepEqual(h.notices, []);
    }
  });
});

describe('the phone is full', () => {
  it('and can not even write its lists: every file goes on its way all the same', async () => {
    const h = harness();
    computer(h);
    h.controller['deps'].storage.save = async () => {
      throw new Error('database or disk is full');
    };
    h.controller['deps'].waiting!.save = async () => {
      throw new Error('database or disk is full');
    };
    let refused = 0;
    const start = h.native.startUpload.bind(h.native);
    h.native.startUpload = async (upload) => {
      if (upload.name === 'u2' && refused++ === 0) throw nativeRefusal('internal', 'Try again.');
      await start(upload);
    };
    await h.controller.start();
    await h.controller.send(files(6));
    await finishAll(h, 4);
    assert.deepEqual(uploads(h).map((u) => u.name), ['u1', 'u3', 'u4', 'u5', 'u6']);
    assert.deepEqual(h.controller.view().unsent.map((f) => [f.name, f.reason]), [['u2', 'Try again.']]);
    assert.ok(h.controller.view().rows.every((row) => row.state === 'done'), 'no row is left that nothing moves');
    await h.controller.tryAllAgain();
    assert.equal(uploads(h).at(-1)!.name, 'u2');
    await finishAll(h);
    await h.controller.clearFinished();
    assert.equal(h.controller.view().rows.length, 0);
  });
});

describe('a file that changes', () => {
  it('while it waits is offered with the size it has now', async () => {
    const sizes: Record<string, number> = { 'content://1': 10 };
    const h = harness({ sizeOf: (uri) => sizes[uri] ?? null });
    computer(h);
    h.setComputer(null);
    h.setChosen({ agentId: MAC.agentId, name: MAC.name });
    await h.controller.start();
    await h.controller.send([{ uri: 'content://1', name: 'log.txt', size: 10 }, { uri: 'content://2', name: 'x', size: 20 }]);
    sizes['content://1'] = 4_000;
    h.setComputer(MAC);
    await h.controller.computerChanged();
    assert.deepEqual(uploads(h).map((u) => [u.name, u.size]), [['log.txt', 4_000], ['x', 20]], 'one that can not be measured keeps its size');
  });

  // Android calls it a wrong size, an iPhone a file that changed.
  for (const code of ['bad_input', 'source_changed']) {
    it(`and whose size only shows when it is opened is offered once more, as it is then (${code})`, async () => {
      let size = 4_000;
      const h = harness({ sizeOf: (_uri, isWrong) => (isWrong ? size : null) });
      computer(h);
      const { startUpload } = h.native;
      h.native.startUpload = async (start) => {
        if (start.size !== size) throw nativeRefusal(code, `The file is ${size} bytes, not the ${start.size} offered.`);
        return startUpload.call(h.native, start);
      };
      await h.controller.start();
      await h.controller.send([{ uri: 'content://1', name: 'log.txt', size: 10 }]);
      assert.deepEqual(uploads(h).map((u) => u.size), [4_000]);
      assert.equal(h.link.sentOf('file.cancel').length, 1, 'the computer drops what it opened for the old size');
      assert.deepEqual(h.notices, []);

      // One that is another size each time is not offered for ever.
      h.native.startUpload = async (start) => {
        size += 1;
        throw nativeRefusal(code, `The file is ${size} bytes, not the ${start.size} offered.`);
      };
      await h.controller.send([{ uri: 'content://2', name: 'busy.log', size: 10 }]);
      const [file] = h.controller.view().unsent;
      assert.match(file!.reason, /changed on this phone while it was being sent/);
      assert.equal(file!.canRetry, true);
      assert.equal(h.link.sentOf('file.offer').length, 4);
    });
  }

  it('while it is sent is told, and Try again sends it as it is now', async () => {
    let size = 100;
    const h = harness({ sizeOf: () => size });
    computer(h);
    await h.controller.start();
    await h.controller.send([{ uri: 'content://1', name: 'log.txt', size: 100 }]);
    const { transferId } = uploads(h)[0]!;
    h.native.emit('onFailed', { transferId, code: 'source_changed', message: 'x' });
    await settle();
    const row = h.controller.view().rows[0]!;
    assert.match(row.failure!.message, /changed on this phone while it was being sent/);
    assert.equal(row.failure!.canRetry, true);
    size = 140;
    await h.controller.retry(transferId);
    await settle();
    assert.equal(h.native.callsOf('resume').length, 0, 'half of the old and half of the new is no file');
    assert.deepEqual(h.link.sentOf('file.cancel'), [{ transferId }]);
    assert.deepEqual(uploads(h).map((u) => u.size), [100, 140]);
    assert.equal(h.controller.view().rows.length, 1);
  });
});

describe('after a restart of the app', () => {
  const LATER = 1_800_000_000_000;

  it('what waited goes on, and what could not be moved is still in the list', async () => {
    const h = harness({ now: () => LATER });
    let refusal = new LinkError('failed', 'No.');
    const mac = computer(h, () => refusal);
    await h.controller.start();
    await h.controller.send(files(1));
    refusal = new LinkError('offline', 'The connection to the computer dropped.');
    await h.controller.send(files(5).slice(1));
    await mac.offers(1);
    await h.controller.save(id(1));
    h.controller.stop();
    await settle();
    const kept = h.waiting()!;
    assert.deepEqual(kept.sends.map((s) => [s.agentId, s.file.name]), [[MAC.agentId, 'u2'], [MAC.agentId, 'u3'], [MAC.agentId, 'u4'], [MAC.agentId, 'u5']]);
    assert.deepEqual(kept.saves.map((o) => o.name), ['d1']);
    assert.deepEqual(kept.unsent.map((f) => f.name), ['u1']);

    const again = harness({ waiting: kept, now: () => LATER + 60_000 });
    const back = computer(again);
    await back.offers(1);
    await settle();
    await finishAll(again, 3);
    assert.equal(again.controller.view().incoming.length, 0, 'the person said yes to it already');
    assert.deepEqual(downloads(again).map((d) => d.name), ['d1']);
    assert.deepEqual(uploads(again).map((u) => u.name), ['u2', 'u3', 'u4', 'u5']);
    assert.deepEqual(again.controller.view().unsent.map((f) => f.name), ['u1']);
    again.controller.stop();
    await settle();
    assert.deepEqual([again.waiting()!.sends, again.waiting()!.saves], [[], []], 'nothing is sent twice after the next start');
  });

  it('a file that started right before the app was ended is not moved twice', async () => {
    const kept = {
      at: LATER,
      sends: files(2).map((file) => ({ agentId: MAC.agentId, file })),
      saves: [1, 2].map((n) => ({ agentId: MAC.agentId, offerId: id(n), name: `d${n}`, size: MB })),
      unsent: [],
    };
    const native = new FakeTransferModule();
    native.records = [
      aRecord({ transferId: id(50), direction: 'upload', name: 'u1', size: MB, state: 'done', updatedAt: LATER + 300 }),
      aRecord({ transferId: id(51), direction: 'download', name: 'd1', size: MB, state: 'done', updatedAt: LATER + 300 }),
      // The same file as one that waits, sent long before: it goes once more, as the person wanted.
      aRecord({ transferId: id(52), direction: 'upload', name: 'u2', size: MB, state: 'done', updatedAt: LATER - 60_000 }),
    ];
    const owners = { [id(50)]: { agentId: MAC.agentId, sourceUri: 'content://1' }, [id(51)]: { agentId: MAC.agentId }, [id(52)]: { agentId: MAC.agentId, sourceUri: 'content://2' } };
    const h = harness({ native, waiting: kept, saved: { owners }, now: () => LATER + 60_000 });
    const mac = computer(h);
    h.setComputer(null);
    await h.controller.start();
    assert.deepEqual(waitingNames(h), ['d2', 'u2']);

    // Should the computer still offer it, then it was another file: the person is asked.
    h.setComputer(MAC);
    await mac.offers(1);
    assert.deepEqual(h.controller.view().incoming.map((o) => o.name), ['d1']);
  });

  it('files are on disk the moment they are sent, however lately the list was written', async () => {
    const h = harness({ computer: null, now: () => LATER });
    h.setChosen(MAC);
    await h.controller.start();
    await h.controller.send(files(1));
    await h.controller.send(files(3).slice(1));
    await settle();
    assert.deepEqual(h.waiting()!.sends.map((s) => s.file.name), ['u1', 'u2', 'u3']);
  });

  it('a file the app was ended with while the phone began to move it still waits, once', async () => {
    let now = LATER;
    const h = harness({ now: () => now });
    const mac = computer(h);
    await h.controller.start();
    now += 2_000;
    // Android has not taken them yet when it ends the app.
    h.native.startUpload = () => new Promise(() => {});
    h.native.startDownload = () => new Promise(() => {});
    void h.controller.send(files(1));
    void mac.offers(1).then(() => h.controller.save(id(1)));
    for (let i = 0; i < 5; i++) await settle();
    now += 2_000;
    void h.controller.send(files(2).slice(1));
    for (let i = 0; i < 5; i++) await settle();
    const kept = readWaiting(waitingText(h.waiting()!))!;
    assert.deepEqual([kept.sends.map((s) => s.file.name), kept.saves.map((o) => o.name)], [['u1', 'u2'], ['d1']]);

    const again = harness({ waiting: kept, now: () => now, computer: null });
    await again.controller.start();
    assert.deepEqual(waitingNames(again), ['d1', 'u1', 'u2']);

    // Had Android taken the first one after all, it goes on there and waits here no longer.
    const native = new FakeTransferModule();
    native.records = [aRecord({ transferId: kept.sends[0]!.transferId!, name: 'another name', size: MB, updatedAt: LATER })];
    const taken = harness({ native, waiting: kept, now: () => now, computer: null });
    await taken.controller.start();
    assert.deepEqual(waitingNames(taken), ['d1', 'u2']);
  });

  it('of files that are alike only as many are taken off the list as did start', async () => {
    const [file] = files(1);
    const kept = {
      at: LATER,
      sends: [file!, file!, file!].map((f) => ({ agentId: MAC.agentId, file: f })),
      saves: [1, 2, 3].map((n) => ({ agentId: MAC.agentId, offerId: id(n), name: 'image.png', size: MB })),
      unsent: [],
      underWay: [id(60)],
    };
    const native = new FakeTransferModule();
    native.records = [
      aRecord({ transferId: id(50), name: 'u1', size: MB, state: 'done', updatedAt: LATER + 300 }),
      aRecord({ transferId: id(51), direction: 'download', name: 'image.png', size: MB, state: 'done', updatedAt: LATER + 300 }),
      // It moved already when the list was written, so it is not one of those that waited.
      aRecord({ transferId: id(60), direction: 'download', name: 'image.png', size: MB, state: 'done', updatedAt: LATER + 300 }),
    ];
    const owners = { [id(50)]: { agentId: MAC.agentId, sourceUri: file!.uri }, [id(51)]: { agentId: MAC.agentId }, [id(60)]: { agentId: MAC.agentId } };
    const h = harness({ native, waiting: kept, saved: { owners }, computer: null, now: () => LATER + 60_000 });
    await h.controller.start();
    assert.deepEqual(waitingNames(h), ['image.png', 'image.png', 'u1', 'u1']);
  });

  it('is written whole at once when it is taken up: the app may be ended again right then', async () => {
    const kept = {
      at: LATER,
      sends: files(1).map((file) => ({ agentId: MAC.agentId, file })),
      saves: [{ agentId: MAC.agentId, offerId: id(1), name: 'd1', size: MB }],
      unsent: [{ key: 'send-1', direction: 'upload' as const, agentId: MAC.agentId, name: 'u9', size: MB, uri: 'content://9', reason: 'No.', canRetry: true }],
    };
    const h = harness({ waiting: kept, computer: null, now: () => LATER + 60_000 });
    const writes: SavedWaiting[] = [];
    h.controller['deps'].waiting!.save = async (next) => void writes.push(next);
    await h.controller.start();
    await settle();
    assert.ok(writes.length > 0);
    for (const written of writes) assert.deepEqual([written.sends.length, written.saves.length, written.unsent.length], [1, 1, 1]);
  });

  it('a file that stopped because the computer gave it up is still there to be tried again, not one the person cancelled', async () => {
    const native = new FakeTransferModule();
    native.records = [
      aRecord({ transferId: id(50), name: 'u1', size: MB, state: 'paused', updatedAt: LATER }),
      aRecord({ transferId: id(51), name: 'u2', size: MB, state: 'cancelled', updatedAt: LATER - 1 }),
    ];
    const owners = { [id(50)]: { agentId: MAC.agentId, sourceUri: 'content://1' }, [id(51)]: { agentId: MAC.agentId, sourceUri: 'content://2' } };
    const h = harness({ native, saved: { owners } });
    computer(h, (method) => (method === 'file.token' ? new LinkError('not_found', 'The computer has no such transfer.') : null));
    await h.controller.start();
    assert.equal(h.controller.view().rows[0]!.failedBy, 'transfer_unknown');

    // The phone's transfers have ended it as if it had been cancelled.
    const next = new FakeTransferModule();
    next.records = native.records.map((record) => ({ ...record, state: 'cancelled' as const }));
    const gone: string[] = [];
    const again = harness({ native: next, saved: readSavedTransfers(JSON.stringify(h.saved())), letGo: (list) => gone.push(...list.map((file) => file.uri)) });
    computer(again, (method) => (method === 'file.token' ? new LinkError('not_found', 'The computer has no such transfer.') : null));
    await again.controller.start();
    assert.deepEqual(again.controller.view().rows.map((r) => [r.name, r.state, r.failure?.canRetry]), [['u1', 'failed', true], ['u2', 'cancelled', undefined]]);
    assert.deepEqual(gone, ['content://2'], 'the copy it is sent from is still needed');
    await again.controller.tryAllAgain();
    assert.deepEqual(uploads(again).map((u) => u.sourceUri), ['content://1']);
  });

  it('closed and opened again without ending, it has everything once, and knows what went on meanwhile', async () => {
    const h = harness({ now: () => LATER });
    computer(h);
    await h.controller.start();
    await h.controller.send(files(6));
    h.native.emit('onFailed', { transferId: uploads(h)[0]!.transferId, code: 'pin_mismatch', message: 'x' });
    await settle();
    // The back button closes the screens; the transfers go on in the background, and nobody listens.
    h.controller.stop();
    const started = uploads(h);
    h.native.records = started.map((u, i) =>
      aRecord({ transferId: u.transferId, name: u.name, size: u.size, bytesDone: u.size, state: i === 0 ? 'failed' : 'done', error: i === 0 ? 'pin_mismatch' : undefined, updatedAt: LATER + i }),
    );
    await h.controller.start();
    await settle();
    assert.deepEqual(h.controller.view().rows.filter((r) => started.some((u) => u.transferId === r.transferId)).map((r) => [r.name, r.state]), [['u4', 'done'], ['u3', 'done'], ['u2', 'done'], ['u1', 'failed']]);
    assert.deepEqual(uploads(h).map((u) => u.name), ['u1', 'u2', 'u3', 'u4', 'u5', 'u6'], 'each once, and the last ones started');
    assert.deepEqual(waitingNames(h), []);
  });

  it('files that waited for more than a day ask first', async () => {
    const kept = { at: LATER, sends: files(2).map((file) => ({ agentId: MAC.agentId, file })), saves: [], unsent: [] };
    const h = harness({ waiting: kept, now: () => LATER + 25 * 60 * 60 * 1000 });
    computer(h);
    await h.controller.start();
    assert.equal(uploads(h).length, 0);
    assert.deepEqual(h.controller.view().unsent.map((f) => [f.name, f.canRetry]), [['u1', true], ['u2', true]]);
    await h.controller.tryAllAgain();
    assert.equal(uploads(h).length, 2);
  });

  it('forgetting the computer empties what waits for it, on disk as well', async () => {
    const h = harness({ now: () => LATER });
    computer(h, (method) => (method === 'file.offer' ? new LinkError('failed', 'No.') : null));
    await h.controller.start();
    await h.controller.send(files(2));
    h.setComputer(null);
    h.setChosen({ agentId: MAC.agentId, name: MAC.name });
    await h.controller.send(files(2));
    await h.controller.forgetComputer(MAC.agentId);
    h.controller.stop();
    await settle();
    assert.deepEqual(h.controller.view().unsent, []);
    assert.deepEqual([h.waiting()!.sends, h.waiting()!.unsent], [[], []]);
  });

  it('writes what waits at most once a second, however many files start', async (t) => {
    clock(t);
    let writes = 0;
    const h = harness();
    const save = h.controller['deps'].waiting!.save;
    h.controller['deps'].waiting!.save = async (next) => {
      writes++;
      return save(next);
    };
    computer(h);
    await h.controller.start();
    await h.controller.send(files(60));
    for (let i = 0; i < 25; i++) {
      await finishAll(h);
      await pass(100);
    }
    assert.equal(uploads(h).length, 60);
    assert.ok(writes >= 2 && writes <= 5, `${writes} writes in 2.5 seconds`);
    await pass(1_000);
    assert.deepEqual(h.waiting()!.sends, []);
  });
});

describe('picked and shared files', () => {
  it('are kept when there is no computer to send them to', async () => {
    const h = harness({ computer: null });
    const item = { uri: 'content://share/1', name: 'photo.jpg', size: 2 * MB, mimeType: 'image/jpeg' };
    h.native.sharedWaiting = [item];
    computer(h);
    await h.controller.start();
    await h.controller.sendShared();
    assert.deepEqual(h.controller.view().shared, [item]);
    assert.match(h.notices[0]!.title, /isn't connected/);
    await h.controller.send([{ uri: 'content://pick/1', name: 'pick.txt', size: 1 }]);
    assert.deepEqual(h.controller.view().shared.map((i) => i.name), ['photo.jpg', 'pick.txt']);
    h.setComputer(MAC);
    await h.controller.sendShared();
    assert.deepEqual(uploads(h).map((u) => u.name), ['photo.jpg', 'pick.txt']);
    assert.deepEqual(h.controller.view().shared, []);
  });

  it('go even when asking for notifications fails', async () => {
    const h = harness({ beforeTransfer: () => Promise.reject(new Error('storage is broken')) });
    const mac = computer(h);
    await h.controller.start();
    await h.controller.send(files(1));
    await mac.offers(1);
    await h.controller.save(id(1));
    assert.equal(uploads(h).length, 1);
    assert.equal(downloads(h).length, 1);
  });
});

describe('thousands of files', () => {
  it('that wait are cancelled in one step, not redrawn one by one', async () => {
    const h = harness({ computer: null });
    h.setChosen(MAC);
    await h.controller.start();
    await h.controller.send(files(5_000));
    let changes = 0;
    h.controller.store.subscribe(() => changes++);
    await h.controller.cancelWaiting();
    assert.deepEqual(waitingNames(h), []);
    assert.ok(changes <= 2, `${changes} changes`);
  });
});

describe('many files from the computer', () => {
  it('a thousand are listed, counted for each computer', async () => {
    const h = harness();
    const mac = computer(h);
    await h.controller.start();
    await mac.offers(1000);
    assert.equal(h.controller.view().incoming.length, 1000);
    h.setComputer({ ...MAC, agentId: OTHER, name: 'Desktop' });
    await mac.offers(1, MB, 2000);
    assert.equal(h.controller.view().incoming.length, 1001);
  });

  it('Save all saves the ones it is pressed for, not one that was set aside', async () => {
    const h = harness();
    const mac = computer(h);
    await h.controller.start();
    await mac.offers(3);
    await h.controller.saveAll([id(1), id(3)]);
    assert.deepEqual(downloads(h).map((d) => d.name), ['d1', 'd3']);
    assert.deepEqual(h.controller.view().incoming.map((o) => o.name), ['d2']);
  });

  it('Decline all tells the computer of each, now or when it is back', async () => {
    const h = harness();
    let broken = false;
    const mac = computer(h, () => (broken ? new LinkError('offline', 'gone') : null));
    await h.controller.start();
    await mac.offers(3);
    broken = true;
    await h.controller.declineAll([id(1), id(2), id(3)]);
    assert.deepEqual(h.controller.view().incoming, []);
    assert.deepEqual(h.notices, [], 'it hears of them once it is back');
    broken = false;
    const before = h.link.sentOf('file.cancel').length;
    await h.controller.computerChanged();
    assert.deepEqual(h.link.sentOf('file.cancel').slice(before), [{ offerId: id(1) }, { offerId: id(2) }, { offerId: id(3) }]);
    await mac.offers(3);
    assert.equal(h.controller.view().incoming.length, 0);
  });

  it('clearing a thousand finished ones writes the list once, not a thousand times', async () => {
    const records = Array.from({ length: 1000 }, (_, i) => aRecord({ transferId: id(i + 1), state: 'done' }));
    const h = harness({ saved: { owners: Object.fromEntries(records.map((r) => [r.transferId, { agentId: MAC.agentId }])) } });
    h.native.records = records;
    let writes = 0;
    const save = h.controller['deps'].storage.save;
    h.controller['deps'].storage.save = async (next) => {
      writes++;
      return save(next);
    };
    computer(h);
    await h.controller.start();
    await h.controller.clearFinished();
    assert.deepEqual(h.controller.view().rows, []);
    assert.deepEqual(h.saved().owners, {});
    assert.equal(h.native.callsOf('forget').length, 1000);
    assert.ok(writes <= 2, `${writes} writes`);
  });
});

describe('more finished files than the list keeps', () => {
  /** A list with 549 finished files, one short of being tidied, on a phone that takes a moment to forget one and doesn't know it afterwards. */
  async function fullList(): Promise<Harness> {
    const h = harness();
    const forgotten = new Set<string>();
    const forget = h.native.forget.bind(h.native);
    h.native.forget = async (transferId) => {
      await forget(transferId);
      await settle();
      if (forgotten.has(transferId)) throw nativeRefusal('unknown_transfer', `No transfer ${transferId} on this phone.`);
      forgotten.add(transferId);
    };
    h.native.records = Array.from({ length: 549 }, (_, i) => aRecord({ transferId: id(10_000 + i), state: 'done', updatedAt: i }));
    computer(h);
    await h.controller.start();
    return h;
  }

  const arrives = (h: Harness, nth: number) => h.native.emit('onDone', { transferId: uploads(h)[nth]!.transferId, size: MB });

  it('the oldest are forgotten once each, also while more files arrive', async () => {
    const h = await fullList();
    await h.controller.send(files(20));
    for (let i = 0; i < 20; i++) {
      arrives(h, i);
      await settle();
    }
    for (let i = 0; i < 200; i++) await settle();
    const forgotten = h.native.callsOf('forget').map((c) => c.transferId);
    assert.deepEqual(forgotten.sort(), Array.from({ length: 50 }, (_, i) => id(10_000 + i)));
    assert.equal(h.controller.view().rows.length, 549 + 20 - 50);
  });

  it('Clear finished clears the list, also while the oldest are being forgotten', async () => {
    const h = await fullList();
    await h.controller.send(files(1));
    arrives(h, 0);
    await settle();
    await h.controller.clearFinished();
    assert.deepEqual(h.controller.view().rows, []);
    assert.deepEqual(h.saved().owners, {});
  });
});
