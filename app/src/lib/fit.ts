/**
 * Picks the column count that gives the biggest keys for `count` slots in a box.
 * Keys are a little taller than wide (the front skirt), so `aspect` is height / width.
 */
export interface GridFit {
  cols: number;
  rows: number;
  cellW: number;
  cellH: number;
  /** Total grid size, for centring. */
  width: number;
  height: number;
}

/** How far the grid's shape may be from the box's, as a share of the key size, before another column count wins. */
const SHAPE_WEIGHT = 0.1;

/**
 * `largest`: keys never grow past this. In a wide window many column counts give keys of that size, and
 * the one whose grid is shaped most like the box wins, so the keys lie in a block and not in a strip.
 */
export function fitGrid(count: number, boxW: number, boxH: number, gap: number, aspect = 1.06, largest?: { width: number; height: number }): GridFit {
  const n = Math.max(1, count);
  let best: GridFit | null = null;
  let bestScore = -1;
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const w = Math.min((boxW - gap * (cols - 1)) / cols, largest?.width ?? Infinity);
    const h = Math.min((boxH - gap * (rows - 1)) / rows, largest?.height ?? Infinity);
    if (w <= 0 || h <= 0) continue;
    // Size of a key with the ideal aspect that fits in the cell.
    const size = Math.min(w, h / aspect);
    // Prefer fuller last rows when sizes tie closely.
    const fill = n / (cols * rows);
    const shape = largest ? Math.abs(Math.log((w * cols * boxH) / (h * rows * boxW))) : 0;
    const score = size * (0.97 + 0.03 * fill) * (1 - SHAPE_WEIGHT * Math.min(1, shape));
    if (score > bestScore) {
      bestScore = score;
      // Let cells stretch a little beyond the ideal shape, but not into slabs.
      const cellW = Math.min(w, (h / aspect) * 1.35);
      const cellH = Math.min(h, w * aspect * 1.18);
      best = {
        cols,
        rows,
        cellW,
        cellH,
        width: cellW * cols + gap * (cols - 1),
        height: cellH * rows + gap * (rows - 1),
      };
    }
  }
  return best ?? { cols: 1, rows: n, cellW: boxW, cellH: boxH / n, width: boxW, height: boxH };
}

/** Gap between keys for a given box, so phones get tighter spacing. */
export function gridGap(boxW: number, boxH: number): number {
  const short = Math.min(boxW, boxH);
  return short < 420 ? 9 : short < 700 ? 13 : 18;
}
