/**
 * What a keyboard needs in a window or a browser and a phone doesn't: parts that are out of sight
 * leave the Tab order, a sheet keeps Tab inside itself and closes with Esc, and arrows walk between
 * neighbours. On a phone all of it does nothing.
 */
import { type RefObject, useEffect, useLayoutEffect, useRef } from 'react';
import { type HostInstance, Platform } from 'react-native';

export const ON_WEB = Platform.OS === 'web';

/** Everything Tab stops at. */
const STOPS = 'a[href],button,input,textarea,select,[tabindex]:not([tabindex="-1"])';

/** The element behind a view in a browser; null on a phone. */
const element = (ref: RefObject<HostInstance | null>) => (ON_WEB ? (ref.current as unknown as HTMLElement | null) : null);

/** Ref for a view that takes no focus and no click while `on`: a page off to the side, a deck under a sheet. */
export function useInert(on: boolean): RefObject<HostInstance | null> {
  const ref = useRef<HostInstance>(null);
  useLayoutEffect(() => {
    const page = element(ref);
    if (page) page.inert = on;
  }, [on]);
  return ref;
}

const seen = (e: HTMLElement) => e.getClientRects().length > 0 && !e.closest('[inert]') && e.getAttribute('aria-disabled') !== 'true' && !(e as HTMLButtonElement).disabled;

interface Layer {
  host: () => HTMLElement | null;
}
/** Sheets drawn in the app's own window that are open, the topmost last. */
const layers: Layer[] = [];

/**
 * Makes a sheet drawn in the app's own window behave like one in a Modal: focus moves into it unless
 * it is there already, Tab goes round inside, Esc closes it, and focus goes back where it was.
 */
export function useKeyboardLayer(active: boolean, onClose: () => void): RefObject<HostInstance | null> {
  const ref = useRef<HostInstance>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!ON_WEB || !active) return;
    const layer: Layer = { host: () => element(ref) };
    const before = document.activeElement as HTMLElement | null;
    layers.push(layer);
    const host = layer.host();
    if (host && !host.contains(document.activeElement)) host.focus({ preventScroll: true });
    const onTop = () => layers[layers.length - 1] === layer;
    const onTab = (e: KeyboardEvent) => {
      const inside = layer.host();
      if (e.key !== 'Tab' || !inside || !onTop()) return;
      const stops = [...inside.querySelectorAll<HTMLElement>(STOPS)].filter(seen);
      const at = document.activeElement as HTMLElement | null;
      const [first, last] = [stops[0], stops[stops.length - 1]];
      if (!first || !last) {
        e.preventDefault();
        return;
      }
      const outside = !at || !inside.contains(at);
      if (e.shiftKey ? outside || at === first || at === inside : outside || at === last) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };
    // On the way up, as the browser's own dialogs in this app do, so one Esc never closes two of them.
    const onEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && onTop()) close.current();
    };
    document.addEventListener('keydown', onTab, true);
    document.addEventListener('keyup', onEscape);
    return () => {
      document.removeEventListener('keydown', onTab, true);
      document.removeEventListener('keyup', onEscape);
      layers.splice(layers.indexOf(layer), 1);
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, [active]);
  return ref;
}

/** Whether a sheet or a menu is open; Esc and the arrows belong to it then. */
export function sheetIsOpen(): boolean {
  return layers.length > 0 || document.querySelector('[role="dialog"],[role="menu"]') !== null;
}

type Arrow = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';
export const isArrow = (key: string): key is Arrow => /^Arrow(Left|Right|Up|Down)$/.test(key);

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Which of `boxes` lies next in the direction of the arrow, seen from `from`; -1 at the edge. Pure. */
export function nextInDirection(from: Box, boxes: readonly Box[], arrow: Arrow): number {
  const mid = (b: Box) => ({ x: b.left + b.width / 2, y: b.top + b.height / 2 });
  const at = mid(from);
  const sideways = arrow === 'ArrowLeft' || arrow === 'ArrowRight';
  const sign = arrow === 'ArrowLeft' || arrow === 'ArrowUp' ? -1 : 1;
  let best = -1;
  let least = Infinity;
  boxes.forEach((box, i) => {
    const to = mid(box);
    const ahead = (sideways ? to.x - at.x : to.y - at.y) * sign;
    if (ahead < 2) return;
    // One in the same row or column wins over a nearer one that lies askew.
    const score = ahead + Math.abs(sideways ? to.y - at.y : to.x - at.x) * 4;
    if (score < least) {
      least = score;
      best = i;
    }
  });
  return best;
}

/** Moves focus to the neighbour of `from` among the elements `selector` names. */
export function focusNeighbour(from: HTMLElement, arrow: Arrow, selector: string): void {
  const others = [...document.querySelectorAll<HTMLElement>(selector)].filter((e) => e !== from && seen(e));
  const at = nextInDirection(from.getBoundingClientRect(), others.map((e) => e.getBoundingClientRect()), arrow);
  others[at]?.focus();
}

/** Props for a view only the browser reads; React Native's own types don't know them. */
export function webProps(props: Record<string, unknown>): object {
  return ON_WEB ? props : {};
}
