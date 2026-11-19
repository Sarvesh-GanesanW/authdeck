/**
 * The device the app runs on, picked once at startup: a phone or tablet (./native), the computer
 * deck inside AuthDeck Agent (./computerDeck, over the bridge its preload script exposed before
 * any app code ran), or a plain browser (./browser, sample data only). The only platform module
 * the engine imports.
 */
import { Platform } from 'react-native';

import { type AppRuntime, type DevicePlatform, appRuntime, deckBridgeIn } from './adapters';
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
