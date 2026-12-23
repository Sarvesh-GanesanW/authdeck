/**
 * Drawing primitives. Everything in the app is a flat plate of paper: one fill, a thin line of ink,
 * 2 dp corners. What lifts off the page has a hard edge on its lower left, or a second sheet lying
 * behind it; nothing is blurred, nothing glows.
 *
 * They fill their parent and lie behind its content.
 */
import { memo, useId } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Circle, Defs, Pattern, Rect } from 'react-native-svg';

import { useColorway } from './theme';

/** Corner radius of everything. */
export const RADIUS = 2;
/** Thickness of a line. */
export const LINE = 1;
/** The hard edge of buttons, menus and other small things that lift. */
export const EDGE = 2;
/** How far the sheet behind a panel looks out. */
export const SHEET_EDGE = 5;

/** A hard edge: the same shape again, moved down and to the left. */
export const HardEdge = memo(function HardEdge({ size = EDGE, color, line }: { size?: number; color: string; line?: string }) {
  return (
    <View
      pointerEvents="none"
      style={[
        styles.abs,
        { left: -size, right: size, top: size, bottom: -size, backgroundColor: color },
        line ? { borderWidth: LINE, borderColor: line } : null,
      ]}
    />
  );
});

/** A flat plate: fill and line, and a hard edge when it lifts. */
export const Plate = memo(function Plate({
  fill,
  line,
  edge = 0,
  dashed,
  width = LINE,
}: {
  fill?: string;
  line?: string;
  /** Size of the hard edge, in the colour of the line. */
  edge?: number;
  dashed?: boolean;
  /** Thickness of the line. */
  width?: number;
}) {
  return (
    <>
      {edge > 0 && line ? <HardEdge size={edge} color={line} /> : null}
      <View
        pointerEvents="none"
        style={[
          styles.abs,
          styles.fill,
          { backgroundColor: fill },
          line ? { borderWidth: width, borderColor: line, borderStyle: dashed ? 'dashed' : 'solid' } : null,
        ]}
      />
    </>
  );
});

/** An outline drawn `gap` dp outside its parent: the chosen key, the chosen colour. */
export const Outline = memo(function Outline({ color, gap = 0, width = LINE }: { color: string; gap?: number; width?: number }) {
  return (
    <View
      pointerEvents="none"
      style={[styles.abs, { left: -gap, right: -gap, top: -gap, bottom: -gap, borderWidth: width, borderColor: color }]}
    />
  );
});

/** Distance between the dots. */
const DOT_STEP = 20;

/** Paper with fine dots, for the places things lie on: the tray of keys, empty screens. */
export const DottedPaper = memo(function DottedPaper() {
  const cw = useColorway();
  // Pattern ids are shared by the whole page in a browser, and useId's colons don't work in url(#…).
  const id = `dots${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: cw.page }]}>
      <Svg width="100%" height="100%">
        <Defs>
          <Pattern id={id} width={DOT_STEP} height={DOT_STEP} patternUnits="userSpaceOnUse">
            <Circle cx={DOT_STEP / 2} cy={DOT_STEP / 2} r={1} fill={cw.dot} />
          </Pattern>
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#${id})`} />
      </Svg>
    </View>
  );
});

/** A thin line between rows. */
export function Rule({ inset = 0, strong }: { inset?: number; strong?: boolean }) {
  const cw = useColorway();
  return <View style={{ height: LINE, marginHorizontal: inset, backgroundColor: strong ? cw.lineStrong : cw.line }} />;
}

/** A small round light: connected, asking, wrong. Whoever shows it says the same in words. */
export function Dot({ color, size = 8 }: { color: string; size?: number }) {
  return <View pointerEvents="none" style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color }} />;
}

const styles = StyleSheet.create({
  abs: { position: 'absolute', borderRadius: RADIUS },
  fill: { left: 0, right: 0, top: 0, bottom: 0 },
});
