/**
 * The colours and the size of the window. Both are read once at the root and handed down: every text
 * on the screen needs them, and hundreds of texts that each follow the settings, the device and the
 * window by themselves make every page slower to draw.
 */
import { createContext, type ReactNode, useContext, useMemo } from 'react';
import { useColorScheme, useWindowDimensions } from 'react-native';

import { IN_DECK } from '../platform/deviceNoun';
import { COLORWAYS, type Colorway } from '../theme/colorways';
import { useStore } from '../state/store';

export interface Screen {
  width: number;
  height: number;
  landscape: boolean;
  /** Phone-sized: shorter side under 600 dp. In the computer deck a window that is narrow; a low one is still a window. */
  compact: boolean;
  /** Wide enough for side panes (tablets, desktops, phones in landscape stay compact). */
  wide: boolean;
  /** How much larger than usual the person has the letters of the device. */
  fontScale: number;
}

const ColorwayContext = createContext<Colorway | null>(null);
const ScreenContext = createContext<Screen | null>(null);

/** Goes around the whole app; whatever reads the colours or the window lies inside of it. */
export function LookProvider({ children }: { children: ReactNode }) {
  const setting = useStore((s) => s.settings.colorway);
  const scheme = useColorScheme();
  const { width, height, fontScale } = useWindowDimensions();
  const cw = COLORWAYS[setting === 'system' ? (scheme === 'dark' ? 'graphite' : 'paper') : setting];
  const screen = useMemo(() => {
    const compact = (IN_DECK ? width : Math.min(width, height)) < 600;
    return { width, height, landscape: width > height, compact, wide: !compact && width >= 900, fontScale };
  }, [width, height, fontScale]);
  return (
    <ColorwayContext.Provider value={cw}>
      <ScreenContext.Provider value={screen}>{children}</ScreenContext.Provider>
    </ColorwayContext.Provider>
  );
}

function outside(): never {
  throw new Error('Drawn outside of LookProvider');
}

export function useColorway(): Colorway {
  return useContext(ColorwayContext) ?? outside();
}

export function useScreen(): Screen {
  return useContext(ScreenContext) ?? outside();
}
