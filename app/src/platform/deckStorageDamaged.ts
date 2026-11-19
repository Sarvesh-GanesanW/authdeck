/**
 * Whether the computer deck's sealed storage in AuthDeck Agent was found damaged: a call rejected
 * with 'storage-damaged' (the sealed record exists but can't be opened or read). The main process
 * then refuses everything rather than guess, so App shows the damaged-storage screen instead. A
 * 'storage-failed' (a full disk, a locked keyring) is passing and never shows that screen; it is
 * an ordinary error where the action happened.
 */
import { create } from 'zustand';

import { type DeckBridge, deckBridgeErrorCode } from './deckBridge';

export const useDeckStorageDamaged = create<{ damaged: boolean }>()(() => ({ damaged: false }));

/** Marks the deck's storage damaged when `err` says so; returns whether it did. */
export function noteDeckStorageFailure(err: unknown): boolean {
  if (deckBridgeErrorCode(err) !== 'storage-damaged') return false;
  useDeckStorageDamaged.setState({ damaged: true });
  return true;
}

/** The secret readable even while locked: reading it opens the whole sealed record. */
const RECORD_PROBE_SECRET = 'authdeck_link_v1';

/**
 * Try again on the damaged-storage screen: reads the sealed record once more, and clears the
 * screen when it opens now (the file was put back, or the keyring came back). Rejects with the
 * call's error when it still doesn't, and keeps the screen then.
 */
export async function retryDeckStorage(bridge: DeckBridge): Promise<void> {
  await bridge.secrets.get(RECORD_PROBE_SECRET);
  useDeckStorageDamaged.setState({ damaged: false });
}

/**
 * Asks AuthDeck Agent to reset the deck, in its system dialog. True when the person confirmed:
 * the main process then resets the deck and reloads its window, so the caller has nothing to do.
 */
export function askDeckReset(bridge: DeckBridge): Promise<boolean> {
  return bridge.deck.askToReset();
}
