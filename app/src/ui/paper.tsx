/**
 * Drawing primitives. Everything is flat paper: one fill, a thin line, 3 dp corners. What lifts off
 * the page (a menu, a panel, a sheet, a key being dragged) has the double frame of a printed map: a
 * line of ink, a strip of card and a second fine line. No shadows, no offset edges, nothing glows.
 *
 * They fill their parent and lie behind its content.
 */
import { memo, useId } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Circle, Defs, Pattern, Rect } from 'react-native-svg';

import { useColorway } from './theme';

/** Corner radius of everything. */
export const RADIUS = 3;
/** Thickness of a line. */
export const LINE = 1;
/** The strip of card between the two lines of a frame: around menus, and around boxes and panels. */
export const MENU_FRAME = 3;
export const PANEL_FRAME = 4;

/** The outer half of a frame, drawn around its parent: the strip of card and the second line. */
export const Frame = memo(function Frame({ strip = PANEL_FRAME }: { strip?: number }) {
  const cw = useColorway();
  const out = strip + LINE;
  return (
    <View
      pointerEvents="none"
      style={{
        position: 'absolute',
        left: -out,
        right: -out,
        top: -out,
        bottom: -out,
        borderRadius: RADIUS + out,
        borderWidth: LINE,
        borderColor: cw.pen,
        backgroundColor: cw.card,
      }}
    />
  );
});

/** A flat plate: fill and line. */
export const Plate = memo(function Plate({
  fill,
  line,
  dashed,
  width = LINE,
}: {
  fill?: string;
  line?: string;
  dashed?: boolean;
  /** Thickness of the line. */
  width?: number;
}) {
  return (
    <View
      pointerEvents="none"
      style={[
        styles.abs,
        styles.fill,
        { backgroundColor: fill },
        line ? { borderWidth: width, borderColor: line, borderStyle: dashed ? 'dashed' : 'solid' } : null,
      ]}
    />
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
