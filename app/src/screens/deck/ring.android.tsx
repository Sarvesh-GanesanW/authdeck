/** The thin ring that shows how long a code is still valid, on Android: the phone draws it and moves it by itself (modules/authdeck-drawing). */
import { processColor } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

import { AuthdeckRing } from '../../../modules/authdeck-drawing';

/** Apart from the ring only the seconds move while a code stands. */
export const STEP_MS = 1000;

/** It needs no movement from here. */
export const useRing = () => null;

/** Full at first, and emptying clockwise from the top. */
export function TimeRing({ period, size, color, track }: { ring: null; period: number; size: number; color: string; track: string }) {
  const still = useReducedMotion();
  return (
    <AuthdeckRing
      pointerEvents="none"
      period={period}
      line={size >= 14 ? 2 : 1.5}
      color={processColor(color) as number}
      track={processColor(track) as number}
      still={still}
      style={{ width: size, height: size }}
    />
  );
}
