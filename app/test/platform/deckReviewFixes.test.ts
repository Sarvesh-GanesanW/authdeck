// The app side of the computer deck's first security review: secret surfaces close (a recovery
// phrase is covered) when the vault locks, a capture block the window couldn't apply is never
// treated as one, request sheets can't be approved by a stray click or key, notifications never
// carry the command, and setup refuses up front where there is no keyring.
import '../native';
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { useAuthUi } from '../../src/auth/ui';
import { announceVaultLocked } from '../../src/auth/vaultLocked';
import { DECK_NO_KEYRING } from '../../src/platform/computerDeck';
import { envRequestAttention } from '../../src/screens/computerDeck/attention';
import { setupRefusal } from '../../src/screens/computerDeck/setupGate';
import { mockEnvRequest } from '../../src/screens/env/mock';
import { envSheets, useEnvSheets } from '../../src/screens/env/sheetState';
import { answerEnabled, APPROVE_WAIT_MS, requestButtons } from '../../src/screens/env/view';
import { SecureCapture, windowCaptureApi } from '../../src/ui/secureCapture';

describe('locking the vault closes what shows a secret', () => {
  beforeEach(() => {
    useAuthUi.setState({ surface: null, returnTo: null, phrase: null });
    envSheets.closeAll();
  });

  // A phrase on screen is covered rather than closed (test/phraseCover.test.ts); without one, the
  // phrase change is still taking the current words, so it closes like restore.
  for (const surface of ['recovery-setup', 'restore', 'add-account'] as const) {
    it(`closes ${surface}`, () => {
      useAuthUi.getState().open(surface);
      announceVaultLocked();
      assert.equal(useAuthUi.getState().surface, null);
    });
  }

  it('goes back to the vault screen a secret sheet was opened from, which shows the vault locked', () => {
    useAuthUi.getState().open('vault');
    useAuthUi.getState().open('add-account');
    announceVaultLocked();
    assert.equal(useAuthUi.getState().surface, 'vault');
  });

  it('keeps the intro open: it shows no secret until its phrase, which a lock covers', () => {
    useAuthUi.getState().open('intro');
    announceVaultLocked();
    assert.equal(useAuthUi.getState().surface, 'intro');
  });

  it('leaves surfaces without a secret open', () => {
    useAuthUi.getState().open('join');
    announceVaultLocked();
    assert.equal(useAuthUi.getState().surface, 'join');
  });

  it('closes an open set and what was opened from it, but keeps a teammate’s join review', () => {
    envSheets.openSet('set-1');
    envSheets.openVariable({ mode: 'edit', name: 'API_KEY' });
    envSheets.setBecomeOwner(true);
    envSheets.reviewJoin('join-1');
    announceVaultLocked();
    const state = useEnvSheets.getState();
    assert.equal(state.setId, null);
    assert.equal(state.variable, null);
    assert.equal(state.becomeOwner, false);
    assert.equal(state.reviewJoinId, 'join-1');
  });
});

describe('the deck window capture block when the window could not be protected', () => {
  it('reports failure, tries again for the next sheet, and never turns off what it never turned on', async () => {
    const calls: boolean[] = [];
    let works = false;
    const api = windowCaptureApi(async (on) => {
      calls.push(on);
      return works;
    });
    const capture = new SecureCapture(api, (run) => run());
    const first = capture.block();
    assert.equal(await first.ready, false);
    first.release(0);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(calls, [true], 'no protectContent(false) for a block that never took');
    works = true;
    const second = capture.block();
    assert.equal(await second.ready, true, 'the next sheet asks the window again');
    assert.deepEqual(calls, [true, true]);
  });
});

describe('a request sheet never approves by accident', () => {
  const ready = { busy: false, waited: true, approveReady: true };

  it('keeps every answer but Deny off for a second after the answers appear', () => {
    assert.equal(APPROVE_WAIT_MS, 1000);
    for (const kind of ['run', 'pull', 'push', 'create', 'join-keys'] as const) {
      for (const button of requestButtons({ kind, problem: null })) {
        const before = answerEnabled(button.answer, { ...ready, waited: false });
        assert.equal(before, button.answer === 'deny', `${kind} ${button.label} before the wait`);
        assert.equal(answerEnabled(button.answer, ready), true, `${kind} ${button.label} after the wait`);
      }
    }
  });

  it('turns every answer off while one is being sent, and approvals off until the name is typed', () => {
    assert.equal(answerEnabled('deny', { ...ready, busy: true }), false);
    assert.equal(answerEnabled('grant', { ...ready, busy: true }), false);
    assert.equal(answerEnabled('approve', { ...ready, approveReady: false }), false);
    assert.equal(answerEnabled('deny', { ...ready, approveReady: false }), true);
  });
});

describe('env request notifications', () => {
  it('name the set and the computer, never the command', () => {
    for (const kind of ['run', 'pull', 'push', 'create', 'join-keys'] as const) {
      const request = mockEnvRequest(kind);
      const attention = envRequestAttention({ ...request, command: 'API_TOKEN=s3cret npm run deploy' });
      assert.equal(attention.body, undefined, `${kind}: main writes the body`);
      assert.doesNotMatch(attention.title, /s3cret|npm run deploy/, kind);
      assert.match(attention.title, new RegExp(request.setName), kind);
    }
  });
});

describe('setup on a computer with no keyring', () => {
  it('is refused up front with the keyring sentence, and allowed with any keyring', () => {
    assert.equal(setupRefusal('none'), DECK_NO_KEYRING);
    for (const protection of ['keychain', 'dpapi', 'secret-service', 'kwallet'] as const) assert.equal(setupRefusal(protection), null);
  });
});

describe('the deck’s storage found damaged', () => {
  it('turns a failed secret or file call into the damaged-storage screen, in plain words', async () => {
    const { FakeDeckBridge } = await import('./fakeBridge');
    const { computerDeckPlatform } = await import('../../src/platform/computerDeck');
    const { useDeckStorageDamaged } = await import('../../src/platform/deckStorageDamaged');
    const { DECK_STORAGE_DAMAGED_MESSAGE } = await import('../../src/platform/deckBridge');
    const { StorageRefusal } = await import('../../src/platform/storageRefusal');
    const bridge = new FakeDeckBridge();
    const deck = computerDeckPlatform(bridge);
    await deck.secrets.getItem('authdeck_link_v1');
    assert.equal(useDeckStorageDamaged.getState().damaged, false, 'a working store shows nothing');
    bridge.storageDamaged = true;
    await assert.rejects(deck.secrets.getItem('authdeck_link_v1'), (err: unknown) => err instanceof StorageRefusal && err.message === DECK_STORAGE_DAMAGED_MESSAGE);
    assert.equal(useDeckStorageDamaged.getState().damaged, true);
    useDeckStorageDamaged.setState({ damaged: false });
    await assert.rejects(deck.files.readText('vault/manifest.json'), (err: unknown) => err instanceof StorageRefusal && err.message === DECK_STORAGE_DAMAGED_MESSAGE);
    assert.equal(useDeckStorageDamaged.getState().damaged, true, 'a file call counts too');
  });

  it('resets only through AuthDeck Agent’s confirmation, and stays on the screen on Cancel', async () => {
    const { FakeDeckBridge } = await import('./fakeBridge');
    const { askDeckReset } = await import('../../src/platform/deckStorageDamaged');
    const bridge = new FakeDeckBridge();
    bridge.resetAnswers = [false, true];
    assert.equal(await askDeckReset(bridge), false);
    assert.equal(await askDeckReset(bridge), true);
    assert.equal(bridge.resetCalls, 2);
  });
});
