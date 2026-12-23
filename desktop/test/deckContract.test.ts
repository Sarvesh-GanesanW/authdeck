import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  deckBridgeErrorCode,
  deckBridgeErrorMessage,
  deckFilePathProblem,
  isDeckSecretName,
  isLockedDeckSecret,
  MAX_DECK_PATH_DEPTH,
} from '../src/shared/deckBridge.ts';
import { DECK_IPC, DECK_REQUEST_CHANNELS, isDeckSender } from '../src/shared/deckIpc.ts';

describe('computer deck bridge contract', () => {
  it('takes the secret names the phone already uses, and nothing that could name a path', () => {
    for (const name of ['authdeck_link_v1', 'authdeck_device_v1', 'authdeck_keys_ab-CD_12', 'authdeck_env_keys_x.y']) assert.equal(isDeckSecretName(name), true, name);
    for (const name of ['', '../x', 'a/b', 'a\\b', '__proto__ ', 'x'.repeat(129), 7, null]) assert.equal(isDeckSecretName(name), false, String(name));
  });

  it('keeps every secret but the link key behind app lock', () => {
    assert.equal(isLockedDeckSecret('authdeck_link_v1'), false);
    for (const name of ['authdeck_device_v1', 'authdeck_keys_v', 'authdeck_env_device_v1', 'authdeck_env_keys_s']) assert.equal(isLockedDeckSecret(name), true, name);
  });

  it('keeps file paths inside the deck folder', () => {
    for (const ok of ['authdeck-vault-v1/v1/manifest-a.json', 'authdeck-env-v1/abc.a.json', 'a/b/c/d', 'COM0', 'LPT0', 'CONSOLE', 'NULL']) {
      assert.equal(deckFilePathProblem(ok), null, ok);
    }
    assert.equal(deckFilePathProblem('', { allowRoot: true }), null);
    for (const bad of [
      '',
      '..',
      '../x',
      'a/../b',
      '/etc/passwd',
      'a//b',
      '.hidden',
      'a/./b',
      'C:\\x',
      'a\\b',
      'a/b/c/d/e',
      'a b',
      'CON',
      'con.txt',
      'PRN',
      'AUX.json',
      'NUL',
      'nul.a.b',
      'COM1',
      'com9.log',
      'LPT1',
      'lpt9.json',
      'a/CON/b.json',
      'a.',
      'a./b.json',
      'foo..',
      5,
    ]) {
      assert.notEqual(deckFilePathProblem(bad), null, String(bad));
    }
    assert.equal(MAX_DECK_PATH_DEPTH, 4);
  });

  it('carries an error code through the IPC message', () => {
    const message = deckBridgeErrorMessage({ code: 'locked', message: 'Unlock AuthDeck first.' });
    const overIpc = new Error(`Error invoking remote method 'deck:secrets.get': Error: ${message}`);
    assert.equal(deckBridgeErrorCode(overIpc), 'locked');
    assert.equal(deckBridgeErrorCode(new Error('something else')), null);
  });

  it('answers only the deck page itself', () => {
    assert.equal(isDeckSender('authdeck-deck://app/index.html', true), true);
    assert.equal(isDeckSender('authdeck-deck://app/index.html', false), false, 'a subframe');
    for (const url of ['file:///x/renderer/index.html', 'authdeck-deck://other/index.html', 'http://localhost:8081/', 'not a url', undefined]) assert.equal(isDeckSender(url, true), false, String(url));
  });

  it('has a request channel per bridge method and keeps events apart', () => {
    assert.equal(new Set(Object.values(DECK_IPC)).size, Object.values(DECK_IPC).length, 'channel names are unique');
    assert.ok(!DECK_REQUEST_CHANNELS.includes(DECK_IPC.lockRelocked));
    assert.ok(DECK_REQUEST_CHANNELS.includes(DECK_IPC.secretsGet));
  });
});
