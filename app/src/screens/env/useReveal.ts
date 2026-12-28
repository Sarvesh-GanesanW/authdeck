/** A set sheet's revealed value: one at a time, hidden after ENV_REVEAL_MS. */
import { useEffect, useRef, useState } from 'react';

import { type RevealedValue, RevealTimer } from './reveal';

export interface Reveal {
  shown: RevealedValue | null;
  /** Whole seconds until it hides, as of now. The words that count them down follow the clock themselves. */
  secondsLeft(): number | null;
  /** The name being read, before its value arrives. */
  loading: string | null;
  toggle(name: string, load: () => Promise<string>): Promise<void>;
}

export function useReveal(): Reveal {
  const [shown, setShown] = useState<RevealedValue | null>(null);
  const [loading, setLoading] = useState<string | null>(null);
  const timer = useRef<RevealTimer | null>(null);
  timer.current ??= new RevealTimer(setShown);

  useEffect(() => () => timer.current?.dispose(), []);

  const toggle = async (name: string, load: () => Promise<string>) => {
    const reveal = timer.current!;
    if (reveal.shown?.name === name) {
      reveal.hide();
      return;
    }
    setLoading(name);
    try {
      await reveal.reveal(name, load);
    } finally {
      setLoading((current) => (current === name ? null : current));
    }
  };

  return { shown, secondsLeft: () => timer.current?.secondsLeft() ?? null, loading, toggle };
}
