/**
 * Pages as a segmented control: a plate with a line, and a tinted plate in it that follows the pager
 * continuously, so it slides while the user swipes between pages.
 */
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { type HostInstance, Platform, ScrollView, type ScrollViewInstance, StyleSheet, View } from 'react-native';
import Animated, { type SharedValue, useAnimatedStyle, useDerivedValue, useSharedValue } from 'react-native-reanimated';

import { haptics } from '../../lib/haptics';
import { sounds } from '../../lib/sounds';
import { useLive } from '../../state/live';
import type { Page } from '../../state/model';
import type { Point } from '../../ui/ContextMenu';
import { Glyph } from '../../ui/Icon';
import { focusNeighbour, webProps } from '../../ui/keyboard';
import { Text } from '../../ui/Text';
import { useColorway } from '../../ui/theme';
import { LINE, Plate, RADIUS } from '../../ui/paper';
import { Touch } from '../../ui/touch';
import { headerMetrics } from './HeaderButton';
import { leftEdges, roomAfter, rowStart } from './pageRow';

/** How long after a size change the scroll is asked for again, once the native scroller has the new size. */
const SETTLE_MS = 120;

/** What snapToOffsets says to a phone, for the browser, which leaves it out. */
const SNAPS = Platform.OS === 'web' ? ({ scrollSnapType: 'x mandatory' } as object) : undefined;
const SNAP_START = Platform.OS === 'web' ? ({ scrollSnapAlign: 'start' } as object) : undefined;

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
  /**
   * Reports the bar's width and the least it needs: the current page's segment in full and a
   * glimpse of the next. The header gives the bar more room (the computer's name goes) when it
   * has less.
   */
  onRoom?: (width: number, need: number) => void;
}

