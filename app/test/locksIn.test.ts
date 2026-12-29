// The deck says how long the vault stays open. It asks once a second, with the second that is running.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { locksInText } from '../src/lib/describe';

const minutesLeft = (locksAt: number, now: number) => Number(/^locks in (\d+)\u00a0min$/.exec(locksInText(locksAt, Math.floor(now / 1000)))?.[1]);

describe('how long the vault stays open', () => {
  it('begins with the minutes that were set, in whatever part of a second it opens', () => {
    for (const set of [1, 2, 5, 15, 60]) {
      for (let part = 0; part < 1000; part += 37) {
        const opened = 1_798_511_781_000 + part;
        assert.equal(minutesLeft(opened + set * 60_000, opened), set, `${set} min, ${part} ms into a second`);
      }
    }
  });

  it('counts down one by one and says one minute until it locks', () => {
    const opened = 1_798_511_781_420;
    const locksAt = opened + 5 * 60_000;
    const said = [];
    for (let now = opened; now < locksAt; now += 1000) said.push(minutesLeft(locksAt, now));
    assert.deepEqual([...new Set(said)], [5, 4, 3, 2, 1]);
    assert.equal(said.filter((n) => n === 5).length, 60);
  });
});
