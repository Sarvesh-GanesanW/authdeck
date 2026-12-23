/** Where the row of pages stops when not all of them fit: always at the left edge of a page, never inside a name. */

export interface PageRow {
  /** Left edge and width of every page's segment, in order. */
  x: number[];
  w: number[];
  /** The width there is to see them in. */
  view: number;
}

const widthOf = ({ x, w }: PageRow) => (x.length === 0 ? 0 : x[x.length - 1]! + w[w.length - 1]!);

/**
 * Empty room after the last page. A scroller stops where its content ends, which is somewhere inside
 * a name: with this much more it ends at the edge of the first page from which the rest fits.
 */
export function roomAfter(row: PageRow): number {
  const end = widthOf(row) - row.view;
  if (row.view <= 0 || end <= 0.5) return 0;
  const start = row.x.find((x) => x >= end - 0.5) ?? row.x[row.x.length - 1]!;
  return Math.max(0, start - end);
}

/** How far to scroll for the page at `index`: all of it in sight and as near to the middle as page edges allow. */
export function rowStart(row: PageRow, index: number): number {
  const x = row.x[index];
  const w = row.w[index];
  if (x === undefined || w === undefined || row.view <= 0 || widthOf(row) - row.view <= 0.5) return 0;
  const centred = x - (row.view - w) / 2;
  const last = widthOf(row) + roomAfter(row) - row.view;
  let best = Math.min(x, last);
  for (const start of row.x.slice(0, index)) {
    const inSight = x + w - start <= row.view + 0.5 && start <= last + 0.5;
    if (inSight && Math.abs(start - centred) < Math.abs(best - centred)) best = start;
  }
  return best;
}
