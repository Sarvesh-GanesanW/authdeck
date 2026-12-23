/**
 * The geometry of the survey-map drawings and of the AuthDeck logo, without anything to draw it
 * with: the app draws it with react-native-svg (art.tsx), the window of AuthDeck Agent with the
 * browser's SVG (desktop/src/renderer/art.ts).
 */

export type Point = [number, number];

const r1 = (n: number) => Math.round(n * 10) / 10;

/** A closed soft line through points. */
export function ring(points: Point[]): string {
  const n = points.length;
  const at = (i: number) => points[(i + n) % n]!;
  let d = `M${r1(points[0]![0])} ${r1(points[0]![1])}`;
  for (let i = 0; i < n; i++) {
    const [a, b, c, e] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    d += `C${r1(b[0] + (c[0] - a[0]) / 6)} ${r1(b[1] + (c[1] - a[1]) / 6)} ${r1(c[0] - (e[0] - b[0]) / 6)} ${r1(c[1] - (e[1] - b[1]) / 6)} ${r1(c[0])} ${r1(c[1])}`;
  }
  return `${d}Z`;
}

function hash(name: string): number {
  let h = 7;
  for (const char of name) h = (h * 31 + char.charCodeAt(0)) >>> 0;
  return h;
}

/** A hill seen from above: rings that get smaller and rounder towards the top. The same name always gives the same hill. */
export function hill(name: string, sizes: number[], cx: number, cy: number, dx = 0, dy = 0): Point[][] {
  const h = hash(name);
  const turn = (k: number) => ((h >> (k * 3)) & 63) / 10;
  return sizes.map((size, level) => {
    const calm = 1 - (level / sizes.length) * 0.85;
    return Array.from({ length: 16 }, (_, i): Point => {
      const t = (i / 16) * 2 * Math.PI;
      const wobble = 0.1 * Math.cos(2 * t + turn(0)) + 0.075 * Math.cos(3 * t + turn(1) + level * 0.12) + 0.045 * Math.cos(5 * t + turn(2));
      const r = size * (1 + calm * wobble);
      return [cx + dx * level + r * Math.cos(t), cy + dy * level + r * 0.86 * Math.sin(t)];
    });
  });
}

/** Short strokes down the shady side, as on old maps. */
export function hatching(outer: Point[], inner: Point[]): string {
  return Array.from({ length: 17 }, (_, k) => {
    const u = (0.02 + (0.34 * k) / 16) * 16;
    const i = Math.floor(u);
    const w = u - i;
    const on = (p: Point[]): Point => {
      const x = p[i % 16]!;
      const y = p[(i + 1) % 16]!;
      return [x[0] + (y[0] - x[0]) * w, x[1] + (y[1] - x[1]) * w];
    };
    const [p, q] = [on(outer), on(inner)];
    const length = 0.42 + (0.3 * ((k * 7) % 5)) / 5;
    const along = (t: number) => `${r1(q[0] + (p[0] - q[0]) * t)} ${r1(q[1] + (p[1] - q[1]) * t)}`;
    return `M${along(0.14)}L${along(0.14 + length)}`;
  }).join('');
}

/** The part of the plane a drawing shows. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const viewBox = (box: Box): string => `${box.x} ${box.y} ${box.w} ${box.h}`;

/** How high a drawing is that is `width` wide. */
export const heightOf = (box: Box, width: number): number => Math.round((width * box.h) / box.w);

/**
 * A sign on its hill: the box of the drawing, the rings from the outside in, and where the 24 x 24
 * sign stands. The box holds the widest hill any name gives, with air around it.
 */
export const SIGN_BOX: Box = { x: -10, y: -13, w: 140, h: 120 };
export const signHill = (name: string): Point[][] => hill(name, [54, 43.5, 33.5, 24], 60, 47, 0.6, -1);
export const SIGN_AT = { x: 49.5, y: 31.8 };

/** A piece of land with two hills and a marked way across it. */
export const LARGE_HILL = hill('large', [78, 60, 43, 27], 70, 56, 1, 0);
export const LITTLE_HILL = hill('little', [40, 27], 156, 84, 3, -2.5);
/** Both hills and the way with air around them: what is outside of it is cut off. */
export const LAND_BOX: Box = { x: -16, y: -26, w: 227, h: 160 };
export const WAY = 'M14 104C30 92 34 84 52 88S92 104 112 92 132 62 118 48 86 44 76 48';
export const LOST_WAY = 'M14 104C30 92 34 84 52 88S92 104 112 92';
export const FLAG_POLE = 'M76 48V22';
export const FLAG = 'M76 22h19l-5 5.5 5 5.5H76Z';

/** The AuthDeck logo: an A of two cards leaning on each other, with a keyhole between them. The back card comes first. */
export const MARK_PATHS = [
  'M318.9 38.72L419.2 310.96A127.91 127.91 0 0 0 407.84 540.14L273.67 904.3L0 904.3Z',
  'M333.16 0L606.84 0L940 904.3L666.33 904.3L532.16 540.14A127.91 127.91 0 0 0 444.78 302.95Z',
];
export const MARK_BOX: Box = { x: 0, y: 0, w: 940, h: 904.3 };
