/**
 * What a keyboard needs in a window or a browser and a phone doesn't: parts that are out of sight
 * leave the Tab order, a sheet keeps Tab inside itself and closes with Esc, and arrows walk between
 * neighbours. On a phone all of it does nothing.
 */
import { type RefObject, useEffect, useLayoutEffect, useRef } from 'react';
import { type HostInstance, Platform, type TextInputInstance } from 'react-native';

import { type Arrow, nextInDirection } from './direction';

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

/**
 * Ref for the field a sheet starts in. In a browser a sheet isn't in the page yet when its field is
 * made, and a sheet under it holds on to the focus for a moment longer, so this asks again until it has it.
 * A new number in `again` asks once more, for a field that lost the focus to Return or to a button.
 */
export function useFirstFocus(on: boolean, again = 0): RefObject<TextInputInstance | null> {
  const ref = useRef<TextInputInstance>(null);
  useEffect(() => {
    if (!ON_WEB || !on) return;
    let frame = 0;
    const ask = (left: number) => {
      frame = requestAnimationFrame(() => {
        ref.current?.focus();
        if (left > 0 && document.activeElement !== (ref.current as unknown)) ask(left - 1);
      });
    };
    ask(20);
    return () => cancelAnimationFrame(frame);
  }, [on, again]);
  return ref;
}

interface Layer {
  host: () => HTMLElement | null;
}
/** Sheets that are open, the topmost last. */
const layers: Layer[] = [];

/**
 * Keeps Tab inside a sheet, going round from its last stop to its first. One drawn in the app's own
 * window (`inWindow`) also gets what a browser's Modal does by itself: focus moves into it unless it is
 * there already, Esc closes it, and focus goes back where it was.
 */
export function useKeyboardLayer(active: boolean, inWindow: boolean, onClose: () => void): RefObject<HostInstance | null> {
  const ref = useRef<HostInstance>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!ON_WEB || !active) return;
    const layer: Layer = { host: () => element(ref) };
    const before = document.activeElement as HTMLElement | null;
    layers.push(layer);
    const host = layer.host();
    if (inWindow && host && !host.contains(document.activeElement)) host.focus({ preventScroll: true });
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
    // On the way up, as a Modal does, so one Esc never closes two sheets.
    const onEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && inWindow && onTop()) close.current();
    };
    document.addEventListener('keydown', onTab, true);
    document.addEventListener('keyup', onEscape);
    return () => {
      document.removeEventListener('keydown', onTab, true);
      document.removeEventListener('keyup', onEscape);
      layers.splice(layers.indexOf(layer), 1);
      if (inWindow && before?.isConnected) before.focus({ preventScroll: true });
    };
  }, [active, inWindow]);
  return ref;
}

/** Whether a sheet or a menu is open; Esc and the arrows belong to it then. */
export function sheetIsOpen(): boolean {
  return layers.length > 0 || document.querySelector('[role="dialog"],[role="menu"]') !== null;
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
