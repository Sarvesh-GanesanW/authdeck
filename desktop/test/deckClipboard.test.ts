import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { deckBridgeErrorCode, deckClipboardSecretProblem } from '../src/shared/deckBridge.ts';
import { ClipboardSecrets, type TextClipboard } from '../src/main/deck/clipboardSecret.ts';

/** A clipboard and a clock the test moves by hand. */
function setUp() {
  const board = { text: '', clears: 0 };
  const clipboard: TextClipboard = {
    readText: async () => board.text,
    writeText: async (text) => {
      board.text = text;
    },
    clear: () => {
      board.text = '';
      board.clears += 1;
    },
  };
  const timers: { at: number; run: () => void }[] = [];
  const clock = { now: 0 };
  const secrets = new ClipboardSecrets({
    clipboard,
    setTimer: (run, ms) => {
      const timer = { at: clock.now + ms, run };
      timers.push(timer);
      return () => timers.splice(timers.indexOf(timer), 1);
    },
  });
  /** Moves the clock and runs the timers that came due, then lets their async work finish. */
  const advance = async (ms: number) => {
    clock.now += ms;
    for (const timer of timers.filter((t) => t.at <= clock.now)) timer.run();
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { board, secrets, timers, advance };
}

describe('deck clipboard secret', () => {
  it('copies the code and clears it when the time is up', async () => {
    const { board, secrets, advance } = setUp();
    await secrets.writeSecret('123456', 30_000);
    assert.equal(board.text, '123456');
    await advance(29_999);
    assert.equal(board.text, '123456');
    await advance(1);
    assert.equal(board.text, '');
    assert.equal(board.clears, 1);
  });

  it('never wipes something the person copied since', async () => {
    const { board, secrets, advance } = setUp();
    await secrets.writeSecret('123456', 30_000);
    board.text = 'something of their own';
    await advance(30_000);
    assert.equal(board.text, 'something of their own');
    assert.equal(board.clears, 0);
  });

  it('replaces the pending clear when a new code is copied', async () => {
    const { board, secrets, timers, advance } = setUp();
    await secrets.writeSecret('111111', 30_000);
    await advance(20_000);
    await secrets.writeSecret('222222', 30_000);
    assert.equal(timers.length, 1, 'the first clear is gone');
    await advance(10_000);
    assert.equal(board.text, '222222', 'not cleared on the first code\'s schedule');
    await advance(20_000);
    assert.equal(board.text, '');
  });

  it('clears a pending code on quit, only if it is still there', async () => {
    const first = setUp();
    await first.secrets.writeSecret('123456', 30_000);
    await first.secrets.clearPending();
    assert.equal(first.board.text, '');
    assert.equal(first.timers.length, 0);
    await first.secrets.clearPending();
    assert.equal(first.board.clears, 1, 'nothing pending the second time');

    const second = setUp();
    await second.secrets.writeSecret('123456', 30_000);
    second.board.text = 'theirs';
    await second.secrets.clearPending();
    assert.equal(second.board.text, 'theirs');
  });

  it('refuses anything but a short code and a clear time of 1 to 120 seconds, without echoing it', async () => {
    const { board, secrets } = setUp();
    for (const [text, ms] of [
      ['x'.repeat(17), 30_000],
      ['', 30_000],
      [123456, 30_000],
      ['123456', 999],
      ['123456', 120_001],
      ['123456', 1.5e3 + 0.5],
      ['123456', '30000'],
    ] as const) {
      await assert.rejects(secrets.writeSecret(text, ms), (err: unknown) => deckBridgeErrorCode(err) === 'bad-value' && !(err as Error).message.includes('xxxx'));
    }
    assert.equal(board.text, '');
    assert.equal(deckClipboardSecretProblem('1234567890123456', 1_000), null);
    assert.equal(deckClipboardSecretProblem('12345678', 120_000), null);
  });
});
