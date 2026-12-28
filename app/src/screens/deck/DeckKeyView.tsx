/**
 * One key on the deck, at its place on the page. It goes to a new place on a spring: it makes way while
 * another key is dragged, and it follows the finger that drags it (useKeyDrag). A run that went well
 * nudges it, one that failed shakes it once. In edit mode it has a sign to remove it.
 */
import { memo, useCallback, useContext, useEffect, useMemo, useRef } from 'react';
import { type HostInstance, StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle, useReducedMotion, withRepeat, withSequence, withSpring, withTiming } from 'react-native-reanimated';

import { sublegend, sublegendIsCode, summary } from '../../lib/describe';
import { IN_DECK } from '../../platform/deviceNoun';
import type { Platform } from '../../protocol';
import { useLive } from '../../state/live';
import type { DeckKey } from '../../state/model';
import { type FadeStyle, springs, timings } from '../../theme/motion';
import { Press, TOUCH } from '../../ui/controls';
import { Glyph } from '../../ui/Icon';
import { Keycap } from '../../ui/Keycap';
import type { Point, Rect } from '../../ui/ContextMenu';
import { useColorway } from '../../ui/theme';
import { Frame, MENU_FRAME, Plate } from '../../ui/paper';
import { type Geo, slotOrigin } from './grid';
import { otpFaces } from './OtpFace';
import { OnScreen } from './pageSeen';
import { flyTo, type KeyPlace } from './useKeyDrag';

/** Delay between neighbouring keys when the computer comes back and they take their colours again, for a diagonal wave. */
const WAVE_STEP_MS = 35;
/** Side of the plate that removes a key; what the finger can hit is larger. */
const BADGE = 22;

export interface KeyHandlers {
  onPress: (index: number) => void;
  /** `at`: where the mouse asked for it. */
  onMenu: (index: number, rect: Rect, at?: Point) => void;
  onRemove: (index: number) => void;
}

interface Props extends KeyHandlers {
  data: DeckKey;
  index: number;
  /** Where the key belongs right now (differs from index while another key is dragged). */
  slot: number;
  geo: Geo;
  place: KeyPlace;
  /** This key is the one in the hand. */
  held: boolean;
  editing: boolean;
  /** The signs that remove keys are there, and how they come and go. */
  signs: FadeStyle | null;
  selected: boolean;
  dimmed: boolean;
  platform: Platform;
  showSublegend: boolean;
}

export const DeckKeyView = memo(function DeckKeyView(props: Props) {
  const { data, index, slot, geo, place, held, editing, signs, selected, dimmed, platform, showSublegend } = props;
  const cw = useColorway();
  const runState = useLive((s) => s.keyStates[data.id] ?? null);
  const failTick = useLive((s) => s.failTicks[data.id] ?? 0);
  const onScreen = useContext(OnScreen);
  const ref = useRef<HostInstance>(null);
  const handlers = useRef<KeyHandlers>(props);
  handlers.current = props;

  const { x: homeX, y: homeY } = slotOrigin(geo, slot);
  useMoveHome(place, homeX, homeY, geo, held);
  useAnswer(place, homeX, homeY, runState, failTick, editing);

  const at = useAnimatedStyle(() => ({
    transform: [{ translateX: place.x.value }, { translateY: place.y.value }],
    zIndex: place.z.value,
  }));

  const sub = showSublegend ? sublegend(data.action, platform) : '';
  const tone = cw.caps[data.color] ?? cw.caps.alpha;
  const label = data.label || (data.action || data.otp ? '' : 'New key');
  // Memoised so the keycap keeps skipping re-renders while other keys shuffle during a drag.
  const otp = useMemo(() => (data.otp ? otpFaces(data, tone, geo.cellW, geo.cellH) : null), [data, tone, geo.cellW, geo.cellH]);

  // Stable, so the memoised Keycap skips re-rendering while other keys shuffle during a drag.
  const press = useCallback(() => handlers.current.onPress(index), [index]);
  const openMenu = useCallback(
    (point?: Point) => {
      ref.current?.measureInWindow((mx: number, my: number, width: number, height: number) => {
        handlers.current.onMenu(index, { x: mx, y: my, width, height }, point);
      });
    },
    [index],
  );
  const holdMenu = useCallback(() => openMenu(), [openMenu]);

  return (
    <Animated.View ref={ref} style={[styles.key, { width: geo.cellW, height: geo.cellH }, at]}>
      {held ? <Frame strip={MENU_FRAME} /> : null}
      <Keycap
        width={geo.cellW}
        height={geo.cellH}
        tone={tone}
        label={label}
        sublegend={sub || undefined}
        sublegendCode={sublegendIsCode(data.action)}
        icon={data.icon}
        face={otp?.face}
        foot={otp?.foot}
        state={runState}
        failTick={failTick}
        // A 2FA key stays lit offline: its code can still be read and typed by hand.
        dimmed={dimmed && !editing && !data.otp}
        wave={((index % geo.cols) + Math.floor(index / geo.cols)) * WAVE_STEP_MS}
        onScreen={onScreen}
        selected={selected}
        silent={editing}
        onPress={press}
        onLongPress={editing ? undefined : holdMenu}
        onMenu={openMenu}
        accessibilityLabel={
          data.otp
            ? `${data.label || '2FA code'}, 2FA code. Types the code on the computer`
            : [data.label || 'Unnamed key', summary(data.action, platform)].join(', ')
        }
        accessibilityHint={editing ? 'Opens the key editor. Hold and drag to move it.' : IN_DECK ? 'The right mouse button shows more options' : 'Hold for more options'}
      />
      {signs ? <RemoveSign label={data.label || 'key'} geo={geo} style={signs} disabled={!editing} onPress={() => handlers.current.onRemove(index)} /> : null}
    </Animated.View>
  );
});

