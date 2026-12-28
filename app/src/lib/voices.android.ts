/** The players behind the app's sounds (sounds.ts) on Android: the app's own, which start one without a wait (modules/authdeck-clicks). */
import { Image } from 'react-native';

import clicks from '../../modules/authdeck-clicks';

/** A sound with its variations, which take turns. */
export interface Voice {
  play(): void;
}

const voices: { sources: number[]; ids: number[] }[] = [];

export function voice(sources: number[], volume: number): Voice {
  const known = { sources, ids: [] as number[] };
  voices.push(known);
  let next = 0;
  return {
    play: () => {
      const id = known.ids[next];
      if (!id) return;
      next = (next + 1) % known.ids.length;
      clicks.play(id, volume);
    },
  };
}

/** The name a sound has in the package. In a development build the packer sends it instead, and it stays silent. */
const nameOf = (source: number) => Image.resolveAssetSource(source)?.uri ?? '';

/** Decodes all sounds. Until that is done, and for a sound that fails, play() does nothing. */
export function loadVoices(): void {
  for (const known of voices) {
    clicks
      .load(known.sources.map(nameOf))
      .then((ids) => {
        known.ids = ids.filter((id) => id > 0);
      })
      .catch(() => undefined);
  }
}
