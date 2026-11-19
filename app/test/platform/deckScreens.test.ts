// The computer deck's own rules: its unlock wording, the setup checks, the window capture block,
// keeping the main process's app lock in step, and pairing with the agent in its own app.
import '../native';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { unlockRoute, appLockChange } from '../../src/auth/engine/appLock';
import { deviceUnlockWords } from '../../src/auth/engine/lockWords';
import { RequestError } from '../../src/net/client';
import { computerDeckPlatform, DECK_NO_KEYRING, setDeckPasscodeSetup } from '../../src/platform/computerDeck';
import { deckBridgeErrorMessage } from '../../src/platform/deckBridge';
import { nextSetupStep } from '../../src/screens/computerDeck/setupGate';
import { newPasscodeProblem } from '../../src/screens/computerDeck/passcode';
import { AGENT_NOT_RUNNING, DeckPairError, PAIRING_BUSY, PAIRING_NOT_ASKED, pairWithThisComputer, type DeckPairSteps } from '../../src/screens/computerDeck/deckPairing';
import type { PairResult } from '../../src/screens/pair/pairing';
import { windowCaptureApi } from '../../src/ui/secureCapture';
import { FakeDeckBridge } from './fakeBridge';

const NO_LOCK = { hardware: false, enrolled: false, passcode: false };

describe('deck unlock wording', () => {
  it('names Touch ID on a Mac and the deck passcode everywhere, never the phone’s screen lock', () => {
    assert.equal(deviceUnlockWords('macos'), 'Touch ID or the deck passcode');
    assert.equal(deviceUnlockWords('windows'), 'the deck passcode');
    assert.equal(deviceUnlockWords('linux'), 'the deck passcode');
    for (const platform of ['macos', 'windows', 'linux']) {
      const route = unlockRoute(true, { ...NO_LOCK, platform });
      assert.ok(route.kind === 'phrase' && /deck passcode under Settings > Authenticator/.test(route.message), platform);
      assert.doesNotMatch(route.kind === 'phrase' ? route.message : '', /screen lock|device settings/);
      const change = appLockChange({ on: true, current: false, auth: { ...NO_LOCK, platform }, open: true });
      assert.ok(change.kind === 'refuse' && !/screen lock|device settings/.test(change.message), platform);
    }
  });

  it('keeps the phone’s wording on a phone', () => {
    assert.equal(deviceUnlockWords('ios'), 'Face ID or your passcode');
    const route = unlockRoute(true, { ...NO_LOCK, platform: 'android' });
    assert.ok(route.kind === 'phrase' && route.message === 'Set a screen lock on this device to unlock AuthDeck.');
  });
});

