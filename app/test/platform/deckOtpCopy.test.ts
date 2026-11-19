// The computer deck's 2FA copy fallback: where the computer can't bring back the app you were in
// (Wayland, or X11 without xdotool), the code goes to the clipboard through the main process,
// which clears it after 30 seconds. A phone never copies.
import '../native';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { RequestError } from '../../src/net/client';
import { computerDeckPlatform } from '../../src/platform/computerDeck';
import { nativePlatform } from '../../src/platform/native';
import { copyAfterRefusal, copyCode, otpDelivery } from '../../src/screens/deck/typeOtp';
import { FakeDeckBridge } from './fakeBridge';

describe('2FA codes in the computer deck', () => {
  const bridge = new FakeDeckBridge();
  const deck = computerDeckPlatform(bridge);

  it('copies only where the deck can and the computer says focus can’t move', () => {
    assert.equal(otpDelivery(deck.secretClipboard, false), 'copy');
    assert.equal(otpDelivery(deck.secretClipboard, true), 'type');
    assert.equal(otpDelivery(deck.secretClipboard, undefined), 'type', 'unknown focus still types');
    assert.equal(otpDelivery(nativePlatform.secretClipboard, false), 'type', 'a phone never copies');
  });

  it('copies after the computer refuses to type for want of focus, and only then', () => {
    const unsupported = new RequestError('unsupported', "On Wayland, keys pressed in the deck can't reach the app you were in.", undefined, true);
    assert.equal(copyAfterRefusal(deck.secretClipboard, unsupported), true);
    assert.equal(copyAfterRefusal(deck.secretClipboard, new RequestError('failed', 'nope', undefined, true)), false);
    assert.equal(copyAfterRefusal(nativePlatform.secretClipboard, unsupported), false);
  });

  it('hands the code to the main process to clear after 30 seconds', async () => {
    await copyCode(deck.secretClipboard!, '492039');
    assert.deepEqual(bridge.copied, [{ text: '492039', clearAfterMs: 30_000 }]);
  });
});
