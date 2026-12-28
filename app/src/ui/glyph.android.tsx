/** The same sign as in glyph.tsx, drawn by Android itself (modules/authdeck-drawing): one view, and each sign is painted once for all its places. */
import { memo } from 'react';
import { processColor } from 'react-native';

import { AuthdeckSign } from '../../modules/authdeck-drawing';
import { type GlyphProps, penOnGrid } from './glyphLine';
import { SIGNS } from './signs';

export const Glyph = memo(function Glyph({ name, size = 20, color }: GlyphProps) {
  return <AuthdeckSign outline={SIGNS[name]} pen={penOnGrid(size)} color={processColor(color) as number} style={{ width: size, height: size }} />;
});
