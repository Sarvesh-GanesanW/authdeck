/** Where the system's window buttons leave room for the page (the browser's Window Controls Overlay). */
export interface WindowControls extends EventTarget {
  readonly visible: boolean;
  /** What is left of the row beside the buttons, in the coordinates of the page. */
  getTitlebarAreaRect(): { x: number; width: number; height: number };
}

export interface Bar {
  height: number;
  /** The room the buttons take on either side: on the left on a Mac, on the right on Windows. */
  left: number;
  right: number;
}

const NONE: Bar = { height: 0, left: 0, right: 0 };
export const NO_BAR = JSON.stringify(NONE);

/** No row while the buttons have a frame of their own or the window fills the screen. */
export function barOf(controls: WindowControls, windowWidth: number): Bar {
  if (!controls.visible) return NONE;
  const { x, width, height } = controls.getTitlebarAreaRect();
  if (!(height > 0)) return NONE;
  return { height: Math.round(height), left: Math.max(0, Math.round(x)), right: Math.max(0, Math.round(windowWidth - x - width)) };
}
