import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { describe, it, mock } from 'node:test';
import { deckBridgeErrorCode, MAX_DECK_SECRET_BYTES, type DeckSecretProtection } from '../src/shared/deckBridge.ts';
import { writeFileAtomic } from '../src/main/deck/atomicFile.ts';
import { DeckPrivateFiles } from '../src/main/deck/privateFiles.ts';
import { cachedProtection, secretProtection } from '../src/main/deck/protection.ts';
import { DeckRecordFile } from '../src/main/deck/deckRecord.ts';
import { DeckSecretStore } from '../src/main/deck/secretStore.ts';
import { fakeSealer, tempHome } from './deckHelpers.ts';

const isPosix = process.platform !== 'win32';

function mode(file: string): number {
  return fs.statSync(file).mode & 0o777;
}

async function rejectsWith(promise: Promise<unknown>, code: string): Promise<Error> {
  try {
    await promise;
  } catch (err) {
    assert.equal(deckBridgeErrorCode(err), code, (err as Error).message);
    return err as Error;
  }
  assert.fail(`expected a rejection with ${code}`);
}

/** The secrets view of the deck's sealed record at `file`, as the app opens it. */
function recordSecrets(file: string) {
  return new DeckRecordFile({ record: file, legacyLock: path.join(path.dirname(file), 'lock.bin') }, fakeSealer).secrets;
}

function secretStore(options: { protection?: DeckSecretProtection; locked?: boolean } = {}) {
  const home = tempHome();
  const file = path.join(home, 'deck', 'secrets.bin');
  const state = { locked: options.locked ?? false };
  const store = new DeckSecretStore({
    file: recordSecrets(file),
    protection: async () => options.protection ?? 'keychain',
    isLocked: async () => state.locked,
  });
  return { store, file, state, home };
}

describe('deck secrets', () => {
  it('keeps every secret in one sealed private file that survives a restart', async () => {
    const { store, file } = secretStore();
    await store.set('authdeck_link_v1', 'link-secret-value');
    await store.set('authdeck_keys_v1', 'vault-secret-value');
    assert.equal(await store.get('authdeck_keys_v1'), 'vault-secret-value');
    assert.equal(await store.get('authdeck_missing'), null);
    const onDisk = fs.readFileSync(file);
    assert.ok(!onDisk.includes('vault-secret-value'), 'sealed, not plain text');
    if (isPosix) {
      assert.equal(mode(file), 0o600);
      assert.equal(mode(path.dirname(file)), 0o700);
    }
    const reopened = new DeckSecretStore({ file: recordSecrets(file), protection: async () => 'keychain', isLocked: async () => false });
    assert.equal(await reopened.get('authdeck_link_v1'), 'link-secret-value');
    await reopened.delete('authdeck_link_v1');
    assert.equal(await reopened.get('authdeck_link_v1'), null);
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['secrets.bin'], 'no temp files left behind');
  });

  it('loses no write when calls overlap', async () => {
    const { store } = secretStore();
    await Promise.all(Array.from({ length: 20 }, (_, i) => store.set(`authdeck_s${i}`, `v${i}`)));
    for (let i = 0; i < 20; i++) assert.equal(await store.get(`authdeck_s${i}`), `v${i}`);
  });

  it('refuses names that could reach another key or a path', async () => {
    const { store } = secretStore();
    for (const name of ['../x', 'a/b', '', 7, null]) await rejectsWith(store.get(name), 'bad-name');
    await rejectsWith(store.set('a b', 'x'), 'bad-name');
  });

  it('refuses a value that is too large, without echoing it', async () => {
    const { store } = secretStore();
    const err = await rejectsWith(store.set('authdeck_big', 'x'.repeat(MAX_DECK_SECRET_BYTES + 1)), 'too-large');
    assert.ok(!err.message.includes('xxxx'));
  });

  it('withholds every secret but the link key while locked', async () => {
    const { store, state } = secretStore();
    await store.set('authdeck_link_v1', 'link');
    await store.set('authdeck_device_v1', 'device');
    state.locked = true;
    assert.equal(await store.get('authdeck_link_v1'), 'link');
    await rejectsWith(store.get('authdeck_device_v1'), 'locked');
    await rejectsWith(store.set('authdeck_device_v1', 'x'), 'locked');
    await rejectsWith(store.delete('authdeck_device_v1'), 'locked');
    state.locked = false;
    assert.equal(await store.get('authdeck_device_v1'), 'device');
  });

  it('keeps only the link key on a computer without a keyring', async () => {
    const { store } = secretStore({ protection: 'none' });
    await store.set('authdeck_link_v1', 'link');
    assert.equal(await store.get('authdeck_link_v1'), 'link');
    const err = await rejectsWith(store.set('authdeck_keys_v1', 'x'), 'no-keyring');
    assert.match(err.message, /GNOME Keyring or KWallet/);
    await rejectsWith(store.get('authdeck_keys_v1'), 'no-keyring');
  });

  it('reports a file it cannot open as damaged storage and leaves it alone', async () => {
    const { file } = secretStore();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'not sealed by us');
    const store = new DeckSecretStore({ file: recordSecrets(file), protection: async () => 'keychain', isLocked: async () => false });
    await rejectsWith(store.get('authdeck_link_v1'), 'storage-damaged');
    await rejectsWith(store.set('authdeck_link_v1', 'x'), 'storage-damaged');
    assert.equal(fs.readFileSync(file, 'utf8'), 'not sealed by us');
  });

  it('never leaks Object.prototype properties or drops writes for prototype-named keys', async () => {
    const { store, file } = secretStore();
    for (const key of ['toString', 'constructor', 'valueOf', 'hasOwnProperty', '__proto__']) {
      assert.equal(await store.get(key), null, `absent ${key} returns null`);
    }
    await store.set('__proto__', 'proto-value');
    await store.set('toString', 'to-string-value');
    await store.set('constructor', 'ctor-value');
    assert.equal(await store.get('__proto__'), 'proto-value');
    assert.equal(await store.get('toString'), 'to-string-value');
    assert.equal(await store.get('constructor'), 'ctor-value');
    assert.equal(({} as Record<string, unknown>).polluted, undefined);

    const reopened = new DeckSecretStore({ file: recordSecrets(file), protection: async () => 'keychain', isLocked: async () => false });
    assert.equal(await reopened.get('__proto__'), 'proto-value');
    assert.equal(await reopened.get('toString'), 'to-string-value');
    assert.equal(await reopened.get('constructor'), 'ctor-value');

    await reopened.delete('__proto__');
    await reopened.delete('toString');
    assert.equal(await reopened.get('__proto__'), null);
    assert.equal(await reopened.get('toString'), null);
    assert.equal(await reopened.get('constructor'), 'ctor-value');
  });
});

