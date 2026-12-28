/**
 * Carrying a key to another place on its page: held for a moment, then dragged. There is one gesture for
 * the whole page. The key follows the finger on the UI thread; the app hears of it only when the key is
 * over another place, and the keys in between make way.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { GestureStateManager, usePanGesture } from 'react-native-gesture-handler';
import { makeMutable, type SharedValue, useSharedValue, withSpring } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { haptics } from '../../lib/haptics';
import type { DeckKey } from '../../state/model';
import { springs } from '../../theme/motion';
import { type Geo, previewSlot, slotAt, slotOrigin, slotUnder } from './grid';

const DRAG_HOLD_MS = 170;

/** Where a key is drawn: its top-left corner, and whether it lies over the others. It belongs to the key, not to the slot it is in. */
export interface KeyPlace {
  x: SharedValue<number>;
  y: SharedValue<number>;
  z: SharedValue<number>;
}

/** Lets a key fly to a corner. It stays over the others until it lies there, if it was over them. */
export function flyTo(place: KeyPlace, x: number, y: number): void {
  'worklet';
  place.x.value = withSpring(x, springs.settle);
  place.y.value = withSpring(y, springs.settle, (landed) => {
    'worklet';
    if (landed) place.z.value = 1;
  });
}

/** The key in the hand, and the slot everybody has meanwhile. */
interface Carry {
  id: string;
  slotOf: ReadonlyMap<string, number>;
}

export function useKeyDrag({ slots, geo, editing, onMove }: { slots: readonly (DeckKey | null)[]; geo: Geo; editing: boolean; onMove: (from: number, to: number) => void }) {
  const known = useRef(new Map<string, KeyPlace>()).current;
  const places = useMemo(
    () =>
      slots.map((k, i) => {
        if (!k) return null;
        let place = known.get(k.id);
        if (!place) {
          const { x, y } = slotOrigin(geo, i);
          place = { x: makeMutable(x), y: makeMutable(y), z: makeMutable(1) };
          known.set(k.id, place);
        }
        return place;
      }),
    // The grid counts only for a key that is new here; the others move from where they are (DeckKeyView).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [slots, known],
  );
  useEffect(() => {
    const there = new Set(slots.map((k) => k?.id));
    for (const id of known.keys()) if (!there.has(id)) known.delete(id);
  }, [slots, known]);

  const [carry, setCarry] = useState<Carry | null>(null);
  /** The key in the hand, by its id: the page may change under it. */
  const carried = useRef<string | null>(null);
  const now = useRef({ slots, onMove });
  now.current = { slots, onMove };

  const over = useCallback((to: number) => {
    const { slots: all } = now.current;
    const id = carried.current;
    const from = all.findIndex((k) => k?.id === id);
    if (!id || from < 0) return;
    const slotOf = new Map<string, number>();
    all.forEach((k, i) => {
      if (k) slotOf.set(k.id, previewSlot(i, from, to));
    });
    setCarry({ id, slotOf });
  }, []);
  const lift = useCallback(
    (from: number) => {
      haptics.lift();
      carried.current = now.current.slots[from]?.id ?? null;
      over(from);
    },
    [over],
  );
  const hover = useCallback(
    (to: number) => {
      haptics.tick();
      over(to);
    },
    [over],
  );
  const drop = useCallback((to: number) => {
    const from = now.current.slots.findIndex((k) => k?.id === carried.current);
    carried.current = null;
    // The page first: until the hand is empty everybody keeps the slot they have in it anyway.
    if (from >= 0 && from !== to) now.current.onMove(from, to);
    setCarry(null);
  }, []);

  const inHand = useSharedValue<KeyPlace | null>(null);
  const slot = useSharedValue(-1);
  const start = useSharedValue({ x: 0, y: 0 });

  const drag = usePanGesture({
    enabled: editing,
    activateAfterLongPress: DRAG_HOLD_MS,
    onTouchesDown: (e) => {
      'worklet';
      if (inHand.value) return;
      const finger = e.allTouches[0];
      const at = finger ? slotUnder(geo, finger.x, finger.y) : -1;
      slot.value = at;
      // Only a key can be carried. An empty place keeps its own press, however long it takes.
      if (!places[at]) GestureStateManager.fail(e.handlerTag);
    },
    onActivate: () => {
      'worklet';
      const place = places[slot.value];
      if (!place) return;
      inHand.value = place;
      start.value = { x: place.x.value, y: place.y.value };
      place.z.value = 100;
      scheduleOnRN(lift, slot.value);
    },
    onUpdate: (e) => {
      'worklet';
      const place = inHand.value;
      if (!place) return;
      place.x.value = start.value.x + e.translationX;
      place.y.value = start.value.y + e.translationY;
      const to = slotAt(geo, place.x.value, place.y.value);
      if (to === slot.value) return;
      slot.value = to;
      scheduleOnRN(hover, to);
    },
    onFinalize: () => {
      'worklet';
      const place = inHand.value;
      if (!place) return;
      inHand.value = null;
      const { x, y } = slotOrigin(geo, slot.value);
      flyTo(place, x, y);
      scheduleOnRN(drop, slot.value);
    },
  });

  return { drag, places, carry };
}
