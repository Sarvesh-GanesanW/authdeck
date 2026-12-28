/**
 * How the page around something stands to the one on screen. The pager says it (Pager.tsx). What a menu or
 * a sheet shows of a key counts as on screen.
 */
import { createContext } from 'react';

/** It is the page on screen. */
export const PageShown = createContext(true);

/** It is on screen or right beside it: a swipe can bring it in at any moment, so what it shows has to be right. */
export const PageNear = createContext(true);

/** Whether it is on screen, for whoever asks only when something happens: they aren't drawn anew when the page changes. */
export const OnScreen = createContext<{ readonly current: boolean }>({ current: true });
