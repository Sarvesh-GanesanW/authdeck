/** The start picture stays until the first page is drawn, so nobody looks at an empty one. */
import * as SplashScreen from 'expo-splash-screen';
import { startTransition, useEffect, useLayoutEffect, useState } from 'react';

import { SHORT } from '../theme/motion';

/** After this time (ms) the start picture goes in any case: it must never lie over an app that runs. */
const LONGEST = 5000;

SplashScreen.setOptions({ fade: true, duration: SHORT });
SplashScreen.preventAutoHideAsync().catch(() => undefined);
setTimeout(SplashScreen.hide, LONGEST);

/**
 * The last thing on the first page, so with it everything else is there too.
 *
 * The phone gets the page at the end of the turn in which React made it, and after that the app has a lot to do:
 * it connects to the computer. A timer or a frame would have to wait until that is over. What React does next
 * comes in a turn of its own, after the page and before all of that.
 */
export function FirstPage(): null {
  const [handedOver, setHandedOver] = useState(false);
  useEffect(() => startTransition(() => setHandedOver(true)), []);
  useLayoutEffect(() => {
    if (handedOver) SplashScreen.hide();
  }, [handedOver]);
  return null;
}

/** Whether this device needs long to put a full page together. Only among the phones with Android there are such. */
export function drawsSlowly(): boolean {
  return false;
}
