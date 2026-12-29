/**
 * Where a sheet's body was scrolled before the keyboard came up, so it can go back there when the
 * keyboard hides. Only the first show counts: moving between fields while the keyboard stays up
 * changes the overlap but not where the body started.
 */
export class KeyboardScrollMemory {
  private before: number | null = null;
  private height = 0;
  private field = 0;

  /** The keyboard is up. */
  get typing(): boolean {
    return this.before !== null;
  }

  /** The body is `height` high now. True when it has become lower while someone types: what they type in may be out of sight. */
  heightChanged(height: number): boolean {
    const lower = height < this.height - 1;
    this.height = height;
    return lower && this.typing;
  }

  /** The field that is typed in is `height` high now. How much longer it has become, below 0 if it is shorter. */
  fieldChanged(height: number): number {
    const change = height - this.field;
    this.field = height;
    return change;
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

/**
 * How much further a body has to scroll when what is typed has made `field` longer by `change`, or shorter: the
 * line that is typed in stays where it is, as long as the field reaches out of `room` on that side.
 */
export function scrollToFollow(room: Span, field: Span, change: number): number {
  if (change > 0) return Math.min(change, Math.max(0, field.bottom + AROUND_FIELD - room.bottom));
  return Math.max(change, Math.min(0, field.top - AROUND_FIELD - room.top));
}

/** How a sheet at the lower edge of the screen makes room for the keyboard. In dp. */
export interface SheetRoom {
  /** The most the sheet may measure. */
  most: number;
  /** How far the whole sheet rises. Its upper edge stays on the screen. */
  lift: number;
  /** Empty paper under everything in the sheet, behind the keyboard: what is in it is laid out in less room. */
  blank: number;
  /** The same room without anything being laid out: so much of the sheet lies behind the keyboard. */
  over: number;
  /** How far what is pinned under the body rises above the keyboard. */
  rise: number;
  /** How much of the body is out of sight. It can be scrolled that much further. */
  hidden: number;
}

/** Kept free above and under a field that is brought into sight, in dp. */
export const AROUND_FIELD = 16;

/** Of a field that is too high for that: so much above and under the place that was touched, in dp. */
const AROUND_TOUCH = 32;

/** From the upper to the lower edge of something in the window, in dp. */
export interface Span {
  top: number;
  bottom: number;
}

/**
 * How much further a body has to scroll for `field` to stand in `room`. A finger that came down at `touched` has
 * set the cursor there: of a field with more lines than there is room for, these are the ones to be seen.
 */
export function scrollToShow(room: Span, field: Span, touched?: number): number {
  let { top, bottom } = field;
  if (touched !== undefined && bottom - top + 2 * AROUND_FIELD > room.bottom - room.top) {
    const at = Math.min(Math.max(touched, top), bottom);
    top = Math.max(top, at - AROUND_TOUCH);
    bottom = Math.min(bottom, at + AROUND_TOUCH);
  }
  const down = bottom + AROUND_FIELD - room.bottom;
  if (down > 0) return down;
  // Not so far back that its lower edge would go out of sight again.
  return Math.min(0, Math.max(top - AROUND_FIELD - room.top, down));
}

/** So much of a body has to stay in sight while someone types in it: a field under its label. */
const A_FIELD = 72;

/**
 * `tallest` is the most a sheet may have, `covered` what the keyboard takes away at the lower edge, `stood` the
 * height of the sheet without the keyboard. `head` is what stands above its body, `foot` what is pinned under it,
 * and `bar` the part of the foot that is only kept free for the phone, under which the keyboard reaches as well.
 *
 * `early`: the keyboard is only about to come. An iPhone says so before it moves. Whatever is laid out anew then
 * is seen: the lower part of the body would be gone at once, and empty paper would wait there for the keyboard.
 *
 * On a small phone that lies on its side there is no room above the keyboard for both what is typed in and the
 * buttons under it. Then the buttons wait behind the keyboard.
 */
export function sheetRoom({ tallest, covered, stood, head, foot, bar, early }: Record<'tallest' | 'covered' | 'stood' | 'head' | 'foot' | 'bar', number> & { early: boolean }): SheetRoom {
  if (covered <= 0) return { most: tallest, lift: 0, blank: 0, over: 0, rise: 0, hidden: 0 };
  const room = Math.max(120, tallest - covered);
  const behind = Math.max(0, Math.min(stood, tallest) - room);
  const over = early ? behind : 0;
  const rise = room - head - foot >= A_FIELD ? over : 0;
  return { most: room + behind, lift: covered - behind, blank: early ? 0 : behind, over, rise, hidden: rise > 0 || foot === 0 ? over : Math.max(0, over + bar - foot) };
}