describe('deck setup checks', () => {
  const lock = { touchId: false, passcodeSet: true };
  it('refuses without a keyring, then shows the notice once, then asks for a passcode where there is no Touch ID', () => {
    assert.deepEqual(nextSetupStep({ protection: 'none', noticeSeen: true, lock }), { kind: 'refuse', message: DECK_NO_KEYRING });
    assert.deepEqual(nextSetupStep({ protection: 'secret-service', noticeSeen: false, lock }), { kind: 'notice' });
    assert.deepEqual(nextSetupStep({ protection: 'dpapi', noticeSeen: true, lock: { touchId: false, passcodeSet: false } }), { kind: 'passcode' });
    assert.deepEqual(nextSetupStep({ protection: 'keychain', noticeSeen: true, lock: { touchId: true, passcodeSet: false } }), { kind: 'go' });
  });

  it('checks a new passcode before it is sent', () => {
    assert.match(newPasscodeProblem('12345', '12345')!, /at least 6/);
    assert.match(newPasscodeProblem('123456', '123457')!, /don't match/);
    assert.equal(newPasscodeProblem('correct horse', 'correct horse'), null);
  });
});

describe('deck window capture block', () => {
  it('turns content protection on for the first secure sheet and off after the last', async () => {
    const calls: boolean[] = [];
    const api = windowCaptureApi(async (on) => {
      calls.push(on);
      return true;
    });
    await api.prevent('a');
    await api.prevent('b');
    await api.allow('a');
    assert.deepEqual(calls, [true]);
    await api.allow('b');
    await api.allow('b');
    assert.deepEqual(calls, [true, false]);
  });
});

describe('deck app lock in the main process', () => {
  it('follows the vault’s switch and forgets the unlock when the vault locks', async () => {
    const bridge = new FakeDeckBridge();
    const deck = computerDeckPlatform(bridge);
    await deck.owner.applyAppLock(true);
    assert.equal(bridge.lockState.enabled, true);
    bridge.lockState.unlocked = true;
    await deck.owner.forgetUnlock();
    assert.equal(bridge.lockState.unlocked, false);
  });

  it('offers the passcode sheet only where there is nothing to unlock with', async () => {
    const bridge = new FakeDeckBridge();
    const deck = computerDeckPlatform(bridge);
    let offered = 0;
    const remove = setDeckPasscodeSetup(async () => {
      offered++;
      return true;
    });
    try {
      bridge.lockState = { ...bridge.lockState, touchId: true };
      assert.equal(await deck.owner.offerLockSetup(), false);
      bridge.lockState = { ...bridge.lockState, touchId: false, passcodeSet: false };
      assert.equal(await deck.owner.offerLockSetup(), true);
      assert.equal(offered, 1);
    } finally {
      remove();
    }
  });
});

describe('deck pairing with its own agent', () => {
  const PAIR_URL = 'authdeck://pair?v=2&n=Studio%20Mac&p=47612&h=127.0.0.1&k=' + 'A'.repeat(43) + '&s=' + 'B'.repeat(43);

  /** A bridge armed as if the person had chosen Open Deck. */
  function ticketBridge(): FakeDeckBridge {
    const bridge = new FakeDeckBridge();
    bridge.ticket = { pairUrl: PAIR_URL, pin: '123456', closesAt: Date.now() + 60_000 };
    bridge.armed = true;
    return bridge;
  }

  const noRenew = async () => undefined;

  const result = { route: 'qr', agent: { agentId: 'agent', name: 'Studio Mac' } } as unknown as PairResult;

  it('falls back to the PIN when the link fails for another reason than a refusal, and closes pairing', async () => {
    const bridge = ticketBridge();
    const used: string[] = [];
    const steps: DeckPairSteps = {
      byLink: async () => {
        used.push('link');
        throw new RequestError('offline', 'gone');
      },
      byPin: async (_target, pin) => {
        used.push(`pin ${pin}`);
        return result;
      },
      save: (_r, choice) => {
        assert.equal(choice?.activate, true);
        return 'Studio Mac';
      },
      renewKey: noRenew,
    };
    assert.equal(await pairWithThisComputer(bridge, steps), 'Studio Mac');
    assert.deepEqual(used, ['link', 'pin 123456']);
    assert.equal(bridge.pairingDoneCalls, 1);
  });

  it('never tries the PIN after the agent refused the link', async () => {
    const bridge = ticketBridge();
    let pinTried = false;
    const steps: DeckPairSteps = {
      byLink: async () => {
        throw new RequestError('unauthorized', 'The computer did not accept this pairing.', 'Try again.', true);
      },
      byPin: async () => {
        pinTried = true;
        return result;
      },
      save: () => 'x',
      renewKey: noRenew,
    };
    await assert.rejects(pairWithThisComputer(bridge, steps), (err: unknown) => err instanceof DeckPairError && !/QR code|PIN/.test(`${err.problem.title} ${err.problem.detail}`));
    assert.equal(pinTried, false);
    assert.equal(bridge.pairingDoneCalls, 1);
  });

  it('says plainly when the agent window is pairing another device, or the agent is not up', async () => {
    for (const [code, words] of [
      ['pairing-busy', PAIRING_BUSY],
      ['agent-not-running', AGENT_NOT_RUNNING],
      ['not-armed', PAIRING_NOT_ASKED],
    ] as const) {
      const bridge = new FakeDeckBridge();
      Object.assign(bridge.agent, {
        pairingTicket: async () => {
          throw new Error(deckBridgeErrorMessage({ code, message: 'no' }));
        },
      });
      await assert.rejects(pairWithThisComputer(bridge), (err: unknown) => err instanceof DeckPairError && err.problem === words);
    }
  });

  it('says plainly when the agent hands over a ticket without a link, and still closes pairing', async () => {
    const bridge = ticketBridge();
    Object.assign(bridge.agent, { pairingTicket: async () => ({ pin: '123456', closesAt: Date.now() + 60_000 }) });
    await assert.rejects(pairWithThisComputer(bridge), (err: unknown) => err instanceof DeckPairError && !/trim|undefined/.test(err.message));
    assert.equal(bridge.pairingDoneCalls, 1);
  });
});
