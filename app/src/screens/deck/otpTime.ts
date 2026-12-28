/**
 * What a countdown shows at a moment, by the phone's clock. Plain sums, asked on the UI thread each
 * time a ring or a number moves, so a second that passes costs no render at all.
 */

/** While a code stands its ring goes on in steps of this length, each too small to be seen as one. */
export const STEP_MS = 250;
/** Before a code changes it fades, waits for the next one to be written, and comes back with it. */
const FADE_OUT_MS = 130;
const WRITE_MS = 120;
const FADE_IN_MS = 200;
/** How long the ring takes to fill for the next code. */
const FILL_MS = 320;

/**
 * The moment everything is drawn for: every frame around the change of a code, a step otherwise.
 * `periods` are those of the codes on screen, in seconds.
 */
export function beatOf(now: number, periods: readonly number[]): number {
  'worklet';
  for (const period of periods) {
    const into = now % (period * 1000);
    if (into < 2 * STEP_MS || into >= period * 1000 - STEP_MS) return now;
  }
  return now - (now % STEP_MS);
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
