/**
 * One page of keys fitted to the space it has. In edit mode the empty places show as dashed outlines
 * with a plus, and keys can be dragged; otherwise the tray is left alone.
 */
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { IN_DECK, TAP_START } from '../../platform/deviceNoun';
import type { Platform } from '../../protocol';
import type { DeckKey, Page } from '../../state/model';
import { useStore } from '../../state/store';
import { type FadeStyle, SHORT, timings } from '../../theme/motion';
import { Art, Pictured } from '../../ui/art';
import { Press } from '../../ui/controls';
import { Glyph } from '../../ui/Icon';
import { Keycap } from '../../ui/Keycap';
import { BIG_KEY } from '../../ui/keySize';
import { Plate } from '../../ui/paper';
import { useColorway } from '../../ui/theme';
import { Text } from '../../ui/Text';
import { PageClock } from './countdown';
import { DeckKeyView, type KeyHandlers } from './DeckKeyView';
import { deskKey, type Geo, gridGeometry, slotOrigin } from './grid';
import { pageCells } from './twoFaPage';
import { useKeyDrag } from './useKeyDrag';

interface Props {
  agentId: string;
  page: Page;
  width: number;
  height: number;
  editing: boolean;
  selectedId: string | null;
  dimmed: boolean;
  platform: Platform;
  showSublegend: boolean;
  onKeyPress: (pageId: string, index: number) => void;
  onKeyMenu: (pageId: string, ...of: Parameters<KeyHandlers['onMenu']>) => void;
  onKeyRemove: (pageId: string, index: number) => void;
  onSocketPress: (pageId: string, index: number) => void;
  /** An empty spot on a 2FA page was tapped. */
  onAddAccount: (pageId: string, index: number) => void;
}

export const PageGrid = memo(function PageGrid(props: Props) {
  const { agentId, page, width, height, editing, selectedId, dimmed, platform, showSublegend } = props;
  const signs = useEditSigns(editing);
  // A 2FA page lays out only what it holds (pageCells); a normal page, all its slots.
  const { cells, shown } = pageCells(page, editing || signs !== null);
  const geo = useMemo(() => gridGeometry(cells, width, height, IN_DECK ? deskKey(width, height) : undefined), [cells, width, height]);
  const slots = useMemo(() => (shown < page.slots.length ? page.slots.slice(0, shown) : page.slots), [page.slots, shown]);

  const { onKeyPress, onKeyRemove, onSocketPress, onAddAccount, onKeyMenu } = props;
  const pageId = page.id;
  const onPress = useCallback((i: number) => onKeyPress(pageId, i), [onKeyPress, pageId]);
  const onMenu = useCallback<KeyHandlers['onMenu']>((...of) => onKeyMenu(pageId, ...of), [onKeyMenu, pageId]);
  const onRemove = useCallback((i: number) => onKeyRemove(pageId, i), [onKeyRemove, pageId]);
  const isOtpPage = !!page.otp;
  // A 2FA page always offers one "Add account" spot, the first empty one; its other empty spots show only while editing.
  const addSpot = isOtpPage ? page.slots.findIndex((k) => !k) : -1;
  const hasCodes = slots.some((k) => k?.otp);
  const blank = !isOtpPage && !signs && page.slots.every((k) => !k);
  const onSocket = useCallback(
    (i: number) => (isOtpPage ? onAddAccount(pageId, i) : onSocketPress(pageId, i)),
    [isOtpPage, onAddAccount, onSocketPress, pageId],
  );
  const onMove = useCallback((from: number, to: number) => useStore.getState().moveKey(agentId, pageId, from, to), [agentId, pageId]);

  const { drag, places, carry } = useKeyDrag({ slots, geo, editing, onMove });
  const { leaving, left } = useLeaving(slots);

  return (
    <GestureDetector gesture={drag}>
      <View style={{ width, height }}>
        {slots.map((k, i) =>
          !k && (signs || i === addSpot) ? (
            <EmptyPlace key={`s${i}`} geo={geo} slot={i} addsAccount={isOtpPage} style={i === addSpot ? null : signs} disabled={!editing && i !== addSpot} onPress={onSocket} />
          ) : null,
        )}
        {blank ? <BlankPage /> : null}
        {hasCodes ? <PageClock slots={slots} /> : null}
        {leaving.map(({ key, slot }) => (
          <LeavingKey key={`gone-${key.id}`} data={key} geo={geo} slot={slot} dimmed={dimmed} onGone={left} />
        ))}
        {slots.map((k, i) =>
          k ? (
            <DeckKeyView
              key={k.id}
              data={k}
              index={i}
              slot={carry?.slotOf.get(k.id) ?? i}
              geo={geo}
              place={places[i]!}
              held={carry?.id === k.id}
              editing={editing}
              signs={signs}
              selected={editing && k.id === selectedId}
              dimmed={dimmed}
              platform={platform}
              showSublegend={showSublegend}
              onPress={onPress}
              onMenu={onMenu}
              onRemove={onRemove}
            />
          ) : null,
        )}
      </View>
    </GestureDetector>
  );
});

