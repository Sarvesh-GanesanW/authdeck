import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { IpcMainInvokeEvent } from 'electron';
import { DECK_STORAGE_DAMAGED_MESSAGE, deckBridgeErrorCode } from '../src/shared/deckBridge.ts';
import { DECK_IPC } from '../src/shared/deckIpc.ts';
import { registerDeckIpc, type DeckHandlers } from '../src/main/deck/deckIpcHandlers.ts';
import { DeckRecordFile } from '../src/main/deck/deckRecord.ts';
import { agentForUnpairing, checkAgentRunningForDeckPage, DeckPageResetGate, RESET_DECK_CONFIRMATION, resetDeck, resetFromDeckPage, unpairComputerDecks, type DeckResetSteps } from '../src/main/deck/deckReset.ts';
import { fakeSealer, tempHome } from './deckHelpers.ts';

const DEVICES = [
  { deviceId: 'phone-1', form: 'phone' as const },
  { deviceId: 'deck-1', form: 'computer' as const },
];

/** A deck folder as a damaged one looks: a record that isn't sealed JSON, a leftover lock.bin, files. */
function damagedDeckDir(): string {
  const dir = path.join(tempHome(), 'deck');
  fs.mkdirSync(path.join(dir, 'files', 'authdeck-vault-v1'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'secrets.bin'), 'damaged');
  fs.writeFileSync(path.join(dir, 'lock.bin'), 'damaged');
  fs.writeFileSync(path.join(dir, 'files', 'authdeck-vault-v1', 'log.json'), '{}');
  return dir;
}

/** Real folder and unpairing logic; the dialog, window and browser storage are stand-ins. */
function steps(dir: string, options: { confirmed: boolean; agentRunning?: boolean; clearFails?: boolean }) {
  const calls: string[] = [];
  const revoked: string[] = [];
  const agent = options.agentRunning === false ? null : { revokeDevice: (id: string) => (revoked.push(id), true) };
  const reset: DeckResetSteps = {
    confirm: async () => {
      calls.push('confirm');
      return options.confirmed;
    },
    checkCanUnpair: () => void agentForUnpairing(agent),
    closeWindow: () => void calls.push('closeWindow'),
    retireStorage: async () => void calls.push('retireStorage'),
    deckDir: dir,
    clearBrowserStorage: async () => {
      calls.push('clearBrowserStorage');
      if (options.clearFails) throw new Error('storage busy');
    },
    reopenStorage: () => void calls.push('reopenStorage'),
    unpairDeck: () => unpairComputerDecks(agentForUnpairing(agent), DEVICES),
  };
  return { reset, calls, revoked };
}

describe('Reset deck', () => {
  it('asks with Cancel as the default, naming what is forgotten', () => {
    assert.equal(RESET_DECK_CONFIRMATION.message, 'Reset the deck?');
    assert.match(RESET_DECK_CONFIRMATION.detail, /2FA vault, env set keys and settings/);
    assert.match(RESET_DECK_CONFIRMATION.detail, /recovery phrase/);
    assert.equal(RESET_DECK_CONFIRMATION.buttons[RESET_DECK_CONFIRMATION.resetButton], 'Reset');
    assert.equal(RESET_DECK_CONFIRMATION.buttons[RESET_DECK_CONFIRMATION.cancelButton], 'Cancel');
  });

  it('forgets the deck folder and browser storage and unpairs only the deck', async () => {
    const dir = damagedDeckDir();
    const { reset, calls, revoked } = steps(dir, { confirmed: true });
    assert.equal(await resetDeck(reset), true);
    assert.equal(fs.existsSync(dir), false, 'secrets record, lock and files are gone');
    assert.deepEqual(calls, ['confirm', 'closeWindow', 'retireStorage', 'clearBrowserStorage', 'reopenStorage']);
    assert.deepEqual(revoked, ['deck-1'], 'the phone stays paired');
  });

  it('leaves a fresh, readable record behind for the next pairing', async () => {
    const dir = damagedDeckDir();
    await resetDeck(steps(dir, { confirmed: true }).reset);
    const record = new DeckRecordFile({ record: path.join(dir, 'secrets.bin'), legacyLock: path.join(dir, 'lock.bin') }, fakeSealer);
    assert.deepEqual(await record.secrets.read(), {});
    assert.equal((await record.lock.read()).enabled, false);
  });

  it('does nothing when the person cancels', async () => {
    const dir = damagedDeckDir();
    const { reset, calls, revoked } = steps(dir, { confirmed: false });
    assert.equal(await resetDeck(reset), false);
    assert.deepEqual(calls, ['confirm']);
    assert.deepEqual(revoked, []);
    assert.equal(fs.readFileSync(path.join(dir, 'secrets.bin'), 'utf8'), 'damaged');
    assert.ok(fs.existsSync(path.join(dir, 'files', 'authdeck-vault-v1', 'log.json')));
  });

  it('changes nothing, and asks nothing, while the agent is not running', async () => {
    const dir = damagedDeckDir();
    const { reset, calls } = steps(dir, { confirmed: true, agentRunning: false });
    await assert.rejects(resetDeck(reset), /not running/);
    assert.deepEqual(calls, []);
    assert.ok(fs.existsSync(path.join(dir, 'secrets.bin')));
  });

  it('keeps the deck paired when its storage could not be cleared, so Reset deck stays to try again', async () => {
    const dir = damagedDeckDir();
    const { reset, revoked, calls } = steps(dir, { confirmed: true, clearFails: true });
    await assert.rejects(resetDeck(reset), /storage busy/);
    assert.deepEqual(revoked, []);
    assert.equal(calls.at(-1), 'reopenStorage', 'the retired storage is replaced, so the deck keeps working');
  });

  it('gives the deck a message that says what happened and what to do', () => {
    assert.match(DECK_STORAGE_DAMAGED_MESSAGE, /damaged/);
    assert.match(DECK_STORAGE_DAMAGED_MESSAGE, /Reset the deck/);
    assert.match(DECK_STORAGE_DAMAGED_MESSAGE, /recovery phrase/);
  });
});

