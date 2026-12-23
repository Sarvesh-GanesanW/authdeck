import fs from 'node:fs';
import path from 'node:path';
import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE } from './atomicFile.ts';
import { sharedWhileOpen } from './sharedAnswer.ts';

/**
 * `<home>/deck/unpaired`: present while this computer has unpaired the deck and no person has
 * asked to pair it since. A file, so it survives a restart; in the deck folder, so Reset deck
 * (which deletes that folder and pairs fresh) clears it too.
 */
export class DeckUnpairedMark {
  private readonly file: string;

  constructor(file: string) {
    this.file = file;
  }

  isSet(): boolean {
    return fs.existsSync(this.file);
  }

  set(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: PRIVATE_DIR_MODE });
    fs.writeFileSync(this.file, '', { mode: PRIVATE_FILE_MODE });
  }

  clear(): void {
    fs.rmSync(this.file, { force: true });
  }
}

/** The question before the deck pairs from its own page, first time or again (a native dialog in the app). */
export const PAIR_DECK_CONFIRMATION = {
  message: 'Pair this deck with AuthDeck Agent?',
  detail: 'The deck on this computer connects to AuthDeck Agent here. Nothing leaves this computer.',
  buttons: ['Pair', 'Cancel'],
  pairButton: 0,
  /** Cancel is the default and what Escape picks. */
  cancelButton: 1,
} as const;

/** The part of DeckPairingTickets a person's request arms, disarms, or closes. */
export interface ArmableTickets {
  arm(): void;
  disarm(): void;
  done(): void;
  armIfConfirmed(confirm: () => Promise<boolean>): Promise<boolean>;
}

export interface DeckPairingRequestDeps {
  tickets: ArmableTickets;
  unpaired: DeckUnpairedMark;
  /** A device paired as the computer deck is in the agent's config. */
  isPaired: () => boolean;
  /** "Pair this deck with AuthDeck Agent?" in a native dialog; true on Pair. */
  confirmPairAgain: () => Promise<boolean>;
}

/** Which window Open Deck in the tray menu shows. */
export type DeckMenuOpening = 'deck' | 'agent-window';

/**
 * Who may arm the deck's one pairing ticket, and when. Open Deck in the menu arms it only for a
 * deck this computer never unpaired; after an unpairing it shows the agent window instead, where
 * the person chooses "Open a deck here" or another device. "Open a deck here" and a confirmed Pair
 * in the deck are a person asking outright: they arm it and forget the unpairing.
 */
export class DeckPairingRequests {
  /** Asks in the dialog, or joins the dialog already open. */
  readonly pairAgain: () => Promise<boolean>;
  private readonly deps: DeckPairingRequestDeps;

  constructor(deps: DeckPairingRequestDeps) {
    this.deps = deps;
    this.pairAgain = sharedWhileOpen(async () => {
      const confirmed = await deps.tickets.armIfConfirmed(deps.confirmPairAgain);
      if (confirmed) deps.unpaired.clear();
      return confirmed;
    });
  }

  /**
   * Open Deck in the tray menu. A deck this computer unpaired can't pair from there, so the agent
   * window shows instead of a deck window that could only fail.
   */
  openedFromMenu(): DeckMenuOpening {
    if (this.deps.isPaired()) return 'deck';
    if (this.deps.unpaired.isSet()) return 'agent-window';
    this.deps.tickets.arm();
    return 'deck';
  }

  /** "Open a deck here" (or "Open deck") in the agent window. */
  askedToUseDeck(): void {
    if (this.deps.isPaired()) return;
    this.deps.unpaired.clear();
    this.deps.tickets.arm();
  }

  /** This computer unpaired the deck (its row in the agent window). */
  unpairedHere(): void {
    this.deps.tickets.disarm();
    this.deps.tickets.done();
    this.deps.unpaired.set();
  }
}
