/** Pieces the authenticator flows share: check-code digits, notices, phrase words and fields. */
import * as ScreenCapture from 'expo-screen-capture';
import { Children, type ReactNode, type Ref, useEffect, useId, useState } from 'react';
import { Platform, TextInput, type TextInputInstance, type TextInputProps, View } from 'react-native';

import { useClock } from '../../lib/clock';
import { haptics } from '../../lib/haptics';
import { FieldFace, GhostButton, TOUCH, useFieldText } from '../../ui/controls';
import { Glyph, type GlyphName } from '../../ui/Icon';
import { Well } from '../../ui/Panel';
import { SecureSheet } from '../../ui/SecureSheet';
import { Sheet } from '../../ui/Sheet';
import { Text } from '../../ui/Text';
import { useColorway, useScreen } from '../../ui/theme';
import { Plate } from '../../ui/paper';
import { fonts } from '../../theme/type';
import { useSurfaceVisible } from '../../auth/surfaceVisibility';

const SECOND = 1000;

/** Seconds until `at`; never below zero. */
function secondsUntil(at: number | null): number {
  return at === null ? 0 : Math.max(0, Math.ceil((at - Date.now()) / SECOND));
}

/** Whether `at` has passed. It is looked at every second, and the screen is drawn anew only when it has. */
export function useOver(at: number | null): boolean {
  return useClock(at !== null, () => secondsUntil(at) === 0);
}

/** Words that count down to `at`. They write themselves anew each second; the sheet around them stays as it is. */
export function TimeLeft({ at, words = formatClock }: { at: number | null; words?: (seconds: number) => string }) {
  return useClock(at !== null, () => words(secondsUntil(at)));
}

