/**
 * Where a sheet's body was scrolled before the keyboard came up, so it can go back there when the
 * keyboard hides. Only the first show counts: moving between fields while the keyboard stays up
 * changes the overlap but not where the body started.
 */
export class KeyboardScrollMemory {
  private before: number | null = null;
  private height = 0;

  /** The body is `height` high now. True when it has become lower while someone types: what they type in may be out of sight. */
  heightChanged(height: number): boolean {
    const lower = height < this.height - 1;
    this.height = height;
    return lower && this.before !== null;
  }

  /** The keyboard covers `overlap` now; `scrollY` is the body's offset at that moment. */
  overlapChanged(overlap: number, scrollY: number): { restoreTo: number } | null {
    if (overlap > 0) {
      if (this.before === null) this.before = scrollY;
      return null;
    }
    if (this.before === null) return null;
    const restoreTo = this.before;
    this.before = null;
    return { restoreTo };
  }
}

/** How a sheet at the lower edge of the screen makes room for the keyboard. In dp. */
export interface SheetRoom {
  /** The most the sheet may measure. */
  most: number;
  /** How far the whole sheet rises. Its upper edge stays on the screen. */
  lift: number;
  /** Empty paper under everything in the sheet, behind the keyboard: what is in it is laid out in less room. */
  blank: number;
  /** The same room without anything being laid out: what is pinned under the body rises by it, and the body scrolls that much further. */
  over: number;
}

/**
 * `tallest` is the most a sheet may have, `covered` what the keyboard takes away at the lower edge, `stood` the
 * height of the sheet without the keyboard.
 *
 * `early`: the keyboard is only about to come. An iPhone says so before it moves. Whatever is laid out anew then
 * is seen: the lower part of the body would be gone at once, and empty paper would wait there for the keyboard.
 */
export function sheetRoom({ tallest, covered, stood, early }: { tallest: number; covered: number; stood: number; early: boolean }): SheetRoom {
  if (covered <= 0) return { most: tallest, lift: 0, blank: 0, over: 0 };
  const room = Math.max(120, tallest - covered);
  const behind = Math.max(0, Math.min(stood, tallest) - room);
  return { most: room + behind, lift: covered - behind, blank: early ? 0 : behind, over: early ? behind : 0 };
}
