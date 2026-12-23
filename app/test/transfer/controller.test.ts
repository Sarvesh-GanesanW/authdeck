/**
 * The transfer controller against the fake native module and a scripted link: what it asks the
 * computer, what it hands native, and what it tells the person.
 */
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

import { rowView } from '../../src/screens/transfer/view';
import { SYSTEM_PAUSE_RETRY_MS, TRANSFER_CONNECTIONS } from '../../src/transfer/controller';
import { pauseWords } from '../../src/transfer/words';
import { aRecord } from './fakeNative';
import { MAC, PIN, LinkError, harness, id, settle, token } from './harness';

const MB = 1000 * 1000;

function offerAccepts(transferId: string) {
  return (params: { name: string; size: number }) => ({ transferId, token: token(1), port: 47475, spkiSha256: PIN, name: params.name.replace('/', '_'), size: params.size, chunkSize: 16 * 1024 * 1024 });
}

describe('phone to computer', () => {
  it('offers each file, then starts its upload with the reply, the link host and four connections', async () => {
    const h = harness();
    h.link.on('file.offer', offerAccepts(id(1)));
    await h.controller.start();
    await h.controller.send([{ uri: 'content://media/1', name: 'a/b.mov', size: 50 * MB }]);

    assert.deepEqual(h.link.sentOf('file.offer'), [{ name: 'a/b.mov', size: 50 * MB }]);
    const [upload] = h.native.callsOf('startUpload');
    assert.deepEqual(upload!.start, {
      host: MAC.host,
      port: 47475,
      spkiSha256: PIN,
      transferId: id(1),
      token: token(1),
      chunkSize: 16 * 1024 * 1024,
      connections: TRANSFER_CONNECTIONS,
      sourceUri: 'content://media/1',
      name: 'a_b.mov',
      size: 50 * MB,
    });
    assert.equal(TRANSFER_CONNECTIONS, 4);
    assert.equal(h.beforeTransferCalls(), 1);
    const row = h.controller.view().rows[0]!;
    assert.equal(row.name, 'a_b.mov');
    assert.equal(row.state, 'running');
    assert.deepEqual(h.saved().owners[id(1)], { agentId: MAC.agentId, sourceUri: 'content://media/1' });
  });

  it('says plainly how much room the computer needs when it has none, and starts nothing', async () => {
    const h = harness();
    h.link.on('file.offer', () => ({ port: 47475, spkiSha256: PIN, refused: 'insufficient_space', needed: 4_300 * MB, free: 1_200 * MB }));
    await h.controller.start();
    await h.controller.send([{ uri: 'file:///v.mov', name: 'v.mov', size: 4_000 * MB }]);

    assert.equal(h.native.callsOf('startUpload').length, 0);
    assert.equal(h.controller.view().rows.length, 0);
    assert.deepEqual(h.notices, [
      { tone: 'fail', title: "MacBook doesn't have room for v.mov", detail: 'It needs 4.3 GB free and has 1.2 GB. Free up space on MacBook, then send it again.' },
    ]);
    for (const word of ['token', 'chunk', 'pin']) assert.doesNotMatch(JSON.stringify(h.notices).toLowerCase(), new RegExp(word));
  });

  it('counts several refusals in one notice and still sends the files that fit', async () => {
    const h = harness();
    let n = 0;
    h.link.on('file.offer', (params) =>
      params.size > 10 ? { port: 47475, spkiSha256: PIN, refused: 'insufficient_space', needed: params.size + 256, free: 5 } : offerAccepts(id(++n))(params),
    );
    await h.controller.start();
    await h.controller.send([
      { uri: 'u1', name: 'big1', size: 100 },
      { uri: 'u2', name: 'small', size: 1 },
      { uri: 'u3', name: 'big2', size: 200 },
    ]);
    assert.equal(h.native.callsOf('startUpload').length, 1);
    assert.equal(h.notices.length, 1);
    assert.match(h.notices[0]!.title, /room for 2 of the files/);
  });

  it("tells the person the computer isn't connected instead of offering", async () => {
    const h = harness({ computer: null });
    await h.controller.start();
    await h.controller.send([{ uri: 'u', name: 'n', size: 1 }]);
    assert.equal(h.link.sent.length, 0);
    assert.match(h.notices[0]!.title, /isn't connected/);
  });

  it('queues files picked while the link reconnects and offers them once it is back', async () => {
    // Opening the system picker sends AuthDeck to the background, which drops the link.
    const h = harness({ computer: null });
    h.setChosen({ agentId: MAC.agentId, name: MAC.name });
    h.link.on('file.offer', offerAccepts(id(1)));
    await h.controller.start();
    await h.controller.send([{ uri: 'content://media/1', name: 'b.mov', size: 50 * MB }]);
    assert.equal(h.link.sent.length, 0);
    assert.deepEqual(h.notices, []);
    assert.equal(h.controller.view().queuedSends.length, 1);

    h.setComputer(MAC);
    await h.controller.computerChanged();
    await settle();
    assert.deepEqual(h.link.sentOf('file.offer'), [{ name: 'b.mov', size: 50 * MB }]);
    assert.equal(h.native.callsOf('startUpload').length, 1);
    assert.equal(h.controller.view().queuedSends.length, 0);
  });
});

describe('computer to phone', () => {
  const offer = { offerId: id(9), name: 'report.pdf', size: 3 * MB };
  const pullReply = { transferId: id(10), token: token(2), port: 47475, spkiSha256: PIN, name: 'report.pdf', size: 3 * MB, chunkSize: 8 * MB };

  it('lists an offer until Save, then pulls it and starts the download', async () => {
    const h = harness();
    h.link.on('file.pull', () => pullReply);
    await h.controller.start();
    await h.controller.offered(offer);
    assert.deepEqual(h.controller.view().incoming, [{ ...offer, agentId: MAC.agentId, computerName: 'MacBook' }]);
    assert.equal(h.link.sent.length, 0);

    await h.controller.save(offer.offerId);
    assert.deepEqual(h.link.sentOf('file.pull'), [{ offerId: offer.offerId }]);
    assert.deepEqual(h.native.callsOf('startDownload')[0]!.start, {
      host: MAC.host,
      port: 47475,
      spkiSha256: PIN,
      transferId: id(10),
      token: token(2),
      chunkSize: 8 * MB,
      connections: 4,
      name: 'report.pdf',
      size: 3 * MB,
    });
    assert.equal(h.controller.view().incoming.length, 0);
    assert.equal(h.controller.view().rows[0]!.direction, 'download');
  });

  it('declines with file.cancel and the offer id, and ignores the same offer sent again on sign-in', async () => {
    const h = harness();
    h.link.on('file.cancel', () => ({ port: 47475, spkiSha256: PIN }));
    await h.controller.start();
    await h.controller.offered(offer);
    await h.controller.decline(offer.offerId);
    assert.deepEqual(h.link.sentOf('file.cancel'), [{ offerId: offer.offerId }]);
    await h.controller.offered(offer);
    assert.equal(h.controller.view().incoming.length, 0);
  });

  it('stacks several offers and saves them all', async () => {
    const h = harness();
    let n = 20;
    const offers = [{ offerId: id(1), name: 'a', size: 1 }, { offerId: id(2), name: 'b', size: 2 }];
    h.link.on('file.pull', (p) => {
      const { name, size } = offers.find((o) => o.offerId === p.offerId)!;
      return { ...pullReply, transferId: id(++n), name, size };
    });
    await h.controller.start();
    for (const offer of offers) await h.controller.offered(offer);
    assert.equal(h.controller.view().incoming.length, 2);
    await h.controller.saveAll();
    assert.equal(h.native.callsOf('startDownload').length, 2);
    assert.equal(h.controller.view().incoming.length, 0);
  });

  it('saves without asking for a computer with that setting on, and only for it', async () => {
    const h = harness();
    h.link.on('file.pull', () => pullReply);
    await h.controller.start();
    await h.controller.setAutoSave(MAC.agentId, true);
    assert.deepEqual(h.saved().autoSave, [MAC.agentId]);
    await h.controller.offered(offer);
    assert.equal(h.controller.view().incoming.length, 0);
    assert.equal(h.native.callsOf('startDownload').length, 1);

    await h.controller.setAutoSave(MAC.agentId, false);
    await h.controller.offered({ ...offer, offerId: id(11) });
    assert.equal(h.controller.view().incoming.length, 1);
    assert.equal(h.native.callsOf('startDownload').length, 1);
  });

  it('keeps the setting off by default', async () => {
    const h = harness();
    await h.controller.start();
    assert.deepEqual(h.controller.view().autoSave, []);
  });
});

describe('native events', () => {
  it('gets a fresh token from the computer when native asks, and hands it over', async () => {
    const h = harness();
    h.link.on('file.offer', offerAccepts(id(1))).on('file.token', (p) => ({ transferId: p.transferId, token: token(7), port: 47475, spkiSha256: PIN }));
    await h.controller.start();
    await h.controller.send([{ uri: 'u', name: 'n', size: 10 }]);
    h.native.emit('onNeedsToken', { transferId: id(1) });
    await settle();
    assert.deepEqual(h.link.sentOf('file.token'), [{ transferId: id(1) }]);
    assert.deepEqual(h.native.callsOf('provideToken'), [
      { method: 'provideToken', transferId: id(1), token: token(7), endpoint: { host: MAC.host, port: 47475, spkiSha256: PIN } },
    ]);
  });

  it('waits for the transfer’s own computer before asking for a token', async () => {
    const h = harness({ saved: { owners: { [id(3)]: { agentId: 'agent-other' } } } });
    h.native.records = [aRecord({ transferId: id(3), state: 'running' })];
    h.link.on('file.token', () => ({ transferId: id(3), token: token(1), port: 1, spkiSha256: PIN }));
    await h.controller.start();
    h.native.emit('onNeedsToken', { transferId: id(3) });
    await settle();
    assert.equal(h.link.sent.length, 0);
    assert.equal(h.controller.view().rows[0]!.state, 'waiting-token');
  });

  it('follows progress, done, failure and pause into the list, in plain words', async () => {
    const h = harness();
    h.link.on('file.offer', offerAccepts(id(1)));
    await h.controller.start();
    await h.controller.send([{ uri: 'u', name: 'n', size: 100 }]);
    h.native.emit('onProgress', { transferId: id(1), bytesDone: 40, bytesTotal: 100, bytesPerSecond: 20 });
    assert.equal(h.controller.view().rows[0]!.bytesDone, 40);
    h.native.emit('onPaused', { transferId: id(1), reason: 'network' });
    assert.equal(h.controller.view().rows[0]!.state, 'paused');
    h.native.emit('onFailed', { transferId: id(1), code: 'pin_mismatch', message: 'x' });
    const failed = h.controller.view().rows[0]!;
    assert.equal(failed.state, 'failed');
    assert.equal(failed.failure!.canRetry, false);
    assert.match(failed.failure!.message, /MacBook's identity changed.*Pair MacBook again/);
    h.native.emit('onDone', { transferId: id(1), size: 100, savedUri: 'content://x', savedName: 'n (1)' });
    assert.equal(h.controller.view().rows[0]!.savedName, 'n (1)');
  });

  it('stops listening on stop', async () => {
    const h = harness();
    await h.controller.start();
    assert.equal(h.native.listenerCount(), 7);
    h.controller.stop();
    assert.equal(h.native.listenerCount(), 0);
  });
});

describe('a transfer the system paused while the app is open', () => {
  /** Sends one file, with timeouts under the test's control and the computer handing out tokens. */
  async function sendingWithClock() {
    mock.timers.enable({ apis: ['setTimeout'] });
    const h = harness();
    h.link.on('file.offer', offerAccepts(id(1))).on('file.token', () => ({ transferId: id(1), token: token(5), port: 47475, spkiSha256: PIN }));
    await h.controller.start();
    await h.controller.send([{ uri: 'u', name: 'n', size: 100 }]);
    return h;
  }

  async function pauseAndWait(h: Awaited<ReturnType<typeof sendingWithClock>>, reason: 'person' | 'network' | 'background-limit', wait: number) {
    h.native.emit('onPaused', { transferId: id(1), reason });
    mock.timers.tick(wait);
    await settle();
  }

  const [FIRST, SECOND, LAST] = SYSTEM_PAUSE_RETRY_MS;
  const LONG_AFTER = 10 * 60 * 1000;

  it('resumes it once the first wait passes', async (t) => {
    t.after(() => mock.timers.reset());
    const h = await sendingWithClock();
    await pauseAndWait(h, 'background-limit', FIRST - 1);
    assert.equal(h.native.callsOf('resume').length, 0);
    mock.timers.tick(1);
    await settle();
    assert.deepEqual(h.native.callsOf('resume').map((c) => c.transferId), [id(1)]);
    assert.equal(h.controller.view().rows[0]!.state, 'running');
  });

  it('resumes after a network pause too, but never after the person paused it', async (t) => {
    t.after(() => mock.timers.reset());
    const h = await sendingWithClock();
    await pauseAndWait(h, 'network', FIRST);
    assert.equal(h.native.callsOf('resume').length, 1);
    await pauseAndWait(h, 'person', LONG_AFTER);
    assert.equal(h.native.callsOf('resume').length, 1);
    assert.equal(h.controller.view().rows[0]!.state, 'paused');
  });

  it('waits longer each time, gives up after the last wait, and starts over once data moves', async (t) => {
    t.after(() => mock.timers.reset());
    const h = await sendingWithClock();
    await pauseAndWait(h, 'background-limit', FIRST);
    await pauseAndWait(h, 'background-limit', SECOND - 1);
    assert.equal(h.native.callsOf('resume').length, 1);
    mock.timers.tick(1);
    await settle();
    await pauseAndWait(h, 'background-limit', LAST);
    assert.equal(h.native.callsOf('resume').length, 3);
    await pauseAndWait(h, 'background-limit', LONG_AFTER);
    assert.equal(h.native.callsOf('resume').length, 3);

    await h.controller.resume(id(1));
    assert.equal(h.native.callsOf('resume').length, 4);
    h.native.emit('onProgress', { transferId: id(1), bytesDone: 60, bytesTotal: 100, bytesPerSecond: 10 });
    await pauseAndWait(h, 'background-limit', FIRST);
    assert.equal(h.native.callsOf('resume').length, 5);
  });

  it('leaves it paused while the computer is offline; reconnecting resumes it', async (t) => {
    t.after(() => mock.timers.reset());
    const h = await sendingWithClock();
    h.setComputer(null);
    await pauseAndWait(h, 'background-limit', LONG_AFTER);
    assert.equal(h.native.callsOf('resume').length, 0);
    h.setComputer(MAC);
    await h.controller.computerChanged();
    assert.equal(h.native.callsOf('resume').length, 1);
  });

  it('stops waiting when the controller stops', async (t) => {
    t.after(() => mock.timers.reset());
    const h = await sendingWithClock();
    h.native.emit('onPaused', { transferId: id(1), reason: 'background-limit' });
    h.controller.stop();
    mock.timers.tick(LONG_AFTER);
    await settle();
    assert.equal(h.native.callsOf('resume').length, 0);
  });
});

describe('why a transfer is paused', () => {
  async function sending() {
    const h = harness();
    h.link.on('file.offer', offerAccepts(id(1)));
    await h.controller.start();
    await h.controller.send([{ uri: 'u', name: 'n', size: 100 }]);
    return h;
  }

  for (const reason of ['person', 'network', 'background-limit'] as const) {
    it(`keeps the ${reason} reason on the paused row`, async () => {
      const h = await sending();
      h.native.emit('onPaused', { transferId: id(1), reason });
      const row = h.controller.view().rows[0]!;
      assert.equal(row.state, 'paused');
      assert.equal(row.pauseReason, reason);
    });
  }

  it('forgets the reason once the row runs again', async () => {
    const h = await sending();
    h.link.on('file.token', () => ({ transferId: id(1), token: token(5), port: 47475, spkiSha256: PIN }));
    h.native.emit('onPaused', { transferId: id(1), reason: 'background-limit' });
    await h.controller.resume(id(1));
    const row = h.controller.view().rows[0]!;
    assert.equal(row.state, 'running');
    assert.equal('pauseReason' in row, false);
  });

  it('never saves the reason, so a restarted app shows a plain pause', async () => {
    const h = await sending();
    h.native.emit('onPaused', { transferId: id(1), reason: 'network' });
    assert.doesNotMatch(JSON.stringify(h.saved()), /pauseReason|network/);

    const restarted = harness({ computer: null, saved: h.saved() });
    restarted.native.records = [aRecord({ transferId: id(1), state: 'paused' })];
    await restarted.controller.start();
    const row = restarted.controller.view().rows[0]!;
    assert.equal(row.pauseReason, undefined);
    assert.match(rowView(row, 'MacBook', 'android').status, /^Paused at /);
  });

  it('says a pause by the person plainly, with no note, on both platforms', () => {
    for (const platform of ['android', 'ios']) {
      assert.deepEqual(pauseWords('person', platform), { label: 'Paused', note: null });
      assert.deepEqual(pauseWords(undefined, platform), { label: 'Paused', note: null });
    }
  });

  it('says a network pause waits and continues by itself, on both platforms', () => {
    for (const platform of ['android', 'ios']) {
      const words = pauseWords('network', platform);
      assert.equal(words.label, 'Waiting for the network');
      assert.match(words.note!, /continues by itself/);
    }
  });

  it('names the battery setting for a system pause on Android only', () => {
    const android = pauseWords('background-limit', 'android');
    const ios = pauseWords('background-limit', 'ios');
    assert.equal(android.label, 'Paused by the system');
    assert.equal(ios.label, 'Paused by the system');
    for (const words of [android, ios]) assert.match(words.note!, /system paused it\. It continues when the system allows\./);
    assert.match(android.note!, /battery use to "No restrictions" in the phone's app settings/);
    assert.doesNotMatch(ios.note!, /battery|restrictions/i);
  });

  it('shows the reason and its note in the row', async () => {
    const h = await sending();
    h.native.emit('onPaused', { transferId: id(1), reason: 'background-limit' });
    const view = rowView(h.controller.view().rows[0]!, 'MacBook', 'android');
    assert.equal(view.status, 'Paused by the system at 0 bytes of 100 bytes');
    assert.equal(view.note, pauseWords('background-limit', 'android').note);
    assert.deepEqual(view.actions, ['cancel', 'resume']);
  });
});

describe('resume on start', () => {
  it('resumes waiting and network-paused transfers with fresh tokens, never ones the person paused', async () => {
    const owners = { [id(1)]: { agentId: MAC.agentId }, [id(2)]: { agentId: MAC.agentId }, [id(3)]: { agentId: MAC.agentId }, [id(4)]: { agentId: 'agent-other' } };
    const h = harness({ saved: { owners, pausedByPerson: [id(3)] } });
    h.native.records = [
      aRecord({ transferId: id(1), state: 'waiting-token' }),
      aRecord({ transferId: id(2), state: 'paused' }),
      aRecord({ transferId: id(3), state: 'paused' }),
      aRecord({ transferId: id(4), state: 'paused' }),
    ];
    h.link.on('file.token', (p) => ({ transferId: p.transferId, token: token(Number.parseInt(p.transferId, 16)), port: 47475, spkiSha256: PIN }));
    await h.controller.start();
    assert.deepEqual(
      h.native.callsOf('resume').map((c) => [c.transferId, c.token]),
      [
        [id(1), token(1)],
        [id(2), token(2)],
      ],
    );
  });

  it('resumes once the computer connects when it was offline at start', async () => {
    const h = harness({ computer: null, saved: { owners: { [id(1)]: { agentId: MAC.agentId } } } });
    h.native.records = [aRecord({ transferId: id(1), state: 'waiting-token' })];
    h.link.on('file.token', () => ({ transferId: id(1), token: token(5), port: 47475, spkiSha256: PIN }));
    await h.controller.start();
    assert.equal(h.native.callsOf('resume').length, 0);
    h.setComputer(MAC);
    await h.controller.computerChanged();
    assert.equal(h.native.callsOf('resume').length, 1);
  });

  it('marks a transfer the computer forgot as failed, with Send again words', async () => {
    const h = harness({ saved: { owners: { [id(1)]: { agentId: MAC.agentId } } } });
    h.native.records = [aRecord({ transferId: id(1), state: 'waiting-token', direction: 'download' })];
    h.link.on('file.token', () => {
      throw new LinkError('not_found', 'The computer has no such transfer.');
    });
    await h.controller.start();
    const row = h.controller.view().rows[0]!;
    assert.equal(row.state, 'failed');
    assert.match(row.failure!.message, /no longer has this transfer/);
    assert.deepEqual(h.native.callsOf('cancel').map((c) => c.transferId), [id(1)]);
  });
});

describe('the person’s buttons', () => {
  it('Cancel stops native and tells the computer', async () => {
    const h = harness();
    h.link.on('file.offer', offerAccepts(id(1))).on('file.cancel', () => ({ port: 47475, spkiSha256: PIN }));
    await h.controller.start();
    await h.controller.send([{ uri: 'u', name: 'n', size: 1 }]);
    await h.controller.cancel(id(1));
    assert.deepEqual(h.native.callsOf('cancel').map((c) => c.transferId), [id(1)]);
    assert.deepEqual(h.link.sentOf('file.cancel'), [{ transferId: id(1) }]);
  });

  it('Cancel while offline tells the computer when it is back', async () => {
    const h = harness({ saved: { owners: { [id(1)]: { agentId: MAC.agentId } } }, computer: null });
    h.native.records = [aRecord({ transferId: id(1), state: 'paused' })];
    await h.controller.start();
    await h.controller.cancel(id(1));
    assert.deepEqual(h.saved().cancels, [{ agentId: MAC.agentId, transferId: id(1) }]);
    h.link.on('file.cancel', () => ({ port: 47475, spkiSha256: PIN }));
    h.setComputer(MAC);
    await h.controller.computerChanged();
    assert.deepEqual(h.link.sentOf('file.cancel'), [{ transferId: id(1) }]);
    assert.deepEqual(h.saved().cancels, []);
  });

  it('Pause is remembered across launches; Resume clears it and resumes with a fresh token', async () => {
    const h = harness();
    h.link.on('file.offer', offerAccepts(id(1))).on('file.token', () => ({ transferId: id(1), token: token(3), port: 47475, spkiSha256: PIN }));
    await h.controller.start();
    await h.controller.send([{ uri: 'u', name: 'n', size: 1 }]);
    await h.controller.pause(id(1));
    assert.deepEqual(h.saved().pausedByPerson, [id(1)]);
    await h.controller.resume(id(1));
    assert.deepEqual(h.saved().pausedByPerson, []);
    assert.deepEqual(h.native.callsOf('resume').map((c) => c.token), [token(3)]);
  });

  it('Try again sends an upload afresh when the computer forgot it', async () => {
    const h = harness({ saved: { owners: { [id(1)]: { agentId: MAC.agentId, sourceUri: 'content://pick/1' } } } });
    h.native.records = [aRecord({ transferId: id(1), state: 'failed', error: 'unreachable', name: 'clip.mov', size: 100 })];
    h.link
      .on('file.token', () => {
        throw new LinkError('not_found', 'gone');
      })
      .on('file.offer', offerAccepts(id(2)));
    await h.controller.start();
    await h.controller.retry(id(1));
    assert.deepEqual(h.native.callsOf('forget').map((c) => c.transferId), [id(1)]);
    assert.equal(h.native.callsOf('startUpload')[0]!.start.sourceUri, 'content://pick/1');
    assert.deepEqual(h.controller.view().rows.map((r) => r.transferId), [id(2)]);
  });
});

describe('files shared from another app', () => {
  const item = { uri: 'content://share/1', name: 'photo.jpg', size: 2 * MB, mimeType: 'image/jpeg' };

  it('holds shared files until Send, then offers them', async () => {
    const h = harness();
    h.native.sharedWaiting = [item];
    h.link.on('file.offer', offerAccepts(id(1)));
    await h.controller.start();
    assert.deepEqual(h.controller.view().shared, [item]);
    assert.equal(h.link.sent.length, 0);
    await h.controller.sendShared();
    assert.deepEqual(h.link.sentOf('file.offer'), [{ name: 'photo.jpg', size: 2 * MB }]);
    assert.deepEqual(h.controller.view().shared, []);
  });

  it('takes files shared while open from onShared, once each, and Cancel sends nothing', async () => {
    const h = harness();
    await h.controller.start();
    h.native.emit('onShared', { items: [item] });
    h.native.emit('onShared', { items: [item] });
    assert.equal(h.controller.view().shared.length, 1);
    h.controller.dismissShared();
    assert.deepEqual(h.controller.view().shared, []);
    assert.equal(h.link.sent.length, 0);
    assert.deepEqual(h.native.calls, [{ method: 'dismissShared', uris: [item.uri] }]);
  });
});
