// The app side of the computer deck's second security review: only damaged storage shows the
// reset screen (a full disk is an ordinary error, said where it happened), Try again leaves the
// screen once the record opens again, a reset under way is said plainly, and Deny comes first in
// tab order on every request sheet.
import '../native';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { DECK_RESETTING, computerDeckPlatform } from '../../src/platform/computerDeck';
import { DECK_STORAGE_DAMAGED_MESSAGE, deckBridgeErrorCode, deckBridgeErrorMessage } from '../../src/platform/deckBridge';
import { retryDeckStorage, useDeckStorageDamaged } from '../../src/platform/deckStorageDamaged';
import { StorageRefusal } from '../../src/platform/storageRefusal';
import { answerLayout, requestButtons } from '../../src/screens/env/view';
import { FakeDeckBridge } from './fakeBridge';

const DISK_FULL = deckBridgeErrorMessage({ code: 'storage-failed', message: "Could not save a deck file. This computer's disk is full. Free some space, then try again." });

describe('damaged storage versus a passing failure', () => {
  afterEach(() => useDeckStorageDamaged.setState({ damaged: false }));

  it('a full disk is an ordinary error in the main process words, never the damaged screen', async () => {
    const bridge = new FakeDeckBridge();
    (bridge.files as { writeText: unknown }).writeText = async () => {
      throw new Error(DISK_FULL);
    };
    (bridge.secrets as { set: unknown }).set = async () => {
      throw new Error(DISK_FULL);
    };
    const deck = computerDeckPlatform(bridge);
    const plain = (err: unknown) => err instanceof StorageRefusal && err.message === "Could not save a deck file. This computer's disk is full. Free some space, then try again.";
    await assert.rejects(deck.files.writeText('authdeck-vault-v1/log.json', '{}'), plain);
    await assert.rejects(deck.secrets.setItem('authdeck_keys_a', 'k'), plain);
    assert.equal(useDeckStorageDamaged.getState().damaged, false);
  });

  it('a corrupt record shows the damaged screen', async () => {
    const bridge = new FakeDeckBridge();
    bridge.storageDamaged = true;
    const deck = computerDeckPlatform(bridge);
    await assert.rejects(deck.secrets.getItem('authdeck_link_v1'), (err: unknown) => err instanceof StorageRefusal && err.message === DECK_STORAGE_DAMAGED_MESSAGE);
    assert.equal(useDeckStorageDamaged.getState().damaged, true);
  });

  it('a damaged record met by a lock call shows the damaged screen too', async () => {
    const bridge = new FakeDeckBridge();
    (bridge.lock as { state: unknown }).state = async () => {
      throw new Error(deckBridgeErrorMessage({ code: 'storage-damaged', message: 'secrets.bin is damaged.' }));
    };
    await assert.rejects(computerDeckPlatform(bridge).owner.confirmOwner('Unlock AuthDeck'));
    assert.equal(useDeckStorageDamaged.getState().damaged, true);
  });

  it('Try again keeps the screen while the record is still damaged, and clears it once it is restored', async () => {
    const bridge = new FakeDeckBridge();
    bridge.storageDamaged = true;
    const deck = computerDeckPlatform(bridge);
    await assert.rejects(deck.secrets.getItem('authdeck_link_v1'));
    assert.equal(useDeckStorageDamaged.getState().damaged, true);

    await assert.rejects(retryDeckStorage(bridge), (err: unknown) => deckBridgeErrorCode(err) === 'storage-damaged');
    assert.equal(useDeckStorageDamaged.getState().damaged, true, 'still damaged: the screen stays');

    bridge.storageDamaged = false;
    await retryDeckStorage(bridge);
    assert.equal(useDeckStorageDamaged.getState().damaged, false, 'the record opens: the screen goes');
  });

  it("says a reset is under way for a call refused with 'resetting'", async () => {
    const bridge = new FakeDeckBridge();
    (bridge.secrets as { get: unknown }).get = async () => {
      throw new Error(deckBridgeErrorMessage({ code: 'resetting', message: 'AuthDeck Agent is resetting the deck.' }));
    };
    await assert.rejects(computerDeckPlatform(bridge).secrets.getItem('authdeck_link_v1'), (err: unknown) => err instanceof StorageRefusal && err.message === DECK_RESETTING);
    assert.equal(useDeckStorageDamaged.getState().damaged, false);
  });
});

describe('request sheets: tab order', () => {
  const kinds = ['run', 'pull', 'push', 'create', 'join-keys'] as const;

  it('puts Deny first in tab and DOM order for every request kind', () => {
    for (const kind of kinds) assert.equal(requestButtons({ kind, problem: null })[0]?.answer, 'deny', kind);
  });

  it('then Allow once, then Allow for 15 minutes, for run and pull', () => {
    for (const kind of ['run', 'pull'] as const) {
      assert.deepEqual(
        requestButtons({ kind, problem: null }).map((button) => button.answer),
        ['deny', 'once', 'grant'],
      );
    }
  });

  it('keeps the look: run and pull stack the main answer above Allow once and Deny; the others sit side by side', () => {
    for (const kind of ['run', 'pull'] as const) {
      const layout = answerLayout(requestButtons({ kind, problem: null }));
      assert.equal(layout.kind, 'stacked');
      if (layout.kind !== 'stacked') continue;
      assert.equal(layout.main.answer, 'grant');
      // In DOM order; the row is drawn reversed, so Deny shows on the right as before.
      assert.deepEqual(layout.others.map((button) => button.answer), ['deny', 'once']);
    }
    for (const kind of ['push', 'create', 'join-keys'] as const) {
      const layout = answerLayout(requestButtons({ kind, problem: null }));
      assert.equal(layout.kind, 'row');
    }
  });
});
