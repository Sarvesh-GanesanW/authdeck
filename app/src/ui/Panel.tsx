/**
 * Large surfaces: sheets and panels, and the quiet areas inside them. A panel lies on the page with a
 * second sheet looking out behind it; a sheet at the bottom of the screen only has its line on top.
 */
import type { ReactNode } from 'react';
import { type StyleProp, View, type ViewStyle } from 'react-native';

import { useColorway } from './theme';
import { HardEdge, LINE, Plate, SHEET_EDGE } from './paper';

/**
 * Draws a panel behind its siblings, filling the parent.
 * `attached`: the panel sits on the bottom edge of the screen (a phone's sheet).
 */
export function PanelFace({ attached }: { attached?: boolean }) {
  const cw = useColorway();
  if (attached) {
    return (
      <View
        pointerEvents="none"
        style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: cw.card, borderTopWidth: LINE, borderTopColor: cw.pen }}
      />
    );
  }
  return (
    <>
      <HardEdge size={SHEET_EDGE} color={cw.card} line={cw.pen} />
      <Plate fill={cw.card} line={cw.pen} />
    </>
  );
}

/** A panel with content on top. Pad the content yourself. */
export function Panel({ children, style }: { children?: ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={style}>
      <PanelFace />
      {children}
    </View>
  );
}

/** A quiet area with a thin line around it: groups of rows, output, lists. */
export function Well({ children, style, color }: { children?: ReactNode; style?: StyleProp<ViewStyle>; color?: string }) {
  const cw = useColorway();
  return (
    <View style={style}>
      <Plate fill={color ?? cw.soft} line={cw.line} />
      {children}
    </View>
  );
}
