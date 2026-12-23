import type { AgentEvent } from '../../../agent/src/events.ts';
import type { DeviceForm } from '../../../agent/src/protocol.ts';
import { isComputerDeck } from '../shared/state.ts';
import type { DeckMenuOpening } from './deck/deckPairingRequests.ts';

/** The deck as DeckRouting needs it; ComputerDeck and its window in the app. */
export interface RoutedDeck {
  isPaired(): boolean;
  /** Open Deck in the tray menu: arms a ticket when it may, and says which window to show. */
  openedFromMenu(): DeckMenuOpening;
  /** "Open a deck here" in the agent window: arms a ticket. */
  askedToUseDeck(): void;
  show(): void;
  /** Closes the deck window for real (it is made again when next opened). */
  close(): void;
}

/** The agent window as DeckRouting needs it. */
export interface RoutedAgentWindow {
  /** Shows and focuses the window. */
  show(): void;
  /** Whether the window shows the pairing view for another device. */
  setPairingRequested(requested: boolean): void;
  /** Hides the window when it is on screen showing its pairing view. */
  hideIfServingPairing(): void;
}

export interface DeckRoutingDeps {
  deck: RoutedDeck;
  agentWindow: RoutedAgentWindow;
  /** The paired devices, as the agent's config lists them now. */
  devices: () => readonly { deviceId: string; form?: DeviceForm }[];
  isQuitting: () => boolean;
}

/**
 * Which of the app's two windows shows when the deck is opened or stops being paired. A deck that
 * can't pair is never shown: Open Deck after this computer unpaired it shows the agent window,
 * and a deck unpaired by any path (its row, a phone, Reset deck) closes and leaves the agent
 * window on its devices list, where the person chooses "Open a deck here" or another device.
 */
export class DeckRouting {
  /**
   * Ids of devices seen paired as the deck and not yet seen removed. Tracking across agentChanged
   * calls catches both explicit `device.revoked` events and CLI revocations of a disconnected deck
   * (where the device leaves the config without an active session to emit `device.revoked`).
   */
  private deckIds: ReadonlySet<string> = new Set();

  private readonly deps: DeckRoutingDeps;

  constructor(deps: DeckRoutingDeps) {
    this.deps = deps;
  }

  /** Call on every change the agent reports; closes the deck when it is revoked or leaves the config. */
  agentChanged(event?: AgentEvent): void {
    const current = new Set(this.deps.devices().filter(isComputerDeck).map((device) => device.deviceId));
    let deckLeft = false;
    for (const deviceId of this.deckIds) {
      if (!current.has(deviceId)) deckLeft = true;
    }
    if (event?.type === 'device.revoked' && this.deckIds.has(event.deviceId)) {
      deckLeft = true;
      current.delete(event.deviceId);
    }
    this.deckIds = current;
    if (deckLeft) this.deckLeft();
  }

  /** Open Deck in the tray menu. */
  openFromMenu(): void {
    if (this.deps.isQuitting()) return;
    if (this.deps.deck.openedFromMenu() === 'agent-window') return this.showMainPage();
    this.showDeck();
  }

  /** "Open a deck here" in the agent window. */
  openFromAgentWindow(): void {
    if (this.deps.isQuitting()) return;
    this.deps.deck.askedToUseDeck();
    this.showDeck();
  }

  /** Closes the deck and shows the agent window's devices list (its pairing view only when no device is left). */
  deckLeft(): void {
    this.deps.deck.close();
    if (this.deps.isQuitting()) return;
    this.showMainPage();
  }

  private showMainPage(): void {
    this.deps.agentWindow.setPairingRequested(false);
    this.deps.agentWindow.show();
  }

  /**
   * A deck that isn't paired yet takes over from the agent window's pairing view, which would
   * otherwise keep pairing open for a phone and refuse the deck its ticket.
   */
  private showDeck(): void {
    if (!this.deps.deck.isPaired()) this.deps.agentWindow.hideIfServingPairing();
    this.deps.deck.show();
  }
}
