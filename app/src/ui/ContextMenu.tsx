/**
 * The menu of a key: the pressed key stays where it is while the page steps back under a veil, and a
 * small sheet with what can be done opens next to it. With a mouse it is a menu like any other program's:
 * small, at the pointer, over the page as it is, and the arrow keys walk through it.
 */
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { type HostInstance, Modal, StyleSheet, View } from 'react-native';
import Animated, { interpolate, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets';

import { haptics } from '../lib/haptics';
import { IN_DECK } from '../platform/deviceNoun';
import { timings, whenDrawn } from '../theme/motion';
import { Backdrop } from './Backdrop';
import { Press } from './controls';
import { Glyph, type GlyphName } from './Icon';
import { ON_WEB, webProps } from './keyboard';
import { InLayer } from './layers';
import { Frame, LINE, MENU_FRAME, Plate, Rule } from './paper';
import { useLast } from './Sheet';
import { Text } from './Text';
import { useColorway, useScreen } from './theme';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where the mouse was when it asked for a menu. */
export interface Point {
  x: number;
  y: number;
}

export interface MenuItem {
  label: string;
  icon: GlyphName;
  destructive?: boolean;
  onSelect: () => void;
}

const FINGER = { width: 240, row: 48, side: 14, gap: 12, icon: 18, away: 14, rules: true };
const MOUSE = { width: 208, row: 32, side: 10, gap: 10, icon: 16, away: 6, rules: false };
/** Space above the first and below the last row. */
const MENU_PAD = 4;

export function ContextMenu({
  anchor,
  at,
  onClose,
  ...given
}: {
  /** Where the item sits on screen (from measureInWindow). Null hides the menu. */
  anchor: Rect | null;
  /** Opened with the mouse: the menu starts here. */
  at?: Point | null;
  /** The item drawn again on top, same size as anchor. */
  preview?: ReactNode;
  items: MenuItem[];
  /** What the menu belongs to, for screen readers. */
  label?: string;
  onClose: () => void;
}) {
  const cw = useColorway();
  const screen = useScreen();
  const insets = useSafeAreaInsets();
  const [shown, setShown] = useState<{ rect: Rect; at: Point | null } | null>(anchor ? { rect: anchor, at: at ?? null } : null);
  const p = useSharedValue(0);
  /** It is to be open. It may be closed again before it has set out. */
  const meant = useSharedValue(false);
  const open = useRef(false);
  open.current = anchor !== null;
  const gone = useCallback(() => {
    if (!open.current) setShown(null);
  }, []);
  const list = useRef<HostInstance>(null);
  // On its way out it still shows what it showed. By then it belongs to nothing, and it is given nothing.
  const { preview, items, label } = useLast(anchor ? given : null) ?? given;

  useEffect(() => {
    meant.value = anchor !== null;
    if (anchor) {
      setShown({ rect: anchor, at: at ?? null });
      haptics.lift();
    } else if (shown) {
      p.value = withTiming(0, timings.leave, (done) => {
        if (done) scheduleOnRN(gone);
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchor]);
  // It comes once it is drawn, so nothing of the way is lost while it is being made.
  useEffect(() => {
    if (!shown) return;
    scheduleOnUI(() => {
      'worklet';
      if (!meant.value) return;
      p.value = 0;
      whenDrawn(meant, () => {
        p.value = withTiming(1, timings.come);
      });
    });
  }, [shown, p, meant]);

  const backdrop = useAnimatedStyle(() => ({ opacity: p.value }));

  const menu = useAnimatedStyle(() => ({
    opacity: Math.min(1, p.value * 1.5),
    transform: [{ translateY: interpolate(p.value, [0, 1], [-6, 0]) }],
  }));

  if (!shown) return null;

  const { rect } = shown;
  const mouse = IN_DECK || shown.at !== null;
  const m = mouse ? MOUSE : FINGER;
  const menuH = items.length * (m.row + (m.rules ? LINE : 0)) + 2 * MENU_PAD + 2 * (MENU_FRAME + LINE);
  const start = shown.at ?? { x: rect.x, y: rect.y + rect.height + m.away };
  const over = shown.at ? shown.at.y : rect.y - m.away;
  const below = start.y + menuH < screen.height - (mouse ? 8 : 16);
  const top = Math.max(mouse ? insets.top + 8 : 16, below ? start.y : over - menuH);
  const wanted = mouse ? start.x : rect.x + rect.width / 2 - m.width / 2;
  const left = Math.min(Math.max(12, wanted), screen.width - m.width - 12);

  const choose = (item: MenuItem) => {
    onClose();
    // Let the menu start closing before the action changes the screen underneath.
    setTimeout(item.onSelect, 120);
  };

  /** Up and Down walk through the rows, round and round; Home and End go to the first and last. */
  const walk = (e: KeyboardEvent) => {
    const rows = [...((list.current as unknown as HTMLElement | null)?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const now = rows.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: now + 1, ArrowUp: now < 0 ? rows.length - 1 : now - 1, Home: 0, End: rows.length - 1 }[e.key];
    if (to === undefined || rows.length === 0) return;
    e.preventDefault();
    rows[(to + rows.length) % rows.length]?.focus();
  };

  const layer = (
    <View style={styles.layer}>
      <Animated.View style={[StyleSheet.absoluteFill, backdrop]}>
        <Backdrop color={mouse ? 'transparent' : cw.veil} label="Close menu" onClose={onClose} />
      </Animated.View>
      {mouse ? null : (
        <Animated.View pointerEvents="none" style={[{ position: 'absolute', left: rect.x, top: rect.y, width: rect.width, height: rect.height }, backdrop]}>
          {preview}
        </Animated.View>
      )}
      <Animated.View
        ref={list}
        accessibilityRole="menu"
        accessibilityLabel={label}
        {...webProps({ tabIndex: -1, onKeyDown: walk })}
        style={[{ position: 'absolute', left, top, width: m.width, paddingVertical: MENU_PAD, outlineWidth: 0 }, menu]}
      >
        <Frame strip={MENU_FRAME} />
        <Plate fill={cw.card} line={cw.pen} />
        {items.map((item, i) => (
          <View key={item.label}>
            {i > 0 && m.rules ? <Rule inset={14} /> : null}
            <Press
              onPress={() => choose(item)}
              accessibilityRole="menuitem"
              accessibilityLabel={item.label}
              style={{ height: m.row, marginHorizontal: mouse ? MENU_PAD : 0, paddingHorizontal: m.side, flexDirection: 'row', alignItems: 'center', gap: m.gap }}
            >
              <Glyph name={item.icon} size={m.icon} color={item.destructive ? cw.danger : cw.textDim} />
              <Text style={{ flex: 1 }} variant="subhead" weight={mouse ? 'regular' : 'medium'} color={item.destructive ? cw.danger : cw.text}>
                {item.label}
              </Text>
            </Press>
          </View>
        ))}
      </Animated.View>
      {/* On its way out it takes no more orders, and the second tap of a double one doesn't fall through. */}
      {anchor ? null : <View style={StyleSheet.absoluteFill} />}
    </View>
  );
  if (!ON_WEB) return <InLayer onBack={anchor ? onClose : null}>{layer}</InLayer>;
  return (
    <Modal visible transparent animationType="none" onRequestClose={onClose}>
      {layer}
    </Modal>
  );
}

const styles = StyleSheet.create({ layer: { flex: 1 } });
