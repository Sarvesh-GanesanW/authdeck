/** The same dots as in dots.tsx, drawn by Android itself: one small picture side by side instead of one as large as the screen. */
import { processColor, StyleSheet } from 'react-native';

import { AuthdeckDots } from '../../modules/authdeck-drawing';

export function Dots({ step, radius, color }: { step: number; radius: number; color: string }) {
  return <AuthdeckDots step={step} radius={radius} color={processColor(color) as number} style={StyleSheet.absoluteFill} />;
}
