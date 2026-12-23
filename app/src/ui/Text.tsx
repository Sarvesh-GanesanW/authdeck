import { Text as RNText, type TextProps, type TextStyle } from 'react-native';

import { IN_DECK } from '../platform/deviceNoun';
import { type FontFamily, type FontWeight, fonts, typeScale, type TypeVariant, variantFamily, variantTracking, variantWeight } from '../theme/type';
import { useColorway, useScreen } from './theme';

type Tone = 'normal' | 'dim' | 'faint' | 'danger' | 'link';

interface Props extends TextProps {
  variant?: TypeVariant;
  tone?: Tone;
  weight?: FontWeight;
  /** Geist Mono for what must be read character by character; Geist otherwise. */
  family?: FontFamily;
  color?: string;
  center?: boolean;
}

export function Text({ variant = 'body', tone = 'normal', weight = variantWeight[variant], family = variantFamily[variant], color, center, style, ...rest }: Props) {
  const cw = useColorway();
  const { compact } = useScreen();
  const [size, line] = typeScale[IN_DECK ? 'desk' : compact ? 'compact' : 'regular'][variant];
  const toneColor = {
    normal: cw.text,
    dim: cw.textDim,
    faint: cw.textFaint,
    danger: cw.danger,
    link: cw.link,
  }[tone];
  const base: TextStyle = {
    fontFamily: fonts[family][weight],
    fontSize: size,
    lineHeight: line,
    // Codes keep their full width.
    letterSpacing: family === 'sans' && variantTracking[variant] ? size * variantTracking[variant] : undefined,
    color: color ?? toneColor,
    textAlign: center ? 'center' : undefined,
  };
  return <RNText {...rest} style={[base, style]} />;
}
