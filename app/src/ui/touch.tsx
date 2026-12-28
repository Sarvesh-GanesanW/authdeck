/**
 * What a finger presses: a place on the page (Touch), or a flat plate with a line (TouchPlate).
 *
 * On Android both are the button of the system: it shades in the next picture, also while the app is busy
 * with something else, and nothing is drawn anew for it. An iPhone and a browser keep React Native's
 * Pressable with a shade that moves on the UI thread: the system's button tells VoiceOver less, and in a
 * window there are a mouse and a keyboard as well. A plate moves one point down there.
 */
import type { ReactNode } from 'react';
import { type LayoutChangeEvent, Platform, Pressable, type StyleProp, StyleSheet, View, type ViewStyle } from 'react-native';
import { Touchable } from 'react-native-gesture-handler';
import Animated, { interpolate, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

import { LONG_PRESS_MS, timings } from '../theme/motion';
import { LINE, Plate, RADIUS } from './paper';
import { useColorway } from './theme';

/** Buttons are those of the system. */
export const NATIVE_TOUCH = Platform.OS === 'android';

export type Role = 'button' | 'radio' | 'switch' | 'link' | 'tab' | 'checkbox' | 'menuitem';

interface Shared {
  onPress?: () => void;
  onLongPress?: () => void;
  onPressIn?: () => void;
  onLayout?: (e: LayoutChangeEvent) => void;
  disabled?: boolean;
  hitSlop?: number;
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  accessibilityRole?: Role;
  accessibilityState?: { selected?: boolean; checked?: boolean; disabled?: boolean; busy?: boolean };
}

export interface TouchProps extends Shared {
  /** How much ink lies over it while it is pressed. A mouse over it lays on half as much. */
  shade?: number;
  /** How clear it stays while it is pressed. */
  dim?: number;
  /** How clear it is when it can't be pressed. */
  off?: number;
}

export interface TouchPlateProps extends Shared {
  fill: string;
  line: string;
  /** Lays out what lies on the plate; `style` sizes it. */
  contentStyle?: StyleProp<ViewStyle>;
}

/** Ink over what is pressed. */
export const PRESS_SHADE = 0.09;

/** The shade is there at once and goes softly. */
const TIMES = { in: 0, out: 160 };
const ACTIONS = [{ name: 'activate' }];
const yes = () => true;

/**
 * What a system button needs besides its look. A switch or a voice that steers the phone presses it by the
 * action "activate". And it answers for its touch, or a list around it takes the press for one on empty
 * ground and closes the keyboard.
 */
export function buttonProps({ onPress, onLongPress, disabled }: Pick<Shared, 'onPress' | 'onLongPress' | 'disabled'>) {
  return {
    accessible: true,
    disabled: !!disabled,
    onPress,
    onLongPress,
    delayLongPress: LONG_PRESS_MS,
    animationDuration: TIMES,
    onStartShouldSetResponder: disabled ? undefined : yes,
    accessibilityActions: disabled || !onPress ? undefined : ACTIONS,
    onAccessibilityAction: onPress,
  };
}

function NativeTouch({ onPress, onLongPress, onPressIn, disabled, style, children, shade = PRESS_SHADE, dim = 1, off = 0.5, accessibilityState, ...rest }: TouchProps) {
  const cw = useColorway();
  return (
    <Touchable
      {...rest}
      {...buttonProps({ onPress, onLongPress, disabled })}
      accessibilityState={{ disabled, ...accessibilityState }}
      onPressIn={onPressIn}
      underlayColor={cw.text}
      activeUnderlayOpacity={shade}
      activeOpacity={disabled ? 1 : dim}
      style={[styles.round, style, disabled ? { opacity: off } : null]}
    >
      {children}
    </Touchable>
  );
}

function NativePlate({ onPress, onLongPress, onPressIn, disabled, style, contentStyle, children, fill, line, accessibilityState, ...rest }: TouchPlateProps) {
  const cw = useColorway();
  return (
    <Touchable
      {...rest}
      {...buttonProps({ onPress, onLongPress, disabled })}
      accessibilityState={{ disabled, ...accessibilityState }}
      onPressIn={onPressIn}
      underlayColor={cw.text}
      activeUnderlayOpacity={PRESS_SHADE}
      style={[styles.plate, { backgroundColor: fill, borderColor: line }, style]}
    >
      <View style={[styles.onPlate, contentStyle]}>{children}</View>
    </Touchable>
  );
}

/** The same state under the names the browser reads; it passes over `accessibilityState`. */
function ariaState(state?: Shared['accessibilityState']) {
  return { 'aria-selected': state?.selected, 'aria-checked': state?.checked, 'aria-busy': state?.busy };
}

/** How far something is pressed (0 to 1), and its shade: half under a mouse, all of it while pressed. */
function useShade(most: number) {
  const press = useSharedValue(0);
  const hover = useSharedValue(0);
  const shade = useAnimatedStyle(() => ({ opacity: most * Math.max(press.value, hover.value / 2) }));
  return {
    press,
    shade,
    hears: (onPressIn?: () => void) => ({
      onHoverIn: () => {
        hover.value = withTiming(1, timings.fade);
      },
      onHoverOut: () => {
        hover.value = withTiming(0, timings.fade);
      },
      onPressIn: () => {
        press.value = withTiming(1, timings.press);
        onPressIn?.();
      },
      onPressOut: () => {
        press.value = withTiming(0, timings.fade);
      },
    }),
  };
}

function Shade({ shade }: { shade: ReturnType<typeof useShade>['shade'] }) {
  const cw = useColorway();
  return <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.round, { backgroundColor: cw.text }, shade]} />;
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

