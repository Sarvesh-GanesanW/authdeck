/**
 * What is heavy and out of sight at first waits until its page or sheet stands. A press is then answered
 * by the movement at once, and nothing large is built while it is going on.
 */
import { createContext, type ReactNode, startTransition, useContext, useEffect, useState } from 'react';

import { whenIdle } from '../lib/idle';

/** Whether a page or a sheet has come to rest. */
export class Standing {
  private on = false;
  private readonly waiting = new Set<() => void>();

  get stands(): boolean {
    return this.on;
  }

  /** It has arrived: what waited is told, in the order in which it was asked. */
  stand(): void {
    if (this.on) return;
    this.on = true;
    const waiting = [...this.waiting];
    this.waiting.clear();
    for (const tell of waiting) tell();
  }

  /** It is about to come again. */
  reset(): void {
    this.on = false;
  }

  /** Calls `tell` once it stands. Returns how to call it off. */
  wait(tell: () => void): () => void {
    this.waiting.add(tell);
    return () => this.waiting.delete(tell);
  }
}

export const StandsContext = createContext<Standing | null>(null);

/** False while the page or sheet around this is still on its way, then true for good. `first`: before everything else that waits. */
export function useStands(first = false): boolean {
  const around = useContext(StandsContext);
  const [stands, setStands] = useState(() => around?.stands ?? true);
  useEffect(() => {
    if (stands || !around) return;
    // It may have arrived between the drawing and this. A transition lets a press through in between, and what is first.
    const go = () => (first ? setStands(true) : startTransition(() => setStands(true)));
    if (around.stands) {
      go();
      return;
    }
    return around.wait(go);
  }, [around, stands, first]);
  return stands;
}

/**
 * How many of the `all` rows of a long list are drawn. The first ones come with the page, the others once it
 * stands, a few at a time and whenever the app has nothing else to do. So opening a page takes as long with a
 * hundred rows as with ten.
 */
export function usePieces(all: number, first: number, step = 6): number {
  const stands = useStands();
  const [count, setCount] = useState(first);
  const missing = count < all;
  useEffect(() => {
    if (!stands || !missing) return;
    return whenIdle(() => startTransition(() => setCount((n) => n + step)));
  }, [stands, missing, count, step]);
  return Math.min(all, count);
}

/** Rows drawn that way. */
export function Pieces<T>({ items, first, step, children }: { items: readonly T[]; first: number; step?: number; children: (item: T, index: number) => ReactNode }) {
  return items.slice(0, usePieces(items.length, first, step)).map(children);
}

/** Its children come once the page or sheet around it stands; `hold` keeps their place until then. */
export function Later({ children, hold = null }: { children: ReactNode; hold?: ReactNode }) {
  return useStands() ? children : hold;
}
