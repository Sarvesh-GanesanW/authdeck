/**
 * Pages as a segmented control: a plate with a line, and a tinted plate in it that follows the pager
 * continuously, so it slides while the user swipes between pages.
 */
import { useEffect, useRef } from 'react';
import { type LayoutChangeEvent, Pressable, ScrollView, type ScrollViewInstance, StyleSheet, View } from 'react-native';
import Animated, { type SharedValue, interpolate, useAnimatedStyle, useSharedValue } from 'react-native-reanimated';

import { haptics } from '../../lib/haptics';
import { sounds } from '../../lib/sounds';
import type { Page } from '../../state/model';
import { LONG_PRESS_MS } from '../../theme/motion';
import type { Point } from '../../ui/ContextMenu';
import { Glyph } from '../../ui/Icon';
import { focusNeighbour, webProps } from '../../ui/keyboard';
import { Text } from '../../ui/Text';
import { useColorway } from '../../ui/theme';
import { Plate } from '../../ui/paper';
import { headerMetrics } from './HeaderButton';

/** How long after a size change the scroll is asked for again, once the native scroller has the new size. */
const SETTLE_MS = 120;

interface Props {
  pages: Page[];
  index: number;
  /** Continuous page position from the pager. */
  pos: SharedValue<number>;
  onSelect: (i: number) => void;
  /** Tapping the current page while editing (or long-pressing any page) opens its settings. */
  onOptions: (i: number) => void;
  /** The right mouse button on a page. */
  onMenu: (i: number, at: Point) => void;
  editing: boolean;
  compact: boolean;
  /** Fill the available width, the segments sharing what is left over (phones held upright). */
  stretch: boolean;
  /** Take the row's free width with the bar, keeping the segments at their own widths (phones on their side). */
  grow?: boolean;
  /** App currently in front on the computer. */
  frontAppId: string | null;
  /**
   * Reports the bar's width and the least it needs: the current page's segment in full and a
   * glimpse of the next. The header gives the bar more room (the computer's name goes) when it
   * has less.
   */
  onRoom?: (width: number, need: number) => void;
}

