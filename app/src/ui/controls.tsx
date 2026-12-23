/**
 * Shared controls: flat plates with a thin line. The main button of a view is filled; the others are
 * card with a line. A mouse over a control shades it a little, a press shades it more and moves it one
 * point down; nothing else moves.
 */
import { type ReactNode, useEffect, useState } from 'react';
import { Pressable, type StyleProp, StyleSheet, TextInput, type TextInputProps, View, type ViewStyle } from 'react-native';
import Animated, { interpolate, interpolateColor, useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';

import { IN_DECK } from '../platform/deviceNoun';
import { haptics } from '../lib/haptics';
import { sounds } from '../lib/sounds';
import { CAP_COLORS, type CapColor, type PlateTone } from '../theme/colorways';
import { springs, timings } from '../theme/motion';
import { fonts } from '../theme/type';
import { Glyph, type GlyphName } from './Icon';
import { Outline, Plate, RADIUS } from './paper';
import { Text } from './Text';
import { ON_WEB, useFirstFocus } from './keyboard';
import { useColorway } from './theme';

const APressable = Animated.createAnimatedComponent(Pressable);

type Role = 'button' | 'radio' | 'switch' | 'link' | 'tab' | 'checkbox' | 'menuitem';

/** The smallest side of anything pressed with a finger. In the computer deck a mouse presses it. */
export const TOUCH = IN_DECK ? 36 : 44;
/** Height of the main buttons and of fields. */
const BUTTON = IN_DECK ? 40 : 48;
/** Height of a button that belongs to one row. */
const SMALL_BUTTON = IN_DECK ? 32 : TOUCH;

const HOVER_SHADE = 0.045;
const PRESS_SHADE = 0.09;

/** How far a control is pressed (0 to 1) and shaded: a little under a mouse, more while pressed. */
function useShade() {
  const press = useSharedValue(0);
  const hover = useSharedValue(0);
  const shade = useAnimatedStyle(() => ({ opacity: Math.max(press.value * PRESS_SHADE, hover.value * HOVER_SHADE) }));
  return {
    press,
    shade,
    hovers: {
      onHoverIn: () => {
        hover.value = withTiming(1, timings.fade);
      },
      onHoverOut: () => {
        hover.value = withTiming(0, timings.fade);
      },
    },
  };
}

/** The same state under the names the browser reads; it passes over `accessibilityState`. */
function ariaState(state?: { selected?: boolean; checked?: boolean }, busy?: boolean) {
  return { 'aria-selected': state?.selected, 'aria-checked': state?.checked, 'aria-busy': busy };
}

/** Pressable that steps back a little under the finger, for things without a plate (rows, links, tiles). */
export function Press({
  onPress,
  disabled,
  style,
  children,
  accessibilityLabel,
  accessibilityRole = 'button',
  accessibilityState,
  hitSlop,
}: {
  onPress?: () => void;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
  accessibilityLabel?: string;
  accessibilityRole?: Role;
  accessibilityState?: { selected?: boolean; checked?: boolean; disabled?: boolean };
  hitSlop?: number;
}) {
  const cw = useColorway();
  const { press: p, shade, hovers } = useShade();
  const anim = useAnimatedStyle(() => ({ opacity: interpolate(p.value, [0, 1], [1, 0.6]) }));
  return (
    <APressable
      onPress={onPress}
      disabled={disabled}
      hitSlop={hitSlop}
      {...hovers}
      onPressIn={() => {
        p.value = withTiming(1, timings.press);
      }}
      onPressOut={() => {
        p.value = withTiming(0, timings.fade);
      }}
      accessibilityRole={accessibilityRole}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled, ...accessibilityState }}
      {...ariaState(accessibilityState)}
      style={[style, anim, disabled ? { opacity: 0.5 } : null]}
    >
      {/* A link says so by its line; everything else shades where the mouse rests. */}
      {accessibilityRole === 'link' ? null : (
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: cw.text, borderRadius: RADIUS }, shade]} />
      )}
      {children}
    </APressable>
  );
}

