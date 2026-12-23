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

/** Tickets for a deck a person just opened (armed), unless `armed` is false. */
function tickets(options: { agent?: TicketAgent | null; busy?: boolean; armed?: boolean } = {}) {
  const timers: (() => void)[] = [];
  const clock = { now: NOW };
  const agent = options.agent === undefined ? fakeAgent() : options.agent;
  const deck = new DeckPairingTickets({
    agent: () => agent,
    pairLink: (secret, port) => `authdeck://pair?p=${port}&h=127.0.0.1&s=${secret}`,
    agentWindowServesPairing: () => options.busy ?? false,
    now: () => clock.now,
    setTimer: (run) => {
      timers.push(run);
      return () => timers.splice(timers.indexOf(run), 1);
    },
  });
  if (options.armed ?? true) deck.arm();
  return { deck, agent, timers, clock };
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
    deck.arm();
    deck.done();
    assert.equal(agent!.pairingWindow()?.pairSecret, 'secret-2');
  });

  it('refuses while the agent window shows its pairing view, or no agent runs', () => {
    assert.equal(codeOf(() => tickets({ busy: true }).deck.ticket()), 'pairing-busy');
    assert.equal(codeOf(() => tickets({ agent: null }).deck.ticket()), 'agent-not-running');
  });

  it('gives no ticket that no person asked for', () => {
    const { deck, agent } = tickets({ armed: false });
    assert.equal(codeOf(() => deck.ticket()), 'not-armed');
    assert.equal((agent as ReturnType<typeof fakeAgent>).opened, 0);
  });

  it('gives one ticket per arming', () => {
    const { deck } = tickets();
    deck.ticket();
    assert.equal(codeOf(() => deck.ticket()), 'not-armed');
    deck.arm();
    deck.arm();
    deck.ticket();
    assert.equal(codeOf(() => deck.ticket()), 'not-armed', 'arming twice still gives one ticket');
  });

  it('lets an unused arming lapse with the pairing window', () => {
    const { deck, clock } = tickets();
    clock.now += DECK_TICKET_MS + 1;
    assert.equal(codeOf(() => deck.ticket()), 'not-armed');
  });

  it('keeps the arming while the agent window is busy, so a retry works', () => {
    let busy = true;
    const agent = fakeAgent();
    const deck = new DeckPairingTickets({ agent: () => agent, pairLink: () => 'x', agentWindowServesPairing: () => busy, now: () => NOW, setTimer: () => () => undefined });
    deck.arm();
    assert.equal(codeOf(() => deck.ticket()), 'pairing-busy');
    busy = false;
    assert.equal(codeOf(() => deck.ticket()), null);
  });

  it('arms one ticket when the person confirms pairing again, and none when they cancel', async () => {
    const { deck } = tickets({ armed: false });
    assert.equal(await deck.armIfConfirmed(async () => false), false);
    assert.equal(codeOf(() => deck.ticket()), 'not-armed');
    assert.equal(await deck.armIfConfirmed(async () => true), true);
    assert.equal(codeOf(() => deck.ticket()), null);
  });

  it('catches errors in done() from the timer and retries closing the pairing window', () => {
    let failuresLeft = 2;
    const base = fakeAgent();
    const flaky: TicketAgent & { attempts: number; window: PairingWindow | null } = {
      ...base,
      attempts: 0,
      get window() {
        return base.window;
      },
      pairingWindow: () => base.pairingWindow(),
      openPairing: () => base.openPairing(),
      closePairing() {
        flaky.attempts += 1;
        if (failuresLeft > 0) {
          failuresLeft -= 1;
          throw new Error('transient close failure');
        }
        base.closePairing();
      },
    };
    const timers: { ms: number; run: () => void }[] = [];
    const deck = new DeckPairingTickets({
      agent: () => flaky,
      pairLink: (secret, port) => `authdeck://pair?p=${port}&h=127.0.0.1&s=${secret}`,
      agentWindowServesPairing: () => false,
      now: () => NOW,
      setTimer: (run, ms) => {
        const entry = { ms, run };
        timers.push(entry);
        return () => {
          const idx = timers.indexOf(entry);
          if (idx >= 0) timers.splice(idx, 1);
        };
      },
    });
    deck.arm();
    deck.ticket();
    assert.equal(timers.length, 1);
    assert.equal(timers[0]!.ms, DECK_TICKET_MS);

    // 60s timer fires; closePairing throws twice, then succeeds on the 3rd attempt.
    assert.doesNotThrow(() => timers[0]!.run());
    assert.equal(flaky.attempts, 1);
    assert.notEqual(flaky.window, null, 'still open while retrying');
    assert.equal(timers.length, 1, 'retry timer scheduled');

    assert.doesNotThrow(() => timers[0]!.run());
    assert.equal(flaky.attempts, 2);
    assert.equal(timers.length, 1, 'second retry timer scheduled');

    assert.doesNotThrow(() => timers[0]!.run());
    assert.equal(flaky.attempts, 3);
    assert.equal(flaky.window, null, 'pairing window finally closed');
    assert.equal(timers.length, 0, 'no further retries once closed');
  });

  it('caps close retries when closePairing keeps throwing forever', () => {
    const base = fakeAgent();
    const broken: TicketAgent = {
      ...base,
      openPairing: () => base.openPairing(),
      pairingWindow: () => {
        throw new Error('agent wedged');
      },
      closePairing: () => {
        throw new Error('agent wedged');
      },
    };
    const timers: (() => void)[] = [];
    const deck = new DeckPairingTickets({
      agent: () => broken,
      pairLink: () => 'x',
      agentWindowServesPairing: () => false,
      now: () => NOW,
      setTimer: (run) => {
        timers.push(run);
        return () => {
          const idx = timers.indexOf(run);
          if (idx >= 0) timers.splice(idx, 1);
        };
      },
    });
    deck.arm();
    deck.ticket();
    let ticks = 0;
    while (timers.length > 0 && ticks < 50) {
      ticks += 1;
      assert.doesNotThrow(() => timers[0]!());
    }
    assert.equal(timers.length, 0, 'retries stop after the cap');
    assert.ok(ticks > 1 && ticks <= 15, `bounded retry count (${ticks})`);
  });
});