export function PageTabs({ pages, index, pos, onSelect, onOptions, onMenu, editing, compact, stretch, grow, frontAppId, onRoom }: Props) {
  const cw = useColorway();
  const m = headerMetrics(compact);
  const layouts = useSharedValue<{ x: number[]; w: number[] }>({ x: [], w: [] });
  const xs = useRef<number[]>([]);
  const ws = useRef<number[]>([]);
  const scroller = useRef<ScrollViewInstance>(null);
  const viewW = useRef(0);
  const barW = useRef(0);
  const contentW = useRef(0);

  const n = pages.length;

  useEffect(() => {
    xs.current = xs.current.slice(0, n);
    ws.current = ws.current.slice(0, n);
  }, [n]);

  // Keep the current page's segment in view when there are more pages than fit: centred where the
  // row allows, and at the row's end otherwise, so the segment is never cut at either edge.
  const scrollToCurrent = (animated: boolean) => {
    const x = xs.current[index];
    const w = ws.current[index];
    if (x === undefined || w === undefined || !scroller.current || viewW.current === 0) return;
    const end = Math.max(0, contentW.current - viewW.current);
    scroller.current.scrollTo({ x: Math.min(end, Math.max(0, x - (viewW.current - w) / 2)), animated });
  };
  // A scroll asked for as the size changes is clamped to the old sizes by the native scroller (the
  // bar narrowing as the vault chip appears or widens), and so is one a frame later: ask again
  // once the new size has reached it.
  const later = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settle = () => {
    scrollToCurrent(false);
    if (later.current !== null) clearTimeout(later.current);
    later.current = setTimeout(() => {
      later.current = null;
      scrollToCurrent(false);
    }, SETTLE_MS);
  };
  useEffect(
    () => () => {
      if (later.current !== null) clearTimeout(later.current);
    },
    [],
  );

  // The least the bar should get: every segment where they are few, else the current one and a
  // glimpse of the next, so the row reads as tabs that scroll.
  const report = () => {
    const w = ws.current[index];
    if (!onRoom || barW.current <= 0 || w === undefined) return;
    const all = contentW.current > 0 ? contentW.current : Infinity;
    onRoom(barW.current, Math.min(all, w + 2 * m.control));
  };
  useEffect(() => {
    report();
    scrollToCurrent(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index]);

  const measure = (i: number) => (e: LayoutChangeEvent) => {
    xs.current[i] = e.nativeEvent.layout.x;
    ws.current[i] = e.nativeEvent.layout.width;
    let complete = true;
    for (let k = 0; k < n; k++) if (xs.current[k] === undefined || ws.current[k] === undefined) complete = false;
    if (!complete) return;
    layouts.value = { x: xs.current.slice(0, n), w: ws.current.slice(0, n) };
    // On first layout the effect above ran before the segments and the row were measured.
    settle();
    report();
  };

  const indicator = useAnimatedStyle(() => {
    const { x, w } = layouts.value;
    const count = x.length;
    if (count === 0) return { opacity: 0, width: 0 };
    const p = Math.max(0, Math.min(count - 1, pos.value));
    if (count === 1) return { opacity: 1, width: w[0]!, transform: [{ translateX: x[0]! }] };
    const idx = x.map((_, i) => i);
    return { opacity: 1, width: interpolate(p, idx, w), transform: [{ translateX: interpolate(p, idx, x) }] };
  });

  const row = (
    <View style={{ flexDirection: 'row', alignItems: 'center', flexGrow: stretch ? 1 : 0 }}>
      <Animated.View pointerEvents="none" style={[styles.indicator, { height: m.control }, indicator]}>
        <Plate fill={cw.tint} line={cw.lineStrong} />
      </Animated.View>
      {pages.map((page, i) => (
        <Segment
          key={page.id}
          page={page}
          height={m.control}
          stretch={stretch}
          compact={compact}
          selected={i === index}
          showChevron={editing && i === index}
          linkLit={!!page.focusApp && page.focusApp.appId === frontAppId}
          onLayout={measure(i)}
          onPress={() => {
            if (i === index) {
              if (editing) onOptions(i);
              return;
            }
            haptics.tick();
            sounds.tick();
            onSelect(i);
          }}
          onLongPress={() => {
            if (i !== index) onSelect(i);
            onOptions(i);
          }}
          onMenu={(at) => {
            if (i !== index) onSelect(i);
            onMenu(i, at);
          }}
        />
      ))}
    </View>
  );

  return (
    <View
      accessibilityRole="tablist"
      onLayout={(e) => {
        barW.current = e.nativeEvent.layout.width;
        report();
      }}
      style={{
        height: m.control,
        flexShrink: 1,
        flexGrow: stretch || grow ? 1 : 0,
      }}
    >
      <Plate fill={cw.card} line={cw.lineStrong} />
      <ScrollView
        ref={scroller}
        horizontal
        showsHorizontalScrollIndicator={false}
        // The bar's width changes with the window and with the controls beside it (the vault chip
        // appears, goes, or changes its words): keep the current segment in view each time.
        onLayout={(e) => {
          viewW.current = e.nativeEvent.layout.width;
          settle();
        }}
        onContentSizeChange={(w) => {
          contentW.current = w;
          settle();
          report();
        }}
        contentContainerStyle={{ flexGrow: stretch ? 1 : 0 }}
      >
        {row}
      </ScrollView>
    </View>
  );
}

function Segment({
  page,
  height,
  stretch,
  compact,
  selected,
  showChevron,
  linkLit,
  onLayout,
  onPress,
  onLongPress,
  onMenu,
}: {
  page: Page;
  height: number;
  stretch: boolean;
  compact: boolean;
  selected: boolean;
  showChevron: boolean;
  linkLit: boolean;
  onLayout: (e: LayoutChangeEvent) => void;
  onPress: () => void;
  onLongPress: () => void;
  onMenu: (at: Point) => void;
}) {
  const cw = useColorway();
  const color = selected ? cw.text : cw.textDim;
  const followed = (page.otp ? ', 2FA page' : '') + (page.focusApp ? `, follows ${page.focusApp.appName}` : '');
  return (
    <Pressable
      onLayout={onLayout}
      onPress={onPress}
      onLongPress={onLongPress}
      delayLongPress={LONG_PRESS_MS}
      accessibilityRole="tab"
      accessibilityState={{ selected }}
      // The browser reads only this name of it.
      aria-selected={selected}
      accessibilityLabel={`${page.name || 'Untitled'}${followed}`}
      accessibilityHint={showChevron ? 'Opens page settings' : undefined}
      {...webProps({
        'aria-selected': selected,
        onContextMenu: (e: MouseEvent) => {
          e.preventDefault();
          e.stopPropagation();
          onMenu({ x: e.clientX, y: e.clientY });
        },
        onKeyDown: (e: KeyboardEvent) => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          e.preventDefault();
          focusNeighbour(e.currentTarget as HTMLElement, e.key, '[role="tab"]');
        },
      })}
      style={{
        height,
        flexGrow: stretch ? 1 : 0,
        flexShrink: 0,
        paddingHorizontal: compact ? 13 : 18,
        flexDirection: 'row',
        gap: 7,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {page.otp ? <Glyph name="lock" size={15} color={color} /> : null}
      <Text variant="subhead" numberOfLines={1} color={color} style={{ flexShrink: 1 }}>
        {page.name || 'Untitled'}
      </Text>
      {page.focusApp ? <Glyph name="link" size={14} color={linkLit ? cw.link : cw.textFaint} /> : null}
      {showChevron ? <Glyph name="chevron-down" size={14} color={color} /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  indicator: { position: 'absolute', left: 0, top: 0 },
});
