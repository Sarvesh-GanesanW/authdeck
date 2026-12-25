/**
 * Motion tokens. Short and exact: a press is down within 70 ms, things arrive in about a quarter of
 * a second and leave faster. Use these instead of ad-hoc timings so the whole app moves alike.
 */
import { Easing, useReducedMotion, type WithSpringConfig, type WithTimingConfig } from 'react-native-reanimated';

export const springs = {
  /** Finger up: the plate comes back off its edge with a small overshoot. */
  pressOut: { duration: 200, dampingRatio: 0.62 },
  /** Switches, the tab's plate, outlines. */
  snappy: { duration: 190, dampingRatio: 0.86 },
  /** Sheets, pages, panes. */
  smooth: { duration: 280, dampingRatio: 1 },
  /** Things arriving: messages, menus, a new key. */
  arrive: { duration: 260, dampingRatio: 0.84 },
  /** A dragged key settling into its place. */
  settle: { duration: 260, dampingRatio: 0.82 },
} satisfies Record<string, WithSpringConfig>;

export const timings = {
  /** Finger down on a key or a button. */
  press: { duration: 70, easing: Easing.out(Easing.quad) },
  /** Things leaving. */
  leave: { duration: 160, easing: Easing.out(Easing.quad) },
  /** A colour or a sign changing in place, and everything for people who asked for less motion. */
  fade: { duration: 150, easing: Easing.out(Easing.quad) },
} satisfies Record<string, WithTimingConfig>;

/**
 * What a view may arrive with: `entering={arriving(FadeIn.duration(160))}`. Nothing on a device set
 * to less motion. Reanimated 4.7 hides an arriving view until its first frame; when the animation is
 * cut to nothing that hiding sometimes stays, and the whole page is blank until the app restarts.
 */
export function arriving<T>(animation: T): T | undefined {
  // Not a hook in truth: it returns what the system said when the app started.
  return useReducedMotion() ? undefined : animation;
}

/** Rubber-band resistance used when dragging past an edge (UIScrollView constant). */
export function rubberBand(offset: number, dimension: number, coefficient = 0.55): number {
  'worklet';
  const sign = offset < 0 ? -1 : 1;
  const x = Math.abs(offset);
  return sign * (1 - 1 / ((x * coefficient) / dimension + 1)) * dimension;
}

export const LONG_PRESS_MS = 420;
