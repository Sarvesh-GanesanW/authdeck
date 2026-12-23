/** The sizes of a key for the box it gets. Plain numbers, shared by the key, the grid and the tests. */

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** From this short side on a key is a big one: more padding, and room for a line along the bottom. */
export const BIG_KEY = 112;

/** Height of the line along the bottom of a big key: what the key does, or the time a code has left. */
const FOOT = 24;

/** Rounds a size down to whole dp, so lines land on pixels. */
export function whole(size: number): number {
  return Math.max(1, Math.floor(size));
}

export function keyMetrics(width: number, height: number, withFoot: boolean) {
  const boxW = whole(width);
  const boxH = whole(height);
  const short = Math.min(boxW, boxH);
  const big = short >= BIG_KEY;
  /** The hard edge of ink the plate stands on, and how far it moves when pressed. */
  const edge = big ? 5 : short >= 64 ? 4 : short >= 48 ? 3 : 2;
  const w = boxW - edge;
  const faceH = boxH - edge;
  const foot = withFoot && big;
  const footH = foot ? FOOT : 0;
  /** What icon and label share: the plate without the line along its bottom. */
  const capH = faceH - footH;
  return {
    big,
    boxW,
    boxH,
    edge,
    /** The plate itself. */
    w,
    faceH,
    foot,
    footH,
    capH,
    /** The smallest distance between two things on the key. */
    unit: big ? 4 : 2,
    pad: big ? (w >= 150 ? 16 : 12) : 8,
    icon: capH >= 150 ? 42 : capH >= 96 ? 32 : 24,
    label: Math.round(clamp(w * 0.092, 11, 17)),
    /** Side of the corner that says how the last run went. */
    dot: big ? 8 : 6,
  };
}

export type KeyMetrics = ReturnType<typeof keyMetrics>;

/** Padding under the label. */
export function bottomPad(m: Pick<KeyMetrics, 'pad' | 'unit'>): number {
  return Math.round(m.pad * 0.6) + m.unit;
}
