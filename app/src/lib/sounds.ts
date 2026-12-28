/**
 * Mechanical key sounds, respecting the user's setting. The files come from
 * scripts/gen-sounds.mjs. Sound is decoration: if a player fails, the press goes on silently.
 */
import { useStore } from '../state/store';
import { loadVoices, type Voice, voice } from './voices';

const KEY_DOWN = [
  require('../../assets/sounds/key-down-1.wav'),
  require('../../assets/sounds/key-down-2.wav'),
  require('../../assets/sounds/key-down-3.wav'),
];
const KEY_UP = [
  require('../../assets/sounds/key-up-1.wav'),
  require('../../assets/sounds/key-up-2.wav'),
  require('../../assets/sounds/key-up-3.wav'),
];
const TICK = [require('../../assets/sounds/tick.wav')];

const KEY_VOLUME = 0.55;
const TICK_VOLUME = 0.35;

const keyDown = voice(KEY_DOWN, KEY_VOLUME);
const keyUp = voice(KEY_UP, KEY_VOLUME);
const tick = voice(TICK, TICK_VOLUME);

function play(sound: Voice) {
  if (!useStore.getState().settings.keySounds) return;
  try {
    sound.play();
  } catch {
    // A broken audio session must never break a key press.
  }
}

export const sounds = {
  /** Gets the sounds ready before the first press needs one, if the person wants them at all. Call once at startup; it returns how to stop waiting for that. */
  load() {
    let ready = false;
    const get = (wanted: boolean) => {
      if (ready || !wanted) return;
      ready = true;
      loadVoices();
    };
    get(useStore.getState().settings.keySounds);
    return useStore.subscribe((s) => get(s.settings.keySounds));
  },
  keyDown: () => play(keyDown),
  keyUp: () => play(keyUp),
  /** Small controls: tabs, buttons, switches. */
  tick: () => play(tick),
};
