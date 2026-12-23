import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { appRuntime, deckBridgeIn } from '../src/platform/adapters';
import { DECK_BRIDGE_GLOBAL, DECK_BRIDGE_VERSION } from '../src/platform/deckBridge';

const deckGlobals = (version: number) => ({ [DECK_BRIDGE_GLOBAL]: { version } });

describe('computer deck runtime', () => {
  it('is native on a phone or tablet, whatever the page globals hold', () => {
    assert.equal(appRuntime('ios', deckGlobals(DECK_BRIDGE_VERSION)), 'native');
    assert.equal(appRuntime('android', {}), 'native');
  });

  it('is the computer deck only on web with a bridge of its own version', () => {
    assert.equal(appRuntime('web', deckGlobals(DECK_BRIDGE_VERSION)), 'computer-deck');
    assert.equal(appRuntime('web', {}), 'browser');
    assert.equal(appRuntime('web', deckGlobals(DECK_BRIDGE_VERSION + 1)), 'browser', 'a bridge it does not know shows samples');
    assert.equal(deckBridgeIn({ [DECK_BRIDGE_GLOBAL]: 'not a bridge' }), null);
  });
});
