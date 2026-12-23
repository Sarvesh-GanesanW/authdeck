/**
 * The fixes after the computer deck's second security review: a reset retires the old storage,
 * damage and passing failures are told apart, a relock wins over a queued lock call, an unpairing
 * sticks across Open Deck and restarts, and a page can't stack native dialogs.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { IpcMainInvokeEvent } from 'electron';
import type { PairingWindow } from '../../agent/src/pairing.ts';
import { deckBridgeErrorCode } from '../src/shared/deckBridge.ts';
import { DECK_IPC } from '../src/shared/deckIpc.ts';
import { registerDeckIpc, type DeckHandlers } from '../src/main/deck/deckIpcHandlers.ts';
import { DeckLock } from '../src/main/deck/deckLock.ts';
import { DeckPairingRequests, DeckUnpairedMark } from '../src/main/deck/deckPairingRequests.ts';
import { DeckRecordFile } from '../src/main/deck/deckRecord.ts';
import { DeckPageResetGate, resetFromDeckPage, type DeckResetSteps } from '../src/main/deck/deckReset.ts';
import { KeyStoreUnavailableError, storageFailed } from '../src/main/deck/errors.ts';
import { DeckPairingTickets, type TicketAgent } from '../src/main/deck/pairingTicket.ts';
import { DeckPrivateFiles } from '../src/main/deck/privateFiles.ts';
import type { Sealer } from '../src/main/deck/sealedFile.ts';
import { sharedWhileOpen } from '../src/main/deck/sharedAnswer.ts';
import { DeckSecretStore } from '../src/main/deck/secretStore.ts';
import { fakeSealer, tempHome } from './deckHelpers.ts';

const TEST_COST = { N: 16, r: 8, p: 1 };
const PASSCODE = 'correct horse';

function recordIn(dir: string, sealer: Sealer = fakeSealer) {
  const record = new DeckRecordFile({ record: path.join(dir, 'secrets.bin'), legacyLock: path.join(dir, 'lock.bin') }, sealer);
  const store = new DeckSecretStore({ file: record.secrets, protection: async () => 'keychain', isLocked: async () => false });
  return { record, store };
}

async function codeOf(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (err) {
    return deckBridgeErrorCode(err);
  }
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

describe('review 2: a reset retires the old storage', () => {
  it('drops a write queued in the old record and refuses later calls with storage-failed', async () => {
    const dir = path.join(tempHome(), 'deck');
    const { record, store } = recordIn(dir);
    await store.set('authdeck_keys_a', 'old');
    const queued = store.set('authdeck_keys_a', 'written after the reset?');
    await record.retire();
    assert.equal(await codeOf(queued), 'storage-failed');
    assert.equal(await codeOf(store.get('authdeck_keys_a')), 'storage-failed');
    fs.rmSync(dir, { recursive: true, force: true });
    await new Promise((done) => setTimeout(done, 10));
    assert.equal(fs.existsSync(dir), false, 'nothing recreated the folder');
  });

  it('waits for a file write in flight, then refuses file calls without making the folder again', async () => {
    const root = path.join(tempHome(), 'deck', 'files');
    const files = new DeckPrivateFiles(root);
    const writing = files.writeText('vault/log.json', '{"entries":[]}', undefined);
    await files.retire();
    // It was on its way when the reset came: it finished or was dropped, never left running.
    await writing.catch(() => undefined);
    fs.rmSync(path.dirname(root), { recursive: true, force: true });
    assert.equal(await codeOf(files.writeText('vault/log.json', '{}', undefined)), 'storage-failed');
    assert.equal(await codeOf(files.list('')), 'storage-failed');
    assert.equal(fs.existsSync(root), false);
  });
});

describe('review 2: damaged storage versus a passing failure', () => {
  it('says the disk is full for ENOSPC, as storage-failed', () => {
    const full = Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    const err = storageFailed('save a deck file', full);
    assert.equal(err.code, 'storage-failed');
    assert.match(err.message, /This computer's disk is full/);
  });

  it('names a permission problem for EACCES, as storage-failed', () => {
    const denied = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    assert.equal(storageFailed('read a deck file', denied).code, 'storage-failed');
    assert.match(storageFailed('read a deck file', denied).message, /isn't allowed/);
  });

  it('an I/O error on a real write is storage-failed, never storage-damaged', async () => {
    const root = path.join(tempHome(), 'deck', 'files');
    fs.mkdirSync(path.dirname(root), { recursive: true });
    // A file where the folder should be: the write fails with an I/O error, not damage.
    fs.writeFileSync(root, 'in the way');
    const code = await codeOf(new DeckPrivateFiles(root).writeText('a.json', '{}', undefined));
    assert.equal(code, 'storage-failed');
  });

  it('a keyring that is locked right now is storage-failed with plain words, and the record is kept', async () => {
    const dir = path.join(tempHome(), 'deck');
    await recordIn(dir).store.set('authdeck_keys_a', 'k');
    const locked: Sealer = {
      seal: async () => {
        throw new KeyStoreUnavailableError('not available');
      },
      open: async () => {
        throw new KeyStoreUnavailableError('not available');
      },
    };
    const { store } = recordIn(dir, locked);
    await assert.rejects(store.get('authdeck_keys_a'), (err: unknown) => deckBridgeErrorCode(err) === 'storage-failed' && /can't reach your keyring/.test((err as Error).message));
    assert.equal(await recordIn(dir).store.get('authdeck_keys_a'), 'k', 'opens again once the keyring is back');
  });

  it('a record that does not unseal is storage-damaged, and its message quotes none of it', async () => {
    const dir = path.join(tempHome(), 'deck');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'secrets.bin'), await fakeSealer.seal('{"format":2, "secrets": {"authdeck_keys_a": "SECRET'));
    await assert.rejects(recordIn(dir).store.get('authdeck_link_v1'), (err: unknown) => deckBridgeErrorCode(err) === 'storage-damaged' && !(err as Error).message.includes('SECRET'));
  });
});

describe("review 2: the deck page's IPC while it resets", () => {
  function setUp(options: { failRm?: boolean } = {}) {
    const dir = path.join(tempHome(), 'deck');
    fs.mkdirSync(dir, { recursive: true });
    const gate = new DeckPageResetGate();
    const answered: unknown[] = [];
    const confirm = deferred();
    const retired = deferred();
    const steps: DeckResetSteps = {
      confirm: async () => {
        await confirm.promise;
        return true;
      },
      checkCanUnpair: () => undefined,
      closeWindow: () => undefined,
      retireStorage: async () => {
        await retired.promise;
        if (options.failRm) throw new Error('disk busy');
      },
      deckDir: dir,
      clearBrowserStorage: async () => undefined,
      reopenStorage: () => undefined,
      unpairDeck: () => undefined,
    };
    const registered = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>>();
    const handlers = {
      isFromDeck: () => true,
      resetGate: gate,
      secrets: { get: async () => (answered.push('get'), 'value') },
      deck: { askToReset: () => resetFromDeckPage(steps, { showAgentWindow: () => undefined }, gate) },
    } as unknown as DeckHandlers;
    registerDeckIpc({ handle: (channel: string, listener: never) => void registered.set(channel, listener) } as never, handlers);
    const call = (channel: string, ...args: unknown[]) => registered.get(channel)!({} as IpcMainInvokeEvent, ...args);
    return { call, confirmed: () => confirm.resolve(), retired: () => retired.resolve(), answered };
  }

  it("refuses every call with 'resetting' from the confirmation until the reset is done", async () => {
    const page = setUp();
    const reset = page.call(DECK_IPC.deckAskToReset);
    assert.equal(await page.call(DECK_IPC.secretsGet, 'authdeck_link_v1'), 'value', 'open while the dialog is up');
    page.confirmed();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(await codeOf(page.call(DECK_IPC.secretsGet, 'authdeck_link_v1')), 'resetting');
    assert.equal(await codeOf(page.call(DECK_IPC.deckAskToReset)), 'resetting');
    page.retired();
    assert.equal(await reset, true);
    assert.equal(await page.call(DECK_IPC.secretsGet, 'authdeck_link_v1'), 'value', 'a deck opened again is answered');
  });

  it('opens again when the reset fails, so the deck can try again', async () => {
    const page = setUp({ failRm: true });
    page.confirmed();
    page.retired();
    await assert.rejects(page.call(DECK_IPC.deckAskToReset), /disk busy/);
    assert.equal(await page.call(DECK_IPC.secretsGet, 'authdeck_link_v1'), 'value');
  });
});

describe('review 2: one dialog at a time', () => {
  it('a second ask while the dialog is open joins its answer', async () => {
    let shown = 0;
    const answer = deferred();
    const ask = sharedWhileOpen(async () => {
      shown += 1;
      await answer.promise;
      return true;
    });
    const first = ask();
    const second = ask();
    answer.resolve();
    assert.deepEqual(await Promise.all([first, second]), [true, true]);
    assert.equal(shown, 1);
    await ask();
    assert.equal(shown, 2, 'once closed, the next ask shows a dialog again');
  });
});

describe('review 2: relock while a lock call waits', () => {
  it('a Touch ID unlock asked before the computer slept does not unlock after it', async () => {
    const dir = path.join(tempHome(), 'deck');
    const { record } = recordIn(dir);
    const lock = new DeckLock({ file: record.lock, touchId: { canPrompt: () => true, prompt: async () => undefined }, cost: TEST_COST });
    await lock.setPasscode({ current: null, next: PASSCODE });
    await lock.setEnabled(true);
    lock.relock();
    const busy = lock.confirm({ reason: 'unlock', passcode: 'wrong passcode' });
    const touch = lock.confirm({ reason: 'unlock' });
    lock.relockFromSystem();
    await busy;
    assert.deepEqual(await touch, { ok: false, failure: 'cancelled' });
    assert.equal(await lock.isLocked(), true);
  });

  it('turning app lock on still starts unlocked when nothing relocked', async () => {
    const dir = path.join(tempHome(), 'deck');
    const lock = new DeckLock({ file: recordIn(dir).record.lock, touchId: { canPrompt: () => false, prompt: async () => undefined }, cost: TEST_COST });
    await lock.setPasscode({ current: null, next: PASSCODE });
    assert.deepEqual(await lock.setEnabled(true), { ok: true });
    assert.equal(await lock.isLocked(), false);
  });
});

describe('review 2: an unpairing sticks', () => {
  const NOW = 5_000_000;

  function fakeAgent(): TicketAgent {
    let window: PairingWindow | null = null;
    return {
      port: 47660,
      openPairing() {
        window = { pin: '123456', pairSecret: 'secret', closesAt: NOW + 600_000 };
        return window;
      },
      closePairing() {
        window = null;
      },
      pairingWindow: () => window,
    };
  }

  function deck(home: string, answers: boolean[] = []) {
    const agent = fakeAgent();
    const tickets = new DeckPairingTickets({
      agent: () => agent,
      pairLink: (secret, port) => `authdeck://pair?p=${port}&h=127.0.0.1&s=${secret}`,
      agentWindowServesPairing: () => false,
      now: () => NOW,
      setTimer: () => () => undefined,
    });
    let dialogs = 0;
    const requests = new DeckPairingRequests({
      tickets,
      unpaired: new DeckUnpairedMark(path.join(home, 'deck', 'unpaired')),
      isPaired: () => false,
      confirmPairAgain: async () => {
        dialogs += 1;
        return answers.shift() ?? false;
      },
    });
    const ticketCode = (): string | null => {
      try {
        tickets.ticket();
        return null;
      } catch (err) {
        return deckBridgeErrorCode(err);
      }
    };
    return { requests, tickets, agent, ticketCode, dialogs: () => dialogs };
  }

  it('Open Deck pairs a deck that was never unpaired', () => {
    const { requests, ticketCode } = deck(tempHome());
    requests.openedFromMenu();
    assert.equal(ticketCode(), null);
  });

  it('unpairedHere() disarms any armed ticket and closes any open deck pairing window', () => {
    const first = deck(tempHome());
    first.requests.openedFromMenu();
    first.tickets.ticket();
    assert.notEqual(first.agent.pairingWindow(), null, 'pairing window is open');
    first.requests.unpairedHere();
    assert.equal(first.agent.pairingWindow(), null, 'unpairedHere closed the open pairing window');

    const second = deck(tempHome());
    second.requests.openedFromMenu();
    second.requests.unpairedHere();
    assert.equal(second.ticketCode(), 'not-armed', 'unpairedHere disarmed the unused ticket');
  });

  it('Open Deck after an unpairing arms nothing, also after a restart', () => {
    const home = tempHome();
    const before = deck(home);
    before.requests.unpairedHere();
    before.requests.openedFromMenu();
    assert.equal(before.ticketCode(), 'not-armed');

    const afterRestart = deck(home);
    afterRestart.requests.openedFromMenu();
    assert.equal(afterRestart.ticketCode(), 'not-armed');
  });

  it('"Open a deck here" arms and forgets the unpairing', () => {
    const home = tempHome();
    const first = deck(home);
    first.requests.unpairedHere();
    first.requests.askedToUseDeck();
    assert.equal(first.ticketCode(), null);
    const later = deck(home);
    later.requests.openedFromMenu();
    assert.equal(later.ticketCode(), null, 'Open Deck pairs again once a person asked outright');
  });

  it('a confirmed Pair again arms and forgets the unpairing; a cancelled one leaves it', async () => {
    const home = tempHome();
    const cancelled = deck(home, [false]);
    cancelled.requests.unpairedHere();
    assert.equal(await cancelled.requests.pairAgain(), false);
    assert.equal(cancelled.ticketCode(), 'not-armed');
    assert.equal(fs.existsSync(path.join(home, 'deck', 'unpaired')), true);

    const confirmed = deck(home, [true]);
    assert.equal(await confirmed.requests.pairAgain(), true);
    assert.equal(confirmed.ticketCode(), null);
    assert.equal(fs.existsSync(path.join(home, 'deck', 'unpaired')), false);
  });

  it('a second Pair again while the dialog is open shows no second dialog', async () => {
    const { requests, dialogs } = deck(tempHome(), [true]);
    const [first, second] = await Promise.all([requests.pairAgain(), requests.pairAgain()]);
    assert.deepEqual([first, second], [true, true]);
    assert.equal(dialogs(), 1);
  });
});
