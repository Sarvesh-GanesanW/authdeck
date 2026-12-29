/** Two small movements for what appears on a page, and for rows that change their place in a list. */
import { type ReactNode, type Ref, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { type HostInstance, View, type ViewProps, type ViewStyle } from 'react-native';
import Animated, { type SharedValue, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { reachOf } from '../lib/reach';
import { timings } from '../theme/motion';
import { drawsSlowly } from './firstPage';
import { StandsContext, useStands } from './stands';

/** How far something rises while it comes. */
const RISE = 8;

/**
 * Comes in softly where it stands, and rises a little on the way (`rise`). What a page or a sheet brings
 * along when it opens needs no arrival of its own: with `late` only what joins it afterwards has one.
 * `there` says that it was there before.
 *
 * Reanimated's own arrivals (`entering`) are not used. They hide a view until its first picture, and that
 * hiding can stay: with animations turned off a whole page was blank until the app restarted, and in 0.6.2
 * a key that had just been added now and then stayed pale. This starts at its end when less motion is asked for.
 */
export function Appear({ rise, late, there, style, children, ref, ...rest }: ViewProps & { rise?: boolean; late?: boolean; there?: boolean; ref?: Ref<HostInstance> }) {
  const still = useReducedMotion();
  const around = useContext(StandsContext);
  const [atOnce] = useState(() => still || there === true || (late === true && around !== null && !around.stands));
  const come = useSharedValue(atOnce ? 1 : 0);
  useEffect(() => {
    if (!atOnce) come.value = withTiming(1, timings.come);
  }, [atOnce, come]);
  const from = rise ? RISE : 0;
  const coming = useAnimatedStyle(() => ({ opacity: come.value, transform: [{ translateY: (1 - come.value) * from }] }));
  return (
    <Animated.View {...rest} ref={ref} style={[style, coming]}>
      {children}
    </Animated.View>
  );
}

/** Something small that comes and goes with a fade, like the light of a key. While it is away nothing of it exists. */
export function Sometimes({ on, style, children }: { on: boolean; style: ViewStyle | ViewStyle[]; children: ReactNode }) {
  const [there, setThere] = useState(on);
  // What was there from the beginning doesn't fade in.
  const [fromStart] = useState(on);
  if (on && !there) setThere(true);
  const gone = useCallback(() => setThere(false), []);
  if (!there) return null;
  return (
    <Fading on={on} atOnce={fromStart} style={style} onGone={gone}>
      {children}
    </Fading>
  );
}

function Fading({ on, atOnce, style, onGone, children }: { on: boolean; atOnce: boolean; style: ViewStyle | ViewStyle[]; onGone: () => void; children: ReactNode }) {
  const opacity: SharedValue<number> = useSharedValue(atOnce ? 1 : 0);
  // What was there from the beginning has nowhere to go before it leaves.
  const rests = useRef(atOnce && on);
  useEffect(() => {
    if (rests.current) {
      rests.current = false;
      return;
    }
    opacity.value = withTiming(on ? 1 : 0, on ? timings.fade : { duration: 260 }, (finished) => {
      if (finished && !on) scheduleOnRN(onGone);
    });
  }, [on, opacity, onGone]);
  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return (
    <Animated.View pointerEvents="none" style={[style, fade]}>
      {children}
    </Animated.View>
  );
}

/**
 * What a page or a sheet opens with, below its head. It comes along with it, except on a phone that would need
 * long to build it: there the head comes at once, so a press is answered, and this follows once it stands.
 */
export function Soon({ style, children }: { style?: ViewProps['style']; children: ReactNode }) {
  const [waits] = useState(drawsSlowly);
  const stands = useStands(true);
  if (waits && !stands) return null;
  return (
    <Appear late style={style}>
      {children}
    </Appear>
  );
}

/**
 * A row of a list. When a row above it goes, or two change places, it glides to its new place instead of
 * jumping there. The list is laid out once; the way is a transform.
 *
 * In the picture in which its place changes the row is put back to where it was (`back`), by the same
 * commit, so nothing is ever seen in the wrong place. From there `gone` takes it to the new one, and out of
 * the view around it. So that one reaches as far for touches, and takes none itself.
 */
export function Glide({ children }: { children: ReactNode }) {
  const place = useRef<HostInstance>(null);
  const top = useRef<number | null>(null);
  const [back, setBack] = useState(0);
  const gone = useSharedValue(0);
  const still = useReducedMotion();
  useLayoutEffect(() => {
    const now = topOf(place.current);
    const was = top.current;
    top.current = now;
    if (was === null || now === null || was === now || still) return;
    setBack((b) => b + was - now);
  });
  useLayoutEffect(() => {
    gone.value = withTiming(-back, timings.come);
  }, [back, gone]);
  const way = useAnimatedStyle(() => ({ transform: [{ translateY: gone.value }] }));
  return (
    <View ref={place} pointerEvents="box-none" hitSlop={reachOf(-back)} style={{ transform: [{ translateY: back }] }}>
      <Animated.View style={way}>{children}</Animated.View>
    </View>
  );
}

/** A row of a list that changes while it is looked at: a new one comes softly, and it glides when one above it goes. */
export function SoftRow({ children }: { children: ReactNode }) {
  return (
    <Glide>
      <Appear late rise>
        {children}
      </Appear>
    </Glide>
  );
}

/** Where a row begins in its list, movement left out. */
function topOf(row: HostInstance | null): number | null {
  const top = (row as { offsetTop?: number } | null)?.offsetTop;
  return typeof top === 'number' ? top : null;
}