function PlainTouch({ onPressIn, disabled, style, children, shade: most = PRESS_SHADE, dim = 1, off = 0.5, accessibilityState, ...rest }: TouchProps) {
  const { press, shade, hears } = useShade(most);
  const atRest = disabled ? off : 1;
  const clear = useAnimatedStyle(() => ({ opacity: atRest * interpolate(press.value, [0, 1], [1, dim]) }));
  return (
    <AnimatedPressable
      {...rest}
      disabled={disabled}
      delayLongPress={LONG_PRESS_MS}
      {...hears(onPressIn)}
      accessibilityState={{ disabled, ...accessibilityState }}
      {...ariaState(accessibilityState)}
      style={[styles.round, style, clear]}
    >
      {most > 0 ? <Shade shade={shade} /> : null}
      {children}
    </AnimatedPressable>
  );
}

function PlainPlate({ onPressIn, disabled, style, contentStyle, children, fill, line, accessibilityState, ...rest }: TouchPlateProps) {
  const { press, shade, hears } = useShade(PRESS_SHADE);
  const travel = useAnimatedStyle(() => ({ transform: [{ translateY: press.value }] }));
  return (
    <Pressable
      {...rest}
      disabled={disabled}
      delayLongPress={LONG_PRESS_MS}
      {...hears(onPressIn)}
      accessibilityState={{ disabled, ...accessibilityState }}
      {...ariaState(accessibilityState)}
      style={style}
    >
      <Animated.View style={[styles.grow, travel]}>
        <Plate fill={fill} line={line} />
        <Shade shade={shade} />
        <View style={[styles.grow, contentStyle]}>{children}</View>
      </Animated.View>
    </Pressable>
  );
}

export const Touch = NATIVE_TOUCH ? NativeTouch : PlainTouch;
export const TouchPlate = NATIVE_TOUCH ? NativePlate : PlainPlate;

const styles = StyleSheet.create({
  round: { borderRadius: RADIUS },
  plate: { borderRadius: RADIUS, borderWidth: LINE },
  grow: { flexGrow: 1 },
  // The line is part of the plate here, and takes no room from what lies on it.
  onPlate: { flexGrow: 1, margin: -LINE },
});
