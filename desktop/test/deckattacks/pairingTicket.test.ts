/**
 * Security review of the computer deck (branch computer-deck): unpairing the deck doesn't stick.
 *
 * docs/computer-deck.md says "Unpairing it there works as for any device." But when the agent
 * refuses the deck (it was unpaired), the app's connection opens the pairing screen
 * (connection.ts refused() -> showUnpaired), the deck's pairing view asks for a ticket as soon as
 * it mounts (DeckPairingView.tsx), and the main process hands one out to any call from the deck
 * page (pairingTicket.ts): no click, no one asked. The deck then pairs again with the same link
 * key and device id (linkIdentity.ts loads the stored key), seconds after the person removed it,
 * whenever another device is paired (the agent window isn't showing its pairing view).
 *
 * Who gains: whoever holds a copy of the deck's link key (see
 * agent/test/deckattacks/deckLinkFromLan.test.ts). The person's remedy, Unpair, re-authorises
 * the same key, so a leaked deck key can't be revoked from the product.
 *
 * Expected: after the deck is unpaired, the main process gives no pairing ticket until the person
 * opens the deck again (Open deck / Use this computer as a deck). This test fails while the deck
 * page alone can get one.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PairingWindow } from '../../../agent/src/pairing.ts';
import { DeckPairingTickets, type TicketAgent } from '../../src/main/deck/pairingTicket.ts';

const NOW = 5_000_000;

function fakeAgent(): TicketAgent & { opened: number } {
  let window: PairingWindow | null = null;
  const agent = {
    port: 47622,
    opened: 0,
    openPairing() {
      agent.opened += 1;
      window = { pin: `65432${agent.opened}`, pairSecret: `secret-${agent.opened}`, closesAt: NOW + 600_000 };
      return window;
    },
    closePairing() {
      window = null;
    },
    pairingWindow: () => window,
  };
  return agent;
}

describe('computer deck review: unpairing the deck', () => {
  it('gives the deck page no pairing ticket on its own after the person unpaired it', () => {
    const agent = fakeAgent();
    const tickets = new DeckPairingTickets({
      agent: () => agent,
      pairLink: (secret, port) => `authdeck://pair?p=${port}&h=127.0.0.1&s=${secret}`,
      // A phone is still paired, so the agent window shows its device list, not its pairing view.
      agentWindowServesPairing: () => false,
      now: () => NOW,
      setTimer: () => () => undefined,
    });

    // First pairing, after the person chose Open Deck (main arms one ticket for that click).
    tickets.arm();
    tickets.ticket();
    tickets.done();

    // The person unpairs the deck in the agent window. The deck's connection is refused, its
    // pairing view mounts and asks for a ticket by itself, with no click from anyone.
    const handedOut = (() => {
      try {
        tickets.ticket();
        return true;
      } catch {
        return false;
      }
    })();
    assert.equal(handedOut, false, 'The main process opened pairing for the deck page again without anyone asking: the unpaired deck re-pairs with the same key.');
    assert.equal(agent.opened, 1, 'pairing opened only for the first, requested pairing');
  });
});
