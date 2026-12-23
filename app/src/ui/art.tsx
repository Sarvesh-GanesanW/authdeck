/**
 * Drawings as a survey map shows land: contour lines. They stand where a screen is empty or explains
 * something, always next to words that say the same, so screen readers skip them.
 */
import { memo, type ReactNode } from 'react';
import { View } from 'react-native';
import Svg, { Circle, G, Path } from 'react-native-svg';

import {
  FLAG,
  FLAG_POLE,
  LAND_BOX,
  LARGE_HILL,
  LITTLE_HILL,
  LOST_WAY,
  MARK_BOX,
  MARK_PATHS,
  SIGN_AT,
  SIGN_BOX,
  WAY,
  hatching,
  ring,
  signHill,
} from './contours';
import type { GlyphName } from './Icon';
import { SIGNS } from './signs';
import { useColorway } from './theme';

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
  const rings = signHill(name);
  // A line of one point, whatever the size of the drawing.
  const line = SIGN_BOX.w / size;
  return (
    <Drawing width={size} height={size * 0.8} box={`0 0 ${SIGN_BOX.w} ${SIGN_BOX.h}`}>
      {rings.map((points, i) => (
        <Path key={i} d={ring(points)} fill={cw.art.hills[i]} stroke={cw.art.line} strokeWidth={line} />
      ))}
      {size > 84 ? (
        <Path d={hatching(rings[0]!, rings[1]!)} fill="none" stroke={cw.art.line} strokeWidth={line * 0.8} strokeOpacity={0.75} strokeLinecap="round" />
      ) : null}
      <G transform={`translate(${SIGN_AT.x} ${SIGN_AT.y})`}>
        <Path d={SIGNS[name]} fill="none" stroke={cw.text} strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" />
      </G>
    </Drawing>
  );
});

export type Pose = 'empty' | 'wait' | 'done' | 'lost';

/** Where nothing is yet ('empty'), or is still on its way ('wait'), has arrived ('done') or went astray ('lost'). */
export const Art = memo(function Art({ name = 'empty', size = 196 }: { name?: Pose; size?: number }) {
  const cw = useColorway();
  const line = 212 / size;
  const flag = name === 'done' ? cw.art.done : cw.art.way;
  return (
    <Drawing width={size} height={Math.round(size * 0.6)} box={LAND_BOX}>
      {LARGE_HILL.map((points, i) => (
        <Path key={`a${i}`} d={ring(points)} fill={cw.art.hills[i]} stroke={cw.art.line} strokeWidth={line} />
      ))}
      <Path d={hatching(LARGE_HILL[0]!, LARGE_HILL[1]!)} fill="none" stroke={cw.art.line} strokeWidth={line * 0.8} strokeOpacity={0.75} strokeLinecap="round" />
      {LITTLE_HILL.map((points, i) => (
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
          <Path d={FLAG_POLE} stroke={cw.text} strokeWidth={line * 1.4} strokeLinecap="round" />
          <Path d={FLAG} fill={flag} />
        </>
      )}
    </Drawing>
  );
});

/** The logo's colours on light and on dark paper, back card first. */
const MARK_LIGHT = ['#4F8C71', '#0F4A38'];
const MARK_DARK = ['#9CC3AE', '#F6F7F3'];

/** The AuthDeck logo. */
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
