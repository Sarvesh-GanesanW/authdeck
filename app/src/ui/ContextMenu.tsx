/**
 * The menu of a key: the pressed key stays where it is while the page steps back under a veil, and a
 * small sheet with what can be done opens next to it.
 */
import { type ReactNode, useEffect, useState } from 'react';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import Animated, { interpolate, useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { haptics } from '../lib/haptics';
import { springs, timings } from '../theme/motion';
import { Press } from './controls';
import { Glyph, type GlyphName } from './Icon';
import { Text } from './Text';
import { useColorway, useScreen } from './theme';
import { HardEdge, LINE, Plate, Rule } from './paper';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MenuItem {
  label: string;
  icon: GlyphName;
  destructive?: boolean;
  onSelect: () => void;
}

const MENU_W = 240;
const ROW_H = 48;
/** Space above the first and below the last row. */
const MENU_PAD = 4;
/** How far the sheet behind the menu looks out. */
const MENU_EDGE = 4;

export function ContextMenu({
  anchor,
  preview,
  items,
  onClose,
}: {
  /** Where the item sits on screen (from measureInWindow). Null hides the menu. */
  anchor: Rect | null;
  /** The item drawn again on top, same size as anchor. */
  preview: ReactNode;
  items: MenuItem[];
  onClose: () => void;
}) {
  const cw = useColorway();
  const screen = useScreen();
  const [shown, setShown] = useState<Rect | null>(anchor);
  const p = useSharedValue(0);

  useEffect(() => {
    if (anchor) {
      setShown(anchor);
      haptics.lift();
      p.value = 0;
      p.value = withSpring(1, springs.arrive);
    } else if (shown) {
      p.value = withTiming(0, timings.leave, (done) => {
        if (done) scheduleOnRN(setShown, null);
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchor]);

  const backdrop = useAnimatedStyle(() => ({ opacity: p.value }));

  const menu = useAnimatedStyle(() => ({
    opacity: Math.min(1, p.value * 1.5),
    transform: [{ translateY: interpolate(p.value, [0, 1], [-6, 0]) }],
  }));

  if (!shown) return null;

  const menuH = items.length * (ROW_H + LINE) + 2 * MENU_PAD + MENU_EDGE;
  const below = shown.y + shown.height + 14 + menuH < screen.height - 16;
  const top = below ? shown.y + shown.height + 14 : Math.max(16, shown.y - 14 - menuH);
  const left = Math.min(Math.max(12, shown.x + shown.width / 2 - MENU_W / 2), screen.width - MENU_W - 12);

  const choose = (item: MenuItem) => {
    onClose();
    // Let the menu start closing before the action changes the screen underneath.
    setTimeout(item.onSelect, 120);
  };

  return (
    <Modal visible transparent animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <Animated.View style={[StyleSheet.absoluteFill, backdrop]}>
        <Pressable style={[StyleSheet.absoluteFill, { backgroundColor: cw.veil }]} onPress={onClose} accessibilityLabel="Close menu" />
      </Animated.View>
      <Animated.View pointerEvents="none" style={[{ position: 'absolute', left: shown.x, top: shown.y, width: shown.width, height: shown.height }, backdrop]}>
        {preview}
      </Animated.View>
      <Animated.View
        accessibilityRole="menu"
        style={[
          {
            position: 'absolute',
            left,
            top,
            width: MENU_W,
            paddingVertical: MENU_PAD,
          },
          menu,
        ]}
      >
        <HardEdge size={MENU_EDGE} color={cw.card} line={cw.pen} />
        <Plate fill={cw.card} line={cw.pen} />
        {items.map((item, i) => (
          <View key={item.label}>
            {i > 0 ? <Rule inset={14} /> : null}
            <Press
              onPress={() => choose(item)}
              accessibilityRole="button"
              accessibilityLabel={item.label}
              style={{ height: ROW_H, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 12 }}
            >
              <Glyph name={item.icon} size={18} color={item.destructive ? cw.danger : cw.textDim} />
              <Text style={{ flex: 1 }} variant="subhead" color={item.destructive ? cw.danger : cw.text}>
                {item.label}
              </Text>
            </Press>
          </View>
        ))}
      </Animated.View>
    </Modal>
  );
}
