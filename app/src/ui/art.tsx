/**
 * Drawings as a survey map shows land: contour lines. They stand where a screen is empty or explains
 * something, always next to words that say the same, so screen readers skip them.
 */
import { memo, type ReactNode } from 'react';
import { View } from 'react-native';
import Svg, { Circle, G, Path } from 'react-native-svg';

import type { GlyphName } from './Icon';
import { SIGNS } from './signs';
import { useColorway } from './theme';

type Point = [number, number];

const r1 = (n: number) => Math.round(n * 10) / 10;

/** A closed soft line through points. */
function ring(points: Point[]): string {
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
function hill(name: string, sizes: number[], cx: number, cy: number, dx = 0, dy = 0): Point[][] {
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
function hatching(outer: Point[], inner: Point[]): string {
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

/** A drawing of a fixed size that screen readers and touches pass over. */
function Drawing({ width, height, box, children }: { width: number; height: number; box: string; children: ReactNode }) {
  return (
    <View pointerEvents="none" aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ width, height }}>
      <Svg width={width} height={height} viewBox={box}>
        {children}
      </Svg>
    </View>
  );
}

/** A small hill with a sign on its top: what a screen or a step is about. */
export const Sign = memo(function Sign({ name, size = 112 }: { name: GlyphName; size?: number }) {
  const cw = useColorway();
  const rings = hill(name, [54, 43.5, 33.5, 24], 60, 47, 0.6, -1);
  // A line of one point, whatever the size of the drawing.
  const line = 120 / size;
  return (
    <Drawing width={size} height={size * 0.8} box="0 0 120 96">
      {rings.map((points, i) => (
        <Path key={i} d={ring(points)} fill={cw.art.hills[i]} stroke={cw.art.line} strokeWidth={line} />
      ))}
      {size > 84 ? (
        <Path d={hatching(rings[0]!, rings[1]!)} fill="none" stroke={cw.art.line} strokeWidth={line * 0.8} strokeOpacity={0.75} strokeLinecap="round" />
      ) : null}
      <G transform="translate(49.5 31.8)">
        <Path d={SIGNS[name]} fill="none" stroke={cw.text} strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" />
      </G>
    </Drawing>
  );
});

export type Pose = 'empty' | 'wait' | 'done' | 'lost';

/** A piece of land with two hills and a marked way across it. */
const LARGE = hill('large', [78, 60, 43, 27], 70, 56, 1, 0);
const LITTLE = hill('little', [40, 27], 156, 84, 3, -2.5);
const WAY = 'M14 104C30 92 34 84 52 88S92 104 112 92 132 62 118 48 86 44 76 48';
const LOST_WAY = 'M14 104C30 92 34 84 52 88S92 104 112 92';

/** Where nothing is yet ('empty'), or is still on its way ('wait'), has arrived ('done') or went astray ('lost'). */
export const Art = memo(function Art({ name = 'empty', size = 196 }: { name?: Pose; size?: number }) {
  const cw = useColorway();
  const line = 212 / size;
  const flag = name === 'done' ? cw.art.done : cw.art.way;
  return (
    <Drawing width={size} height={Math.round(size * 0.6)} box="-6 -6 212 127">
      {LARGE.map((points, i) => (
        <Path key={`a${i}`} d={ring(points)} fill={cw.art.hills[i]} stroke={cw.art.line} strokeWidth={line} />
      ))}
      <Path d={hatching(LARGE[0]!, LARGE[1]!)} fill="none" stroke={cw.art.line} strokeWidth={line * 0.8} strokeOpacity={0.75} strokeLinecap="round" />
      {LITTLE.map((points, i) => (
        <Path key={`b${i}`} d={ring(points)} fill={cw.art.hills[i]} stroke={cw.art.line} strokeWidth={line} />
      ))}
      <Path
        d={name === 'lost' ? LOST_WAY : WAY}
        fill="none"
        stroke={flag}
        strokeWidth={line * 1.7}
        strokeDasharray={name === 'done' ? undefined : [0.1, line * 4.4]}
        strokeLinecap="round"
      />
      {name === 'lost' ? (
        <Path d="M112 86l9 9m0-9l-9 9" stroke={cw.danger} strokeWidth={line * 2} strokeLinecap="round" />
      ) : name === 'wait' ? (
        // On the way, not there yet.
        <Circle cx={52} cy={88} r={4.4} fill={cw.card} stroke={cw.art.way} strokeWidth={line * 1.7} />
      ) : (
        <>
          <Circle cx={14} cy={104} r={4} fill={cw.card} stroke={flag} strokeWidth={line * 1.7} />
          <Path d="M76 48V22" stroke={cw.text} strokeWidth={line * 1.4} strokeLinecap="round" />
          <Path d="M76 22h19l-5 5.5 5 5.5H76Z" fill={flag} />
        </>
      )}
    </Drawing>
  );
});

/** The AuthDeck logo: an A of two cards leaning on each other, with a keyhole between them. */
const MARK_PATHS = [
  'M318.9 38.72L419.2 310.96A127.91 127.91 0 0 0 407.84 540.14L273.67 904.3L0 904.3Z',
  'M333.16 0L606.84 0L940 904.3L666.33 904.3L532.16 540.14A127.91 127.91 0 0 0 444.78 302.95Z',
];
const MARK_LIGHT = ['#4F8C71', '#0F4A38'];
const MARK_DARK = ['#9CC3AE', '#F6F7F3'];

const MARK_BOX = { x: 0, y: 0, w: 940, h: 904.3 };

export const AuthDeckMark = memo(function AuthDeckMark({ width }: { width: number }) {
  const cw = useColorway();
  const colours = cw.dark ? MARK_DARK : MARK_LIGHT;
  return (
    <Drawing width={width} height={Math.round((width * MARK_BOX.h) / MARK_BOX.w)} box={`${MARK_BOX.x} ${MARK_BOX.y} ${MARK_BOX.w} ${MARK_BOX.h}`}>
      {MARK_PATHS.map((d, i) => (
        <Path key={i} d={d} fill={colours[i]} />
      ))}
    </Drawing>
  );
});

/** A picture over a few words, centred: the empty state of a screen, a list or a page. */
export function Pictured({ art, children, gap = 18 }: { art: ReactNode; children: ReactNode; gap?: number }) {
  return (
    <View style={{ alignItems: 'center', gap }}>
      {art}
      <View style={{ alignItems: 'center', gap: 6, maxWidth: 420 }}>{children}</View>
    </View>
  );
}
