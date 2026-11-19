import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { DECK_STORAGE_DAMAGED_MESSAGE } from '../src/shared/deckBridge.ts';
import { DeckRecordFile } from '../src/main/deck/deckRecord.ts';
import { agentForUnpairing, RESET_DECK_CONFIRMATION, resetDeck, unpairComputerDecks, type DeckResetSteps } from '../src/main/deck/deckReset.ts';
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
    assert.deepEqual(calls, ['confirm', 'closeWindow', 'clearBrowserStorage', 'reopenStorage']);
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
    const { reset, revoked } = steps(dir, { confirmed: true, clearFails: true });
    await assert.rejects(resetDeck(reset), /storage busy/);
    assert.deepEqual(revoked, []);
  });

  it('gives the deck a message that points at Reset deck', () => {
    assert.match(DECK_STORAGE_DAMAGED_MESSAGE, /Reset deck/);
  });
});
