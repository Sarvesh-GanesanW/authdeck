import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { OneAtATime } from '../lib/oneAtATime';

/**
 * Android can make the app's window anew while the program goes on, for example when the text of the phone gets
 * another size. React Native takes the old page down in its own time, now and then only after the new one is up.
 * What a page starts when it comes and ends when it goes (the link to the computer, files on their way, a screen
 * that stays on) would then end right after it was started. So a new page waits for the end of the old one.
 */
const windows = new OneAtATime(3000);

/** Whether this window is the only one of the app. Until then nothing that starts or ends anything may be on it. */
export function useOnlyWindow(): boolean {
  const [only, setOnly] = useState(() => windows.free);
  const leave = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    let mine = false;
    leave.current = windows.enter(() => {
      mine = true;
      setOnly(true);
    });
    if (!mine) setOnly(false);
  }, []);
  // It ends in one go with everything on its page, and the one that waits is drawn only after that.
  useEffect(() => () => leave.current?.(), []);
  return only;
}
