// Work that keeps the app busy waits for the keyboard to go.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { keyboardGone, type PhoneKeyboard } from '../src/lib/keyboardGone';

function phone(visible: boolean) {
  const listeners = new Set<() => void>();
  const asked: string[] = [];
  const keyboard: PhoneKeyboard = {
    isVisible: () => visible,
    dismiss: () => asked.push('dismiss'),
    addListener: (_event, listener) => {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    },
  };
  return { keyboard, asked, listeners, hide: () => [...listeners].forEach((l) => l()) };
}

describe('waiting for the keyboard to go', () => {
  beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }));
  afterEach(() => mock.timers.reset());

  it('does not wait when there is none', async () => {
    const { keyboard, asked, listeners } = phone(false);
    await keyboardGone(keyboard);
    assert.deepEqual([asked, listeners.size], [[], 0]);
  });

  it('sends it away and goes on once it is gone', async () => {
    const { keyboard, asked, listeners, hide } = phone(true);
    let went = false;
    const waiting = keyboardGone(keyboard).then(() => (went = true));
    mock.timers.tick(300);
    await Promise.resolve();
    assert.deepEqual([asked, went], [['dismiss'], false]);
    hide();
    await waiting;
    assert.equal(listeners.size, 0);
  });

  it('goes on by itself when the phone never says so', async () => {
    const { keyboard, listeners } = phone(true);
    const waiting = keyboardGone(keyboard);
    mock.timers.tick(600);
    await waiting;
    assert.equal(listeners.size, 0);
  });
});
