/**
 * A key: a flat plate with a thin line around it. Icon and label lie on the plate, and big keys have
 * a line of small text along the bottom.
 *
 * Motion: a press shades the plate and moves it one point down; a running command walks a thin line
 * around the key; a finished one leaves a small dot, green or red, and a failed one shakes once.
 * Offline the plates go pale, and `wave` staggers them coming back. A key being dragged lifts inside
 * the double frame of a printed map. In a window a key has the keyboard as well (Enter, Space, the arrows,
 * the menu key) and its menu opens with the right mouse button.
 */
import { type ReactNode, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { GestureDetector, useExclusiveGestures, useLongPressGesture, useTapGesture } from 'react-native-gesture-handler';
import Animated, {
  type SharedValue,
  Easing,
  useAnimatedProps,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';
import { scheduleOnRN } from 'react-native-worklets';

import { sounds } from '../lib/sounds';
import type { KeyRunState } from '../state/live';
import type { KeyIcon } from '../state/model';
import type { CapTone } from '../theme/colorways';
import { LONG_PRESS_MS, springs, timings } from '../theme/motion';
import { fonts } from '../theme/type';
import { appIconSize, KeyIconView } from './Icon';
import { isArrow } from './direction';
import { focusNeighbour, ON_WEB, webProps } from './keyboard';
import { layoutKeyFace } from './keyLabel';
import { bottomPad, keyMetrics, type KeyMetrics } from './keySize';
import { Dot, Frame, MENU_FRAME, Outline, Plate, RADIUS } from './paper';
import { Text } from './Text';
import { useColorway } from './theme';

const AnimatedPath = Animated.createAnimatedComponent(Path);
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
  /** Increment to shake the key once. */
  failTick?: number;
  /** The computer is offline: the plate's colours step back. */
  dimmed?: boolean;
  /** Delay before the colours return when the computer does, for a wave across the deck. */
  wave?: number;
  selected?: boolean;
  /** Picked up while being dragged. */
  lifted?: boolean;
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

export const Keycap = memo(function Keycap(props: KeycapProps) {
  const {
    width,
    height,
    tone,
    label,
    sublegend,
    sublegendCode,
    icon,
    centerLegend,
    face,
    foot,
    state,
    failTick = 0,
    dimmed,
    wave = 0,
    selected,
    lifted,
    onPress,
    onLongPress,
    onMenu,
    silent,
  } = props;
  const cw = useColorway();
  const reduce = useReducedMotion();
  const m = keyMetrics(width, height, !!sublegend || !!foot);
  // Text grows with the system font size; the label is fitted in unscaled units, so its room shrinks to match.
  const { fontScale } = useWindowDimensions();
  const faceLayout = useMemo(
    () => layoutKeyFace(label, faceRoom(m, icon, fontScale)),
    // The metrics follow from the key's box.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [label, m.w, m.capH, icon.kind, fontScale],
  );
  const fitted = faceLayout.label;

  const press = useSharedValue(0);
  const hover = useSharedValue(0);
  const flat = useSharedValue(dimmed ? 1 : 0);
  const shake = useSharedValue(0);
  const nudge = useSharedValue(0);
  const light = useSharedValue(0);
  const flash = useSharedValue(0);
  const ring = useSharedValue(selected ? 1 : 0);
  const drag = useSharedValue(lifted ? 1 : 0);

  const prevState = useRef(state);
  // Layers that are invisible at rest exist only while they show, which keeps a deck light.
  const offLayer = useTransientLayer(!!dimmed);
  const lightLayer = useTransientLayer(state === 'ok' || state === 'fail');
  const ringLayer = useTransientLayer(!!selected);
  const [flashing, setFlashing] = useState(false);
  const hideFlash = useCallback(() => setFlashing(false), []);
  // How the last run went, kept while its dot fades.
  const lastResult = useRef<'ok' | 'fail'>('ok');
  if (state === 'ok' || state === 'fail') lastResult.current = state;

  // Shared values start at their props' values, so a first run with nothing to animate is skipped:
  // a page mounting dozens of keys shouldn't start animations that go nowhere.
  const firstRun = useRef(true);

  useEffect(() => {
    if (failTick <= 0) return;
    setFlashing(true);
    flash.value = withSequence(
      withTiming(1, { duration: 60 }),
      withTiming(0, { duration: 520 }, (finished) => {
        if (finished) scheduleOnRN(hideFlash);
      }),
    );
    if (!reduce) {
      shake.value = withSequence(
        withTiming(-5, { duration: 40 }),
        withRepeat(withTiming(4, { duration: 60 }), 3, true),
        withSpring(0, springs.snappy),
      );
    }
  }, [failTick, reduce, shake, flash, hideFlash]);

  const hideLight = lightLayer.hide;
  useEffect(() => {
    const was = prevState.current;
    prevState.current = state;
    if (state === 'ok' || state === 'fail') {
      light.value = withTiming(1, timings.fade);
      if (state === 'ok' && was !== 'ok' && !reduce) nudge.value = withSequence(withTiming(1, timings.press), withSpring(0, springs.pressOut));
    } else if (!firstRun.current) {
      light.value = withTiming(0, { duration: 320 }, (finished) => {
        if (finished) scheduleOnRN(hideLight);
      });
    }
  }, [state, reduce, light, nudge, hideLight]);

  const hideRing = ringLayer.hide;
  useEffect(() => {
    if (firstRun.current) return;
    ring.value = withTiming(selected ? 1 : 0, timings.fade, (finished) => {
      if (finished) scheduleOnRN(hideRing);
    });
  }, [selected, ring, hideRing]);
  useEffect(() => {
    if (firstRun.current) return;
    drag.value = withSpring(lifted ? 1 : 0, springs.arrive);
  }, [lifted, drag]);
  const showColours = offLayer.hide;
  useEffect(() => {
    if (firstRun.current) return;
    if (dimmed) {
      flat.value = withTiming(1, { duration: 200, easing: Easing.out(Easing.quad) });
      return;
    }
    const done = (finished?: boolean) => {
      'worklet';
      if (finished) scheduleOnRN(showColours);
    };
    flat.value = reduce ? withTiming(0, timings.fade, done) : withDelay(wave, withSpring(0, springs.pressOut, done));
    // `wave` only matters at the moment the computer returns.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dimmed, reduce, flat, showColours]);
  useEffect(() => {
    firstRun.current = false;
  }, []);

  const keyStyle = useAnimatedStyle(() => ({ transform: [{ translateX: shake.value }] }));
  const plateStyle = useAnimatedStyle(() => ({ transform: [{ translateY: Math.max(press.value, nudge.value * 0.6) }] }));
  const shade = useAnimatedStyle(() => ({ opacity: Math.max(press.value * 0.09, hover.value * 0.045) }));
  const lift = useAnimatedStyle(() => ({ opacity: drag.value }));

  const interactive = !!onPress || !!onLongPress;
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
  const desk = ON_WEB && interactive ? deskProps({ hover: (on) => (hover.value = withTiming(on ? 1 : 0, timings.fade)), down, up, onPress, onMenu }) : null;

  const ink = dimmed ? cw.textFaint : tone.ink;
  const sub = dimmed ? cw.textFaint : tone.sub;
  const inner = { left: m.pad, right: m.pad, top: m.pad, bottom: m.footH + bottomPad(m) };

  const body = (
    <Animated.View
      style={[{ width: m.boxW, height: m.boxH }, keyStyle]}
      accessible={interactive}
      accessibilityRole={interactive ? 'button' : undefined}
      accessibilityLabel={props.accessibilityLabel ?? [label, sublegend].filter(Boolean).join(', ')}
      accessibilityHint={props.accessibilityHint}
      accessibilityState={{ selected: !!selected, busy: state === 'run' }}
      // The browser reads only this name of it.
      aria-busy={state === 'run'}
      {...desk}
    >
      {lifted ? (
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, lift]}>
          <Frame strip={MENU_FRAME} />
        </Animated.View>
      ) : null}

      <Animated.View pointerEvents="none" style={[{ position: 'absolute', left: 0, top: 0, width: m.w, height: m.faceH }, plateStyle]}>
        <Plate fill={tone.fill} line={tone.line} />
        {interactive ? <Animated.View style={[StyleSheet.absoluteFill, styles.shade, { backgroundColor: cw.text }, shade]} /> : null}
        {offLayer.shown ? (
          <FadeLayer opacity={flat}>
            <Plate fill={offFill(cw.soft)} line={cw.lineQuiet} />
          </FadeLayer>
        ) : null}
        {flashing ? (
          <FadeLayer opacity={flash}>
            <Plate fill={cw.dangerTint} line={cw.danger} />
          </FadeLayer>
        ) : null}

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
          <View style={[styles.abs, styles.foot, { left: m.pad, right: m.pad, height: m.footH, bottom: Math.round(m.pad * 0.35) }]}>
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

        {lightLayer.shown ? (
          <View style={{ position: 'absolute', top: m.pad, right: m.pad }}>
            <FadeBox opacity={light}>
              <Dot size={m.dot} color={lastResult.current === 'fail' ? cw.danger : cw.ok} />
            </FadeBox>
          </View>
        ) : null}
        {state === 'run' ? <RunLine w={m.w} h={m.faceH} color={cw.link} still={reduce} /> : null}
      </Animated.View>

      {ringLayer.shown ? (
        <FadeLayer opacity={ring}>
          <Outline color={cw.pen} gap={3} width={1.5} />
        </FadeLayer>
      ) : null}
    </Animated.View>
  );

  if (!interactive) return body;
  return <GestureDetector gesture={gesture}>{body}</GestureDetector>;
});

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

/** An offline key keeps a breath of its own colour under the paper laid over it. */
export function offFill(soft: string): string {
  return `${soft}A6`;
}

/**
 * Mount state for a layer that shows while `on` and fades out after: it stays mounted until
 * its exit animation calls `hide`.
 */
function useTransientLayer(on: boolean) {
  const [lingering, setLingering] = useState(on);
  if (on && !lingering) setLingering(true);
  const onRef = useRef(on);
  onRef.current = on;
  const hide = useCallback(() => {
    if (!onRef.current) setLingering(false);
  }, []);
  return { shown: on || lingering, hide };
}

/** Fills its parent and fades with `opacity`; the animated style exists only while it's mounted. */
function FadeLayer({ opacity, children }: { opacity: SharedValue<number>; children: ReactNode }) {
  const style = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return (
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, style]}>
      {children}
    </Animated.View>
  );
}