/** 272 -> "4:32". */
export function formatClock(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** The engine rejects with plain sentences; anything else gets the fallback. */
export function plainError(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * Blocks screenshots and screen recording while mounted (iOS and Android; browsers can't). Each
 * mount uses its own key so two blocked screens don't release each other.
 *
 * On Android the block covers the app's window only, not one of React Native's Modals; the app has
 * none on a phone (ui/layers.tsx). A sheet with a secret is a SecureSheet (FlowSheet with `secure`),
 * which blocks capture before it shows anything. This hook is for pages.
 */
export function useBlockScreenCapture(active = true): void {
  const key = `authdeck-secret-${useId()}`;
  useEffect(() => {
    if (!active || Platform.OS === 'web') return;
    ScreenCapture.preventScreenCaptureAsync(key).catch((e: unknown) => {
      console.warn('Could not block screenshots on a screen with a secret:', e);
    });
    return () => {
      ScreenCapture.allowScreenCaptureAsync(key).catch((e: unknown) => {
        console.warn('Could not allow screenshots again after a screen with a secret:', e);
      });
    };
  }, [active, key]);
}

/** What a flow shows at one step: a single sheet whose content changes as the flow moves on. */
export interface FlowView {
  title: string;
  subtitle?: ReactNode;
  body: ReactNode;
  /** Pinned under the scrolling body: the step's actions. */
  footer?: ReactNode;
  onClose: () => void;
}

/**
 * The sheet a flow is drawn in. `secure` for any flow that shows or takes a secret (the recovery
 * phrase): it is then drawn in the app's window with capture blocked (SecureSheet).
 */
export function FlowSheet({ view, maxWidth = 600, secure = false }: { view: FlowView; maxWidth?: number; secure?: boolean }) {
  const visible = useSurfaceVisible();
  const SheetKind = secure ? SecureSheet : Sheet;
  return (
    <SheetKind visible={visible} onClose={view.onClose} title={view.title} subtitle={view.subtitle} maxWidth={maxWidth} footer={view.footer}>
      {view.body}
    </SheetKind>
  );
}

/** Six digits, each on its own plate, split 3 + 3, as both devices show them. */
export function CheckCode({ code, large }: { code: string; large?: boolean }) {
  const cw = useColorway();
  const { compact } = useScreen();
  const big = large && !compact;
  const cell = big ? { width: 60, height: 76, font: 38 } : { width: 42, height: 56, font: 28 };
  const digits = code.split('');
  const half = Math.ceil(digits.length / 2);
  const spoken = `Check code ${digits.slice(0, half).join(' ')}, ${digits.slice(half).join(' ')}`;
  return (
    <View
      accessible
      accessibilityRole="text"
      accessibilityLabel={spoken}
      style={{ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: big ? 8 : 6, paddingVertical: 8 }}
    >
      {digits.map((d, i) => (
        <View key={i} style={{ flexDirection: 'row', gap: big ? 8 : 6 }}>
          {i === half ? <View style={{ width: big ? 16 : 12 }} /> : null}
          <View style={{ width: cell.width, height: cell.height, alignItems: 'center', justifyContent: 'center' }}>
            <Plate fill={cw.card} line={cw.lineStrong} />
            <Text style={{ fontFamily: fonts.mono.regular, fontSize: cell.font, lineHeight: cell.font * 1.2, color: cw.text }}>{d}</Text>
          </View>
        </View>
      ))}
    </View>
  );
}

/** A tinted box with an icon: warnings and notes the user should not miss. */
export function Notice({ tone = 'warn', icon, children }: { tone?: 'warn' | 'danger' | 'ok' | 'info'; icon?: GlyphName; children: ReactNode }) {
  const cw = useColorway();
  const color = { warn: cw.warn, danger: cw.danger, ok: cw.ok, info: cw.textDim }[tone];
  const fill = { warn: cw.warnTint, danger: cw.dangerTint, ok: cw.okTint, info: cw.soft }[tone];
  const glyph = icon ?? (tone === 'ok' ? 'check' : tone === 'info' ? 'info' : 'triangle-exclamation-point');
  return (
    <View
      accessibilityRole={tone === 'danger' ? 'alert' : undefined}
      style={{ flexDirection: 'row', gap: 12, paddingHorizontal: 14, paddingVertical: 12 }}
    >
      <Plate fill={fill} line={tone === 'info' ? cw.line : color} />
      <Glyph name={glyph} size={20} color={color} />
      <View style={{ flex: 1, gap: 4, paddingTop: 1 }}>{isPlainText(children) ? <Text variant="label">{children}</Text> : children}</View>
    </View>
  );
}

/** Strings and numbers (also several, as `{name} isn't…` makes) are set as one label. */
function isPlainText(children: ReactNode): boolean {
  return Children.toArray(children).every((c) => typeof c === 'string' || typeof c === 'number');
}

/** The 12 words in two columns, numbered down the left column first, as written on paper. */
export function PhraseWords({ words }: { words: string[] }) {
  const cw = useColorway();
  const half = Math.ceil(words.length / 2);
  const columns = [words.slice(0, half), words.slice(half)];
  return (
    <Well style={{ flexDirection: 'row', gap: 12, padding: 14 }}>
      {columns.map((column, c) => (
        <View key={c} style={{ flex: 1, gap: 10 }} accessibilityRole="list">
          {column.map((word, i) => {
            const n = c * half + i + 1;
            return (
              <View
                key={n}
                accessible
                accessibilityLabel={`Word ${n}: ${word}`}
                style={{ flexDirection: 'row', alignItems: 'baseline', gap: 10, paddingHorizontal: 10, paddingVertical: 8 }}
              >
                <Plate fill={cw.card} line={cw.lineQuiet} />
                <Text variant="caption" tone="faint" weight="medium" style={{ width: 20, textAlign: 'right' }}>
                  {n}
                </Text>
                <Text weight="medium" selectable={false} style={{ fontSize: 16 }}>
                  {word}
                </Text>
              </View>
            );
          })}
        </View>
      ))}
    </Well>
  );
}

/** A numbered field for one phrase word, red when the word is wrong or unknown. */
export function WordField({ number, flagged, ref, ...input }: TextInputProps & { number: number; flagged: boolean; ref?: Ref<TextInputInstance> }) {
  const cw = useColorway();
  const { compact } = useScreen();
  const [focused, setFocused] = useState(false);
  const text = useFieldText();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: compact ? TOUCH : 48 }}>
      <FieldFace focused={focused} wrong={flagged} />
      <Text variant="caption" tone="faint" weight="medium" style={{ width: 34, textAlign: 'right' }}>
        {number}
      </Text>
      <TextInput
        ref={ref}
        placeholderTextColor={cw.textFaint}
        selectionColor={cw.ring}
        keyboardAppearance={cw.dark ? 'dark' : 'light'}
        accessibilityLabel={`Word ${number}`}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        spellCheck={false}
        importantForAutofill="no"
        // Gboard still suggests (and learns) words unless the field is a password-type field.
        keyboardType={Platform.OS === 'android' ? 'visible-password' : 'default'}
        {...input}
        onFocus={(e) => {
          setFocused(true);
          input.onFocus?.(e);
        }}
        onBlur={(e) => {
          setFocused(false);
          input.onBlur?.(e);
        }}
        style={[
          text,
          {
            flex: 1,
            minWidth: 0,
            alignSelf: 'stretch',
            color: flagged ? cw.danger : cw.text,
            paddingLeft: 10,
            paddingRight: 12,
            fontFamily: fonts.sans.regular,
          },
        ]}
      />
    </View>
  );
}

/** Words from the list that match what is being typed; tapping one fills the field. */
export function Suggestions({ words, onPick }: { words: string[]; onPick: (word: string) => void }) {
  if (words.length === 0) return null;
  return (
    <View accessibilityLabel="Suggested words" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
      {words.map((w) => (
        <GhostButton
          key={w}
          small
          label={w}
          onPress={() => {
            haptics.tick();
            onPick(w);
          }}
        />
      ))}
    </View>
  );
}
