/**
 * The movement of all countdowns on the deck, on the UI thread: the ring that empties, the seconds that
 * go by and the code that makes room for the next one. A page of codes would otherwise be drawn anew by
 * React every second, on a slow phone for a tenth of it.
 *
 * It reads the phone's clock, so it is right after a pause too. Nearly every account has a period of
 * thirty seconds: the movement for that one is made once and shared by every key (CountdownMoves).
 */
import { createContext, type ReactNode, useContext, useEffect, useLayoutEffect, useMemo } from 'react';
import { PixelRatio, StyleSheet, Text as RNText, View } from 'react-native';
import Animated, {
  type SharedValue,
  makeMutable,
  useAnimatedReaction,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnUI } from 'react-native-worklets';

import type { AccountView } from '../../auth/contract';
import { useVaultPart } from '../../auth/useVault';
import type { DeckKey } from '../../state/model';
import { type FadeStyle, timings } from '../../theme/motion';
import { fonts } from '../../theme/type';
import { carry } from '../../ui/layers';
import { usePageCovered } from '../../ui/Page';
import { useScreen } from '../../ui/theme';
import { WARN_SECONDS } from './otpClock';
import { beatOf, changes, codeShown, secondRows, secondsGone, untilNext, usedShare } from './otpTime';
import { PageShown } from './pageSeen';
import { STEP_MS, useRing } from './ring';

/** The moment every countdown is drawn for, in ms. */
const beat = makeMutable(0);
/** The periods of the codes on screen. */
const periods = makeMutable<number[]>([]);
const changing = makeMutable(false);

/** One look at the clock. While a code changes it looks again with every picture; otherwise the phone rests until the next step. */
function look() {
  'worklet';
  const now = Date.now();
  beat.value = beatOf(now, periods.value, STEP_MS);
  if (changing.value || !changes(now, periods.value)) return;
  changing.value = true;
  const again = () => {
    const at = Date.now();
    beat.value = beatOf(at, periods.value, STEP_MS);
    if (changes(at, periods.value)) requestAnimationFrame(again);
    else changing.value = false;
  };
  requestAnimationFrame(again);
}

/** How many countdowns on screen have which period. The clock runs while there are any. */
const followed = new Map<number, number>();
let timer: ReturnType<typeof setTimeout> | null = null;

function wait(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  if (followed.size === 0) return;
  timer = setTimeout(
    () => {
      scheduleOnUI(look);
      wait();
    },
    // A moment past it, so that it has surely come.
    untilNext(Date.now(), [...followed.keys()], STEP_MS) + 2,
  );
}

function tell(): void {
  scheduleOnUI(
    (list: number[]) => {
      'worklet';
      periods.value = list;
      look();
    },
    [...followed.keys()],
  );
  wait();
}

function follow(period: number): () => void {
  const before = followed.get(period) ?? 0;
  followed.set(period, before + 1);
  if (before === 0) tell();
  return () => {
    const left = (followed.get(period) ?? 1) - 1;
    if (left > 0) {
      followed.set(period, left);
      return;
    }
    followed.delete(period);
    tell();
  };
}

/** Keeps the clock going for the codes on a page while that page is on screen. It draws nothing. */
export function PageClock({ slots }: { slots: readonly (DeckKey | null)[] }) {
  const covered = usePageCovered();
  const seen = useContext(PageShown) && !covered;
  const shown = useVaultPart((v) => (v.status === 'open' ? periodsOf(slots, v.accounts) : ''));
  useClockFor(seen ? shown : '');
  return null;
}

/** Keeps the clock going for codes with these periods: seconds, with a space between them. */
function useClockFor(shown: string): void {
  useEffect(() => {
    if (!shown) return;
    const stops = shown.split(' ').map((period) => follow(Number(period)));
    return () => stops.forEach((stop) => stop());
  }, [shown]);
}

/** The periods of the accounts whose codes are on a page, as one word that stays the same while they do. */
function periodsOf(slots: readonly (DeckKey | null)[], accounts: AccountView[]): string {
  const ids = new Set(slots.map((k) => k?.otp?.accountId));
  return [...new Set(accounts.filter((a) => a.period > 0 && ids.has(a.id)).map((a) => a.period))].join(' ');
}

/** Height of a row of the seconds at the normal text size, whatever the size of its letters. */
const ROW = 16;

/** The height of a row at this text size, in whole pixels: a phone rounds the height of a line up to them, and thirty rows would add it up. */
function rowHeight(fontScale: number): number {
  const px = PixelRatio.get();
  return Math.ceil(ROW * fontScale * px - 0.01) / px;
}

