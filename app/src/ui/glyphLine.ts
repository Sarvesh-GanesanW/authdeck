/** How thick the line of a sign is, for every way of drawing one. */
import type { GlyphName } from './signs';

export interface GlyphProps {
  name: GlyphName;
  size?: number;
  color: string;
}

/** Line thickness in dp: 1.65 on a 24 dp sign, and only a little more on the large ones of a key. */
const lineWidth = (size: number) => (size <= 24 ? (1.65 * size) / 24 : 1.65 + (size - 24) * 0.015);

/** The same on the grid of 24 by 24 the outlines are drawn on. Never thinner than 1.1 dp. */
export const penOnGrid = (size: number) => (Math.max(1.1, lineWidth(size)) * 24) / size;
