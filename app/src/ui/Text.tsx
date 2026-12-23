import { Text as RNText, type TextProps, type TextStyle } from 'react-native';

import { type FontFamily, type FontWeight, fonts, MONO_TRACKING, typeScale, type TypeVariant, variantFamily } from '../theme/type';
import { useColorway, useScreen } from './theme';

type Tone = 'normal' | 'dim' | 'faint' | 'danger' | 'link';

interface Props extends TextProps {
  variant?: TypeVariant;
  tone?: Tone;
  weight?: FontWeight;
  /** Geist Mono or Geist; each variant has its own by default. */
  family?: FontFamily;
  color?: string;
  center?: boolean;
}

export function Text({ variant = 'body', tone = 'normal', weight = 'regular', family = variantFamily[variant], color, center, style, ...rest }: Props) {
  const cw = useColorway();
  const { compact } = useScreen();
  const [size, line] = (compact ? typeScale.compact : typeScale.regular)[variant];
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
    // Output and codes keep their full width: only what the app says is set tighter.
    letterSpacing: family === 'mono' && variant !== 'mono' ? size * MONO_TRACKING : undefined,
    color: color ?? toneColor,
    textAlign: center ? 'center' : undefined,
  };
  return <RNText {...rest} style={[base, style]} />;
}
