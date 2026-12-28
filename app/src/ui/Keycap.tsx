/**
 * A key: a flat plate with a thin line around it. Icon and label lie on the plate, and big keys have
 * a line of small text along the bottom.
 *
 * Motion: a press shades the plate; a running command walks a thin line around the key; a finished one
 * leaves a small dot, green or red, and one that failed turns red for a moment. Offline the plates go
 * pale, and `wave` staggers them coming back. A deck has a hundred keys, so what shows only now and then
 * exists only then: a key at rest is a plate, a sign and a word. On Android its plate is the button of the
 * system (ui/touch.tsx). In a window a key has the keyboard as well (Enter, Space, the arrows, the menu key)
 * and its menu opens with the right mouse button.
 */
import { type ReactNode, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View, type ViewStyle } from 'react-native';
import { GestureDetector, Touchable, useExclusiveGestures, useLongPressGesture, useTapGesture } from 'react-native-gesture-handler';
import Animated, {
  type SharedValue,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { sounds } from '../lib/sounds';
import type { KeyRunState } from '../state/live';
import type { KeyIcon } from '../state/model';
import { type CapTone, paleTone } from '../theme/colorways';
import { LONG_PRESS_MS, springs, timings } from '../theme/motion';
import { fonts } from '../theme/type';
import { appIconSize, KeyIconView } from './Icon';
import { isArrow } from './direction';
import { focusNeighbour, ON_WEB, webProps } from './keyboard';
import { layoutKeyFace } from './keyLabel';
import { bottomPad, keyMetrics, type KeyMetrics } from './keySize';
import { Dot, LINE, Outline, RADIUS } from './paper';
import { Text } from './Text';
import { useColorway, useScreen } from './theme';
import { buttonProps, NATIVE_TOUCH, PRESS_SHADE } from './touch';

// Plain functions rather than the sounds object, so the gesture worklets capture only these.
const playKeyDown = sounds.keyDown;
const playKeyUp = sounds.keyUp;

export interface KeycapProps {
  width: number;
  height: number;
  tone: CapTone;
  label: string;
  sublegend?: string;
  /** The sublegend is a shortcut or a command, set as code. */
  sublegendCode?: boolean;
  icon: KeyIcon;
  /** Drawn large in the middle of the plate instead of icon and label (keypad digits). */
  centerLegend?: ReactNode;
  /**
   * Custom content in place of icon and label, laid out in the plate's padding (2FA keys).
   * Pass an element that updates itself, so the key doesn't re-render when it changes.
   */
  face?: ReactNode;
  /** Custom content in place of the sublegend, on keys big enough for one (see keyMetrics). */
  foot?: ReactNode;
  state?: KeyRunState | null;
  /** Increment to have the key turn red for a moment. */
  failTick?: number;
  /** The computer is offline: the plate's colours step back. */
  dimmed?: boolean;
  /** Delay before the colours return when the computer does, for a wave across the deck. */
  wave?: number;
  /** False for a key on a page nobody sees: its colours change at once. */
  onScreen?: { readonly current: boolean };
  selected?: boolean;
  onPress?: () => void;
  onLongPress?: () => void;
  /** The menu of the key, asked for with the right mouse button (`at` the pointer) or the menu key. */
  onMenu?: (at?: { x: number; y: number }) => void;
  /** No click sounds, for keys whose press means something other than typing (edit mode). */
  silent?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string;
}

/** Least space kept between the icon and the label. */
const LABEL_GAP = 4;

/** The room on the plate, inside its padding, that the icon and the label share. */
function faceRoom(m: KeyMetrics, icon: KeyIcon, fontScale: number) {
  const iconHeight = icon.kind === 'none' ? 0 : icon.kind === 'app' ? appIconSize(m.icon) : m.icon;
  // The label may run into the bottom padding, but never onto the plate's line.
  const height = m.capH - m.pad - m.unit - LABEL_GAP;
  return { width: m.w - 2 * m.pad, height, iconHeight, gap: LABEL_GAP, fontSize: m.label, fontScale };
}

/** A look the key had or has for a moment: over the plate, and going. */
interface Passing {
  n: number;
  fill: string;
  line: string;
  wait: number;
  ms: number;
}

export const Keycap = memo(function Keycap(props: KeycapProps) {
  const { width, height, tone, label, sublegend, sublegendCode, icon, centerLegend, face, foot, state, failTick = 0, dimmed = false, wave = 0, onScreen, selected = false } = props;
  const cw = useColorway();
  const reduce = useReducedMotion();
  const m = keyMetrics(width, height, !!sublegend || !!foot);
  // Text grows with the system font size; the label is fitted in unscaled units, so its room shrinks to match.
  const { fontScale } = useScreen();
  const faceLayout = useMemo(
    () => layoutKeyFace(label, faceRoom(m, icon, fontScale)),
    // The metrics follow from the key's box.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [label, m.w, m.capH, icon.kind, fontScale],
  );
  const fitted = faceLayout.label;
  const plate = dimmed ? paleTone(tone, cw) : tone;

  // The colours change at once, and the ones from before lie over them and go: nothing is left on the key then.
  const [passing, setPassing] = useState<Passing | null>(null);
  const [wasDimmed, setWasDimmed] = useState(dimmed);
  if (wasDimmed !== dimmed) {
    setWasDimmed(dimmed);
    if (onScreen?.current !== false) {
      const { fill, line } = dimmed ? tone : paleTone(tone, cw);
      setPassing((p) => ({ n: (p?.n ?? 0) + 1, fill, line, wait: dimmed || reduce ? 0 : wave, ms: 200 }));
    }
  }
  const seenFail = useRef(failTick);
  useEffect(() => {
    if (seenFail.current === failTick) return;
    seenFail.current = failTick;
    setPassing((p) => ({ n: (p?.n ?? 0) + 1, fill: cw.dangerTint, line: cw.danger, wait: 60, ms: 480 }));
  }, [failTick, cw]);
  const passed = useCallback((n: number) => setPassing((p) => (p?.n === n ? null : p)), []);

  // How the last run went, kept while its dot fades.
  const lastResult = useRef<'ok' | 'fail'>('ok');
  if (state === 'ok' || state === 'fail') lastResult.current = state;

  const ink = dimmed ? cw.textFaint : tone.ink;
  const sub = dimmed ? cw.textFaint : tone.sub;
  // Counted from inside the plate's line.
  const inner = { left: m.pad - LINE, right: m.pad - LINE, top: m.pad - LINE, bottom: m.footH + bottomPad(m) - LINE };

  const inside = (
    <>
      {passing ? <PassingLook key={passing.n} look={passing} onGone={passed} /> : null}

      {centerLegend ? (
        <View style={[StyleSheet.absoluteFill, styles.center]}>{centerLegend}</View>
      ) : face ? (
        <View style={[styles.abs, inner]}>{face}</View>
      ) : (
        // Too small for the icon and two lines: the label alone, in the middle of the plate.
        <View style={[styles.abs, inner, faceLayout.showIcon ? styles.apart : styles.center]}>
          {faceLayout.showIcon ? (
            <View style={dimmed && icon.kind === 'app' ? styles.faded : null}>
              <KeyIconView icon={icon} size={m.icon} color={ink} />
            </View>
          ) : null}
          {fitted ? (
            // One Text per line, laid out by fitLabel: lines break only at spaces, never inside a word.
            <View style={faceLayout.showIcon ? null : { alignItems: 'center' }}>
              {fitted.lines.map((line, i) => (
                <Text
                  key={i}
                  numberOfLines={1}
                  ellipsizeMode="clip"
                  style={{
                    fontFamily: fonts.sans.medium,
                    fontSize: fitted.fontSize,
                    lineHeight: fitted.lineHeight,
                    letterSpacing: fitted.fontSize * LABEL_TRACKING,
                    color: ink,
                    textAlign: faceLayout.showIcon ? 'left' : 'center',
                  }}
                >
                  {line}
                </Text>
              ))}
            </View>
          ) : null}
        </View>
      )}

      {m.foot ? (
        <View style={[styles.abs, styles.foot, { left: m.pad - LINE, right: m.pad - LINE, height: m.footH, bottom: Math.round(m.pad * 0.35) - LINE }]}>
          {foot ?? (
            <Text
              variant="caption"
              family={sublegendCode ? 'mono' : 'sans'}
              numberOfLines={1}
              ellipsizeMode="tail"
              style={{ fontSize: 12, lineHeight: 16 }}
              color={sub}
            >
              {sublegend}
            </Text>
          )}
        </View>
      ) : null}

      <Sometimes on={state === 'ok' || state === 'fail'} style={[styles.abs, { top: m.pad - LINE, right: m.pad - LINE }]}>
        <Dot size={m.dot} color={lastResult.current === 'fail' ? cw.danger : cw.ok} />
      </Sometimes>
      {state === 'run' ? <RunLine w={m.w} h={m.faceH} color={cw.link} still={reduce} /> : null}
      <Sometimes on={selected} style={styles.over}>
        <Outline color={cw.pen} gap={3} width={1.5} />
      </Sometimes>
    </>
  );

  const box: ViewStyle = { width: m.boxW, height: m.boxH, backgroundColor: plate.fill, borderColor: plate.line };
  const name = props.accessibilityLabel ?? [label, sublegend].filter(Boolean).join(', ');
  if (!props.onPress && !props.onLongPress) {
    return (
      <View style={[styles.plate, box]} accessibilityLabel={name}>
        {inside}
      </View>
    );
  }
  const Button = NATIVE_TOUCH ? SystemKey : DrawnKey;
  return (
    <Button box={box} name={name} busy={state === 'run'} {...props}>
      {inside}
    </Button>
  );
});

type ButtonProps = KeycapProps & { box: ViewStyle; name: string; busy: boolean; children: ReactNode };

/** The key as a button of the system: nothing is worked out or drawn anew here when a finger comes down. */
function SystemKey({ box, name, busy, children, onPress, onLongPress, silent, selected, accessibilityHint }: ButtonProps) {
  const cw = useColorway();
  return (
    <Touchable
      {...buttonProps({ onPress, onLongPress })}
      // Two keys can be down at a time, as on every keyboard.
      exclusive={false}
      onPressIn={silent ? undefined : playKeyDown}
      onPressOut={silent ? undefined : playKeyUp}
      underlayColor={cw.text}
      activeUnderlayOpacity={PRESS_SHADE}
      accessibilityRole="button"
      accessibilityLabel={name}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ selected: !!selected, busy }}
      style={[styles.plate, box]}
    >
      {children}
    </Touchable>
  );
}

