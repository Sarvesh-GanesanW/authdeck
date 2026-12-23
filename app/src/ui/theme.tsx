import { useMemo } from 'react';
import { useColorScheme, useWindowDimensions } from 'react-native';

import { IN_DECK } from '../platform/deviceNoun';
import { COLORWAYS, type Colorway } from '../theme/colorways';
import { useStore } from '../state/store';

export function useColorway(): Colorway {
  const setting = useStore((s) => s.settings.colorway);
  const scheme = useColorScheme();
  if (setting === 'system') return scheme === 'light' ? COLORWAYS.paper : COLORWAYS.graphite;
  return COLORWAYS[setting];
}

export interface Screen {
  width: number;
  height: number;
  landscape: boolean;
  /** Phone-sized: shorter side under 600 dp. In the computer deck a window that is narrow; a low one is still a window. */
  compact: boolean;
  /** Wide enough for side panes (tablets, desktops, phones in landscape stay compact). */
  wide: boolean;
}

export function useScreen(): Screen {
  const { width, height } = useWindowDimensions();
  return useMemo(() => {
    const compact = (IN_DECK ? width : Math.min(width, height)) < 600;
    return { width, height, landscape: width > height, compact, wide: !compact && width >= 900 };
  }, [width, height]);
}
