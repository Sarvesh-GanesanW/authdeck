/// <reference types="node" />
/**
 * The real AuthDeck Agent server (agent/src/server.ts) on a free port, through the agent's own test
 * helper, so app tests can run the whole link against it. Loaded with require: the agent's sources
 * are type-checked by the agent's own build, not the app's.
 */

import type { LinkKeyPair } from '../src/link/keys';

export interface RealAgent {
  port: number;
  /** The agent's link public key, as a QR code carries it. */
  linkKey: Uint8Array;
  /** The QR code's current one-time pairing secret. */
  pairSecret: () => string;
  /** Devices the agent has paired, by id. */
  pairedDeviceIds: () => string[];
  close: () => Promise<void>;
}

interface AgentTestServer {
  server: { close(): Promise<void> };
  port: number;
  linkKey: { public: Uint8Array };
  config: () => { pairSecret: string; devices: { deviceId: string }[] };
}

/** The same with the whole website side (agent/test/helpers/websites.ts), for the keys a phone shares. */
export interface RealWebsiteAgent {
  port: number;
  linkKey: Uint8Array;
  /** Pairs a device with this id and key through the QR code. */
  pair: (deviceId: string, key: LinkKeyPair) => Promise<void>;
  addWebsite: (origin: string) => void;
  removeWebsite: (origin: string) => void;
  /** What a website would be shown. */
  shown: () => Promise<{ name: string; keys: (string | null)[] }[]>;
  close: () => Promise<void>;
}

interface WebsiteTestServer {
  server: { close(): Promise<void> };
  port: number;
  linkKey: { public: Uint8Array };
  control: { add(origin: string): string; remove(origin: string): void };
  phone: (deviceId?: string, key?: LinkKeyPair) => Promise<{ close(): void; request(method: string, params: object): Promise<{ result?: { pages: { name: string; slots: ({ label: string } | null)[] }[] } }> }>;
}

export async function startWebsiteAgent(): Promise<RealWebsiteAgent> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { startWebsiteServer } = require('../../agent/test/helpers/websites') as { startWebsiteServer: () => Promise<WebsiteTestServer> };
  const agent = await startWebsiteServer();
  const viewer = await agent.phone('viewer');
  return {
    port: agent.port,
    linkKey: agent.linkKey.public,
    pair: async (deviceId, key) => (await agent.phone(deviceId, key)).close(),
    addWebsite: (origin) => void agent.control.add(origin),
    removeWebsite: (origin) => agent.control.remove(origin),
    shown: async () => ((await viewer.request('deck.list', {})).result?.pages ?? []).map((page) => ({ name: page.name, keys: page.slots.map((slot) => slot?.label ?? null) })),
    close: async () => {
      viewer.close();
      await agent.server.close();
    },
  };
}

export async function startAgent(): Promise<RealAgent> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { startTestServer } = require('../../agent/test/helpers/server') as { startTestServer: (deps: object) => Promise<AgentTestServer> };
  const agent = await startTestServer({});
  return {
    port: agent.port,
    linkKey: agent.linkKey.public,
    pairSecret: () => agent.config().pairSecret,
    pairedDeviceIds: () => agent.config().devices.map((d) => d.deviceId),
    close: () => agent.server.close(),
  };
}