function useMoves(period: number, open: SharedValue<number> | null) {
  const still = useReducedMotion();
  const { fontScale } = useScreen();
  const row = rowHeight(fontScale);
  const ring = useRing(beat, period);
  const seconds = useAnimatedStyle(() => ({ transform: [{ translateY: -row * secondsGone(beat.value, period) }] }));
  const code = useAnimatedStyle(() => ({ opacity: (open ? open.value : 1) * codeShown(beat.value, period, still) }));
  return useMemo(() => ({ ring, seconds, code }), [ring, seconds, code]);
}

type Moves = ReturnType<typeof useMoves>;

const USUAL_PERIOD = 30;

/** Carried along: the menu and the editor of a key show the key as well. */
const Usual = carry(createContext<{ moves: Moves; open: SharedValue<number>; opening: FadeStyle } | null>(null));

/** Around the deck. While its pages slide (`pos`) the countdowns of a page that comes in are right from its first bit on. */
export function CountdownMoves({ pos, children }: { pos: SharedValue<number>; children: ReactNode }) {
  const isOpen = useVaultPart((v) => v.status === 'open');
  // Codes come softly when the vault opens. They go at once when it locks, and wait unseen for the next time.
  const open = useSharedValue(isOpen ? 1 : 0);
  useLayoutEffect(() => {
    open.value = isOpen ? withTiming(1, timings.come) : 0;
  }, [isOpen, open]);
  const opening = useAnimatedStyle(() => ({ opacity: open.value }));
  const moves = useMoves(USUAL_PERIOD, open);
  useAnimatedReaction(
    () => pos.value,
    () => {
      beat.value = beatOf(Date.now(), periods.value, STEP_MS);
    },
  );
  const usual = useMemo(() => ({ moves, open, opening }), [moves, open, opening]);
  return <Usual.Provider value={usual}>{children}</Usual.Provider>;
}

/** Gives the movement for a period to what is drawn with it. */
export function Moving({ period, children }: { period: number; children: (moves: Moves) => ReactNode }) {
  const usual = useContext(Usual);
  if (usual && period === USUAL_PERIOD) return children(usual.moves);
  return (
    <Own key={period} period={period} open={usual?.open ?? null}>
      {children}
    </Own>
  );
}

function Own({ period, open, children }: { period: number; open: SharedValue<number> | null; children: (moves: Moves) => ReactNode }) {
  return children(useMoves(period, open));
}

/** A code by itself, away from the deck: how it makes room for the next one, and a bar that gets shorter until then. */
export function useOwnCountdown(period: number) {
  useClockFor(String(period));
  const still = useReducedMotion();
  const { code } = useMoves(period, null);
  const bar = useAnimatedStyle(() => ({ transform: [{ scaleX: 1 - usedShare(beat.value, period, still) }] }));
  return { code, bar };
}

/** Around what appears with the codes when the vault opens. */
export function Opening({ children }: { children: ReactNode }) {
  return <Animated.View style={useContext(Usual)?.opening}>{children}</Animated.View>;
}

/** A longer countdown than this is written anew each second: its numbers don't fit a strip. */
export const MOST_ROWS = 120;

/** The seconds left: all of them one under the other, of which one shows. The last ones have the warning's colour from the start. */
export function Seconds({ style, period, size, height, color, warn }: { style: Moves['seconds']; period: number; size: number; height: number; color: string; warn: string }) {
  const { fontScale } = useScreen();
  const row = rowHeight(fontScale);
  const shown = height * fontScale;
  const rows = useMemo(() => secondRows(period), [period]);
  const calm = rows.slice(0, -WARN_SECONDS);
  return (
    // Only for the eye: how many are left is said by what this stands in.
    <View aria-hidden style={[styles.window, { height: shown }]}>
      {/* As high as all its rows: a text is never laid out higher than what it stands in. */}
      <Animated.View style={[{ height: row * rows.length, marginTop: (shown - row) / 2 }, style]}>
        <RNText
          // The rows are as high as `row` says, so they grow with the text size here and not by themselves.
          allowFontScaling={false}
          style={[styles.seconds, { fontSize: size * fontScale, lineHeight: row - 0.001, color }]}
        >
          {calm.length > 0 ? `${calm.join('\n')}\n` : ''}
          <RNText style={{ color: warn }}>{rows.slice(-WARN_SECONDS).join('\n')}</RNText>
        </RNText>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  window: { overflow: 'hidden' },
  seconds: { fontFamily: fonts.sans.regular, fontVariant: ['tabular-nums'] },
});
