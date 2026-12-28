/** Grid geometry shared by empty places, keys and the drag hit test. */
import { fitGrid, gridGap } from '../../lib/fit';
import { whole } from '../../ui/keySize';

export interface Geo {
  count: number;
  cols: number;
  rows: number;
  cellW: number;
  cellH: number;
  gap: number;
  /** Top-left of the grid inside its box (the grid is centred). */
  offX: number;
  offY: number;
}

const DESK_KEY = { width: 232, height: 184 };

/** The largest a key gets in a window: a mouse has a short way between them. A full screen lets them grow a little. */
export function deskKey(width: number, height: number): { width: number; height: number } {
  const more = Math.min(1.4, Math.max(1, Math.min(width / 1200, height / 800)));
  return { width: Math.round(DESK_KEY.width * more), height: Math.round(DESK_KEY.height * more) };
}

export function gridGeometry(count: number, width: number, height: number, largest?: { width: number; height: number }): Geo {
  const gap = gridGap(width, height);
  const fit = fitGrid(count, width, height, gap, undefined, largest);
  const cellW = whole(fit.cellW);
  const cellH = whole(fit.cellH);
  return {
    count,
    cols: fit.cols,
    rows: fit.rows,
    cellW,
    cellH,
    gap,
    offX: Math.round((width - (cellW * fit.cols + gap * (fit.cols - 1))) / 2),
    offY: Math.round((height - (cellH * fit.rows + gap * (fit.rows - 1))) / 2),
  };
}

export function slotOrigin(g: Geo, slot: number): { x: number; y: number } {
  'worklet';
  const col = slot % g.cols;
  const row = Math.floor(slot / g.cols);
  return { x: g.offX + col * (g.cellW + g.gap), y: g.offY + row * (g.cellH + g.gap) };
}

/** The slot a finger at (x, y) is on; -1 beside and between them. */
export function slotUnder(g: Geo, x: number, y: number): number {
  'worklet';
  const [dx, dy] = [x - g.offX, y - g.offY];
  const [col, row] = [Math.floor(dx / (g.cellW + g.gap)), Math.floor(dy / (g.cellH + g.gap))];
  if (col < 0 || row < 0 || col >= g.cols || row >= g.rows) return -1;
  if (dx - col * (g.cellW + g.gap) >= g.cellW || dy - row * (g.cellH + g.gap) >= g.cellH) return -1;
  const slot = row * g.cols + col;
  return slot < g.count ? slot : -1;
}

/** Slot under a key whose top-left corner is at (x, y). */
export function slotAt(g: Geo, x: number, y: number): number {
  'worklet';
  const cx = x + g.cellW / 2 - g.offX;
  const cy = y + g.cellH / 2 - g.offY;
  const col = Math.max(0, Math.min(g.cols - 1, Math.floor((cx + g.gap / 2) / (g.cellW + g.gap))));
  const row = Math.max(0, Math.min(g.rows - 1, Math.floor((cy + g.gap / 2) / (g.cellH + g.gap))));
  return Math.min(g.count - 1, row * g.cols + col);
}

/** Where slot `i` shows while a key is being dragged from `from` to `to` (iOS-style shuffle). */
export function previewSlot(i: number, from: number, to: number): number {
  if (i === from) return to;
  if (from < to && i > from && i <= to) return i - 1;
  if (from > to && i >= to && i < from) return i + 1;
  return i;
}
