import { AppState } from 'react-native';

/** Calls `back` each time the app comes to the front again. Gives the function that stops it. */
export function onReturn(back: () => void): () => void {
  const listening = AppState.addEventListener('change', (state) => {
    if (state === 'active') back();
  });
  return () => listening.remove();
}
