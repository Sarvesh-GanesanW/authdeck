/**
 * The device the app runs on, picked once at startup: a phone or tablet (./native), the computer
 * deck inside AuthDeck Agent (./computerDeck, over the bridge its preload script exposed before
 * any app code ran), or a plain browser (./browser, sample data only). The only platform module
 * the engine imports.
 */
import { Platform } from 'react-native';

import { type AppRuntime, type DevicePlatform, appRuntime, deckBridgeIn } from './adapters';
import type { DeckBridge } from './deckBridge';
import { browserPlatform } from './browser';
import { computerDeckPlatform } from './computerDeck';
import { nativePlatform } from './native';

/** The platform for a runtime and the page's globals. Pure apart from the modules it hands back. */
export function platformFor(runtime: AppRuntime, globals: object): DevicePlatform {
  switch (runtime) {
    case 'native':
      return nativePlatform;
    case 'computer-deck':
      // appRuntime said 'computer-deck' only because deckBridgeIn found a bridge of this version.
      return computerDeckPlatform(deckBridgeIn(globals)!);
    case 'browser':
      return browserPlatform;
  }
}

export const device: DevicePlatform = platformFor(appRuntime(Platform.OS, globalThis), globalThis);

/**
 * The deck's bridge, for the screens only the computer deck has (its pairing, passcode sheet,
 * auto-lock and window); null on a phone and in a plain browser. The engine uses `device`.
 */
export const deckBridge: DeckBridge | null = device.runtime === 'computer-deck' ? deckBridgeIn(globalThis) : null;
