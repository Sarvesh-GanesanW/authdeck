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

/** The part of DeckPairingTickets a person's request arms. */
export interface ArmableTickets {
  arm(): void;
  armIfConfirmed(confirm: () => Promise<boolean>): Promise<boolean>;
}

export interface DeckPairingRequestDeps {
  tickets: ArmableTickets;
  unpaired: DeckUnpairedMark;
  /** A device paired as the computer deck is in the agent's config. */
  isPaired: () => boolean;
  /** "Pair this deck with AuthDeck Agent again?" in a native dialog; true on Pair again. */
  confirmPairAgain: () => Promise<boolean>;
}

/**
 * Who may arm the deck's one pairing ticket, and when. Open Deck in the menu arms it only for a
 * deck this computer never unpaired; after an unpairing it just shows the deck, which offers Pair
 * again. "Use this computer as a deck" in the agent window and a confirmed Pair again are a
 * person asking outright: they arm it and forget the unpairing.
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

  /** Open Deck in the tray menu. */
  openedFromMenu(): void {
    if (this.deps.isPaired() || this.deps.unpaired.isSet()) return;
    this.deps.tickets.arm();
  }

  /** "Use this computer as a deck" (or "Open deck") in the agent window. */
  askedToUseDeck(): void {
    if (this.deps.isPaired()) return;
    this.deps.unpaired.clear();
    this.deps.tickets.arm();
  }

  /** This computer unpaired the deck (its row in the agent window). */
  unpairedHere(): void {
    this.deps.unpaired.set();
  }
}
