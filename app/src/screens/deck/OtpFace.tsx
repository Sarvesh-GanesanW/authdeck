/**
 * What a 2FA key shows: the issuer and account on top, the live code large below them, and the time
 * it has left as a thin ring: with its seconds along the bottom of the key or under the code, or alone
 * in the corner of a key too small for that. Small keys
 * drop the icon and the account line and centre the name over the code; the name always stays
 * (see otpLayout).
 *
 * Only the code and the countdown subscribe to the clock, so each second re-renders those two
 * small leaves, never the keycap around them.
 */
import { memo, useMemo } from 'react';
import { useWindowDimensions, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';

import type { CodeView } from '../../auth/contract';
import { useVault } from '../../auth/useVault';
import { formatOtpCode } from '../../lib/describe';
import type { DeckKey, KeyIcon } from '../../state/model';
import type { CapTone } from '../../theme/colorways';
import { fonts } from '../../theme/type';
import { Glyph, KeyIconView } from '../../ui/Icon';
import { keyMetrics } from '../../ui/keySize';
import { Text } from '../../ui/Text';
import { useColorway } from '../../ui/theme';
import { useKeyCode } from './otpClock';
import { CODE_TRACKING, codeLineHeight, otpLayout } from './otpLayout';

/** The ring and the code turn copper this many seconds before the code changes. */
export const WARN_SECONDS = 5;

export interface OtpFaceProps {
  accountId: string;
  /** Shown while the vault can't say which account this is (locked, or account removed). */
  fallbackTitle: string;
  icon: KeyIcon;
  tone: CapTone;
  /** The key's box, as given to Keycap. */
  width: number;
  height: number;
  /** False for keys off screen: they keep their code without ticking. */
  ticking: boolean;
}

export const OtpFace = memo(function OtpFace({ accountId, fallbackTitle, icon, tone, width, height, ticking }: OtpFaceProps) {
  const vault = useVault();
  const { fontScale } = useWindowDimensions();
  const account = vault.accounts.find((a) => a.id === accountId);
  const m = keyMetrics(width, height, true);
  const title = (account ? account.issuer || account.label : fallbackTitle) || 'Account';
  const subtitle = account?.issuer ? account.label : '';
  const digits = account ? account.digits : 6;
  const groupable = account?.type !== 'steam' && digits >= 6;
  const open = vault.status === 'open';
  const s = useMemo(
    () => otpLayout(m, title, digits, groupable, open, fontScale),
    // The metrics follow from the key's width and height.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [m.w, m.capH, m.foot, title, digits, groupable, open, fontScale],
  );
  const center = !s.showIcon;
  const gap = m.big ? 8 : 5;

  const bottom =
    vault.status === 'open' && !account ? (
      <Text
        numberOfLines={2}
        adjustsFontSizeToFit
        style={{ fontFamily: fonts.sans.medium, fontSize: s.label, lineHeight: Math.round(s.label * 1.35), color: tone.sub, textAlign: center ? 'center' : 'left' }}
      >
        {accountId ? 'Not in the vault' : 'Pick an account'}
      </Text>
    ) : vault.status === 'open' ? (
      <View style={{ marginHorizontal: -s.bleed }}>
        <CodeLine accountId={accountId} size={s.code} grouped={s.grouped} split={s.split} center={center} tone={tone} ticking={ticking} />
      </View>
    ) : center ? (
      // Too small for words: the lock alone says the vault is shut.
      <View style={{ alignItems: 'center' }} accessible accessibilityLabel={vault.status === 'none' ? 'No vault' : 'Locked'}>
        <Glyph name="lock" size={s.icon} color={tone.ink} />
      </View>
    ) : (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap }}>
        <Glyph name="lock" size={s.icon} color={tone.ink} />
        <Text numberOfLines={1} style={{ fontFamily: fonts.sans.medium, fontSize: s.issuer, lineHeight: Math.round(s.issuer * 1.3), color: tone.ink }}>
          {vault.status === 'none' ? 'No vault' : 'Locked'}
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
          <Countdown accountId={accountId} ticking={ticking} tone={tone} small />
        </View>
      ) : !m.foot && account && open ? (
        <View style={{ position: 'absolute', top: -CORNER_OUT, right: -CORNER_OUT }}>
          <Countdown accountId={accountId} ticking={ticking} tone={tone} ringOnly={m.dot + 2 * CORNER_OUT} />
        </View>
      ) : null}
    </View>
  );
});