/** The key where the app draws its press itself: the plate is shaded and moves one point down. */
function DrawnKey({ box, name, busy, children, onPress, onLongPress, onMenu, silent, selected, accessibilityHint }: ButtonProps) {
  const cw = useColorway();
  const press = useSharedValue(0);
  const hover = useSharedValue(0);
  const travel = useAnimatedStyle(() => ({ transform: [{ translateY: press.value }] }));
  const shade = useAnimatedStyle(() => ({ opacity: PRESS_SHADE * Math.max(press.value, hover.value / 2) }));

  const tap = useTapGesture({
    enabled: !!onPress,
    maxDistance: 14,
    onBegin: () => {
      'worklet';
      press.value = withTiming(1, timings.press);
      if (!silent) scheduleOnRN(playKeyDown);
    },
    onActivate: () => {
      'worklet';
      if (onPress) scheduleOnRN(onPress);
    },
    onFinalize: () => {
      'worklet';
      press.value = withSpring(0, springs.pressOut);
      if (!silent) scheduleOnRN(playKeyUp);
    },
  });
  const long = useLongPressGesture({
    enabled: !!onLongPress,
    minDuration: LONG_PRESS_MS,
    maxDistance: 14,
    onBegin: () => {
      'worklet';
      if (!onPress) press.value = withTiming(1, timings.press);
    },
    onActivate: () => {
      'worklet';
      press.value = withSpring(0, springs.pressOut);
      if (onLongPress) scheduleOnRN(onLongPress);
    },
    onFinalize: () => {
      'worklet';
      if (!onPress) press.value = withSpring(0, springs.pressOut);
    },
  });
  const gesture = useExclusiveGestures(long, tap);

  const [down, up] = [
    () => {
      press.value = withTiming(1, timings.press);
      if (!silent) playKeyDown();
    },
    () => {
      press.value = withSpring(0, springs.pressOut);
      if (!silent) playKeyUp();
    },
  ];
  const desk = ON_WEB ? deskProps({ hover: (on) => (hover.value = withTiming(on ? 1 : 0, timings.fade)), down, up, onPress, onMenu }) : null;

  return (
    <GestureDetector gesture={gesture}>
      <Animated.View
        style={[styles.plate, box, travel]}
        accessible
        accessibilityRole="button"
        accessibilityLabel={name}
        accessibilityHint={accessibilityHint}
        accessibilityState={{ selected: !!selected, busy }}
        // The browser reads only this name of it.
        aria-busy={busy}
        {...desk}
      >
        <Animated.View pointerEvents="none" style={[styles.over, { backgroundColor: cw.text }, shade]} />
        {children}
      </Animated.View>
    </GestureDetector>
  );
}

