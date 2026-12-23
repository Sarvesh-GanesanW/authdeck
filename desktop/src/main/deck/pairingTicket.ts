import type { PairingWindow } from '../../../../agent/src/pairing.ts';
import type { DeckPairingTicket } from '../../shared/deckBridge.ts';
import { DeckError } from './errors.ts';

/** The deck connects over loopback only: the pair link names no other address. */
export const DECK_AGENT_HOST = '127.0.0.1';
/** How long a ticket's pairing (and an unused arming) lasts; the deck pairs in well under a second. */
export const DECK_TICKET_MS = 60_000;
/** Short retry delay and retry cap if closing the pairing window throws transiently. */
const CLOSE_RETRY_MS = 1_000;
const MAX_CLOSE_RETRIES = 10;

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
 * carry, but only once per time a person asked (arm()): an unpaired deck page asking on its own
 * gets nothing, so unpairing the deck sticks. The window this opened is closed when the deck says
 * it's done, or after DECK_TICKET_MS; one the agent window opened is never touched, and while that
 * view shows no ticket is given.
 */
export class DeckPairingTickets {
  /** The secret of the window this opened, so only that window is closed. */
  private openedSecret: string | null = null;
  /** Until when the one ticket a person asked for may be taken; null when none is armed. */
  private armedUntil: number | null = null;
  private cancelTimer: (() => void) | null = null;
  private readonly now: () => number;
  private readonly setTimer: (run: () => void, ms: number) => () => void;

  private readonly deps: PairingTicketDeps;

  constructor(deps: PairingTicketDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.setTimer = deps.setTimer ?? defaultTimer;
  }

  /** A person asked to pair the deck: allows one ticket within DECK_TICKET_MS. */
  arm(): void {
    this.armedUntil = this.now() + DECK_TICKET_MS;
  }

  /** No ticket may be taken until a person asks again. */
  disarm(): void {
    this.armedUntil = null;
  }

  /**
   * Asks the person with `confirm`; arms one ticket only when they said yes. A Cancel also ends
   * an arming left from before (Open Deck a moment ago), so no ticket survives a "no".
   */
  async armIfConfirmed(confirm: () => Promise<boolean>): Promise<boolean> {
    const confirmed = await confirm();
    if (confirmed) this.arm();
    else this.disarm();
    return confirmed;
  }

  ticket(): DeckPairingTicket {
    const agent = this.deps.agent();
    if (!agent) throw new DeckError('agent-not-running', 'AuthDeck Agent is still starting, or could not start. Open the agent window to see why.');
    if (this.deps.agentWindowServesPairing()) {
      throw new DeckError('pairing-busy', 'The agent window is showing its pairing code for another device. Pair that device first, or close its pairing view, then try again.');
    }
    if (!this.takeArming()) {
      throw new DeckError('not-armed', 'Pairing the deck needs your go-ahead. Choose Pair in the deck, or "Open a deck here" in the AuthDeck Agent window.');
    }
    this.done();
    const window = agent.openPairing();
    this.cancelTimer?.();
    this.openedSecret = window.pairSecret;
    this.cancelTimer = this.setTimer(() => this.done(), DECK_TICKET_MS);
    return {
      pairUrl: this.deps.pairLink(window.pairSecret, agent.port),
      pin: window.pin,
      closesAt: Math.min(window.closesAt, this.now() + DECK_TICKET_MS),
    };
  }

  /** True, once, when a person armed a ticket that hasn't lapsed. */
  private takeArming(): boolean {
    const armedUntil = this.armedUntil;
    this.armedUntil = null;
    return armedUntil !== null && this.now() <= armedUntil;
  }

  /** The deck paired or gave up, or the ticket ran out: closes the window it opened, if still open. */
  done(): void {
    this.closeOpened(MAX_CLOSE_RETRIES);
  }

  private closeOpened(retriesRemaining: number): void {
    this.cancelTimer?.();
    this.cancelTimer = null;
    const secret = this.openedSecret;
    if (secret === null) return;
    const agent = this.deps.agent();
    if (!agent) {
      this.openedSecret = null;
      return;
    }
    try {
      if (agent.pairingWindow()?.pairSecret === secret) agent.closePairing();
      this.openedSecret = null;
    } catch {
      // Closing failed transiently: preserve `openedSecret` and retry shortly instead of crashing
      // the timer callback or leaving the 10-minute pairing window open.
      if (retriesRemaining > 0) {
        this.cancelTimer = this.setTimer(() => this.closeOpened(retriesRemaining - 1), CLOSE_RETRY_MS);
      } else {
        this.openedSecret = null;
      }
    }
  }
}
