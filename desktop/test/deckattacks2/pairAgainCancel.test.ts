/**
 * Second security review of the computer deck (branch computer-deck): after an unpairing, "the
 * deck pairs only if you confirm there" is kept by the deck page, not by the main process.
 *
 * docs/computer-deck.md: "Once you unpair the deck in the agent window, it stays unpaired. It never
 * pairs again by itself, even if you open it again from the menu ... the deck pairs only if you
 * confirm there." In the main process:
 * - Open Deck arms a ticket whenever the deck isn't paired (main.ts showDeck), so also right after
 *   an unpairing;
 * - Cancel in the "Pair this deck with AuthDeck Agent again?" dialog (armIfConfirmed) leaves that
 *   arming in place for the rest of its 60 seconds.
 * So a deck page that asks for a ticket after the person said Cancel gets one. Today's page
 * doesn't ask (DeckPairingFlow waits on its unpaired screen); the earlier fix's point was that the
 * page alone can't re-pair, and here it can, for a minute after Open Deck.
 *
 * Expected: a Cancel in the Pair again dialog leaves no ticket to take. This test fails while an
 * earlier Open Deck arming survives it.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PairingWindow } from '../../../agent/src/pairing.ts';
import { deckBridgeErrorCode } from '../../src/shared/deckBridge.ts';
import { DeckPairingTickets, type TicketAgent } from '../../src/main/deck/pairingTicket.ts';

const NOW = 5_000_000;

function fakeAgent(): TicketAgent {
  let window: PairingWindow | null = null;
  let opened = 0;
  return {
    port: 47650,
    openPairing() {
      opened += 1;
      window = { pin: `65432${opened}`, pairSecret: `secret-${opened}`, closesAt: NOW + 600_000 };
      return window;
    },
    closePairing() {
      window = null;
    },
    pairingWindow: () => window,
  };
}

describe('computer deck review 2: Pair again, cancelled', () => {
  it('gives no ticket after the person cancelled Pair again', async () => {
    const agent = fakeAgent();
    const tickets = new DeckPairingTickets({
      agent: () => agent,
      pairLink: (secret, port) => `authdeck://pair?p=${port}&h=127.0.0.1&s=${secret}`,
      agentWindowServesPairing: () => false,
      now: () => NOW,
      setTimer: () => () => undefined,
    });

    // The deck was unpaired. The person chooses Open Deck (main.ts showDeck arms: the deck isn't
    // paired), the deck shows "This computer unpaired the deck.", they choose Pair again and Cancel.
    tickets.arm();
    assert.equal(await tickets.armIfConfirmed(async () => false), false);

    const asked = (() => {
      try {
        tickets.ticket();
        return 'ticket handed out';
      } catch (err) {
        return deckBridgeErrorCode(err);
      }
    })();
    assert.equal(asked, 'not-armed', 'After Cancel in the Pair again dialog, the deck page still got a pairing ticket.');
  });
});
