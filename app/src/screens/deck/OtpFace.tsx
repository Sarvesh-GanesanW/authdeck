/**
 * What a 2FA key shows: the issuer and account on top, the live code large below them, and the time
 * it has left as a thin ring: with its seconds along the bottom of the key or under the code, or alone
 * in the corner of a key too small for that. Small keys
 * drop the icon and the account line and centre the name over the code; the name always stays
 * (see otpLayout).
 *
 * Only the code and the countdown follow the clock, and they are drawn anew twice in a code's life:
 * when it runs out and when the next one comes. The ring and the seconds move by themselves on the
 * UI thread (countdown.tsx).
 */
import { memo, useContext, useMemo } from 'react';
import { View } from 'react-native';
import Animated from 'react-native-reanimated';

import { useVaultPart } from '../../auth/useVault';
import { useSecond } from '../../lib/clock';
import { formatOtpCode } from '../../lib/describe';
import { useScreenReader } from '../../lib/screenReader';
import type { DeckKey, KeyIcon } from '../../state/model';
import type { CapTone } from '../../theme/colorways';
import { fonts } from '../../theme/type';
import { Glyph, KeyIconView } from '../../ui/Icon';
import { keyMetrics } from '../../ui/keySize';
import { Text } from '../../ui/Text';
import { useColorway, useScreen } from '../../ui/theme';
import { MOST_ROWS, Moving, Opening, Seconds } from './countdown';
import { useKeyCode, useKeyTime } from './otpClock';
import { CODE_TRACKING, codeLineHeight, otpLayout } from './otpLayout';
import { PageNear } from './pageSeen';
import { TimeRing } from './ring';

export interface OtpFaceProps {
  accountId: string;
  /** Shown while the vault can't say which account this is (locked, or account removed). */
  fallbackTitle: string;
  icon: KeyIcon;
  tone: CapTone;
  /** The key's box, as given to Keycap. */
  width: number;
  height: number;
}

export const OtpFace = memo(function OtpFace({ accountId, fallbackTitle, icon, tone, width, height }: OtpFaceProps) {
  const status = useVaultPart((v) => v.status);
  const account = useVaultPart((v) => v.accounts.find((a) => a.id === accountId));
  const { fontScale } = useScreen();
  const m = keyMetrics(width, height, true);
  const title = (account ? account.issuer || account.label : fallbackTitle) || 'Account';
  const subtitle = account?.issuer ? account.label : '';
  const digits = account ? account.digits : 6;
  const groupable = account?.type !== 'steam' && digits >= 6;
  const open = status === 'open';
  const s = useMemo(
    () => otpLayout(m, title, digits, groupable, open, fontScale),
    // The metrics follow from the key's width and height.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [m.w, m.capH, m.foot, title, digits, groupable, open, fontScale],
  );
  const center = !s.showIcon;
  const gap = m.big ? 8 : 5;

  const bottom =
    open && !account ? (
      <Text
        numberOfLines={2}
        adjustsFontSizeToFit
        style={{ fontFamily: fonts.sans.medium, fontSize: s.label, lineHeight: Math.round(s.label * 1.35), color: tone.sub, textAlign: center ? 'center' : 'left' }}
      >
        {accountId ? 'Not in the vault' : 'Pick an account'}
      </Text>
    ) : open ? (
      <View style={{ marginHorizontal: -s.bleed }}>
        <CodeLine accountId={accountId} size={s.code} grouped={s.grouped} split={s.split} center={center} tone={tone} />
      </View>
    ) : center ? (
      // Too small for words: the lock alone says the vault is shut.
      <View style={{ alignItems: 'center' }} accessible accessibilityLabel={status === 'none' ? 'No vault' : 'Locked'}>
        <Glyph name="lock" size={s.icon} color={tone.ink} />
      </View>
    ) : (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap }}>
        <Glyph name="lock" size={s.icon} color={tone.ink} />
        <Text numberOfLines={1} style={{ fontFamily: fonts.sans.medium, fontSize: s.issuer, lineHeight: Math.round(s.issuer * 1.3), color: tone.ink }}>
          {status === 'none' ? 'No vault' : 'Locked'}
        </Text>
      </View>
    );

  return (
    <View style={{ flex: 1 }}>
      {center ? (
        // One Text per line, as fitLabel laid them out: breaks only at spaces, never inside a word.
        // Centred in the room above the code, as normal small keys centre their label.
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingTop: s.nameTop, paddingHorizontal: s.nameInset }}>
          {s.title?.lines.map((line, i) => (
            <Text
              key={i}
              numberOfLines={1}
              ellipsizeMode="clip"
              style={{ fontFamily: fonts.sans.medium, fontSize: s.title!.fontSize, lineHeight: s.title!.lineHeight, color: tone.ink, textAlign: 'center' }}
            >
              {line}
            </Text>
          ))}
        </View>
      ) : (
        <>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap, paddingRight: m.dot + m.unit * 2 }}>
            <KeyIconView icon={icon} size={s.icon} color={tone.ink} />
            <Text
              numberOfLines={1}
              style={{ flexShrink: 1, fontFamily: fonts.sans.medium, fontSize: s.issuer, lineHeight: Math.round(s.issuer * 1.3), color: tone.ink }}
            >
              {title}
            </Text>
          </View>
          {subtitle ? (
            <Text
              numberOfLines={1}
              ellipsizeMode="tail"
              style={{ fontFamily: fonts.sans.regular, fontSize: s.label, lineHeight: Math.round(s.label * 1.35), color: tone.sub, marginTop: 2 }}
            >
              {subtitle}
            </Text>
          ) : null}
        </>
      )}
      {center ? null : <View style={{ flex: 1 }} />}
      {bottom}
      {s.countdown && account && open ? (
        <View style={{ marginTop: m.unit, alignItems: center ? 'center' : 'flex-start' }}>
          <Countdown accountId={accountId} tone={tone} small />
        </View>
      ) : !m.foot && account && open ? (
        <View style={{ position: 'absolute', top: -CORNER_OUT, right: -CORNER_OUT }}>
          <Countdown accountId={accountId} tone={tone} ringOnly={m.dot + 2 * CORNER_OUT} />
        </View>
      ) : null}
    </View>
  );
});

