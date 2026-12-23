/**
 * Pictures: plates of paper lying in space, drawn in ink lines. They stand where a screen is empty
 * or explains something, always next to words that say the same, so screen readers skip them.
 */
import { memo, type ReactNode } from 'react';
import { View } from 'react-native';
import Svg, { G, Path } from 'react-native-svg';

import type { GlyphName } from './Icon';
import { SIGNS } from './signs';
import { useColorway } from './theme';

/** A point of the room on the page: x runs down to the right, y down to the left, z up. */
function at(x: number, y: number, z: number): { x: number; y: number } {
  return { x: (x - y) * 13, y: (x + y) * 7.5 - z * 15 };
}
const n = (v: number) => String(Math.round(v * 100) / 100);
const to = (x: number, y: number, z: number) => {
  const p = at(x, y, z);
  return `${n(p.x)} ${n(p.y)}`;
};

/** The upper face of a plate, its four corners slightly round. */
function topFace(x: number, y: number, w: number, d: number, z: number, r: number): string {
  return (
    `M${to(x + r, y, z)}L${to(x + w - r, y, z)}Q${to(x + w, y, z)} ${to(x + w, y + r, z)}` +
    `L${to(x + w, y + d - r, z)}Q${to(x + w, y + d, z)} ${to(x + w - r, y + d, z)}` +
    `L${to(x + r, y + d, z)}Q${to(x, y + d, z)} ${to(x, y + d - r, z)}` +
    `L${to(x, y + r, z)}Q${to(x, y, z)} ${to(x + r, y, z)}Z`
  );
}

/** The two sides one sees, in one piece. */
function sides(x: number, y: number, w: number, d: number, z: number, h: number, r: number): string {
  const low = z;
  const high = z + h;
  // Where the round corners turn away from the eye, on the left and on the right.
  const q = r * 0.3;
  return (
    `M${to(x + q, y + d - q, high)}L${to(x + q, y + d - q, low)}Q${to(x + q, y + d, low)} ${to(x + r, y + d, low)}` +
    `L${to(x + w - r, y + d, low)}Q${to(x + w, y + d, low)} ${to(x + w, y + d - r, low)}` +
    `L${to(x + w, y + r, low)}Q${to(x + w, y + q, low)} ${to(x + w - q, y + q, low)}L${to(x + w - q, y + q, high)}Z`
  );
}

export interface ArtPlate {
  x?: number;
  y?: number;
  /** Width, depth, height. */
  w: number;
  d: number;
  h?: number;
  z: number;
  /** What the upper face is made of. */
  face?: 'paper' | 'sheet' | 'blue' | 'pale' | 'amber' | 'green';
  /** An outline of something that is not there. */
  ghost?: boolean;
  sign?: GlyphName;
}

function PlateArt({ plate }: { plate: ArtPlate }) {
  const cw = useColorway();
  const { w, d, h = 0.45, z, face = 'paper', ghost, sign } = plate;
  const x = plate.x ?? -w / 2;
  const y = plate.y ?? -d / 2;
  const r = Math.min(0.32, w / 6, d / 6);
  if (ghost) {
    return <Path d={topFace(x, y, w, d, z, r)} fill="none" stroke={cw.textFaint} strokeWidth={1.1} strokeDasharray={[3, 3]} />;
  }
  const fill = {
    paper: cw.art.top,
    sheet: cw.art.sheet,
    blue: cw.primary.fill,
    pale: cw.tint,
    amber: cw.warnTint,
    green: cw.okTint,
  }[face];
  const line = { stroke: cw.pen, strokeWidth: 1.15, strokeLinejoin: 'round' as const };
  const middle = at(x + w / 2, y + d / 2, z + h);
  const size = Math.min(w, d) * 9.2;
  return (
    <>
      <Path d={sides(x, y, w, d, z, h, r)} fill={cw.art.side} {...line} />
      <Path d={topFace(x, y, w, d, z + h, r)} fill={fill} {...line} />
      {sign ? (
        // Lying on the plate: as wide as it is, flattened like everything seen from this side.
        <G transform={`translate(${n(middle.x)} ${n(middle.y)}) scale(1 0.62) translate(${n(-size / 2)} ${n(-size / 2)}) scale(${n(size / 24)})`}>
          <Path
            d={SIGNS[sign]}
            fill="none"
            stroke={face === 'blue' ? cw.primary.ink : cw.text}
            strokeWidth={(1.7 * 24) / size}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </G>
      ) : null}
    </>
  );
}

