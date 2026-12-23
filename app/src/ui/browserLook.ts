/**
 * What a browser draws by itself, in the colours of the app: the ring around what the keyboard is on
 * (fields draw their own, ui/controls), marked text, and in the computer deck its scrollbars and the row
 * its window is dragged by. The page also names its paper: AuthDeck Agent paints the frame of the deck's
 * window in it.
 */
import { useEffect } from 'react';

import { IN_DECK } from '../platform/deviceNoun';
import { ON_WEB } from './keyboard';
import { useColorway } from './theme';

export function useBrowserLook(): void {
  const cw = useColorway();
  useEffect(() => {
    if (!ON_WEB) return;
    const style = document.createElement('style');
    style.textContent = [
      `:focus-visible{outline:2px solid ${cw.ring};outline-offset:2px}`,
      ':is(input,textarea):focus-visible{outline:0}',
      `::selection{background:${cw.primary.fill};color:${cw.primary.ink}}`,
      ...(IN_DECK
        ? [
            '[data-window-bar]{-webkit-app-region:drag;user-select:none}',
            '::-webkit-scrollbar{width:12px;height:12px}',
            '::-webkit-scrollbar-track,::-webkit-scrollbar-corner{background:transparent}',
            // The clear border leaves a slim bar in a wide place to catch it.
            `::-webkit-scrollbar-thumb{background:${cw.lineStrong};background-clip:padding-box;border:4px solid transparent;border-radius:6px}`,
            `::-webkit-scrollbar-thumb:hover{background:${cw.textFaint};background-clip:padding-box}`,
          ]
        : []),
    ].join('');
    const paper = document.createElement('meta');
    paper.name = 'theme-color';
    paper.content = cw.page;
    document.head.append(style, paper);
    return () => {
      style.remove();
      paper.remove();
    };
  }, [cw]);
}
