/**
 * The frame of the deck window: the paper of the colours chosen in the deck, from edge to edge. On
 * Windows and macOS the system draws only its buttons and the page draws the row around them
 * (app/src/ui/WindowBar.web.tsx). Linux keeps the frame of its window manager.
 */
import type { DeckPlatform } from '../../shared/deckBridge.ts';
import { DECK_BAR_HEIGHT, lookOfPaper, type WindowLook } from '../../shared/windowLook.ts';

/** How large a Mac draws its three window buttons. */
const MAC_BUTTONS = 14;

export interface TitleBarOverlay {
  color?: string;
  symbolColor?: string;
  height: number;
}

export interface DeckFrame {
  titleBarStyle?: 'hidden';
  titleBarOverlay?: TitleBarOverlay;
  trafficLightPosition?: { x: number; y: number };
}

/** Windows paints the ground of the buttons itself; a Mac lays them on the page as they are. */
function overlay({ paper, ink }: WindowLook): TitleBarOverlay {
  return { color: paper, symbolColor: ink, height: DECK_BAR_HEIGHT };
}

export function deckFrame(platform: DeckPlatform, look: WindowLook): DeckFrame {
  switch (platform) {
    case 'windows':
      return { titleBarStyle: 'hidden', titleBarOverlay: overlay(look) };
    case 'macos':
      return { titleBarStyle: 'hidden', titleBarOverlay: { height: DECK_BAR_HEIGHT }, trafficLightPosition: { x: MAC_BUTTONS, y: (DECK_BAR_HEIGHT - MAC_BUTTONS) / 2 } };
    case 'linux':
      return {};
  }
}

/** The calls painting a window needs; BrowserWindow has them. */
export interface PaintableWindow {
  isDestroyed(): boolean;
  setBackgroundColor(color: string): void;
  setTitleBarOverlay(overlay: TitleBarOverlay): void;
}

/**
 * Follows the paper the page names in its `theme-color`, when a person picks other colours in the
 * deck or the system turns dark. A colour that is none of the app's own changes nothing.
 */
export function paintDeckFrame(window: PaintableWindow, platform: DeckPlatform, paper: string | null): void {
  const look = lookOfPaper(paper);
  if (!look || window.isDestroyed()) return;
  window.setBackgroundColor(look.paper);
  if (platform === 'windows') window.setTitleBarOverlay(overlay(look));
}