/** A plate you can press. `style` sizes it; `contentStyle` lays out what lies on it. */
export function PressPlate({
  tone,
  onPress,
  disabled,
  busy,
  style,
  contentStyle,
  children,
  accessibilityLabel,
  accessibilityRole = 'button',
  accessibilityState,
  hitSlop,
}: {
  tone: PlateTone;
  onPress?: () => void;
  disabled?: boolean;
  /** Can't be pressed because its work is going on: it keeps its colours. */
  busy?: boolean;
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
  children?: ReactNode;
  accessibilityLabel?: string;
  accessibilityRole?: Role;
  accessibilityState?: { selected?: boolean; checked?: boolean; disabled?: boolean };
  hitSlop?: number;
}) {
  const cw = useColorway();
  const { press: p, shade, hovers } = useShade();
  const travel = useAnimatedStyle(() => ({ transform: [{ translateY: p.value }] }));
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || busy}
      hitSlop={hitSlop}
      {...hovers}
      onPressIn={() => {
        p.value = withTiming(1, timings.press);
        sounds.tick();
      }}
      onPressOut={() => {
        p.value = withTiming(0, timings.fade);
      }}
      accessibilityRole={accessibilityRole}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: disabled || busy, busy, ...accessibilityState }}
      {...ariaState(accessibilityState, busy)}
      style={style}
    >
      <Animated.View style={[{ flexGrow: 1 }, travel]}>
        <Plate fill={disabled ? cw.soft : tone.fill} line={disabled ? cw.lineQuiet : tone.line} />
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: cw.text, borderRadius: RADIUS }, shade]} />
        <View style={[{ flexGrow: 1 }, contentStyle]}>{children}</View>
      </Animated.View>
    </Pressable>
  );
}

/** The words of a button. */
function ButtonText({ children, color, small }: { children: string; color: string; small?: boolean }) {
  return (
    <Text variant={small ? 'label' : 'subhead'} weight="medium" color={color} numberOfLines={1} style={{ flexShrink: 1 }}>
      {children}
    </Text>
  );
}

/** Main action: the one filled button of a view. */
export function PrimaryButton({
  label,
  onPress,
  icon,
  disabled,
  busy,
  grow,
}: {
  label: string;
  onPress: () => void;
  icon?: GlyphName;
  disabled?: boolean;
  busy?: boolean;
  grow?: boolean;
}) {
  const cw = useColorway();
  const tone = cw.primary;
  const color = disabled && !busy ? cw.textFaint : tone.ink;
  return (
    <PressPlate
      tone={tone}
      onPress={onPress}
      disabled={disabled && !busy}
      busy={busy}
      accessibilityLabel={label}
      style={{ height: BUTTON, flexGrow: grow ? 1 : 0 }}
      contentStyle={[styles.row, { paddingHorizontal: 20, gap: 10 }]}
    >
      {icon ? <Glyph name={icon} size={18} color={color} /> : null}
      <ButtonText color={color}>{busy ? `${label}…` : label}</ButtonText>
    </PressPlate>
  );
}

/** Secondary action: a plate with a line. */
export function GhostButton({
  label,
  onPress,
  icon,
  danger,
  disabled,
  grow,
  small,
  accessibilityLabel = label,
}: {
  label: string;
  onPress: () => void;
  icon?: GlyphName;
  danger?: boolean;
  disabled?: boolean;
  grow?: boolean;
  small?: boolean;
  /** Names what it is about too, where several rows have the same button. */
  accessibilityLabel?: string;
}) {
  const cw = useColorway();
  const color = disabled ? cw.textFaint : danger ? cw.danger : cw.text;
  return (
    <PressPlate
      tone={cw.control}
      onPress={onPress}
      disabled={disabled}
      accessibilityLabel={accessibilityLabel}
      style={{ height: small ? SMALL_BUTTON : BUTTON, flexGrow: grow ? 1 : 0, minWidth: TOUCH }}
      contentStyle={[styles.row, { paddingHorizontal: small ? (IN_DECK ? 12 : 14) : 18, gap: 8 }]}
    >
      {icon ? <Glyph name={icon} size={18} color={color} /> : null}
      <ButtonText color={color} small={small}>
        {label}
      </ButtonText>
    </PressPlate>
  );
}

