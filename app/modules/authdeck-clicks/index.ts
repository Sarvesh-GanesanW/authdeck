/**
 * Short sounds on Android, such as the click of a key.
 *
 * Why: expo-audio keeps a player for every sound, and starting, stopping or rewinding one waits until the
 * phone has finished drawing. A key press does all three, twice, so on a slow phone the app stood still for
 * most of the time somebody typed. Here the sounds lie decoded in memory and a press only asks for one.
 *
 * Contract:
 * - `load` takes the names of sounds in the package (res/raw). It answers with a number for each, in the same
 *   order, 0 for one that isn't there.
 * - `play` returns at once. The sound starts over whatever is playing, also the music of another app, and is
 *   as loud as the phone's media volume times `volume`. It stays silent while the phone is set to vibrate or
 *   to silence, and while a sound is still being decoded.
 *
 * Android only: import it from files that end in .android.ts.
 */
import { requireNativeModule } from 'expo';

interface AuthdeckClicksNative {
  load(sounds: string[]): Promise<number[]>;
  play(id: number, volume: number): void;
}

export default requireNativeModule<AuthdeckClicksNative>('AuthdeckClicks');
