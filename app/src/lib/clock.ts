/**
 * One clock for everything that is written anew as time goes by: codes, "ends in 4:32", "locks in 3 min".
 * It ticks on the second boundary, and only while something on screen follows it. Each says what it reads
 * from the clock and is drawn anew only when that changes, never the screen around it.
 */
import { useCallback, useSyncExternalStore } from 'react';

const listeners = new Set<() => void>();
let second = currentSecond();
let timer: ReturnType<typeof setTimeout> | null = null;

function currentSecond(): number {
  return Math.floor(Date.now() / 1000);
}

function scheduleTick(): void {
  // A few ms past the boundary, so the new second has surely begun when the tick reads it.
  timer = setTimeout(tick, 1000 - (Date.now() % 1000) + 5);
}

function tick(): void {
  second = currentSecond();
  listeners.forEach((notify) => notify());
  if (listeners.size > 0) scheduleTick();
  else timer = null;
}

function subscribe(notify: () => void): () => void {
  listeners.add(notify);
  if (!timer) {
    // The clock may have been idle: catch up before the first scheduled tick.
    second = currentSecond();
    scheduleTick();
  }
  return () => {
    listeners.delete(notify);
    if (listeners.size === 0 && timer) {
      clearTimeout(timer);
      timer = null;
    }
  };
}

const noSubscription = () => () => {};

/** What `read` makes of the current second (Unix time), re-rendering when that changes, while `running`. */
export function useClock<T extends string | number | boolean>(running: boolean, read: (second: number) => T): T {
  const subscribeIfRunning = useCallback((notify: () => void) => (running ? subscribe(notify) : noSubscription()), [running]);
  const get = () => read(second);
  const ticked = useSyncExternalStore(subscribeIfRunning, get, get);
  // Stopped, the shared value may be stale from the last time the clock ran.
  return running ? ticked : read(currentSecond());
}

const itself = (s: number) => s;

/** The current second (Unix time), re-rendering on each new second while `running`. */
export function useSecond(running: boolean): number {
  return useClock(running, itself);
}
