/** Where the row of pages stops when not all of them fit: always at the left edge of a page, never inside a name. */

export interface PageRow {
  /** Left edge and width of every page's segment, in order. */
  x: number[];
  w: number[];
  /** The width of them all together. */
  all: number;
  /** The width there is to see them in. */
  view: number;
}

/** Sizes come rounded to whole points: less than this too much is not too much. */
const ROUNDING = 1;

/**
 * Where each segment starts when they stand side by side. `all` is how wide they are together: a
 * browser rounds every width, and over many segments that adds up.
 */
export function leftEdges(widths: number[], all: number): number[] {
  const sum = widths.reduce((a, b) => a + b, 0);
  const scale = sum > 0 && all > 0 ? all / sum : 1;
  let at = 0;
  return widths.map((w) => (at += w * scale) - w * scale);
}

/**
 * Empty room after the last page. A scroller stops where its content ends, which is somewhere inside
 * a name: with this much more it ends at the edge of the first page from which the rest fits.
 */
export function roomAfter({ x, all, view }: PageRow): number {
  const end = all - view;
  if (view <= 0 || x.length === 0 || end <= ROUNDING) return 0;
  return Math.max(0, (x.find((start) => start >= end - ROUNDING) ?? x[x.length - 1]!) - end);
}

/** How far to scroll for the page at `index`: all of it in sight and as near to the middle as page edges allow. */
export function rowStart(row: PageRow, index: number): number {
  const x = row.x[index];
  const w = row.w[index];
  if (x === undefined || w === undefined || row.view <= 0 || row.all - row.view <= ROUNDING) return 0;
  const centred = x - (row.view - w) / 2;
  const last = row.all + roomAfter(row) - row.view;
  let best = Math.min(x, last);
  for (const start of row.x.slice(0, index)) {
    const inSight = x + w - start <= row.view + ROUNDING && start <= last + ROUNDING;
    if (inSight && Math.abs(start - centred) < Math.abs(best - centred)) best = start;
  }
  return best;
}
