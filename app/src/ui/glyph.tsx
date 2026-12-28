/** A sign: a lucide outline (signs.ts) drawn as one thin line. On Android the phone draws it (glyph.android.tsx). */
import { memo } from 'react';
import Svg, { Path } from 'react-native-svg';

import { type GlyphProps, penOnGrid } from './glyphLine';
import { SIGNS } from './signs';

export const Glyph = memo(function Glyph({ name, size = 20, color }: GlyphProps) {
  return (
    // Positioned so it paints above plates drawn before it (browsers paint absolutely positioned
    // layers over unpositioned content).
    <Svg width={size} height={size} viewBox="0 0 24 24" pointerEvents="none" style={{ position: 'relative' }}>
      <Path d={SIGNS[name]} fill="none" stroke={color} strokeWidth={penOnGrid(size)} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
});