const KEYS_OF_PAGE = '[data-deck-key]';

/**
 * A key under a mouse and a keyboard. A click leaves the keyboard's place alone: with the focus left on
 * the key, an Enter or Space meant for the next app would press it again.
 */
function deskProps({ hover, down, up, onPress, onMenu }: { hover: (on: boolean) => void; down: () => void; up: () => void; onPress?: () => void; onMenu?: (at?: { x: number; y: number }) => void }) {
  return webProps({
    tabIndex: 0,
    dataSet: { deckKey: '' },
    onMouseEnter: () => hover(true),
    onMouseLeave: () => hover(false),
    onMouseDown: (e: MouseEvent) => {
      e.preventDefault();
      (document.activeElement as HTMLElement | null)?.blur();
    },
    onContextMenu: (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      onMenu?.({ x: e.clientX, y: e.clientY });
    },
    onKeyDown: (e: KeyboardEvent) => {
      // What lies on the key, such as the sign that removes it, has keys of its own.
      if (e.target !== e.currentTarget) return;
      if (isArrow(e.key)) {
        e.preventDefault();
        focusNeighbour(e.currentTarget as HTMLElement, e.key, KEYS_OF_PAGE);
      } else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
        e.preventDefault();
        onMenu?.();
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (e.repeat || !onPress) return;
        down();
        onPress();
      }
    },
    onKeyUp: (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') up();
    },
  });
}

