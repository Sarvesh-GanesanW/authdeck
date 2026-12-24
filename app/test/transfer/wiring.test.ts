/**
 * The transfer controller as the app runs it (src/transfer/app.ts): what waits is on the device, the
 * return to the screen sets it going, and the phone's own measures reach it.
 */
import { Platform } from '../native';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';

import { FakeTransferModule } from './fakeNative';
import { id, LinkError, PIN, settle, token } from './harness';

const native = new FakeTransferModule();
const phone = require('react-native') as { AppState: { currentState: string; addEventListener: (event: string, listener: (state: string) => void) => { remove(): void } } };
const listeners = new Set<(state: string) => void>();
phone.AppState.addEventListener = (_event, listener) => {
  listeners.add(listener);
  return { remove: () => void listeners.delete(listener) };
};
/** The phone's screen: AuthDeck goes behind another app, or comes back. */
function show(state: 'active' | 'background') {
  phone.AppState.currentState = state;
  listeners.forEach((listener) => listener(state));
}
(require('expo') as { requireOptionalNativeModule: () => unknown }).requireOptionalNativeModule = () => native;
Platform.OS = 'android';

const { Paths } = require('expo-file-system') as { Paths: { cache: { path: string }; availableDiskSpace?: number } };
const AsyncStorage = (require('@react-native-async-storage/async-storage') as { default: { getItem(key: string): Promise<string | null> } }).default;
const library = require('expo-image-picker') as { launchImageLibraryAsync: () => Promise<unknown>; getPendingResultAsync: () => Promise<unknown> };
const { connection } = require('../../src/net/connection') as typeof import('../../src/net/connection');
const { useLive } = require('../../src/state/live') as typeof import('../../src/state/live');
const { useStore } = require('../../src/state/store') as typeof import('../../src/state/store');
const { picking, startTransfers, transfers } = require('../../src/transfer/app') as typeof import('../../src/transfer/app');
const { pickPhotosAndVideos } = require('../../src/transfer/pickers') as typeof import('../../src/transfer/pickers');

const MIB = 1024 * 1024;
const WAITING_KEY = 'authdeck.transfers.waiting.v1';

let answer: (method: string, params: Record<string, unknown>) => unknown = () => {
  throw new LinkError('offline', 'gone');
};
(connection as unknown as { request: (method: string, params: Record<string, unknown>) => Promise<unknown> }).request = async (method, params) => answer(method, params);
let n = 100;
const takesAll = (_method: string, params: Record<string, unknown>) => ({ transferId: id(++n), token: token(n), port: 47475, spkiSha256: PIN, chunkSize: 16 * MIB, name: 'x', size: 1, ...params });

useStore.setState({ computers: [{ agentId: 'mac', name: 'Mac', platform: 'macos', hosts: ['192.168.1.20'], port: 9, linkKey: 'k', pairedAt: 1 }], activeId: 'mac' });
useLive.setState({ status: 'online', host: '192.168.1.20', agent: { agentId: 'mac', name: 'Mac', platform: 'macos', version: '0.6.1', protocol: 2, features: ['file-transfer'] } });

let stop = () => {};
afterEach(() => stop());
const controller = transfers!;
const uploads = () => native.callsOf('startUpload').map((call) => call.start);

describe('file transfer in the app', () => {
  it('keeps the files that wait on the device, and starts them when it is back on the screen', async () => {
    stop = startTransfers();
    await controller.start();
    await controller.send([{ uri: 'content://1', name: 'a.txt', size: 3 }, { uri: 'content://2', name: 'b.txt', size: 3 }]);
    assert.equal(uploads().length, 0);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const written = JSON.parse((await AsyncStorage.getItem(WAITING_KEY))!) as { sends: { file: { name: string } }[] };
    assert.deepEqual(written.sends.map((s) => s.file.name), ['a.txt', 'b.txt']);

    show('background');
    await settle();
    assert.equal(uploads().length, 0);
    answer = takesAll;
    show('active');
    await settle();
    await settle();
    assert.deepEqual(uploads().map((u) => u.name), ['a.txt', 'b.txt']);
  });

  it('offers a file with the size it has when its turn comes', async () => {
    stop = startTransfers();
    fs.mkdirSync(Paths.cache.path, { recursive: true });
    const file = path.join(Paths.cache.path, 'log.txt');
    fs.writeFileSync(file, 'twelve bytes');
    await controller.send([{ uri: `file://${file}`, name: 'log.txt', size: 5 }, { uri: 'content://gone', name: 'c.txt', size: 7 }]);
    assert.deepEqual(uploads().slice(-2).map((u) => u.size), [12, 7], 'one that can not be measured keeps the size it was picked with');
  });

  it('on Android knows the room for downloads: what is free, less the reserve native keeps', async () => {
    const roomHere = controller['deps'].roomHere!;
    Paths.availableDiskSpace = 300 * MIB;
    assert.equal(roomHere(), 44 * MIB);
    Paths.availableDiskSpace = 100 * MIB;
    assert.equal(roomHere(), 0);
    // An iPhone makes room by itself when a download needs it; only native can say how much.
    Platform.OS = 'ios';
    assert.equal(roomHere(), null);
    Platform.OS = 'android';
  });

  const chosen = (name: string) => ({ canceled: false, assets: [{ uri: `file:///cache/ImagePicker/${name}`, fileName: name, fileSize: 3 }] });

  it('says that chosen photos are being copied once it is in front again, and sends them when they are here', async () => {
    stop = startTransfers();
    await settle();
    let copied!: (result: unknown) => void;
    library.launchImageLibraryAsync = () => new Promise((resolve) => (copied = resolve));
    const choosing = picking.choose(pickPhotosAndVideos);
    show('background');
    assert.equal(picking.store.getState().state, 'choosing');
    show('active');
    assert.equal(picking.store.getState().state, 'getting-ready');
    copied(chosen('one.jpg'));
    await choosing;
    assert.equal(uploads().at(-1)!.name, 'one.jpg');
    assert.equal(picking.store.getState().state, 'idle');
  });

  it('sends at its start what was chosen in the photo library while Android ended it', async () => {
    library.getPendingResultAsync = async () => chosen('left.jpg');
    stop = startTransfers();
    await settle();
    await settle();
    library.getPendingResultAsync = async () => null;
    assert.equal(uploads().at(-1)!.name, 'left.jpg');
  });

  it('deletes the copy of a photo once the computer has it, and no other file', async () => {
    stop = startTransfers();
    await settle();
    const copies = path.join(Paths.cache.path, 'ImagePicker');
    fs.mkdirSync(copies, { recursive: true });
    const files = [path.join(copies, 'photo.jpg'), path.join(Paths.cache.path, 'notes.txt')];
    for (const file of files) fs.writeFileSync(file, 'twelve bytes');
    await controller.send(files.map((file) => ({ uri: `file://${file.replaceAll('\\', '/')}`, name: path.basename(file), size: 12 })));
    const sent = uploads().slice(-2);
    assert.deepEqual(sent.map((upload) => upload.name), ['photo.jpg', 'notes.txt']);
    assert.deepEqual(files.map((file) => fs.existsSync(file)), [true, true]);
    for (const { transferId } of sent) native.emit('onDone', { transferId, size: 12, savedName: 'x' });
    assert.deepEqual(files.map((file) => fs.existsSync(file)), [false, true]);
  });

  it('knows whether it is on the screen', () => {
    show('background');
    assert.equal(controller['deps'].onScreen!(), false);
    show('active');
    assert.equal(controller['deps'].onScreen!(), true);
  });
});
