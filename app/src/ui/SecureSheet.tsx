/**
 * A sheet for screens that show or take a secret: the recovery phrase, a 2FA setup key, an
 * account import. It looks and moves like Sheet, but blocks screenshots before it shows anything. On
 * Android that block (FLAG_SECURE) covers the app's own window only, where every sheet of a phone is
 * drawn (layers.tsx); one of React Native's Modals would be a window of its own, and a secret in it
 * could be captured by a screenshot or the recents thumbnail. When it closes, the secret is gone with the
 * next picture; the empty paper slides away.
 *
 * Render it only where AuthHost renders its surfaces, at the app root: in a browser the sheet covers
 * the page from there. While it is open there, Modal sheets step aside (see useInWindowSheets in
 * Sheet.tsx), so none can sit above it.
 */
import * as ScreenCapture from 'expo-screen-capture';
import { useEffect, useState } from 'react';
import { Platform, View } from 'react-native';

import { GhostButton, PrimaryButton } from './controls';
import { deckBridge } from '../platform/device';
import { captureTestModes, type CaptureApi, SecureCapture, windowCaptureApi, withCaptureTestModes } from './secureCapture';
import { Sheet, type SheetProps, useInWindowSheets } from './Sheet';
import { Text } from './Text';

/** Longer than a sheet needs to leave. */
const RELEASE_AFTER_CLOSE_MS = 800;

/**
 * Whether this platform blocks screenshots of a SecureSheet. Browsers can't, and neither can the
 * computer deck on Linux (no window has such a control there); the deck's window can on macOS
 * and Windows.
 */
export const CAN_BLOCK_SCREEN_CAPTURE = Platform.OS !== 'web' || (deckBridge !== null && deckBridge.platform !== 'linux');

export const CAPTURE_FAILED_TEXT = "AuthDeck couldn't hide this screen from screenshots and screen recording.";

const phoneCapture: CaptureApi = {
  prevent: (key) => ScreenCapture.preventScreenCaptureAsync(key),
  allow: (key) => ScreenCapture.allowScreenCaptureAsync(key),
  // iOS draws a snapshot of the app for the app switcher; FLAG_SECURE already covers Android's.
  ...(Platform.OS === 'ios'
    ? {
        hideSnapshot: () => ScreenCapture.enableAppSwitcherProtectionAsync(),
        showSnapshot: () => ScreenCapture.disableAppSwitcherProtectionAsync(),
      }
    : {}),
};

/** One for the app: blocks are counted across every SecureSheet. */
const capture = new SecureCapture(
  withCaptureTestModes(deckBridge ? windowCaptureApi((on) => deckBridge!.window.protectContent(on)) : phoneCapture, captureTestModes),
);

/** Keeps a screen out of the picture iPhone and iPad store for the app switcher while it is mounted. */
export function useHiddenSnapshot(): void {
  useEffect(() => {
    const release = capture.hideSnapshot();
    return () => release(RELEASE_AFTER_CLOSE_MS);
  }, []);
}

type CaptureState = 'pending' | 'blocked' | 'failed' | 'shownAnyway';

export function SecureSheet(props: Omit<SheetProps, 'inWindow'>) {
  const state = useBlockCapture(props.visible);
  useEffect(() => {
    if (!props.visible) return;
    useInWindowSheets.setState((s) => ({ open: s.open + 1 }));
    return () => useInWindowSheets.setState((s) => ({ open: Math.max(0, s.open - 1) }));
  }, [props.visible]);

  // The secret is drawn only once capture is blocked, or the person chose to see it anyway. The sheet sets
  // out when that is decided, which takes a moment nobody notices, so it comes with everything in it.
  if (state.value === 'blocked' || state.value === 'shownAnyway') return <Sheet {...props} inWindow leavesEmpty />;
  if (state.value === 'pending') return <Sheet {...props} footer={undefined} inWindow ready={false}>{null}</Sheet>;
  return (
    <Sheet
      {...props}
      inWindow
      footer={
        <View style={{ flexDirection: 'row', gap: 12 }}>
          <GhostButton grow label="Cancel" onPress={props.onClose} />
          <PrimaryButton grow label="Show anyway" onPress={state.showAnyway} />
        </View>
      }
    >
      <Text>{CAPTURE_FAILED_TEXT}</Text>
    </Sheet>
  );
}

/**
 * Blocks screenshots, screen recording and (on iOS) the app-switcher snapshot while `active`.
 * Each activation takes a block of its own, so closing and quickly reopening can't let the first
 * activation's delayed release lift the second one's block.
 */
function useBlockCapture(active: boolean): { value: CaptureState; showAnyway: () => void } {
  const [value, setValue] = useState<CaptureState>(CAN_BLOCK_SCREEN_CAPTURE ? 'pending' : 'blocked');
  useEffect(() => {
    if (!active || !CAN_BLOCK_SCREEN_CAPTURE) return;
    setValue('pending');
    let current = true;
    const block = capture.block();
    void block.ready.then((ok) => {
      if (!current) return;
      if (!ok) console.warn('Could not block screenshots on a screen with a secret.');
      setValue(ok ? 'blocked' : 'failed');
    });
    return () => {
      current = false;
      // What the sheet shows goes at once, but its last picture is still on the screen for a moment: release once it is gone.
      block.release(RELEASE_AFTER_CLOSE_MS);
    };
  }, [active]);
  return { value, showAnyway: () => setValue('shownAnyway') };
}