/** The label is measured at the font's full width and drawn slightly tighter, so it always fits. */
const LABEL_TRACKING = -0.006;

/** Lies over the plate as it was, or red after a failure, and goes. */
function PassingLook({ look, onGone }: { look: Passing; onGone: (n: number) => void }) {
  const opacity = useSharedValue(1);
  const { n, wait, ms } = look;
  useEffect(() => {
    opacity.value = withDelay(
      wait,
      withTiming(0, { duration: ms, easing: Easing.out(Easing.quad) }, (finished) => {
        if (finished) scheduleOnRN(onGone, n);
      }),
    );
  }, [opacity, wait, ms, n, onGone]);
  const style = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return <Animated.View pointerEvents="none" style={[styles.over, styles.plate, { backgroundColor: look.fill, borderColor: look.line }, style]} />;
}

/** Something on a key that comes and goes with a fade. While it is away nothing of it exists. */
function Sometimes({ on, style, children }: { on: boolean; style: ViewStyle | ViewStyle[]; children: ReactNode }) {
  const [there, setThere] = useState(on);
  // What was there from the beginning doesn't fade in.
  const [fromStart] = useState(on);
  if (on && !there) setThere(true);
  const gone = useCallback(() => setThere(false), []);
  if (!there) return null;
  return (
    <Fading on={on} atOnce={fromStart} style={style} onGone={gone}>
      {children}
    </Fading>
  );
}

