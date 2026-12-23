import type { DeckEventName, DeckEvents } from '../protocol';

/** A signed-in session as the deck sees it. */
export interface DeckPeer {
  deviceId: string;
  deviceName: string;
  /** The website this browser belongs to; null for a phone, a tablet or the app's browser build. */
  site: string | null;
  /** Gets deck.changed and deck.state: every website, and a device once it called deck.list. */
  listens: boolean;
  /** Gets deck.wanted: a device that called deck.share. */
  shares: boolean;
  send<E extends DeckEventName>(event: E, data: DeckEvents[E]): void;
}

export interface DeckLinkPort {
  peers(): DeckPeer[];
  /** The next number in the agent's one list of what ran. */
  nextActionId(): number;
}