/**
 * Takes the key to a new slot. A new grid (rotation, a resized window) puts it there at once: the keys are
 * already drawn at the new size, and coming from the old places would leave them outside the tray meanwhile.
 */
function useMoveHome(place: KeyPlace, x: number, y: number, geo: Geo, held: boolean): void {
  const was = useRef({ x, y, geo });
  useEffect(() => {
    const before = was.current;
    was.current = { x, y, geo };
    // The finger has it. Let go, it flies by itself.
    if (held) return;
    if (before.geo !== geo) {
      place.x.value = x;
      place.y.value = y;
    } else if (before.x !== x || before.y !== y) {
      flyTo(place, x, y);
    }
  }, [place, x, y, geo, held]);
}

/** Answers for the last run by moving the key a little at its place. Nobody with less motion gets that; the colours say it too. */
function useAnswer(place: KeyPlace, x: number, y: number, state: string | null, failTick: number, editing: boolean): void {
  // While the deck is changed the finger moves the keys.
  const still = useReducedMotion() || editing;
  const home = useRef({ x, y });
  home.current = { x, y };
  const seenFail = useRef(failTick);
  const wasState = useRef(state);
  useEffect(() => {
    if (seenFail.current === failTick) return;
    seenFail.current = failTick;
    if (still) return;
    const { x: at } = home.current;
    place.x.value = withSequence(
      withTiming(at - 5, { duration: 40 }),
      withRepeat(withTiming(at + 4, { duration: 60 }), 3, true),
      withSpring(at, springs.snappy),
    );
  }, [failTick, place, still]);
  useEffect(() => {
    const was = wasState.current;
    wasState.current = state;
    if (state !== 'ok' || was === 'ok' || still) return;
    const { y: at } = home.current;
    place.y.value = withSequence(withTiming(at + 0.6, timings.press), withSpring(at, springs.pressOut));
  }, [state, place, still]);
}

/** The small sign on a corner of the key; what one presses is the corner around it. */
function RemoveSign({ label, geo, style, disabled, onPress }: { label: string; geo: Geo; style: FadeStyle; disabled: boolean; onPress: () => void }) {
  const cw = useColorway();
  const corner = Math.max(BADGE, Math.min(TOUCH, Math.floor(Math.min(geo.cellW, geo.cellH) / 2)));
  return (
    <Animated.View pointerEvents={disabled ? 'none' : 'box-none'} style={[styles.sign, { width: corner, height: corner }, style]}>
      <Press onPress={onPress} accessibilityLabel={`Remove ${label}`} hitSlop={6} style={{ width: corner, height: corner }}>
        <View style={styles.badge}>
          <Plate fill={cw.card} line={cw.pen} />
          <Glyph name="minus" size={14} color={cw.text} />
        </View>
      </Press>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  key: { position: 'absolute', left: 0, top: 0 },
  sign: { position: 'absolute', left: -5, top: -9 },
  badge: { width: BADGE, height: BADGE, alignItems: 'center', justifyContent: 'center' },
});
