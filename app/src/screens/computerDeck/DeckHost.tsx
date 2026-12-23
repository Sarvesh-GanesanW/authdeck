/**
 * What only the computer deck mounts at the app root: its passcode sheet (registered as the
 * engine's passcode prompt), the notice about keys on this computer, and the auto-lock.
 */
import { useEffect } from 'react';

import { engineActions } from '../../auth/engine/engine';
import { setDeckPasscodePrompt, setDeckPasscodeSetup } from '../../platform/computerDeck';
import type { DeckBridge } from '../../platform/deckBridge';
import { createDeckAutoLock } from './autoLock';
import { KeysNoticeSheet } from './KeysNoticeSheet';
import { deckPasscode } from './passcode';
import { PasscodeSheet } from './PasscodeSheet';

const USE_EVENTS = ['pointerdown', 'keydown', 'wheel'] as const;

export function DeckHost({ bridge }: { bridge: DeckBridge }) {
  useEffect(() => setDeckPasscodePrompt((reason, check) => deckPasscode.enter(reason, check)), []);
  // No Touch ID and no passcode yet: an unlock or app lock opens the sheet that sets one.
  useEffect(() => setDeckPasscodeSetup(() => deckPasscode.setUp(false)), []);
  useDeckAutoLock(bridge);
  return (
    <>
      <KeysNoticeSheet platform={bridge.platform} />
      <PasscodeSheet bridge={bridge} />
    </>
  );
}

/**
 * Feeds the auto-lock: use in the page, the window hidden or minimized, and the main process's
 * relock. The window runs with backgroundThrottling off, which can keep the page "visible" while
 * hidden, so the bridge's own visibility counts as well as the page's.
 */
function useDeckAutoLock(bridge: DeckBridge): void {
  useEffect(() => {
    const auto = createDeckAutoLock(
      { now: () => Date.now(), set: (run, ms) => setTimeout(run, ms), clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>) },
      () => engineActions.lock(),
    );
    let windowHidden = false;
    const followHidden = () => auto.hidden(windowHidden || document.visibilityState === 'hidden');
    const onUse = () => auto.activity();
    USE_EVENTS.forEach((name) => document.addEventListener(name, onUse, { capture: true, passive: true }));
    document.addEventListener('visibilitychange', followHidden);
    const offVisible = bridge.window.onVisibilityChanged((visible) => {
      windowHidden = !visible;
      followHidden();
    });
    const offRelocked = bridge.lock.onRelocked(() => auto.relocked());
    bridge.window
      .isVisible()
      .then((visible) => {
        windowHidden = !visible;
        followHidden();
      })
      .catch(() => undefined);
    return () => {
      USE_EVENTS.forEach((name) => document.removeEventListener(name, onUse, { capture: true }));
      document.removeEventListener('visibilitychange', followHidden);
      offVisible();
      offRelocked();
      auto.dispose();
    };
  }, [bridge]);
}