type Listener = (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>;

/** The deck page's askToReset over the real IPC table, answered by resetFromDeckPage with `reset` steps. */
function deckPageReset(reset: DeckResetSteps) {
  const after: string[] = [];
  const registered = new Map<string, Listener>();
  const gate = new DeckPageResetGate();
  const handlers = {
    isFromDeck: (event: IpcMainInvokeEvent) => (event as unknown as { deck: boolean }).deck,
    resetGate: gate,
    deck: { askToReset: () => resetFromDeckPage(reset, { showAgentWindow: () => void after.push('showAgentWindow') }, gate) },
  } as unknown as DeckHandlers;
  registerDeckIpc({ handle: (channel: string, listener: Listener) => void registered.set(channel, listener) } as never, handlers);
  const ask = (fromDeck: boolean) => registered.get(DECK_IPC.deckAskToReset)!({ deck: fromDeck } as unknown as IpcMainInvokeEvent);
  return { ask, after };
}

describe('Reset deck asked for by the deck page', () => {
  it('resets after the person confirms the system dialog, closing the deck and showing the agent window', async () => {
    const dir = damagedDeckDir();
    const { reset, calls, revoked } = steps(dir, { confirmed: true });
    const page = deckPageReset(reset);
    assert.equal(await page.ask(true), true);
    assert.ok(calls.includes('confirm'), 'the system dialog was asked');
    assert.equal(fs.existsSync(dir), false);
    assert.deepEqual(revoked, ['deck-1']);
    assert.ok(calls.includes('closeWindow'), 'the deck window closed');
    assert.deepEqual(page.after, ['showAgentWindow']);
  });

  it('changes nothing when the person cancels', async () => {
    const dir = damagedDeckDir();
    const { reset, calls, revoked } = steps(dir, { confirmed: false });
    const page = deckPageReset(reset);
    assert.equal(await page.ask(true), false);
    assert.deepEqual(calls, ['confirm']);
    assert.deepEqual(revoked, []);
    assert.deepEqual(page.after, []);
    assert.ok(fs.existsSync(path.join(dir, 'secrets.bin')));
  });

  it('refuses a call from anything but the deck page, without asking', async () => {
    const dir = damagedDeckDir();
    const { reset, calls } = steps(dir, { confirmed: true });
    const page = deckPageReset(reset);
    await assert.rejects(page.ask(false), /Only the AuthDeck deck window/);
    assert.deepEqual(calls, []);
    assert.ok(fs.existsSync(path.join(dir, 'secrets.bin')));
  });

  it('rejects with agent-not-running, asking and changing nothing, while the agent is down', async () => {
    const dir = damagedDeckDir();
    const { reset, calls } = steps(dir, { confirmed: true, agentRunning: false });
    const page = deckPageReset({ ...reset, checkCanUnpair: () => checkAgentRunningForDeckPage(null) });
    await assert.rejects(page.ask(true), (err: unknown) => deckBridgeErrorCode(err) === 'agent-not-running');
    assert.deepEqual(calls, []);
    assert.deepEqual(page.after, []);
  });
});
