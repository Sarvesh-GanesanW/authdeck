/**
 * Guards for a sheet that pops up on its own with a question to approve (an env request, a join
 * request). It can appear under a click or a key press meant for something else, so its approvals
 * stay off for a moment (useWaited) and keyboard focus starts on a neutral element that presses
 * nothing (useNeutralFocus with NeutralFocusTarget).
 */
import { type ComponentRef, type RefObject, useEffect, useRef, useState } from 'react';
import { Platform, View } from 'react-native';

import { webProps } from './keyboard';

/**
 * False while `active` has been true for less than `ms`; true after. Starts over each time
 * `active` turns on, and each time `phase` changes while it is on (a new set of answers).
 */
export function useWaited(active: boolean, ms: number, phase = ''): boolean {
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    setWaited(false);
    if (!active) return;
    const timer = setTimeout(() => setWaited(true), ms);
    return () => clearTimeout(timer);
  }, [active, ms, phase]);
  return waited;
}

/**
 * On the web (the computer deck and the browser), moves keyboard focus onto the neutral target
 * when the answers appear (and again when `phase` changes), so Enter or Space can't reach an
 * answer, or a key behind the sheet.
 */
export function useNeutralFocus(active: boolean, phase = ''): RefObject<ComponentRef<typeof View> | null> {
  const ref = useRef<ComponentRef<typeof View>>(null);
  useEffect(() => {
    if (!active || Platform.OS !== 'web') return;
    ref.current?.focus?.();
  }, [active, phase]);
  return ref;
}

/** The neutral focus target carries the request's title: nothing to press, and nothing drawn. */
const NEUTRAL_FOCUS_STYLE = { position: 'absolute', width: 1, height: 1, opacity: 0 } as const;

export function NeutralFocusTarget({ target, label }: { target: RefObject<ComponentRef<typeof View> | null>; label: string }) {
  // Tab leaves it and doesn't come back to it: there would be nothing to see there.
  return <View ref={target} {...webProps({ tabIndex: -1 })} accessibilityLabel={label} style={NEUTRAL_FOCUS_STYLE} />;
}