export function PageTabs({ pages, index, pos, onSelect, onOptions, onMenu, editing, compact, stretch, grow, onRoom }: Props) {
  const cw = useColorway();
  const m = headerMetrics(compact);
  const layouts = useSharedValue<{ x: number[]; w: number[] }>({ x: [], w: [] });
  const ws = useRef<number[]>([]);
  const scroller = useRef<ScrollViewInstance>(null);
  const viewW = useRef(0);
  const barW = useRef(0);
  /** All segments together, without the empty room after them. */
  const rowW = useRef(0);
  /** Where a finger may leave the row, and the empty room after the last page that makes the end one of these places. */
  const [stops, setStops] = useState<{ at: number[]; after: number }>({ at: [], after: 0 });

  const n = pages.length;

  useEffect(() => {
    ws.current = ws.current.slice(0, n);
  }, [n]);

  const measured = () => {
    const w = ws.current.slice(0, n);
    if (n === 0 || w.length < n || viewW.current === 0 || rowW.current === 0) return null;
    // Side by side from the left. A browser tells of a new width but not of a segment that was only
    // moved by the one before it, so where each stands is counted from the widths.
    for (const width of w) if (width === undefined) return null;
    return { x: leftEdges(w, rowW.current), w, all: rowW.current, view: viewW.current };
  };

  // Keep the current page's segment in view when there are more pages than fit, the row starting at
  // the edge of a page.
  const scrollToCurrent = (animated: boolean) => {
    const measures = measured();
    if (!measures || !scroller.current) return;
    scroller.current.scrollTo({ x: rowStart(measures, index), animated });
  };
  // A scroll asked for as the size changes is clamped to the old sizes by the native scroller (the
  // bar narrowing as the vault chip appears or widens), and so is one a frame later: ask again
  // once the new size has reached it. The first time the row is put in its place; after that it glides there.
  const later = useRef<ReturnType<typeof setTimeout> | null>(null);
  const placed = useRef(false);
  const settle = () => {
    const measures = measured();
    if (measures) {
      const next = { at: measures.x, after: roomAfter(measures) };
      setStops((was) => (was.after === next.after && was.at.length === n && was.at.every((x, i) => x === next.at[i]) ? was : next));
    }
    if (!placed.current) scrollToCurrent(false);
    if (later.current !== null) clearTimeout(later.current);
    later.current = setTimeout(() => {
      later.current = null;
      scrollToCurrent(placed.current);
      placed.current = true;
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
    const all = rowW.current > 0 ? rowW.current : Infinity;
    onRoom(barW.current, Math.min(all, w + 2 * m.control));
  };
  useEffect(() => {
    report();
    scrollToCurrent(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index]);

  const measure = (i: number, width: number) => {
    ws.current[i] = width;
    const w = ws.current.slice(0, n);
    for (let k = 0; k < n; k++) if (w[k] === undefined) return;
    layouts.value = { x: leftEdges(w, 0), w };
    // On first layout the effect above ran before the segments and the row were measured.
    settle();
    report();
  };

  // One set of handlers for all segments that stays the same, so a page switch draws only the two it is about.
  const now = {
    count: n,
    measure,
    press: (i: number) => {
      if (i === index) {
        if (editing) onOptions(i);
        return;
      }
      haptics.tick();
      sounds.tick();
      onSelect(i);
    },
    hold: (i: number) => {
      if (i !== index) onSelect(i);
      onOptions(i);
    },
    menu: (i: number, at: Point) => {
      if (i !== index) onSelect(i);
      onMenu(i, at);
    },
  };
  const latest = useRef(now);
  latest.current = now;
  const onSegmentLayout = useCallback((i: number, width: number) => latest.current.measure(i, width), []);
  // The widths are known before anything is drawn. Asked right then, the plate is there with the first picture.
  const segments = useRef<HostInstance>(null);
  useLayoutEffect(() => {
    const all = [...(segments.current?.children ?? [])].slice(-latest.current.count);
    all.forEach((segment, i) => latest.current.measure(i, segment.getBoundingClientRect().width));
  }, []);
  const onSegmentPress = useCallback((i: number) => latest.current.press(i), []);
  const onSegmentHold = useCallback((i: number) => latest.current.hold(i), []);
  const onSegmentMenu = useCallback((i: number, at: Point) => latest.current.menu(i, at), []);

  const row = (
    <View
      ref={segments}
      onLayout={(e) => {
        rowW.current = e.nativeEvent.layout.width;
        settle();
        report();
      }}
      style={{ flexDirection: 'row', alignItems: 'center', flexGrow: stretch ? 1 : 0 }}
    >
      <TabPlate pos={pos} layouts={layouts} height={m.control} />
      {pages.map((page, i) => (
        <Segment
          key={page.id}
          i={i}
          page={page}
          height={m.control}
          stretch={stretch}
          compact={compact}
          selected={i === index}
          editing={editing}
          onLayout={onSegmentLayout}
          onPress={onSegmentPress}
          onLongPress={onSegmentHold}
          onMenu={onSegmentMenu}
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
        onContentSizeChange={settle}
        style={SNAPS}
        snapToOffsets={stops.at}
        decelerationRate="fast"
        contentContainerStyle={{ flexGrow: stretch ? 1 : 0, paddingRight: stops.after }}
      >
        {row}
      </ScrollView>
    </View>
  );
}

/** Width of the plate's ends, which hold its corners, and of its middle before that is stretched. */
const END = 6;
const MIDDLE = 100;

/**
 * The plate behind the current page. It is made of three parts, two ends that move and a middle that
 * moves and stretches between them: a plate that changed its width would lay out the row anew with
 * every frame of a swipe.
 */
function TabPlate({ pos, layouts, height }: { pos: SharedValue<number>; layouts: SharedValue<{ x: number[]; w: number[] }>; height: number }) {
  const cw = useColorway();
  // Between two pages it stands between their segments, as wide as its share of both.
  const at = useDerivedValue(() => {
    const { x, w } = layouts.value;
    const last = x.length - 1;
    if (last < 0) return null;
    const p = Math.max(0, Math.min(last, pos.value));
    const i = Math.min(Math.floor(p), Math.max(0, last - 1));
    const next = Math.min(last, i + 1);
    const share = p - i;
    return { x: x[i]! + (x[next]! - x[i]!) * share, w: w[i]! + (w[next]! - w[i]!) * share };
  });
  const left = useAnimatedStyle(() => ({ opacity: at.value ? 1 : 0, transform: [{ translateX: at.value?.x ?? 0 }] }));
  const middle = useAnimatedStyle(() => {
    if (!at.value) return { opacity: 0, transform: [{ translateX: 0 }, { scaleX: 1 }] };
    // It reaches a little under both ends, so no seam shows between them. It stretches about its own middle.
    const width = Math.max(1, at.value.w - 2 * END + 2);
    return { opacity: 1, transform: [{ translateX: at.value.x + END - 1 + (width - MIDDLE) / 2 }, { scaleX: width / MIDDLE }] };
  });
  const right = useAnimatedStyle(() => ({ opacity: at.value ? 1 : 0, transform: [{ translateX: at.value ? at.value.x + at.value.w - END : 0 }] }));
  const paper = { height, backgroundColor: cw.tint, borderColor: cw.lineStrong };
  return (
    <>
      <Animated.View pointerEvents="none" style={[styles.part, styles.middle, paper, middle]} />
      <Animated.View pointerEvents="none" style={[styles.part, styles.left, paper, left]} />
      <Animated.View pointerEvents="none" style={[styles.part, styles.right, paper, right]} />
    </>
  );
}

const Segment = memo(function Segment({
  i,
  page,
  height,
  stretch,
  compact,
  selected,
  editing,
  onLayout,
  onPress,
  onLongPress,
  onMenu,
}: {
  i: number;
  page: Page;
  height: number;
  stretch: boolean;
  compact: boolean;
  selected: boolean;
  editing: boolean;
  onLayout: (i: number, width: number) => void;
  onPress: (i: number) => void;
  onLongPress: (i: number) => void;
  onMenu: (i: number, at: Point) => void;
}) {
  const cw = useColorway();
  /** The page's own app is the one in front on the computer. */
  const linkLit = useLive((s) => !!page.focusApp && s.focus?.appId === page.focusApp.appId);
  const color = selected ? cw.text : cw.textDim;
  const followed = (page.otp ? ', 2FA page' : '') + (page.focusApp ? `, follows ${page.focusApp.appName}` : '');
  return (
    <Touch
      onLayout={(e) => onLayout(i, e.nativeEvent.layout.width)}
      onPress={() => onPress(i)}
      onLongPress={() => onLongPress(i)}
      accessibilityRole="tab"
      accessibilityState={{ selected }}
      accessibilityLabel={`${page.name || 'Untitled'}${followed}`}
      accessibilityHint={editing && selected ? 'Opens page settings' : undefined}
      {...webProps({
        onContextMenu: (e: MouseEvent) => {
          e.preventDefault();
          e.stopPropagation();
          onMenu(i, { x: e.clientX, y: e.clientY });
        },
        onKeyDown: (e: KeyboardEvent) => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          e.preventDefault();
          focusNeighbour(e.currentTarget as HTMLElement, e.key, '[role="tab"]');
        },
      })}
      style={[
        {
          height,
          flexGrow: stretch ? 1 : 0,
          flexShrink: 0,
          paddingHorizontal: compact ? 13 : 18,
          flexDirection: 'row',
          gap: 7,
          alignItems: 'center',
          justifyContent: 'center',
        },
        SNAP_START,
      ]}
    >
      {page.otp ? <Glyph name="lock" size={15} color={color} /> : null}
      <Text variant="subhead" numberOfLines={1} color={color} style={{ flexShrink: 1 }}>
        {page.name || 'Untitled'}
      </Text>
      {page.focusApp ? <Glyph name="link" size={14} color={linkLit ? cw.link : cw.textFaint} /> : null}
      {/* Every page keeps the room for it while the deck is changed, so no name moves when another page comes. */}
      {editing ? (
        <View style={selected ? null : styles.unseen}>
          <Glyph name="chevron-down" size={14} color={color} />
        </View>
      ) : null}
    </Touch>
  );
});

const styles = StyleSheet.create({
  part: { position: 'absolute', left: 0, top: 0, borderTopWidth: LINE, borderBottomWidth: LINE },
  middle: { width: MIDDLE },
  left: { width: END, borderLeftWidth: LINE, borderTopLeftRadius: RADIUS, borderBottomLeftRadius: RADIUS },
  right: { width: END, borderRightWidth: LINE, borderTopRightRadius: RADIUS, borderBottomRightRadius: RADIUS },
  unseen: { opacity: 0 },
});
