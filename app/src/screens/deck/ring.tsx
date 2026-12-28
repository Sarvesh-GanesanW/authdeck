/** The thin ring that shows how long a code is still valid. This one is for an iPhone and a browser; ring.android.tsx for Android. */
import Animated, { type SharedValue, useAnimatedProps, useReducedMotion } from 'react-native-reanimated';
import Svg, { Circle } from 'react-native-svg';

import { usedShare } from './otpTime';

/** The clock of the countdowns takes a step this often while a code stands. Each is too small to be seen as one. */
export const STEP_MS = 250;

/** The ring is drawn in a square of 16 and scaled from there, so one movement fits every size. */
const RING_BOX = 16;
const RING_R = 7;
const AROUND = 2 * Math.PI * RING_R;

/** The movement of all rings with this period. `beat` is the moment everything is drawn for. */
export function useRing(beat: SharedValue<number>, period: number) {
  const still = useReducedMotion();
  return useAnimatedProps(() => ({ strokeDashoffset: AROUND * usedShare(beat.value, period, still) }));
}

type Ring = ReturnType<typeof useRing>;

const AnimatedCircle = Animated.createAnimatedComponent(Circle);

/** Full at first, and emptying clockwise from the top. */
export function TimeRing({ ring, size, color, track }: { ring: Ring; period: number; size: number; color: string; track: string }) {
  const line = (lineOf(size) * RING_BOX) / size;
  const middle = RING_BOX / 2;
  return (
    <Svg width={size} height={size} viewBox={`0 0 ${RING_BOX} ${RING_BOX}`} pointerEvents="none">
      <Circle cx={middle} cy={middle} r={RING_R} fill="none" stroke={track} strokeWidth={line} />
      <AnimatedCircle
        cx={middle}
        cy={middle}
        r={RING_R}
        fill="none"
        stroke={color}
        strokeWidth={line}
        strokeDasharray={[AROUND, AROUND]}
        animatedProps={ring}
        // From the top, and emptying the way a clock's hand moves.
        transform={`translate(${RING_BOX} 0) scale(-1 1) rotate(-90 ${middle} ${middle})`}
      />
    </Svg>
  );
}

function lineOf(size: number): number {
  return size >= 14 ? 2 : 1.5;
}
