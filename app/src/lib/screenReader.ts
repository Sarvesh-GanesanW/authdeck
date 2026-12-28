/**
 * Whether a screen reader is on (TalkBack, VoiceOver; a browser always says yes). What moves on the UI
 * thread alone keeps its spoken words up to date only for people who hear them.
 */
import { useSyncExternalStore } from 'react';
import { AccessibilityInfo } from 'react-native';

let on = false;
let asked = false;
const listeners = new Set<() => void>();

function set(now: boolean): void {
  if (now === on) return;
  on = now;
  listeners.forEach((notify) => notify());
}

function subscribe(notify: () => void): () => void {
  listeners.add(notify);
  if (!asked) {
    asked = true;
    // One listener for as long as the app runs.
    AccessibilityInfo.addEventListener('screenReaderChanged', set);
    AccessibilityInfo.isScreenReaderEnabled().then(set, () => {});
  }
  return () => listeners.delete(notify);
}

const get = () => on;

export function useScreenReader(): boolean {
  return useSyncExternalStore(subscribe, get, get);
}
