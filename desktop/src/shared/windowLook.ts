/**
 * What the main process has to know of the window's look before the page is there: the paper it
 * opens on, the ink of the window buttons, and the height of the row they stand in. The colours are
 * those of styles.css and of the app's colour sets (test/look.test.ts).
 */
export const WINDOW_LOOK = {
  light: { paper: '#F4F6F2', ink: '#14231C' },
  dark: { paper: '#0F1713', ink: '#EAF1EC' },
} as const;

/** The header of the window, its line included. */
export const HEADER_HEIGHT = 54;
