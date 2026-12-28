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

/** Pictures until what is drawn now is on the screen: the thread that draws is held up by the ones before. */
const PICTURES = 3;

/**
 * Lets go once what was made last can be seen. A phone with little power then has all of it for its first page. At
 * the latest after `most` ms: while the app is out of sight nothing is drawn.
 */
export function onceShown(most = 3000): Promise<void> {
  if (typeof requestAnimationFrame !== 'function') return Promise.resolve();
  return new Promise((go) => {
    const timer = setTimeout(go, most);
    const wait = (pictures: number) => {
      if (pictures > 0) return void requestAnimationFrame(() => wait(pictures - 1));
      clearTimeout(timer);
      go();
    };
    wait(PICTURES);
  });
}
