/** Work that can wait: it runs when the app has nothing else to do, so a finger is always heard first. */

/** Runs `work` in a quiet moment, at the latest after `most` ms. Returns how to call it off. */
export function whenIdle(work: () => void, most = 2000): () => void {
  if (typeof requestIdleCallback === 'function') {
    const id = requestIdleCallback(work, { timeout: most });
    return () => cancelIdleCallback(id);
  }
  const timer = setTimeout(work, 1);
  return () => clearTimeout(timer);
}