function Fading({ on, atOnce, style, onGone, children }: { on: boolean; atOnce: boolean; style: ViewStyle | ViewStyle[]; onGone: () => void; children: ReactNode }) {
  const opacity: SharedValue<number> = useSharedValue(atOnce ? 1 : 0);
  useEffect(() => {
    opacity.value = withTiming(on ? 1 : 0, on ? timings.fade : { duration: 260 }, (finished) => {
      if (finished && !on) scheduleOnRN(onGone);
    });
  }, [on, opacity, onGone]);
  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return (
    <Animated.View pointerEvents="none" style={[style, fade]}>
      {children}
    </Animated.View>
  );
}

/** Thickness of the line that walks around a running key, and the share of the way it covers. */
const RUN_LINE = 2;
const RUN_SHARE = 0.24;
/** Once around takes this long, whatever the key's size. */
const RUN_MS = 1700;

/**
 * A thin line walking around the key while its command runs; all the way round when motion is reduced.
 * Each side shows the same line at its own place on the way, cut off at the corners, so all that moves
 * are four small bars.
 */
function RunLine({ w, h, color, still }: { w: number; h: number; color: string; still: boolean }) {
  const way = 2 * (w + h);
  const at = useSharedValue(0);
  useEffect(() => {
    if (still) return;
    at.value = 0;
    at.value = withRepeat(withTiming(1, { duration: RUN_MS, easing: Easing.linear }), -1, false);
  }, [still, at]);
  if (still) return <View pointerEvents="none" style={[styles.over, { borderWidth: RUN_LINE, borderColor: color }]} />;
  const sides = [
    { side: styles.top, from: 0, across: true, back: false },
    { side: styles.right, from: w, across: false, back: false },
    { side: styles.bottom, from: w + h, across: true, back: true },
    { side: styles.left, from: 2 * w + h, across: false, back: true },
  ];
  return (
    <View pointerEvents="none" style={styles.over}>
      {sides.map(({ side, from, across, back }) => (
        <View key={from} style={side}>
          <RunBar at={at} way={way} from={from} across={across} back={back} color={color} />
        </View>
      ))}
    </View>
  );
}

function RunBar({ at, way, from, across, back, color }: { at: SharedValue<number>; way: number; from: number; across: boolean; back: boolean; color: string }) {
  const length = way * RUN_SHARE;
  const style = useAnimatedStyle(() => {
    // How far the line's tail is along this side. It is out of sight where it starts over.
    const tail = ((((at.value * way - from + length) % way) + way) % way) - length;
    const d = back ? -tail : tail;
    return { transform: across ? [{ translateX: d }] : [{ translateY: d }] };
  });
  const end: ViewStyle = across ? { top: 0, bottom: 0, width: length, [back ? 'right' : 'left']: 0 } : { left: 0, right: 0, height: length, [back ? 'bottom' : 'top']: 0 };
  return <Animated.View style={[styles.abs, end, { backgroundColor: color }, style]} />;
}

const styles = StyleSheet.create({
  abs: { position: 'absolute' },
  plate: { borderRadius: RADIUS, borderWidth: LINE },
  // Children count from inside the plate's line; what covers the plate covers the line too.
  over: { position: 'absolute', left: -LINE, right: -LINE, top: -LINE, bottom: -LINE, borderRadius: RADIUS },
  center: { alignItems: 'center', justifyContent: 'center' },
  apart: { justifyContent: 'space-between' },
  foot: { justifyContent: 'center' },
  faded: { opacity: 0.55 },
  top: { position: 'absolute', overflow: 'hidden', left: 0, right: 0, top: 0, height: RUN_LINE },
  right: { position: 'absolute', overflow: 'hidden', right: 0, top: 0, bottom: 0, width: RUN_LINE },
  bottom: { position: 'absolute', overflow: 'hidden', left: 0, right: 0, bottom: 0, height: RUN_LINE },
  left: { position: 'absolute', overflow: 'hidden', left: 0, top: 0, bottom: 0, width: RUN_LINE },
});
