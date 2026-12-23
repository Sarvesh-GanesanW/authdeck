import type { Action } from '../protocol';

const PASTE_MODIFIERS = new Set(['mod', 'ctrl', 'meta']);
/** They press the button that has the focus. */
const PRESSES_BUTTON = new Set(['enter', 'space']);

/**
 * Whether an action puts something into the app in front: text, a letter, digit or sign alone (or
 * with Shift), the clipboard, or a press on a button. With any other modifier it is a shortcut.
 */
export function typesIntoFront(action: Action): boolean {
  if (action.type === 'text') return true;
  if (action.type !== 'hotkey') return false;
  const { key, modifiers } = action;
  if (key === 'v' && modifiers.some((m) => PASTE_MODIFIERS.has(m))) return true;
  return (key.length === 1 || PRESSES_BUTTON.has(key)) && modifiers.every((m) => m === 'shift');
}
