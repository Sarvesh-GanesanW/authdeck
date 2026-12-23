/** One step back on a page: Android's back button, Esc in a window. Sheets and menus on top answer it first. */
import { useEffect, useRef } from 'react';
import { BackHandler } from 'react-native';

import { ON_WEB, sheetIsOpen } from './keyboard';

/** `back` returns false when there is nothing to leave, so the system does what it does then. */
export function useBack(active: boolean, back: () => boolean): void {
  const latest = useRef(back);
  latest.current = back;
  useEffect(() => {
    if (!active) return;
    if (ON_WEB) {
      const onEscape = (e: KeyboardEvent) => {
        if (e.key === 'Escape' && !sheetIsOpen()) latest.current();
      };
      document.addEventListener('keyup', onEscape);
      return () => document.removeEventListener('keyup', onEscape);
    }
    const sub = BackHandler.addEventListener('hardwareBackPress', () => latest.current());
    return () => sub.remove();
  }, [active]);
}