describe('deck key store protection', () => {
  it('names the backend, and counts Linux without a keyring as none', () => {
    assert.equal(secretProtection({ platform: 'macos', available: true, linuxBackend: '' }), 'keychain');
    assert.equal(secretProtection({ platform: 'windows', available: true, linuxBackend: '' }), 'dpapi');
    assert.equal(secretProtection({ platform: 'linux', available: true, linuxBackend: 'gnome_libsecret' }), 'secret-service');
    assert.equal(secretProtection({ platform: 'linux', available: true, linuxBackend: 'kwallet6' }), 'kwallet');
    assert.equal(secretProtection({ platform: 'linux', available: true, linuxBackend: 'basic_text' }), 'none');
    assert.equal(secretProtection({ platform: 'linux', available: true, linuxBackend: 'unknown' }), 'none');
    assert.equal(secretProtection({ platform: 'macos', available: false, linuxBackend: '' }), 'none');
  });

  it('does not cache none or rejected probes, and caches a working backend once found', async () => {
    const answers: Array<Promise<DeckSecretProtection>> = [
      Promise.reject(new Error('dbus unavailable')),
      Promise.resolve('none'),
      Promise.resolve('secret-service'),
      Promise.resolve('kwallet'),
    ];
    let probes = 0;
    const probe = cachedProtection(() => {
      probes += 1;
      return answers.shift()!;
    });

    await assert.rejects(probe(), /dbus unavailable/);
    assert.equal(await probe(), 'none');
    assert.equal(await probe(), 'secret-service');
    assert.equal(await probe(), 'secret-service', 'cached once a working keyring is available');
    assert.equal(probes, 3);
  });

  it('coalesces concurrent protection probes', async () => {
    let probes = 0;
    let release!: (value: DeckSecretProtection) => void;
    const probe = cachedProtection(() => {
      probes += 1;
      return new Promise<DeckSecretProtection>((resolve) => {
        release = resolve;
      });
    });
    const first = probe();
    const second = probe();
    release('keychain');
    assert.deepEqual(await Promise.all([first, second]), ['keychain', 'keychain']);
    assert.equal(probes, 1);
  });
});

