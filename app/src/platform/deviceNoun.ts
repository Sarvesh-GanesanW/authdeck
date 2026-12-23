/**
 * How the app names the device it runs on in its own sentences: "this phone" on a phone or tablet,
 * "this deck" in the computer deck, where "this phone" would point at a device the person may not
 * have. Pure: it only looks for the deck's bridge among the page's globals.
 */
import { deckBridgeIn } from './adapters';

/** The app runs in the window of the computer deck: with a mouse and a keyboard, on a desk. */
export const IN_DECK = deckBridgeIn(globalThis) !== null;

/** "this phone" / "this deck", mid-sentence. */
export const THIS_DEVICE = IN_DECK ? 'this deck' : 'this phone';
/** "This phone" / "This deck", at the start of a sentence. */
export const THIS_DEVICE_START = IN_DECK ? 'This deck' : 'This phone';
/** "the phone" / "the deck". */
export const THE_DEVICE = IN_DECK ? 'the deck' : 'the phone';
/** "tap" / "click", and the same at the start of a sentence. */
export const TAP = IN_DECK ? 'click' : 'tap';
export const TAP_START = IN_DECK ? 'Click' : 'Tap';
