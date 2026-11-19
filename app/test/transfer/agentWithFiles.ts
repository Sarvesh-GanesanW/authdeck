/// <reference types="node" />
/**
 * The real AuthDeck Agent link server with its file transfer service (agent/src/transfer), on test
 * ports 47720-47729 with a home under the repo's .t folder, for app tests that run the file.*
 * link calls end to end. Loaded with require, as test/realAgent.ts does: the agent's sources are
 * type-checked by the agent's own build.
 */
import fs from 'node:fs';
import path from 'node:path';

/** Never the real agent's 47474 or 47475. */
export const FILE_TEST_PORTS = { link: 47720, transfer: 47721 } as const;

const HOMES = path.resolve(__dirname, '../../../.t');

interface AgentFiles {
  endpoint: { port: number; spkiSha256: string };
  offerToDevice(deviceId: string, sourcePath: string): Promise<{ offerId: string; name: string; size: number }>;
  stop(): Promise<void>;
}

export interface FileAgent {
  port: number;
  linkKey: Uint8Array;
  pairSecret: () => string;
  files: AgentFiles;
  /** A folder of files the computer can offer. */
  outbox: string;
  receiveDir: string;
  setFreeBytes: (bytes: number | null) => void;
  close: () => Promise<void>;
}

/* eslint-disable @typescript-eslint/no-require-imports */
export async function startFileAgent(): Promise<FileAgent> {
  const { AgentServer } = require('../../../agent/src/server');
  const { FileTransfers } = require('../../../agent/src/transfer/service');
  const { AppCatalog } = require('../../../agent/src/apps/catalog');
  const { PROTOCOL_VERSION } = require('../../../agent/src/protocol');
  const { agentLinkKey, testConfig, testPairing } = require('../../../agent/test/helpers/server');

  fs.mkdirSync(HOMES, { recursive: true });
  const root = fs.mkdtempSync(path.join(HOMES, 'app-ft-'));
  const home = path.join(root, 'home');
  const receiveDir = path.join(root, 'Received');
  const outbox = path.join(root, 'outbox');
  for (const dir of [home, receiveDir, outbox]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

  let freeBytes: number | null = null;
  const store = testPairing(testConfig());
  const catalog = new AppCatalog(async () => []);
  await catalog.rescan();
  const files: AgentFiles = await FileTransfers.start({
    home,
    port: FILE_TEST_PORTS.transfer,
    host: '127.0.0.1',
    receiveDir: () => receiveDir,
    isPaired: (deviceId: string) => store.config().devices.some((d: { deviceId: string }) => d.deviceId === deviceId),
    deviceName: (deviceId: string) => deviceId,
    platform: 'macos',
    log: () => undefined,
    emit: () => undefined,
    markReceived: async () => undefined,
    freeBytes: async () => freeBytes ?? 1e12,
  });
  const linkKey = agentLinkKey();
  const server = new AgentServer({
    agentInfo: { agentId: 'agent', name: 'Mac', platform: 'macos', version: '0.0.0', protocol: PROTOCOL_VERSION, features: ['file-transfer'] },
    port: FILE_TEST_PORTS.link,
    home: '/Users/ada',
    platform: 'macos',
    pairing: store.pairing,
    linkKey,
    catalog,
    icons: {},
    runner: {},
    focus: { clientConnected() {}, clientDisconnected() {}, current: async () => ({ supported: false, appId: null, name: '' }) },
    vaults: {},
    log: () => undefined,
    emit: () => undefined,
    files,
  });
  await server.listen();
  return {
    port: FILE_TEST_PORTS.link,
    linkKey: linkKey.public,
    pairSecret: () => store.config().pairSecret,
    files,
    outbox,
    receiveDir,
    setFreeBytes: (bytes) => {
      freeBytes = bytes;
    },
    close: async () => {
      await files.stop();
      await server.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}
