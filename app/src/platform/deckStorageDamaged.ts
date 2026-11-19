/**
 * Whether the computer deck's sealed storage in AuthDeck Agent was found damaged: a secret or file
 * call rejected with 'storage-failed'. The main process then refuses everything rather than guess,
 * so the deck can't work until it is reset; App shows the damaged-storage screen instead.
 */
import { create } from 'zustand';

import { type DeckBridge, deckBridgeErrorCode } from './deckBridge';

export const useDeckStorageDamaged = create<{ damaged: boolean }>()(() => ({ damaged: false }));

/** Marks the deck's storage damaged when `err` says so; returns whether it did. */
export function noteDeckStorageFailure(err: unknown): boolean {
  if (deckBridgeErrorCode(err) !== 'storage-failed') return false;
  useDeckStorageDamaged.setState({ damaged: true });
  return true;
}

/**
 * Asks AuthDeck Agent to reset the deck, in its system dialog. True when the person confirmed:
 * the main process then resets the deck and reloads its window, so the caller has nothing to do.
 */
export function askDeckReset(bridge: DeckBridge): Promise<boolean> {
  return bridge.deck.askToReset();
}