/** A sign to press, without a plate of its own: close, delete, back. */
export function IconButton({
  icon,
  label,
  onPress,
  tint,
  disabled,
}: {
  icon: GlyphName;
  label: string;
  onPress: () => void;
  tint?: string;
  disabled?: boolean;
}) {
  const cw = useColorway();
  const { press: p, shade, hovers } = useShade();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      {...hovers}
      onPressIn={() => {
        p.value = withTiming(1, timings.press);
        sounds.tick();
      }}
      onPressOut={() => {
        p.value = withTiming(0, timings.fade);
      }}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      style={[styles.center, { width: TOUCH, height: TOUCH, borderRadius: RADIUS }]}
    >
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: cw.text, borderRadius: RADIUS }, shade]} />
      <Glyph name={icon} size={IN_DECK ? 18 : 20} color={disabled ? cw.lineQuiet : (tint ?? cw.text)} />
    </Pressable>
  );
}

export function LinkButton({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Press
      onPress={onPress}
      accessibilityRole="link"
      accessibilityLabel={label}
      hitSlop={8}
      style={{ alignSelf: 'flex-start', minHeight: 32, justifyContent: 'center' }}
    >
      <Text variant="label" weight="medium" tone="link" style={{ textDecorationLine: 'underline' }}>
        {label}
      </Text>
    </Press>
  );
}

const SWITCH = IN_DECK ? { width: 36, height: 20, knob: 12, inset: 3 } : { width: 44, height: 24, knob: 16, inset: 3 };
const SWITCH_TRAVEL = SWITCH.width - SWITCH.knob - 2 * SWITCH.inset - 2;

/** A flat rounded track with a round knob that slides across it. */
export function Switch({ value, onChange, label }: { value: boolean; onChange: (v: boolean) => void; label: string }) {
  const cw = useColorway();
  const v = useSharedValue(value ? 1 : 0);
  useEffect(() => {
    v.value = withSpring(value ? 1 : 0, springs.snappy);
  }, [value, v]);
  const track = useAnimatedStyle(() => ({ backgroundColor: interpolateColor(v.value, [0, 1], [cw.card, cw.primary.fill]) }));
  const knob = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(v.value, [0, 1], [cw.textFaint, cw.primary.ink]),
    transform: [{ translateX: v.value * SWITCH_TRAVEL }],
  }));
  return (
    <Pressable
      onPress={() => {
        haptics.tick();
        onChange(!value);
        // After the change, so turning sounds on answers with a click and turning them off is silent.
        sounds.tick();
      }}
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: value }}
      {...ariaState({ checked: value })}
      hitSlop={4}
      style={{ minHeight: TOUCH, minWidth: TOUCH, justifyContent: 'center' }}
    >
      <Animated.View
        style={[{ width: SWITCH.width, height: SWITCH.height, borderRadius: SWITCH.height / 2, borderWidth: 1, borderColor: value ? cw.primary.fill : cw.lineStrong, justifyContent: 'center' }, track]}
      >
        <Animated.View style={[{ marginLeft: SWITCH.inset, width: SWITCH.knob, height: SWITCH.knob, borderRadius: SWITCH.knob / 2 }, knob]} />
      </Animated.View>
    </Pressable>
  );
}

