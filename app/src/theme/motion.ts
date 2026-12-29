/**
 * Motion tokens: how everything in the app moves. Use these instead of ad-hoc timings so it all moves alike.
 *
 * - What comes is quick at first and then settles. What leaves takes less time than what came.
 * - Only place, size by scale, opacity and colour move, on the UI thread. Never a width, a height or a
 *   margin: those lay out everything around them anew in every frame.
 * - What a finger holds follows it at once, and what it lets go of goes on with its speed (`loose`).
 *   Anything that moves can be turned around in the middle: a new movement starts where the old one stands.
 * - Nothing swings back and forth, and nothing moves for ever while nobody waits for it.
 * - What appears on a page does so by `Appear`, and rows that change places by `Glide` (ui/moves.tsx), never by
 *   Reanimated's `entering` and `layout`: the first can leave a page blank, the second lays out in every frame.
 * - On Android what moves is drawn at its new place without React hearing of it in every frame (the switch in
 *   package.json, under "reanimated"). React hears of it about a second after the movement. So never ask with
 *   `measureInWindow` where something is that has just moved: ask something around it that never moves.
 *
 * On a device set to less motion Reanimated puts everything at its end at once.
 */
import { Easing, type SharedValue, type useAnimatedStyle, withSpring, type WithSpringConfig, type WithTimingConfig } from 'react-native-reanimated';

/** Something small that leaves; a colour, a tick. */
export const SHORT = 120;
/** Something small that comes; something that changes its place. */
export const MID = 180;
/** A page or a sheet that comes. */
export const LONG = 240;

/** The style of something that comes and goes, made once for several views. */
export type FadeStyle = ReturnType<typeof useAnimatedStyle<{ opacity: number }>>;

/** The curve of what comes: most of the way in the first third, then it settles. */
export const COME = Easing.bezier(0.22, 1, 0.36, 1);

export const springs = {
  /** Finger up: the plate comes back off its edge. */
  pressOut: { duration: 160, dampingRatio: 0.8 },
  /** Switches, the tab's plate, outlines. */
  snappy: { duration: 170, dampingRatio: 1 },
  /** Things arriving that may be sent away again at once: menus, messages, a lifted key. */
  arrive: { duration: 180, dampingRatio: 1 },
  /** A dragged key settling into its place, and the keys that make way for it. */
  settle: { duration: 190, dampingRatio: 0.92 },
  /** What stands on the keyboard of an iPhone while that comes or goes. It moves as the keyboard does (measured in pictures), a little quicker because it starts a picture later. */
  keyboard: { mass: 1, stiffness: 730, damping: 54 },
} satisfies Record<string, WithSpringConfig>;

export const timings = {
  /** Finger down on a key or a button. */
  press: { duration: 70, easing: Easing.out(Easing.quad) },
  /** Pages and sheets that come. */
  open: { duration: LONG, easing: COME },
  /** Something small that comes, or takes another place. */
  come: { duration: MID, easing: COME },
  /** Things leaving. */
  leave: { duration: 160, easing: Easing.out(Easing.quad) },
  /** A page that leaves: it has a longer way to go than a sheet. */
  back: { duration: 200, easing: Easing.out(Easing.cubic) },
  /** A colour or a sign changing in place. */
  fade: { duration: 150, easing: Easing.out(Easing.quad) },
} satisfies Record<string, WithTimingConfig>;

/**
 * What a finger let go of: it covers the rest of the way with the finger's speed (dp a second), and
 * stops where it belongs without swinging past.
 */
export function loose(to: number, speed: number, done?: (finished?: boolean) => void) {
  'worklet';
  return withSpring(to, { mass: 1, stiffness: 420, damping: 41, velocity: speed, overshootClamping: true }, done);
}

/**
 * Runs `go` once the thread that draws has caught up. What has just been mounted is drawn first, out of
 * sight, so the time that takes isn't cut out of the movement. It waits no longer than a tenth of a second:
 * a phone that is slow with every picture never catches up.
 *
 * `meant` says whether it is still to come by then. Whoever sends it away in between sets that to false first,
 * or it would come after all, with nobody left who takes it away again.
 */
export function whenDrawn(meant: SharedValue<boolean>, go: () => void): void {
  'worklet';
  let first = 0;
  let last = 0;
  const look = (now: number) => {
    if (last > 0 && (now - last < 25 || now - first > 100)) {
      if (meant.value) go();
      return;
    }
    if (last === 0) first = now;
    last = now;
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}

/** Rubber-band resistance used when dragging past an edge (UIScrollView constant). */
export function rubberBand(offset: number, dimension: number, coefficient = 0.55): number {
  'worklet';
  const sign = offset < 0 ? -1 : 1;
  const x = Math.abs(offset);
  return sign * (1 - 1 / ((x * coefficient) / dimension + 1)) * dimension;
}

export const LONG_PRESS_MS = 420;
