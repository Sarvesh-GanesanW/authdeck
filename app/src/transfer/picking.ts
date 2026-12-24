/**
 * Choosing files to send, from the picker to the transfers. The phone copies what was chosen in its
 * photo library before AuthDeck gets it, which takes a while with many photos or a long video: until
 * then the screen says so and offers to stop (screens/transfer/FilesSection.tsx).
 */
import { createStore } from 'zustand/vanilla';

import { THIS_DEVICE } from '../platform/deviceNoun';
import type { OutgoingFile, TransferNotice } from './controller';
import type { PickedFiles } from './pickers';

/**
 * `choosing`: the picker is in front. `getting-ready`: the phone copies what was chosen. `stopping`:
 * the person gave up on it, but the phone can't break off its copying, nor open another picker meanwhile.
 */
export type PickingState = 'idle' | 'choosing' | 'getting-ready' | 'stopping';

export interface PickingDeps {
  /** A picker covers the app, so its return to the front says that the picker closed. An iPhone doesn't tell. */
  hidesTheApp(): boolean;
  send(files: readonly OutgoingFile[]): Promise<void>;
  /** Throws away copies that nobody needs. */
  drop(files: readonly OutgoingFile[]): void;
  /** What was chosen in a picker while Android ended AuthDeck behind it; null when nothing was. */
  leftBehind(): Promise<PickedFiles | null>;
  say(notice: TransferNotice): void;
}

/** One picker, from its opening until its files are here. */
interface Round {
  /** The person gave up on it. */
  isStopped: boolean;
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export class Picking {
  readonly store = createStore<{ state: PickingState }>(() => ({ state: 'idle' }));
  private round: Round | null = null;

  constructor(private readonly deps: PickingDeps) {}

  /** Opens a picker, and sends what is chosen in it. */
  async choose(pick: () => Promise<PickedFiles>): Promise<void> {
    if (this.round) return;
    const round = this.begin(this.deps.hidesTheApp() ? 'choosing' : 'getting-ready');
    await this.follow(round, pick());
  }

  /** AuthDeck is in front again: the picker is closed, and what was chosen in it is on its way here. */
  cameToFront(): void {
    const { round } = this;
    if (!round || this.store.getState().state !== 'choosing') return;
    this.store.setState({ state: 'getting-ready' });
    // Had Android ended the screen behind the picker, that picker would never answer.
    void this.deps.leftBehind().then(
      (left) => (left ? this.follow(round, Promise.resolve(left)) : undefined),
      (err: unknown) => this.follow(round, Promise.reject(err)),
    );
  }

  /** Sends what was chosen when Android ended the whole app behind the picker. */
  async takeLeftBehind(): Promise<void> {
    if (this.round) return this.cameToFront();
    const round = this.begin('getting-ready');
    await this.follow(round, this.deps.leftBehind().then((left) => left ?? { files: [], unreadable: [] }));
  }

  /** Gives up on what is being copied: nothing of it is sent. */
  stop(): void {
    if (!this.round) return;
    this.round.isStopped = true;
    this.store.setState({ state: 'stopping' });
  }

  private begin(state: PickingState): Round {
    this.round = { isStopped: false };
    this.store.setState({ state });
    return this.round;
  }

  /** Waits for the files of [round], and sends them unless the person gave up on them. */
  private async follow(round: Round, coming: Promise<PickedFiles>): Promise<void> {
    let picked: PickedFiles;
    try {
      picked = await coming;
    } catch (err) {
      const didOpen = this.store.getState().state !== 'choosing';
      if (this.end(round) && !round.isStopped) this.deps.say(didOpen ? NOT_COPIED : { tone: 'fail', title: "Couldn't open the picker", detail: messageOf(err) });
      return;
    }
    if (!this.end(round)) return;
    if (round.isStopped) return this.deps.drop(picked.files);
    this.tellUnreadable(picked.unreadable);
    if (picked.files.length === 0) return;
    await this.deps.send(picked.files).catch((err: unknown) => this.deps.say({ tone: 'fail', title: "Couldn't send them", detail: messageOf(err) }));
  }

  /** True the first time only: a round ends once, also when both its picker and what was left behind answer. */
  private end(round: Round): boolean {
    if (this.round !== round) return false;
    this.round = null;
    this.store.setState({ state: 'idle' });
    return true;
  }

  private tellUnreadable(unreadable: readonly string[]): void {
    if (unreadable.length === 0) return;
    const what = unreadable.length === 1 ? unreadable[0]! : `${unreadable.length} of the files`;
    this.deps.say({ tone: 'fail', title: `AuthDeck couldn't read ${what}`, detail: 'Pick it again, or pick another copy. The rest are on their way.' });
  }
}

/** The picker hands over all of them or none, and doesn't say which one it was. */
const NOT_COPIED: TransferNotice = {
  tone: 'fail',
  title: 'Nothing was sent',
  detail: `One of them couldn't be copied. Check that ${THIS_DEVICE} has room, or choose them again without those that are only in the cloud.`,
};
