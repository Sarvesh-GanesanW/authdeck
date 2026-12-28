/** The players behind the app's sounds (sounds.ts) on iPhone and iPad and in a browser. Android has its own in voices.android.ts. */
import { type AudioPlayer, createAudioPlayer, setAudioModeAsync } from 'expo-audio';

import { whenIdle } from './idle';

/** A sound with its variations, which take turns. */
export interface Voice {
  play(): void;
}

/** Players per sound, so fast presses overlap instead of cutting each other off. */
const POOL_SIZE = 6;

/** A player in a ring, and whether it's waiting at the start of its sound. */
interface Slot {
  player: AudioPlayer;
  rewound: boolean;
}

/**
 * A ring of players cycling through a sound's variations. Each player rewinds as soon as
 * it finishes, so a press only has to start it: seeking first would make every click late.
 */
class Ring implements Voice {
  private slots: Slot[] = [];
  private next = 0;

  constructor(
    private readonly sources: number[],
    private readonly volume: number,
  ) {}

  /** Makes one more player; false once it has them all. */
  grow(): boolean {
    if (this.slots.length >= POOL_SIZE) return false;
    const player = createAudioPlayer(this.sources[this.slots.length % this.sources.length]);
    player.volume = this.volume;
    const slot: Slot = { player, rewound: true };
    player.addListener('playbackStatusUpdate', (status) => {
      if (!status.didJustFinish) return;
      player.pause();
      player
        .seekTo(0)
        .then(() => {
          slot.rewound = true;
        })
        .catch(() => undefined);
    });
    this.slots.push(slot);
    return true;
  }

  play() {
    const slot = this.slots[this.next];
    if (!slot) return;
    this.next = (this.next + 1) % this.slots.length;
    // A player still sounding (very fast presses) restarts, as it always did.
    if (!slot.rewound) slot.player.seekTo(0).catch(() => undefined);
    slot.rewound = false;
    slot.player.play();
  }
}

const rings: Ring[] = [];

export function voice(sources: number[], volume: number): Voice {
  const ring = new Ring(sources, volume);
  rings.push(ring);
  return ring;
}

/** Makes the players of all sounds. That takes a moment each, so they come one by one, when the app has nothing else to do. */
export function loadVoices(): void {
  // Mix with the user's music, and stay quiet when the iOS silent switch is on.
  setAudioModeAsync({ playsInSilentMode: false, interruptionMode: 'mixWithOthers' }).catch(() => undefined);
  const growNext = () => {
    try {
      if (rings.some((ring) => ring.grow())) whenIdle(growNext);
    } catch {
      // Without players every play() is a no-op.
    }
  };
  whenIdle(growNext);
}