/** A row of choices; the chosen one is tinted and has the full line. */
export function Choice<T extends string>({
  options,
  value,
  onChange,
  label,
  wrap = true,
}: {
  options: { value: T; label: string; icon?: GlyphName }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  wrap?: boolean;
}) {
  const cw = useColorway();
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ flexDirection: 'row', flexWrap: wrap ? 'wrap' : 'nowrap', gap: 8 }}>
      {options.map((o) => {
        const on = o.value === value;
        const color = on ? cw.text : cw.textDim;
        return (
          <PressPlate
            key={o.value}
            tone={on ? { fill: cw.tint, line: cw.lineStrong, ink: cw.text } : { fill: cw.card, line: cw.lineQuiet, ink: cw.textDim }}
            accessibilityRole="radio"
            accessibilityState={{ selected: on, checked: on }}
            accessibilityLabel={o.label}
            onPress={() => {
              if (!on) haptics.tick();
              onChange(o.value);
            }}
            style={{ height: TOUCH, flexShrink: 1 }}
            contentStyle={[styles.row, { paddingHorizontal: 14, gap: 8 }]}
          >
            {o.icon ? <Glyph name={o.icon} size={18} color={color} /> : null}
            <ButtonText color={color} small>
              {o.label}
            </ButtonText>
          </PressPlate>
        );
      })}
    </View>
  );
}

/** How a field looks around what is written in it: a thin line, a clear evergreen ring while writing, red with a mistake. */
export function FieldFace({ focused, wrong, quiet }: { focused?: boolean; wrong?: boolean; quiet?: boolean }) {
  const cw = useColorway();
  const line = wrong ? cw.danger : focused ? cw.ring : quiet ? cw.lineQuiet : cw.lineStrong;
  return <Plate fill={quiet ? cw.soft : cw.card} line={line} width={wrong || focused ? 2 : 1} />;
}

/** Style of the text inside a field, whoever draws it. What people write is set in Geist. */
export function useFieldText() {
  const cw = useColorway();
  return {
    color: cw.text,
    fontFamily: fonts.sans.regular,
    // 16 so a phone's browser doesn't zoom in on the field.
    fontSize: IN_DECK ? 14 : 16,
    // The field draws its own ring.
    outlineWidth: 0,
    // Above the plate it is written on; in the browser a field without this goes under it.
    position: 'relative',
  } as const;
}

/** A text field under its label. */
export function Field({ label, autoFocus = false, focusAgain, ...input }: Omit<TextInputProps, 'ref'> & { label: string; focusAgain?: number }) {
  const field = useFirstFocus(autoFocus, focusAgain);
  const cw = useColorway();
  const text = useFieldText();
  const [focused, setFocused] = useState(false);
  return (
    <View style={{ gap: 7 }}>
      <Text variant="label" tone="dim">
        {label}
      </Text>
      <View>
        <FieldFace focused={focused} quiet={input.editable === false} />
        <TextInput
          ref={field}
          autoFocus={autoFocus && !ON_WEB}
          placeholderTextColor={cw.textFaint}
          selectionColor={cw.ring}
          accessibilityLabel={label}
          autoCorrect={false}
          {...input}
          onFocus={(e) => {
            setFocused(true);
            input.onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            input.onBlur?.(e);
          }}
          style={[{ minHeight: BUTTON, paddingHorizontal: IN_DECK ? 12 : 14, paddingVertical: IN_DECK ? 8 : 10 }, text, input.style]}
        />
      </View>
    </View>
  );
}

/** Key colour picker: five little keys. */
export function CapSwatches({ value, onChange }: { value: CapColor; onChange: (c: CapColor) => void }) {
  const cw = useColorway();
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel="Key colour" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 14, padding: 4 }}>
      {CAP_COLORS.map((c) => {
        const t = cw.caps[c];
        const on = c === value;
        return (
          <View key={c}>
            {on ? <Outline color={cw.pen} gap={4} width={1.5} /> : null}
            <PressPlate
              tone={t}
              accessibilityRole="radio"
              accessibilityLabel={t.name}
              accessibilityState={{ selected: on, checked: on }}
              onPress={() => {
                if (!on) haptics.tick();
                onChange(c);
              }}
              style={{ width: TOUCH, height: TOUCH }}
              contentStyle={styles.center}
            >
              {on ? <Glyph name="check" size={18} color={t.ink} /> : null}
            </PressPlate>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  center: { alignItems: 'center', justifyContent: 'center' },
});
