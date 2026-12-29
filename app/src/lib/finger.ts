/**
 * How fast a finger was when it let go, checked against the way it went.
 *
 * A phone works that speed out from the last tenth of a second. When a finger slows down before it lifts, or when
 * the touches of a busy phone come in bursts, the result can point back where the finger came from, or be a number
 * no hand reaches. A page pulled far enough then stayed where it was. The way itself is always right.
 */

/** Where a finger is on its way: the farthest point since it last turned round, and in which direction (1, -1; 0 before it moves). */
export interface Trail {
  edge: number;
  way: number;
}

export const AT_REST: Trail = { edge: 0, way: 0 };

/** A finger that goes back less than this (dp) has only trembled. */
const TREMBLE = 6;
/** The fastest a hand is (dp a second). Android lets nothing roll faster either. */
const FASTEST = 8000;

/** The finger is at `at` now. */
export function follow(trail: Trail, at: number): Trail {
  'worklet';
  const step = at - trail.edge;
  if (step === 0) return trail;
  const way = step > 0 ? 1 : -1;
  // On in the same direction, or back far enough to mean it.
  return trail.way === 0 || way === trail.way || Math.abs(step) > TREMBLE ? { edge: at, way } : trail;
}

/** The speed to go on with: none when it points against the way of the finger. */
export function speedOf(speed: number, trail: Trail): number {
  'worklet';
  if (speed * trail.way < 0) return 0;
  return Math.max(-FASTEST, Math.min(FASTEST, speed));
}
