/**
 * Regression tests for Computer Deck setupGate and passcode lock error handling:
 * - passDeckSetupGate() does not infinite-loop KeysNoticeSheet when AsyncStorage.setItem fails
 * - bridge.lock.state() and bridge.lock.setPasscode() IPC errors route through noteDeckStorageFailure()
 *   and translate `[deck:<code>]` / Electron IPC wrappers into plain user messages.
 */
import '../native';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { DECK_LOCKED, DECK_NO_KEYRING, DECK_RESETTING } from '../../src/platform/computerDeck';
import { DECK_STORAGE_DAMAGED_MESSAGE, deckBridgeErrorMessage } from '../../src/platform/deckBridge';
import { useDeckStorageDamaged } from '../../src/platform/deckStorageDamaged';
import { deckLockErrorMessage, keysNoticeSheet, passDeckSetupGate, useKeysNotice } from '../../src/screens/computerDeck/setupGate';
import { FakeDeckBridge } from './fakeBridge';

describe('passDeckSetupGate and deckLockErrorMessage', () => {
  afterEach(() => {
    useDeckStorageDamaged.setState({ damaged: false });
    useKeysNotice.setState({ open: null });
  });

  it('does not infinite-loop KeysNoticeSheet when AsyncStorage.setItem fails', async () => {
    const bridge = new FakeDeckBridge();
    bridge.lockState = { ...bridge.lockState, touchId: true, passcodeSet: false };
    const origGet = AsyncStorage.getItem;
    const origSet = AsyncStorage.setItem;
    (AsyncStorage as { getItem: typeof origGet }).getItem = async () => null;
    (AsyncStorage as { setItem: typeof origSet }).setItem = async () => {
      throw new Error('storage unavailable');
    };

    let shownCount = 0;
    const unsub = useKeysNotice.subscribe((state) => {
      if (!state.open) return;
      shownCount++;
      assert.ok(shownCount <= 1, 'KeysNoticeSheet must only be shown once even if AsyncStorage fails');
      keysNoticeSheet.close(true);
    });

    try {
      const passed = await passDeckSetupGate(bridge);
      assert.equal(passed, true);
      assert.equal(shownCount, 1);
    } finally {
      unsub();
      (AsyncStorage as { getItem: typeof origGet }).getItem = origGet;
      (AsyncStorage as { setItem: typeof origSet }).setItem = origSet;
    }
  });

  it('routes bridge.lock.state() storage-damaged rejections through noteDeckStorageFailure with a plain message', async () => {
    const bridge = new FakeDeckBridge();
    (bridge.lock as { state: unknown }).state = async () => {
      throw new Error(`Error invoking remote method 'deck:lock.state': Error: ${deckBridgeErrorMessage({ code: 'storage-damaged', message: 'secrets.bin is corrupt.' })}`);
    };

    await assert.rejects(passDeckSetupGate(bridge), (err: Error) => {
      assert.equal(err.message, DECK_STORAGE_DAMAGED_MESSAGE);
      assert.doesNotMatch(err.message, /Error invoking remote method|\[deck:/);
      return true;
    });
    assert.equal(useDeckStorageDamaged.getState().damaged, true);
  });

  it('translates Electron-wrapped [deck:<code>] lock IPC errors into friendly messages', () => {
    const fallback = "The passcode wasn't saved.";
    const wrap = (code: Parameters<typeof deckBridgeErrorMessage>[0]['code'], message: string) =>
      new Error(`Error invoking remote method 'deck:lock.setPasscode': Error: ${deckBridgeErrorMessage({ code, message })}`);

    assert.equal(deckLockErrorMessage(wrap('storage-failed', "Could not save the deck's lock. Disk is full."), fallback), "Could not save the deck's lock. Disk is full.");
    assert.equal(deckLockErrorMessage(wrap('locked', 'Unlock first.'), fallback), DECK_LOCKED);
    assert.equal(deckLockErrorMessage(wrap('no-keyring', 'No keyring.'), fallback), DECK_NO_KEYRING);
    assert.equal(deckLockErrorMessage(wrap('resetting', 'Resetting.'), fallback), DECK_RESETTING);
    assert.equal(deckLockErrorMessage(wrap('bad-value', 'Use at least 6 characters.'), fallback), 'Use at least 6 characters.');
    assert.equal(deckLockErrorMessage(new Error("Error invoking remote method 'deck:lock.setPasscode': Error: IPC closed"), fallback), fallback);
    assert.equal(useDeckStorageDamaged.getState().damaged, false);

    assert.equal(deckLockErrorMessage(wrap('storage-damaged', 'corrupt'), fallback), DECK_STORAGE_DAMAGED_MESSAGE);
    assert.equal(useDeckStorageDamaged.getState().damaged, true);
  });
});