describe('deck private files', () => {
  it('writes atomically into private folders and reads back', async () => {
    const root = path.join(tempHome(), 'deck', 'files');
    const files = new DeckPrivateFiles(root);
    await files.writeText('authdeck-vault-v1/v1/manifest-a.json', '{"a":1}');
    await files.writeText('authdeck-vault-v1/v1/manifest-a.json', '{"a":2}');
    assert.equal(await files.readText('authdeck-vault-v1/v1/manifest-a.json'), '{"a":2}');
    assert.equal(await files.readText('authdeck-vault-v1/none.json'), null);
    if (isPosix) {
      assert.equal(mode(path.join(root, 'authdeck-vault-v1/v1/manifest-a.json')), 0o600);
      for (const dir of ['', 'authdeck-vault-v1', 'authdeck-vault-v1/v1']) assert.equal(mode(path.join(root, dir)), 0o700, dir);
    }
    assert.deepEqual(await files.list('authdeck-vault-v1/v1'), ['manifest-a.json']);
    assert.deepEqual(await files.list('authdeck-vault-v1'), [], 'folders are not files');
    assert.deepEqual(await files.list('nothing-here'), []);
  });

  it('appends', async () => {
    const files = new DeckPrivateFiles(path.join(tempHome(), 'files'));
    await files.writeText('log.txt', 'a\n', { append: true });
    await files.writeText('log.txt', 'b\n', { append: true });
    assert.equal(await files.readText('log.txt'), 'a\nb\n');
  });

  it('removes files and folders, and nothing outside its root', async () => {
    const home = tempHome();
    const outside = path.join(home, 'outside.txt');
    fs.writeFileSync(outside, 'keep');
    const files = new DeckPrivateFiles(path.join(home, 'files'));
    await files.writeText('set/a.json', 'x');
    await files.remove('set/a.json');
    await files.remove('set/a.json');
    await files.writeText('set/b.json', 'x');
    await files.removeFolder('set');
    assert.deepEqual(await files.list(''), []);
    for (const bad of ['../outside.txt', '..', '/etc/passwd', 'a/../../outside.txt', '.hidden', 'a\\..\\b', '']) {
      await rejectsWith(files.readText(bad), 'bad-path');
      await rejectsWith(files.writeText(bad, 'x'), 'bad-path');
      await rejectsWith(files.removeFolder(bad), 'bad-path');
    }
    assert.equal(fs.readFileSync(outside, 'utf8'), 'keep');
  });

  it('refuses a write that is too large or not text', async () => {
    const files = new DeckPrivateFiles(path.join(tempHome(), 'files'));
    await rejectsWith(files.writeText('a.json', 'x'.repeat(8 * 1024 * 1024 + 1)), 'too-large');
    await rejectsWith(files.writeText('a.json', 42), 'bad-path');
  });

  it('refuses Windows reserved device names and trailing dots', async () => {
    const files = new DeckPrivateFiles(path.join(tempHome(), 'files'));
    for (const bad of ['CON', 'con.json', 'PRN', 'AUX.txt', 'NUL', 'COM1', 'com9.log', 'LPT1', 'lpt9.json', 'dir/CON', 'a.', 'dir./file.json']) {
      await rejectsWith(files.readText(bad), 'bad-path');
      await rejectsWith(files.writeText(bad, 'x', undefined), 'bad-path');
      await rejectsWith(files.remove(bad), 'bad-path');
      await rejectsWith(files.removeFolder(bad), 'bad-path');
    }
  });
});

describe('writeFileAtomic', () => {
  it('removes its temp file when writeFile or sync fails', async () => {
    for (const failStep of ['writeFile', 'sync'] as const) {
      const dir = path.join(tempHome(), 'atomic');
      fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, 'secrets.bin');
      const realOpen = fsp.open.bind(fsp);
      let closed = false;
      const openMock = mock.method(fsp, 'open', async (...args: Parameters<typeof fsp.open>) => {
        const handle = await realOpen(...args);
        if (String(args[0]).endsWith('.tmp')) {
          const realClose = handle.close.bind(handle);
          handle.close = async () => {
            closed = true;
            return realClose();
          };
          if (failStep === 'writeFile') {
            handle.writeFile = async () => {
              throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
            };
          } else {
            handle.sync = async () => {
              throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
            };
          }
        }
        return handle;
      });
      try {
        await assert.rejects(writeFileAtomic(target, 'payload'), failStep === 'writeFile' ? /ENOSPC/ : /EIO/);
        assert.equal(closed, true, 'file handle closed before cleanup');
        assert.deepEqual(fs.readdirSync(dir), [], `no temp file left behind when ${failStep} fails`);
      } finally {
        openMock.mock.restore();
      }
    }
  });
});
