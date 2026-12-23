/**
 * How storage failures name the store and the way out, per runtime. A phone's secure storage
 * fails while the device is locked, so its messages say to unlock it and reopen AuthDeck; the
 * computer deck's key store sits in AuthDeck Agent, so the way out is reopening the deck.
 */
import type { AppRuntime } from './adapters';

export interface StorageWords {
  /** "this device's secure storage" / "this computer's key store" */
  store: string;
  /** The sentence that says what to do next. */
  reopen: string;
}

export function storageWordsFor(runtime: AppRuntime): StorageWords {
  if (runtime === 'computer-deck') {
    return { store: "this computer's key store", reopen: 'Close the deck and open it again from AuthDeck Agent, then try again.' };
  }
  return { store: "this device's secure storage", reopen: 'Unlock the device, close and reopen AuthDeck, then try again.' };
}
