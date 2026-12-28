/**
 * What a countdown shows at a moment, by the phone's clock. Plain sums, asked on the UI thread each
 * time a ring or a number moves, so a second that passes costs no render at all.
 */

/** Around the change of a code everything is drawn in every picture: from this long before it until twice as long after. */
const CHANGE_MS = 250;
/** Before a code changes it fades, waits for the next one to be written, and comes back with it. */
const FADE_OUT_MS = 130;
const WRITE_MS = 120;
const FADE_IN_MS = 200;
/** How long the ring takes to fill for the next code. */
const FILL_MS = 320;

/** Whether one of the codes on screen changes about now. `periods` are theirs, in seconds. */
export function changes(now: number, periods: readonly number[]): boolean {
  'worklet';
  for (const period of periods) {
    const into = now % (period * 1000);
    if (into < 2 * CHANGE_MS || into >= period * 1000 - CHANGE_MS) return true;
  }
  return false;
}

/** The moment everything is drawn for: this one around the change of a code, the last step otherwise. */
export function beatOf(now: number, periods: readonly number[], step: number): number {
  'worklet';
  return changes(now, periods) ? now : now - (now % step);
}

/** In how many ms there is something to draw next: the next step, or the start of a change. */
export function untilNext(now: number, periods: readonly number[], step: number): number {
  let wait = step - (now % step);
  for (const period of periods) {
    const start = period * 1000 - CHANGE_MS - (now % (period * 1000));
    if (start > 0) wait = Math.min(wait, start);
  }
  return wait;
}

/** The share of its time a code has used, 0 to 1. With less motion the ring moves once a second and fills at once. */
export function usedShare(now: number, period: number, still: boolean): number {
  'worklet';
  const whole = period * 1000;
  const into = now % whole;
  if (still) return (into - (into % 1000)) / whole;
  const rest = Math.max(0, 1 - into / FILL_MS);
  return Math.max(into / whole, rest * rest * rest);
}

/** Whole seconds a code has been there: the row of the numbers that shows. */
export function secondsGone(now: number, period: number): number {
  'worklet';
  return Math.floor((now % (period * 1000)) / 1000);
}

/** How much of the code shows: all of it, except around the moment the next one takes its place. */
export function codeShown(now: number, period: number, still: boolean): number {
  'worklet';
  if (still) return 1;
  const whole = period * 1000;
  const into = now % whole;
  if (into >= whole - FADE_OUT_MS) return (whole - into) / FADE_OUT_MS;
  return Math.min(1, Math.max(0, (into - WRITE_MS) / FADE_IN_MS));
}

/** The numbers of a countdown, one under the other: "30 s", "29 s" down to "1 s". */
export function secondRows(period: number): string[] {
  return Array.from({ length: period }, (_, i) => `${period - i} s`);
}