/** What edit mode adds to a page fades in, and out again before it is taken away: its style while it is there. */
function useEditSigns(editing: boolean): FadeStyle | null {
  const shown = useSharedValue(editing ? 1 : 0);
  const [there, setThere] = useState(editing);
  if (editing && !there) setThere(true);
  const gone = useCallback(() => setThere(false), []);
  useEffect(() => {
    shown.value = withTiming(editing ? 1 : 0, { ...timings.come, duration: editing ? timings.come.duration : SHORT }, (finished) => {
      if (finished && !editing) scheduleOnRN(gone);
    });
  }, [editing, shown, gone]);
  const style = useAnimatedStyle(() => ({ opacity: shown.value }));
  return there ? style : null;
}

/** More keys than this gone at once are another page, not keys taken off this one. */
const MOST_LEAVING = 2;

/** Keys that were taken off the page, drawn for a moment longer. */
function useLeaving(slots: readonly (DeckKey | null)[]) {
  const [before, setBefore] = useState(slots);
  const [leaving, setLeaving] = useState<{ key: DeckKey; slot: number }[]>([]);
  if (before !== slots) {
    setBefore(slots);
    const there = new Set(slots.map((k) => k?.id));
    const gone = before.flatMap((key, slot) => (key && !there.has(key.id) ? [{ key, slot }] : []));
    if (gone.length > 0 && gone.length <= MOST_LEAVING) setLeaving((l) => [...l.filter((x) => gone.every((g) => g.key.id !== x.key.id)), ...gone]);
  }
  const left = useCallback((id: string) => setLeaving((l) => l.filter((x) => x.key.id !== id)), []);
  return { leaving, left };
}

/** A key on its way out. One with a code shows only its name: a code goes at once. */
function LeavingKey({ data, geo, slot, dimmed, onGone }: { data: DeckKey; geo: Geo; slot: number; dimmed: boolean; onGone: (id: string) => void }) {
  const cw = useColorway();
  const { x, y } = slotOrigin(geo, slot);
  const shown = useSharedValue(1);
  const { id } = data;
  useEffect(() => {
    shown.value = withTiming(0, { duration: SHORT }, (finished) => {
      if (finished) scheduleOnRN(onGone, id);
    });
  }, [shown, onGone, id]);
  const style = useAnimatedStyle(() => ({ opacity: shown.value }));
  return (
    <Animated.View pointerEvents="none" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={[styles.place, { left: x, top: y }, style]}>
      <Keycap width={geo.cellW} height={geo.cellH} tone={cw.caps[data.color] ?? cw.caps.alpha} label={data.label} icon={data.icon} dimmed={dimmed} />
    </Animated.View>
  );
}

/** A page without keys, until somebody edits it. */
function BlankPage() {
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.center]}>
      <Pictured art={<Art name="empty" />}>
        <Text variant="heading">No keys on this page</Text>
        <Text tone="dim" center>
          {TAP_START} Edit to add some.
        </Text>
      </Pictured>
    </View>
  );
}

/**
 * An empty place on the tray: an "add key" button in edit mode; on a 2FA page it always offers to
 * add an account. Memoised, so a page switch, which re-renders the page, leaves the places alone.
 */
const EmptyPlace = memo(function EmptyPlace({
  geo,
  slot,
  addsAccount,
  style,
  disabled,
  onPress,
}: {
  geo: Geo;
  slot: number;
  addsAccount: boolean;
  /** How it comes and goes; null for one that is always there. */
  style: FadeStyle | null;
  /** On its way out. */
  disabled: boolean;
  onPress: (slot: number) => void;
}) {
  const cw = useColorway();
  const { x, y } = slotOrigin(geo, slot);
  const big = Math.min(geo.cellW, geo.cellH) >= BIG_KEY;
  return (
    <Animated.View pointerEvents={disabled ? 'none' : 'box-none'} style={[styles.place, { left: x, top: y }, style]}>
      <Press
        onPress={() => onPress(slot)}
        accessibilityLabel={addsAccount ? 'Add account' : `Add a key in slot ${slot + 1}`}
        style={[styles.center, { width: geo.cellW, height: geo.cellH, gap: big ? 8 : 3 }]}
      >
        <Plate line={cw.textFaint} dashed />
        <Glyph name="plus" size={big ? 22 : 18} color={cw.textDim} />
        {addsAccount ? (
          <Text numberOfLines={1} weight="medium" color={cw.textDim} style={{ fontSize: big ? 13 : 10.5, lineHeight: big ? 18 : 14 }}>
            Add account
          </Text>
        ) : null}
      </Press>
    </Animated.View>
  );
});

const styles = StyleSheet.create({
  place: { position: 'absolute' },
  center: { alignItems: 'center', justifyContent: 'center' },
});
