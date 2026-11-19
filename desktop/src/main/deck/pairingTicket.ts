import type { PairingWindow } from '../../../../agent/src/pairing.ts';
import type { DeckPairingTicket } from '../../shared/deckBridge.ts';
import { DeckError } from './errors.ts';

/** The deck connects over loopback only: the pair link names no other address. */
export const DECK_AGENT_HOST = '127.0.0.1';
/** How long a ticket's pairing stays open; the deck pairs in well under a second. */
export const DECK_TICKET_MS = 60_000;

/** The part of the running agent pairing needs. */
export interface TicketAgent {
  port: number;
  openPairing(): PairingWindow;
  closePairing(): void;
  pairingWindow(): PairingWindow | null;
}

export interface PairingTicketDeps {
  agent: () => TicketAgent | null;
  /** The pair link the QR code would carry for this secret, naming DECK_AGENT_HOST as the only address. */
  pairLink: (pairSecret: string, port: number) => string;
  /** True while the agent window shows its pairing view, which may be pairing a phone right now. */
  agentWindowServesPairing: () => boolean;
  now?: () => number;
  setTimer?: (run: () => void, ms: number) => () => void;
}

function defaultTimer(run: () => void, ms: number): () => void {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
}

/**
 * Opens the agent's ordinary pairing window for the deck and hands it what the QR code would
 * carry. The window this opened is closed when the deck says it's done, or after DECK_TICKET_MS;
 * one the agent window opened is never touched, and while that view shows no ticket is given.
 */
export class DeckPairingTickets {
  /** The secret of the window this opened, so only that window is closed. */
  private openedSecret: string | null = null;
  private cancelTimer: (() => void) | null = null;
  private readonly now: () => number;
  private readonly setTimer: (run: () => void, ms: number) => () => void;

  private readonly deps: PairingTicketDeps;

  constructor(deps: PairingTicketDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.setTimer = deps.setTimer ?? defaultTimer;
  }

  ticket(): DeckPairingTicket {
    const agent = this.deps.agent();
    if (!agent) throw new DeckError('agent-not-running', 'AuthDeck Agent is still starting, or could not start. Open the agent window to see why.');
    if (this.deps.agentWindowServesPairing()) {
      throw new DeckError('pairing-busy', 'The agent window is showing its pairing code for another device. Pair that device first, or close its pairing view, then try again.');
    }
    this.done();
    const window = agent.openPairing();
    this.openedSecret = window.pairSecret;
    this.cancelTimer = this.setTimer(() => this.done(), DECK_TICKET_MS);
    return {
      pairUrl: this.deps.pairLink(window.pairSecret, agent.port),
      pin: window.pin,
      closesAt: Math.min(window.closesAt, this.now() + DECK_TICKET_MS),
    };
  }

  /** The deck paired or gave up, or the ticket ran out: closes the window it opened, if still open. */
  done(): void {
    this.cancelTimer?.();
    this.cancelTimer = null;
    const secret = this.openedSecret;
    this.openedSecret = null;
    const agent = this.deps.agent();
    if (secret === null || !agent) return;
    if (agent.pairingWindow()?.pairSecret === secret) agent.closePairing();
  }
}