/** The ring in a corner is a little larger than the dot that shows there after a run, and lies around it. */
const CORNER_OUT = 2;

const CodeLine = memo(function CodeLine({
  accountId,
  size,
  grouped,
  split,
  center,
  tone,
}: {
  accountId: string;
  size: number;
  grouped: boolean;
  /** The two halves on two lines. */
  split: boolean;
  center: boolean;
  tone: CapTone;
}) {
  const cw = useColorway();
  // Off to the side a code stays as it is, and is right again before its page can come in.
  const time = useKeyTime(accountId, useContext(PageNear));
  const code = useKeyCode(accountId, time);
  const digits = code ?? '';
  const half = Math.ceil(digits.length / 2);
  const lines = !code ? [' '] : split ? [digits.slice(0, half), digits.slice(half)] : [grouped ? formatOtpCode(digits) : digits];
  const text = (
    <View accessible accessibilityLabel={code ? formatOtpCode(digits) : undefined} style={{ alignItems: center ? 'center' : 'flex-start' }}>
      {lines.map((line, i) => (
        <Text
          key={i}
          numberOfLines={1}
          // otpLayout sizes the code to fit; this only guards a font that runs wider than Geist Mono.
          adjustsFontSizeToFit
          style={{
            fontFamily: fonts.mono.medium,
            fontSize: size,
            lineHeight: codeLineHeight(size),
            letterSpacing: size * CODE_TRACKING,
            color: time.runsOut ? cw.warn : tone.ink,
          }}
        >
          {line}
        </Text>
      ))}
    </View>
  );
  if (time.period === 0) return <Opening>{text}</Opening>;
  return <Moving period={time.period}>{(moves) => <Animated.View style={moves.code}>{text}</Animated.View>}</Moving>;
});

/** The time a code has left: a thin ring that empties, and the seconds. HOTP codes have none. */
const Countdown = memo(function Countdown({
  accountId,
  tone,
  small,
  ringOnly,
}: {
  accountId: string;
  tone: CapTone;
  /** Under the code of a small key rather than along the bottom of a big one. */
  small?: boolean;
  /** Just the ring, this large. */
  ringOnly?: number;
}) {
  const cw = useColorway();
  const near = useContext(PageNear);
  const { period, runsOut } = useKeyTime(accountId, near);
  // Whoever hears the screen is told the seconds of this moment; for the eye nothing is drawn anew.
  const reader = useScreenReader();
  const strip = period <= MOST_ROWS;
  const second = useSecond(near && period > 0 && (reader || !strip));
  if (period <= 0) return null;
  const left = period - (second % period);
  const spoken = `${left} seconds left`;
  const color = runsOut ? cw.warn : cw.link;
  const track = `${tone.ink}2E`;
  const size = small ? 10 : 12;
  const height = small ? 12 : 16;
  return (
    <Moving period={period}>
      {(moves) =>
        ringOnly ? (
          <View accessible accessibilityLabel={spoken}>
            <TimeRing ring={moves.ring} period={period} size={ringOnly} color={color} track={track} />
          </View>
        ) : (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: small ? 5 : 8 }} accessible accessibilityLabel={spoken}>
            <TimeRing ring={moves.ring} period={period} size={small ? 11 : 16} color={color} track={track} />
            {strip ? (
              <Seconds style={moves.seconds} period={period} size={size} height={height} color={tone.sub} warn={cw.warn} />
            ) : (
              <Text style={{ fontFamily: fonts.sans.regular, fontVariant: ['tabular-nums'], fontSize: size, lineHeight: height, color: runsOut ? cw.warn : tone.sub }}>
                {`${left} s`}
              </Text>
            )}
          </View>
        )
      }
    </Moving>
  );
});

/** Keycap's `face` and `foot` for a 2FA key of the given size. */
export function otpFaces(key: DeckKey, tone: CapTone, width: number, height: number) {
  const accountId = key.otp?.accountId ?? '';
  const face = <OtpFace accountId={accountId} fallbackTitle={key.label} icon={key.icon} tone={tone} width={width} height={height} />;
  // The line stays reserved, empty, while there is no ticking code to count.
  const foot = keyMetrics(width, height, true).foot ? <Countdown accountId={accountId} tone={tone} /> : undefined;
  return { face, foot };
}
