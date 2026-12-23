import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DECK_BRIDGE_GLOBAL, DECK_BRIDGE_VERSION } from '../../src/platform/deckBridge';

test('the computer deck names itself "this deck", never "this phone"', async () => {
  (globalThis as Record<string, unknown>)[DECK_BRIDGE_GLOBAL] = { version: DECK_BRIDGE_VERSION };
  try {
    const words = await import('../../src/platform/deviceNoun');
    assert.equal(words.THIS_DEVICE, 'this deck');
    assert.equal(words.THIS_DEVICE_START, 'This deck');
    assert.equal(words.THE_DEVICE, 'the deck');
  } finally {
    delete (globalThis as Record<string, unknown>)[DECK_BRIDGE_GLOBAL];
  }
});
