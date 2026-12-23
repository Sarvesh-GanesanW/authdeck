/**
 * The row at the top of the computer deck's window. On Windows and macOS the window has no frame of
 * its own: the system lays only its buttons over the page (desktop/src/main/deck/deckFrame.ts), and
 * this row draws the rest in the colours of the deck and is what the window is dragged by. The room it
 * takes counts as a safe area, as the status bar of a phone does, so pages, sheets, menus and messages
 * stay below it. On Linux and in a browser there is no such row.
 *
 * It lies over open sheets too, as a frame does: the system's buttons don't dim with the page.
 */
import { createContext, type ReactNode, useContext, useMemo, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { View } from 'react-native';
import { SafeAreaInsetsContext, useSafeAreaInsets } from 'react-native-safe-area-context';

import { IN_DECK } from '../platform/deviceNoun';
import { AuthDeckMark } from './art';
import { webProps } from './keyboard';
import { Text } from './Text';
import { useColorway } from './theme';
import { barOf, NO_BAR, type WindowControls } from './windowControls';

const controls = IN_DECK ? ((navigator as { windowControlsOverlay?: WindowControls }).windowControlsOverlay ?? null) : null;

function subscribe(changed: () => void): () => void {
  controls?.addEventListener('geometrychange', changed);
  return () => controls?.removeEventListener('geometrychange', changed);
}

/** As text, so React sees the same value until something moved. */
const measure = () => (controls ? JSON.stringify(barOf(controls, window.innerWidth)) : NO_BAR);

const Shown = createContext(false);

/** Whether the window's own row is there; it carries the name of the app then. */
export const useWindowBar = () => useContext(Shown);

export function WindowBar({ children }: { children: ReactNode }) {
  return IN_DECK ? <Framed>{children}</Framed> : children;
}

function Framed({ children }: { children: ReactNode }) {
  const cw = useColorway();
  const insets = useSafeAreaInsets();
  const bar = useSyncExternalStore(subscribe, measure);
  const { height, left, right } = JSON.parse(bar) as ReturnType<typeof barOf>;
  const inside = useMemo(() => ({ ...insets, top: Math.max(insets.top, height) }), [insets, height]);
  return (
    <Shown.Provider value={height > 0}>
      <SafeAreaInsetsContext.Provider value={inside}>{children}</SafeAreaInsetsContext.Provider>
      {height > 0
        ? createPortal(
            <View
              aria-hidden
              {...webProps({ dataSet: { windowBar: '' } })}
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                right: 0,
                height,
                // Over the sheets and menus, which react-native-web lays at 9999.
                zIndex: 10_000,
                paddingLeft: left + 14,
                paddingRight: right + 14,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 8,
                backgroundColor: cw.page,
              }}
            >
              <AuthDeckMark width={16} />
              <Text variant="label" weight="medium" tone="dim" numberOfLines={1}>
                AuthDeck
              </Text>
            </View>,
            document.body,
          )
        : null}
    </Shown.Provider>
  );
}
