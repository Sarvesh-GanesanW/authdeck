/**
 * Drawings Android does by itself: signs, the paper with dots and the thin ring around the time a code has left.
 *
 * Why: react-native-svg needs three views for a sign and paints each into a picture of its own on the main
 * thread, and a ring anew for every step. A page has dozens of both, which kept a slow phone busy for a good
 * part of every opening and for a fifth of the time while codes were on screen.
 *
 * Contract:
 * - A sign is one line with round ends. `outline` is its path data on a grid of 24 by 24, `pen` its thickness
 *   on that grid. It fills the square of its style.
 * - Dots lie `step` dp apart, half of that from the left and from the top, and have a radius of `radius` dp.
 * - The ring goes by the phone's clock: a code of `period` seconds begins at every multiple of it. It is full at
 *   first and empties clockwise from the top. For the next code it fills within a third of a second; with
 *   `still` it moves once a second and fills at once. All rings move in the same picture. One that can't be
 *   seen only keeps up, and so do all of them while the phone is busy; none moves while the app isn't in front.
 *   `line` is in dp, `track` is the ring that stays.
 * - Colours are numbers from React Native's processColor.
 *
 * Android only: import it from files that end in .android.tsx.
 */
import { requireNativeView } from 'expo';
import type { ViewProps } from 'react-native';

export const AuthdeckSign = requireNativeView<ViewProps & { outline: string; pen: number; color: number }>('AuthdeckDrawing', 'Sign');

export const AuthdeckDots = requireNativeView<ViewProps & { step: number; radius: number; color: number }>('AuthdeckDrawing', 'Dots');

interface RingProps extends ViewProps {
  /** How long a code is valid, in seconds. */
  period: number;
  line: number;
  color: number;
  track: number;
  still: boolean;
}

export const AuthdeckRing = requireNativeView<RingProps>('AuthdeckDrawing', 'Ring');
