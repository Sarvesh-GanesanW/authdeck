/** What waits is read back as it was written, damage costs only the entry it hit, and a very long list still fits. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { LONGEST_WAIT_MS, Holds, RETRY_WAITS_MS } from '../../src/transfer/holds';
import { MAX_WAITING_TEXT, readWaiting, type SavedWaiting, waitingText } from '../../src/transfer/waiting';
import { id } from './harness';

const MAC = 'agent-mac';
const aSend = (n: number) => ({ agentId: MAC, file: { uri: `content://photos/${n}`, name: `photo ${n}.jpg`, size: n } });
const WAITING: SavedWaiting = {
  at: 1_800_000_000_000,
  sends: [aSend(1), aSend(2)],
  saves: [{ agentId: MAC, offerId: id(7), name: 'plan.pdf', size: 0 }],
  unsent: [
    { key: 'send-3', direction: 'upload', agentId: MAC, name: 'film.mp4', size: 9, uri: 'content://film', reason: 'No room.', canRetry: true },
    { key: id(8), direction: 'download', agentId: MAC, name: 'old.zip', size: 9, reason: 'Gone.', canRetry: false },
  ],
};

describe('the files that wait, on disk', () => {
  it('come back as they were', () => {
    assert.deepEqual(readWaiting(waitingText(WAITING)), WAITING);
    assert.equal(readWaiting(null), null);
    assert.equal(readWaiting('{"at":'), null);
    assert.equal(readWaiting('[]'), null);
  });

  it('a damaged entry is dropped, the others stay', () => {
    const text = JSON.stringify({
      ...WAITING,
      sends: [{ agentId: MAC }, { ...aSend(1), agentId: '../x' }, { agentId: MAC, file: { uri: 'content://1', name: 'a', size: -1 } }, aSend(2)],
      saves: [{ ...WAITING.saves[0], offerId: 'nope' }, WAITING.saves[0]],
      unsent: [{ ...WAITING.unsent[0], uri: undefined }, { ...WAITING.unsent[1], direction: 'sideways' }, WAITING.unsent[1]],
    });
    assert.deepEqual(readWaiting(text), { ...WAITING, sends: [aSend(2)], unsent: [WAITING.unsent[1]] });
  });

  it('a reason that is far too long costs its end, not the file', () => {
    const text = JSON.stringify({ ...WAITING, unsent: [{ ...WAITING.unsent[0], reason: 'x'.repeat(5_000) }] });
    assert.equal(readWaiting(text)!.unsent[0]!.reason.length, 1_000);
  });

  it('thousands fit, and of more than fit the first are kept', () => {
    const many = (count: number) => ({ ...WAITING, sends: Array.from({ length: count }, (_, i) => aSend(i + 1)) });
    assert.equal(readWaiting(waitingText(many(4_000)))!.sends.length, 4_000);
    const text = waitingText(many(40_000));
    assert.ok(text.length <= MAX_WAITING_TEXT);
    const { sends, saves, unsent } = readWaiting(text)!;
    assert.ok(text.length > 0.95 * MAX_WAITING_TEXT, 'as many as there is room for');
    assert.deepEqual([sends[0], sends.at(-1), saves, unsent], [aSend(1), aSend(sends.length), WAITING.saves, WAITING.unsent]);
  });
});

describe('how long a computer is left alone', () => {
  it('waits longer after each refusal, and starts over once the computer takes something', () => {
    const holds = new Holds();
    let now = 0;
    const waits = [...RETRY_WAITS_MS, RETRY_WAITS_MS.at(-1)!].map(() => {
      holds.hold(MAC, now);
      const wait = holds.msLeft(MAC, now);
      now += wait;
      assert.equal(holds.msLeft(MAC, now), 0);
      return wait;
    });
    assert.deepEqual(waits, [...RETRY_WAITS_MS, RETRY_WAITS_MS.at(-1)]);
    holds.release(MAC);
    holds.hold(MAC, now);
    assert.equal(holds.msLeft(MAC, now), RETRY_WAITS_MS[0]);
  });

  it('takes the time a computer tells, within reason, and never shortens a wait that runs', () => {
    const holds = new Holds();
    holds.hold(MAC, 0, 700);
    assert.equal(holds.msLeft(MAC, 0), 700);
    holds.hold(MAC, 100, 200);
    assert.equal(holds.msLeft(MAC, 100), 600);
    holds.hold('other', 0, 24 * 60 * 60 * 1000);
    assert.equal(holds.msLeft('other', 0), LONGEST_WAIT_MS);
    holds.hold('third', 0, 0);
    assert.ok(holds.msLeft('third', 0) > 0);
    assert.equal(holds.msLeft('fourth', 0), 0);
  });
});