/** The same around something with a size of its own. */
function FadeBox({ opacity, children }: { opacity: SharedValue<number>; children: ReactNode }) {
  const style = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return <Animated.View style={style}>{children}</Animated.View>;
}

/** Thickness of the line that walks around a running key, and the share of the way it covers. */
const RUN_LINE = 2;
const RUN_SHARE = 0.24;
/** Once around takes this long, whatever the key's size. */
const RUN_MS = 1700;

/** A thin line walking around the key while its command runs; all the way round when motion is reduced. */
function RunLine({ w, h, color, still }: { w: number; h: number; color: string; still: boolean }) {
  const way = 2 * (w + h - 2 * RUN_LINE);
  const offset = useSharedValue(0);
  useEffect(() => {
    if (still) return;
    offset.value = 0;
    offset.value = withRepeat(withTiming(-way, { duration: RUN_MS, easing: Easing.linear }), -1, false);
  }, [still, way, offset]);
  const animatedProps = useAnimatedProps(() => ({ strokeDashoffset: offset.value }));
  const a = RUN_LINE / 2;
  return (
    <Svg width={w} height={h} style={StyleSheet.absoluteFill} pointerEvents="none">
      <AnimatedPath
        d={`M${a} ${a}H${w - a}V${h - a}H${a}Z`}
        stroke={color}
        strokeWidth={RUN_LINE}
        strokeDasharray={still ? undefined : [way * RUN_SHARE, way * (1 - RUN_SHARE)]}
        fill="none"
        animatedProps={animatedProps}
      />
    </Svg>
  );
}

const styles = StyleSheet.create({
  abs: { position: 'absolute' },
  shade: { borderRadius: RADIUS },
  center: { alignItems: 'center', justifyContent: 'center' },
  apart: { justifyContent: 'space-between' },
  foot: { justifyContent: 'center' },
  faded: { opacity: 0.55 },
});