/** Any arrangement of plates, drawn from the first (lowest) to the last. */
export const Plates = memo(function Plates({ plates, width = 150 }: { plates: ArtPlate[]; width?: number }) {
  // The picture is as large as what is in it, with room for the lines.
  let left = Infinity;
  let right = -Infinity;
  let top = Infinity;
  let bottom = -Infinity;
  for (const p of plates) {
    const x = p.x ?? -p.w / 2;
    const y = p.y ?? -p.d / 2;
    const high = p.z + (p.ghost ? 0 : (p.h ?? 0.45));
    left = Math.min(left, at(x, y + p.d, 0).x);
    right = Math.max(right, at(x + p.w, y, 0).x);
    top = Math.min(top, at(x, y, high).y);
    bottom = Math.max(bottom, at(x + p.w, y + p.d, p.z).y);
  }
  const box = { x: left - 2, y: top - 2, w: right - left + 4, h: bottom - top + 4 };
  return (
    <View
      pointerEvents="none"
      aria-hidden
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width, height: Math.round((width * box.h) / box.w) }}
    >
      <Svg width="100%" height="100%" viewBox={`${n(box.x)} ${n(box.y)} ${n(box.w)} ${n(box.h)}`}>
        {plates.map((plate, i) => (
          <PlateArt key={i} plate={plate} />
        ))}
      </Svg>
    </View>
  );
});

/** A sign on two plates: what a screen or a step is about. */
export function Sign({ name, width = 116, face = 'paper' }: { name: GlyphName; width?: number; face?: ArtPlate['face'] }) {
  return (
    <Plates
      width={width}
      plates={[
        { w: 5.2, d: 5.2, h: 0.42, z: 0, face: 'blue' },
        { w: 5.2, d: 5.2, h: 0.42, z: 0.95, face, sign: name },
      ]}
    />
  );
}

/** A few keys on their tray: a deck, or one still waiting for its keys. */
export function DeckArt({ state = 'full', width = 168 }: { state?: 'full' | 'empty' | 'waiting'; width?: number }) {
  const cells = [0, 1, 2].flatMap((row) => [0, 1, 2].map((col) => ({ x: -3 + col * 2.1, y: -3 + row * 2.1, i: row * 3 + col })));
  const faces: ArtPlate['face'][] = ['paper', 'blue', 'paper', 'sheet', 'paper', 'pale', 'paper', 'amber', 'paper'];
  const shown = state === 'full' ? 9 : state === 'waiting' ? 4 : 0;
  return (
    <Plates
      width={width}
      plates={[
        { w: 7.2, d: 7.2, x: -3.6, y: -3.6, h: 0.3, z: 0, face: 'sheet' },
        ...cells.map(({ x, y, i }): ArtPlate =>
          i < shown ? { x, y, w: 1.8, d: 1.8, h: 0.4, z: 0.32, face: faces[i] } : { x, y, w: 1.8, d: 1.8, z: 0.32, ghost: true },
        ),
      ]}
    />
  );
}

/** A picture over a few words, centred: the empty state of a screen, a list or a page. */
export function Pictured({ art, children, gap = 18 }: { art: ReactNode; children: ReactNode; gap?: number }) {
  return (
    <View style={{ alignItems: 'center', gap }}>
      {art}
      <View style={{ alignItems: 'center', gap: 6, maxWidth: 420 }}>{children}</View>
    </View>
  );
}