/** The ring in a corner is a little larger than the dot that shows there after a run, and lies around it. */
const CORNER_OUT = 2;

function isWarning(code: CodeView | null): boolean {
  return !!code && code.period > 0 && code.secondsLeft <= WARN_SECONDS;
}

const CodeLine = memo(function CodeLine({
  accountId,
  size,
  grouped,
  split,
  center,
  tone,
  ticking,
}: {
  accountId: string;
  size: number;
  grouped: boolean;
  /** The two halves on two lines. */
  split: boolean;
  center: boolean;
  tone: CapTone;
  ticking: boolean;
}) {
  const cw = useColorway();
  const code = useKeyCode(accountId, ticking);
  const warn = isWarning(code);
  const digits = code?.code ?? '';
  const half = Math.ceil(digits.length / 2);
  const lines = !code ? [' '] : split ? [digits.slice(0, half), digits.slice(half)] : [grouped ? formatOtpCode(digits) : digits];
  return (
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
            color: warn ? cw.warn : tone.ink,
          }}
        >
          {line}
        </Text>
      ))}
    </View>
  );
});

/** The time a code has left: a thin ring that empties, and the seconds. HOTP codes have none. */
export const Countdown = memo(function Countdown({
  accountId,
  ticking,
  tone,
  small,
  ringOnly,
}: {
  accountId: string;
  ticking: boolean;
  tone: CapTone;
  /** Under the code of a small key rather than along the bottom of a big one. */
  small?: boolean;
  /** Just the ring, this large. */
  ringOnly?: number;
}) {
  const cw = useColorway();
  const code = useKeyCode(accountId, ticking);
  if (!code || code.period <= 0) return null;
  const warn = isWarning(code);
  const left = Math.max(0.02, Math.min(1, code.secondsLeft / code.period));
  const spoken = `${code.secondsLeft} seconds left`;
  if (ringOnly) {
    return (
      <View accessible accessibilityLabel={spoken}>
        <TimeRing left={left} size={ringOnly} color={warn ? cw.warn : cw.link} track={`${tone.ink}2E`} />
      </View>
    );
  }
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: small ? 5 : 8 }} accessible accessibilityLabel={spoken}>
      <TimeRing left={left} size={small ? 11 : 16} color={warn ? cw.warn : cw.link} track={`${tone.ink}2E`} />
      <Text
        style={{
          fontFamily: fonts.sans.regular,
          fontVariant: ['tabular-nums'],
          fontSize: small ? 10 : 12,
          lineHeight: small ? 12 : 16,
          color: warn ? cw.warn : tone.sub,
        }}
      >
        {`${code.secondsLeft} s`}
      </Text>
    </View>
  );
});

/** A thin ring that is full at first and empties clockwise from the top. */
export function TimeRing({ left, size, color, track }: { left: number; size: number; color: string; track: string }) {
  const line = size >= 14 ? 2 : 1.5;
  const r = (size - line) / 2;
  const around = 2 * Math.PI * r;
  return (
    <Svg width={size} height={size} pointerEvents="none">
      <Circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={track} strokeWidth={line} />
      <Circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke={color}
        strokeWidth={line}
        strokeDasharray={[around * left, around]}
        // From the top, and emptying the way a clock's hand moves.
        transform={`translate(${size} 0) scale(-1 1) rotate(-90 ${size / 2} ${size / 2})`}
      />
    </Svg>
  );
}

/** Keycap's `face` and `foot` for a 2FA key of the given size. */
export function otpFaces(key: DeckKey, tone: CapTone, width: number, height: number, ticking: boolean) {
  const accountId = key.otp?.accountId ?? '';
  const face = <OtpFace accountId={accountId} fallbackTitle={key.label} icon={key.icon} tone={tone} width={width} height={height} ticking={ticking} />;
  // The line stays reserved, empty, while there is no ticking code to count.
  const foot = keyMetrics(width, height, true).foot ? <Countdown accountId={accountId} ticking={ticking} tone={tone} /> : undefined;
  return { face, foot };
}
