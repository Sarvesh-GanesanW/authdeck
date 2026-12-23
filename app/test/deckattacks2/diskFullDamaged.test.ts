// Second security review of the computer deck (branch computer-deck): a full disk, or any other
// passing failure, puts the deck on its "storage is damaged" screen for good, whose only way out
// is Reset deck, which forgets the deck's 2FA vault and env set keys.
//
// The main process turns every storage failure into 'storage-failed' (desktop errors.ts
// storageFailed): a sealed record it can't parse, but also ENOSPC or EACCES on a vault file
// write, or safeStorage failing while the keyring is locked. noteDeckStorageFailure
// (deckStorageDamaged.ts) latches `damaged` on the first one and nothing clears it, so App.tsx
// shows only DeckStorageDamaged ("This deck's storage on this computer is damaged ... Reset the
// deck"), even after the disk has room again and every call works.
//
// Who loses: the person, steered by the deck's own words into wiping keys that were fine (the
// main process's message even says "Check that your disk has space and try again"; the page shows
// the reset screen instead). Env set keys the deck alone held are gone for good.
//
// Expected: a failure that passes doesn't leave the deck on the reset-only screen. This test fails
// while one full-disk write latches it.
import '../native';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { computerDeckPlatform } from '../../src/platform/computerDeck';
import { useDeckStorageDamaged } from '../../src/platform/deckStorageDamaged';
import { FakeDeckBridge } from '../platform/fakeBridge';

/** What the main process sends for a vault file write on a full disk (privateFiles.ts writeText). */
const DISK_FULL =
  '[deck:storage-failed] Could not save a deck file: ENOSPC: no space left on device, write. Check that your disk has space and try again.';

describe('computer deck review 2: a full disk', () => {
  afterEach(() => useDeckStorageDamaged.setState({ damaged: false }));

  it('does not leave the deck on the reset-only screen once the disk has room again', async () => {
    const bridge = new FakeDeckBridge();
    const writeText = bridge.files.writeText;
    let diskFull = true;
    (bridge.files as { writeText: typeof writeText }).writeText = async (path, text, options) => {
      if (diskFull) throw new Error(DISK_FULL);
      return writeText(path, text, options);
    };
    const deck = computerDeckPlatform(bridge);

    await assert.rejects(deck.files.writeText('authdeck-vault-v1/log.json', '{"entries":[]}'));
    diskFull = false;
    await deck.files.writeText('authdeck-vault-v1/log.json', '{"entries":[]}');
    assert.equal(await deck.files.readText('authdeck-vault-v1/log.json'), '{"entries":[]}', 'the store works again');

    assert.equal(
      useDeckStorageDamaged.getState().damaged,
      false,
      'One full-disk write put the deck on the "storage is damaged, Reset the deck" screen for good, though its storage is fine.',
    );
  });
});
