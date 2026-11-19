import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PairingWindow } from '../../agent/src/pairing.ts';
import { deckBridgeErrorCode } from '../src/shared/deckBridge.ts';
import { DECK_TICKET_MS, DeckPairingTickets, type TicketAgent } from '../src/main/deck/pairingTicket.ts';

const NOW = 5_000_000;

function fakeAgent(): TicketAgent & { opened: number; closed: number; window: PairingWindow | null } {
  const agent = {
    port: 47614,
    opened: 0,
    closed: 0,
    window: null as PairingWindow | null,
    openPairing() {
      agent.opened += 1;
      agent.window = { pin: `12345${agent.opened}`, pairSecret: `secret-${agent.opened}`, closesAt: NOW + 600_000 };
      return agent.window;
    },
    closePairing() {
      agent.closed += 1;
      agent.window = null;
    },
    pairingWindow: () => agent.window,
  };
  return agent;
}

function tickets(options: { agent?: TicketAgent | null; busy?: boolean } = {}) {
  const timers: (() => void)[] = [];
  const agent = options.agent === undefined ? fakeAgent() : options.agent;
  const deck = new DeckPairingTickets({
    agent: () => agent,
    pairLink: (secret, port) => `authdeck://pair?p=${port}&h=127.0.0.1&s=${secret}`,
    agentWindowServesPairing: () => options.busy ?? false,
    now: () => NOW,
    setTimer: (run) => {
      timers.push(run);
      return () => timers.splice(timers.indexOf(run), 1);
    },
  });
  return { deck, agent, timers };
}

function codeOf(run: () => unknown): string | null {
  try {
    run();
  } catch (err) {
    return deckBridgeErrorCode(err);
  }
  return null;
}

describe('deck pairing ticket', () => {
  it('opens pairing and hands over the link and PIN for loopback, for at most a minute', () => {
    const { deck, agent } = tickets();
    const ticket = deck.ticket();
    assert.equal(ticket.pairUrl, 'authdeck://pair?p=47614&h=127.0.0.1&s=secret-1');
    assert.equal(ticket.pin, '123451');
    assert.equal(ticket.closesAt, NOW + DECK_TICKET_MS);
    assert.equal(agent!.pairingWindow()?.pairSecret, 'secret-1');
  });

  it('closes the pairing it opened when the deck is done', () => {
    const { deck, agent } = tickets();
    deck.ticket();
    deck.done();
    assert.equal(agent!.pairingWindow(), null);
    deck.done();
    assert.equal((agent as ReturnType<typeof fakeAgent>).closed, 1, 'only once');
  });

  it('closes it when the minute runs out', () => {
    const { deck, agent, timers } = tickets();
    deck.ticket();
    assert.equal(timers.length, 1);
    timers[0]!();
    assert.equal(agent!.pairingWindow(), null);
  });

  it('never closes a pairing window someone else opened since', () => {
    const { deck, agent } = tickets();
    deck.ticket();
    agent!.openPairing();
    deck.done();
    assert.equal(agent!.pairingWindow()?.pairSecret, 'secret-2');
  });

  it('refuses while the agent window shows its pairing view, or no agent runs', () => {
    assert.equal(codeOf(() => tickets({ busy: true }).deck.ticket()), 'pairing-busy');
    assert.equal(codeOf(() => tickets({ agent: null }).deck.ticket()), 'agent-not-running');
  });
});
