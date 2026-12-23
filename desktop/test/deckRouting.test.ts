/**
 * Which window shows when the deck stops being paired or is opened from the tray (DeckRouting),
 * with the real DeckPairingRequests and its unpaired mark in a temp folder; and the words of the
 * dialog before the deck pairs from its own page. Windows are stand-ins that record what was
 * asked of them; nothing opens on screen.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { AgentEvent } from '../../agent/src/events.ts';
import type { DeviceForm } from '../../agent/src/protocol.ts';
import { DeckPairingRequests, DeckUnpairedMark, PAIR_DECK_CONFIRMATION } from '../src/main/deck/deckPairingRequests.ts';
import { unpairComputerDecks } from '../src/main/deck/deckReset.ts';
import { DeckRouting } from '../src/main/deckRouting.ts';
import { tempHome } from './deckHelpers.ts';

const DECK = { deviceId: 'deck-1', deviceName: 'Deck', form: 'computer' as DeviceForm };
const PHONE = { deviceId: 'phone-1', deviceName: 'Pixel', form: 'phone' as DeviceForm };

function setUp(options: { devices?: (typeof DECK)[]; quitting?: boolean } = {}) {
  const home = tempHome();
  let devices = options.devices ?? [DECK, PHONE];
  let armings = 0;
  let disarms = 0;
  let dones = 0;
  const calls: string[] = [];
  let pairingRequested = true;
  const requests = new DeckPairingRequests({
    tickets: {
      arm: () => void (armings += 1),
      disarm: () => void (disarms += 1),
      done: () => void (dones += 1),
      armIfConfirmed: async () => false,
    },
    unpaired: new DeckUnpairedMark(path.join(home, 'deck', 'unpaired')),
    isPaired: () => devices.some((device) => device.form === 'computer'),
    confirmPairAgain: async () => false,
  });
  const routing = new DeckRouting({
    deck: {
      isPaired: () => devices.some((device) => device.form === 'computer'),
      openedFromMenu: () => requests.openedFromMenu(),
      askedToUseDeck: () => requests.askedToUseDeck(),
      show: () => void calls.push('deck.show'),
      close: () => void calls.push('deck.close'),
    },
    agentWindow: {
      show: () => void calls.push('agentWindow.show'),
      setPairingRequested: (requested) => {
        pairingRequested = requested;
        calls.push(`agentWindow.pairingRequested=${requested}`);
      },
      hideIfServingPairing: () => void calls.push('agentWindow.hideIfServingPairing'),
    },
    devices: () => devices,
    isQuitting: () => options.quitting ?? false,
  });
  routing.agentChanged();
  /** The agent's revokeDevice: the config drops the device, then the event goes out. */
  const revoke = (deviceId: string): boolean => {
    devices = devices.filter((device) => device.deviceId !== deviceId);
    routing.agentChanged({ type: 'device.revoked', deviceId } satisfies AgentEvent);
    return true;
  };
  const setDevices = (next: (typeof DECK)[]) => void (devices = next);
  return {
    routing,
    requests,
    revoke,
    setDevices,
    calls,
    armings: () => armings,
    disarms: () => disarms,
    dones: () => dones,
    pairingRequested: () => pairingRequested,
    devices: () => devices,
  };
}

const DECK_LEFT = ['deck.close', 'agentWindow.pairingRequested=false', 'agentWindow.show'];

