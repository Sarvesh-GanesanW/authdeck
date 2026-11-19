// The computer deck's auto-lock: 5 minutes without use, 1 minute while hidden, at once on relock.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createDeckAutoLock, HIDDEN_LOCK_MS, IDLE_LOCK_MS } from '../../src/screens/computerDeck/autoLock';

function fakeTimer() {
  let now = 0;
  let next: { at: number; run: () => void; id: number } | null = null;
  let ids = 0;
  return {
    timer: {
      now: () => now,
      set: (run: () => void, ms: number) => {
        next = { at: now + ms, run, id: ++ids };
        return next.id;
      },
      clear: (id: unknown) => {
        if (next?.id === id) next = null;
      },
    },
    advance(ms: number) {
      const until = now + ms;
      while (next && next.at <= until) {
        const due = next;
        next = null;
        now = due.at;
        due.run();
      }
      now = until;
    },
  };
}

describe('deck auto-lock', () => {
  it('locks after 5 minutes without use, and use pushes it back', () => {
    const t = fakeTimer();
    let locks = 0;
    const auto = createDeckAutoLock(t.timer, () => locks++);
    t.advance(IDLE_LOCK_MS - 1000);
    auto.activity();
    t.advance(IDLE_LOCK_MS - 1000);
    assert.equal(locks, 0);
    t.advance(1000);
    assert.equal(locks, 1);
    t.advance(IDLE_LOCK_MS * 3);
    assert.equal(locks, 1, 'locks once per spell without use');
  });

  it('locks 1 minute after the window is hidden, not if it comes back first', () => {
    const t = fakeTimer();
    let locks = 0;
    const auto = createDeckAutoLock(t.timer, () => locks++);
    auto.hidden(true);
    t.advance(HIDDEN_LOCK_MS - 1);
    auto.hidden(false);
    t.advance(HIDDEN_LOCK_MS);
    assert.equal(locks, 0);
    auto.hidden(true);
    t.advance(HIDDEN_LOCK_MS);
    assert.equal(locks, 1);
  });

  it('locks at once when the computer locks or sleeps', () => {
    const t = fakeTimer();
    let locks = 0;
    const auto = createDeckAutoLock(t.timer, () => locks++);
    auto.relocked();
    assert.equal(locks, 1);
    auto.dispose();
  });
});
