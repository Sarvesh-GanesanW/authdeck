/**
 * What the main process has to know of a window's look before the page is there: the paper it
 * opens on, the ink of the window buttons, and the height of the row they stand in. The colours are
 * those of styles.css and of the app's colour sets (test/look.test.ts).
 */
export interface WindowLook {
  paper: string;
  ink: string;
}

export const WINDOW_LOOK = {
  light: { paper: '#F4F6F2', ink: '#14231C' },
  dark: { paper: '#0F1713', ink: '#EAF1EC' },
  /** Only the deck has it: the third of the colour sets a person can choose there. */
  tide: { paper: '#DEEBF0', ink: '#132227' },
} as const satisfies Record<string, WindowLook>;

/** The header of the agent window, its line included. */
export const HEADER_HEIGHT = 54;

/** The row at the top of the deck window: the page draws it, the system lays its buttons over it. */
export const DECK_BAR_HEIGHT = 36;

/** The look with this paper; null for a colour that is none of ours. */
export function lookOfPaper(colour: string | null): WindowLook | null {
  return Object.values(WINDOW_LOOK).find((look) => look.paper === colour?.toUpperCase()) ?? null;
}