describe('the deck stops being paired', () => {
  it('Unpair on its row closes the deck window and shows the devices list, not the pairing view', () => {
    const t = setUp();
    // main.ts confirmUnpair: the mark first, then the revoke.
    t.requests.unpairedHere();
    assert.equal(t.disarms(), 1, 'unpairing disarms any pending ticket');
    assert.equal(t.dones(), 1, 'unpairing closes any open pairing window');
    t.revoke(DECK.deviceId);
    assert.deepEqual(t.calls, DECK_LEFT);
    assert.equal(t.pairingRequested(), false, 'the pairing view does not open because the deck left');
    assert.deepEqual(t.devices(), [PHONE], 'the phone stays paired');
  });

  it('a revoke from elsewhere (a phone, the CLI) does the same', () => {
    const t = setUp();
    t.revoke(DECK.deviceId);
    assert.deepEqual(t.calls, DECK_LEFT);
  });

  it('Reset deck from the row does the same, through its unpairing', () => {
    const t = setUp();
    unpairComputerDecks({ revokeDevice: t.revoke }, t.devices());
    assert.deepEqual(t.calls, DECK_LEFT);
  });

  it('an unpairing from the CLI closes the deck as soon as it leaves config, and acts once if its event follows', () => {
    const t = setUp();
    t.setDevices([PHONE]);
    // Another agent change reads the config after the CLI wrote it: closes the deck right away.
    t.routing.agentChanged();
    assert.deepEqual(t.calls, DECK_LEFT);
    // A subsequent device.revoked event for the same id is a no-op.
    t.routing.agentChanged({ type: 'device.revoked', deviceId: DECK.deviceId });
    assert.deepEqual(t.calls, DECK_LEFT);
  });

  it('closes a disconnected deck revoked via CLI even when no device.revoked event is emitted', () => {
    const t = setUp();
    t.setDevices([PHONE]);
    t.routing.agentChanged({ type: 'pairing.closed' } satisfies AgentEvent);
    assert.deepEqual(t.calls, DECK_LEFT);
  });

  it('acts once when the agent reports the same revoke twice', () => {
    const t = setUp();
    t.revoke(DECK.deviceId);
    t.routing.agentChanged({ type: 'device.revoked', deviceId: DECK.deviceId });
    assert.deepEqual(t.calls, DECK_LEFT);
  });

  it('leaves both windows alone when a phone is unpaired', () => {
    const t = setUp();
    t.revoke(PHONE.deviceId);
    assert.deepEqual(t.calls, []);
  });

  it('closes the deck but shows nothing while the app quits', () => {
    const t = setUp({ quitting: true });
    t.revoke(DECK.deviceId);
    assert.deepEqual(t.calls, ['deck.close']);
  });
});

describe('Open Deck in the tray menu', () => {
  it('after this computer unpaired the deck: shows the agent window, makes no deck window and arms nothing', () => {
    const t = setUp({ devices: [PHONE] });
    t.requests.unpairedHere();
    t.routing.openFromMenu();
    assert.deepEqual(t.calls, ['agentWindow.pairingRequested=false', 'agentWindow.show']);
    assert.equal(t.armings(), 0);
  });

  it('on first use: arms and opens the deck, as before', () => {
    const t = setUp({ devices: [PHONE] });
    t.routing.openFromMenu();
    assert.deepEqual(t.calls, ['agentWindow.hideIfServingPairing', 'deck.show']);
    assert.equal(t.armings(), 1);
  });

  it('with the deck paired: opens it without arming', () => {
    const t = setUp();
    t.routing.openFromMenu();
    assert.deepEqual(t.calls, ['deck.show']);
    assert.equal(t.armings(), 0);
  });

  it('"Open a deck here" after an unpairing arms and opens the deck, and Open Deck works again after', () => {
    const t = setUp({ devices: [PHONE] });
    t.requests.unpairedHere();
    t.routing.openFromAgentWindow();
    assert.deepEqual(t.calls, ['agentWindow.hideIfServingPairing', 'deck.show']);
    assert.equal(t.armings(), 1);
    t.routing.openFromMenu();
    assert.equal(t.calls.at(-1), 'deck.show');
  });
});

describe('the dialog before the deck pairs from its own page', () => {
  it('reads right first time and again, with Cancel the default', () => {
    assert.equal(PAIR_DECK_CONFIRMATION.message, 'Pair this deck with AuthDeck Agent?');
    assert.equal(PAIR_DECK_CONFIRMATION.detail, 'The deck on this computer connects to AuthDeck Agent here. Nothing leaves this computer.');
    assert.deepEqual(PAIR_DECK_CONFIRMATION.buttons, ['Pair', 'Cancel']);
    assert.equal(PAIR_DECK_CONFIRMATION.buttons[PAIR_DECK_CONFIRMATION.pairButton], 'Pair');
    assert.equal(PAIR_DECK_CONFIRMATION.buttons[PAIR_DECK_CONFIRMATION.cancelButton], 'Cancel');
  });
});
