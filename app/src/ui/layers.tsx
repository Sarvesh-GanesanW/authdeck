/**
 * What lies over the whole app on a phone or tablet: sheets and menus. They are drawn in the app's own
 * window, one above the other in the order they opened, wherever in the app they are written down.
 *
 * React Native's Modal makes a window of its own for each. Making one takes a slow phone a good part of
 * a tenth of a second before anything moves, the block on screenshots covers the app's window only, and
 * the keyboard has to be handled twice. In a browser and in the computer deck they stay Modals: there a
 * Modal is only a part of the page, and it keeps the focus of the keyboard.
 */
import { type Context, type ReactNode, use, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { BackHandler, StyleSheet, View } from 'react-native';
import { create } from 'zustand';

interface Layer {
  id: number;
  element: ReactNode;
  /** Android's back button. Null while the layer is on its way out: the next one below answers then. */
  back: (() => void) | null;
}

const useLayers = create<{ list: Layer[] }>()(() => ({ list: [] }));

/**
 * Contexts a layer takes along: it hangs on the root of the app, where the ones around its place in the
 * code are out of reach.
 */
const carried: Context<unknown>[] = [];

/** Marks a context whose value sheets and menus need as well. */
export function carry<T>(context: Context<T>): Context<T> {
  carried.push(context as Context<unknown>);
  return context;
}

let lastId = 0;

function put(layer: Layer): void {
  useLayers.setState(({ list }) => ({
    list: list.some((l) => l.id === layer.id) ? list.map((l) => (l.id === layer.id ? layer : l)) : [...list, layer],
  }));
}

/** Draws `children` over the whole app, above everything that was open before, for as long as it is mounted. */
export function InLayer({ children, onBack }: { children: ReactNode; onBack: (() => void) | null }) {
  const [id] = useState(() => ++lastId);
  // The latest `onBack` is called, but only its coming and going is told: it may be new in every render.
  const latest = useRef(onBack);
  latest.current = onBack;
  let element = children;
  for (const context of carried) {
    const value = use(context);
    element = <context.Provider value={value}>{element}</context.Provider>;
  }
  useLayoutEffect(() => {
    put({ id, element, back: onBack ? () => latest.current?.() : null });
  });
  useLayoutEffect(() => () => useLayers.setState(({ list }) => ({ list: list.filter((l) => l.id !== id) })), [id]);
  return null;
}

/** Whether something lies over the app's pages now. */
export function useCovered(): boolean {
  return useLayers((s) => s.list.some((l) => l.back !== null));
}

/** Where the layers are drawn: once, at the root of the app, after its pages. */
export function LayerHost() {
  const list = useLayers((s) => s.list);
  const top = list.findLast((l) => l.back !== null);
  const topId = top?.id ?? 0;
  // Asked anew whenever another one is on top, so it always comes before the pages below.
  useEffect(() => {
    if (!topId) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      const open = useLayers.getState().list.findLast((l) => l.back !== null);
      open?.back?.();
      return open !== undefined;
    });
    return () => sub.remove();
  }, [topId]);
  return list.map((layer) => (
    <View
      key={layer.id}
      pointerEvents="box-none"
      style={StyleSheet.absoluteFill}
      // A screen reader stays in the topmost one, as it does in a window of its own.
      accessibilityViewIsModal={layer.id === topId}
      importantForAccessibility={topId === 0 || layer.id === topId ? 'auto' : 'no-hide-descendants'}
    >
      {layer.element}
    </View>
  ));
}
