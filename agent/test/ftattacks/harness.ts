/**
 * Shared set-up for the file-transfer attack PoCs: a FileTransfers instance on a review port
 * (47750–47759), with its home and receive folder under the repo's .t/ folder, removed afterwards.
 * Link methods are called directly (handleLink), standing in for a signed-in device.
 */
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FileTransfers, type FileTransfersDeps } from '../../src/transfer/service';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SCRATCH_ROOT = path.join(REPO_ROOT, '.t', 'ftattacks');
export const REVIEW_PORTS = { symlink: 47750, eviction: 47751, unpair: 47752, finishRace: 47753 } as const;

const made: string[] = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
  if (fs.existsSync(SCRATCH_ROOT) && fs.readdirSync(SCRATCH_ROOT).length === 0) fs.rmdirSync(SCRATCH_ROOT);
  const dotT = path.dirname(SCRATCH_ROOT);
  if (fs.existsSync(dotT) && fs.readdirSync(dotT).length === 0) fs.rmdirSync(dotT);
});

export function scratchDir(label: string): string {
  fs.mkdirSync(SCRATCH_ROOT, { recursive: true });
  const dir = fs.mkdtempSync(path.join(SCRATCH_ROOT, `${label}-`));
  made.push(dir);
  return dir;
}

export interface Rig {
  files: FileTransfers;
  home: string;
  receiveDir: string;
  logs: string[];
  paired: Set<string>;
  stop: () => Promise<void>;
}

export async function startRig(port: number, overrides: Partial<FileTransfersDeps> = {}): Promise<Rig> {
  const root = scratchDir(`p${port}`);
  const home = path.join(root, 'home');
  const receiveDir = path.join(root, 'Received');
  const logs: string[] = [];
  const paired = new Set(['phone', 'tablet']);
  const files = await FileTransfers.start({
    home,
    port,
    host: '127.0.0.1',
    receiveDir: () => receiveDir,
    isPaired: (deviceId) => paired.has(deviceId),
    deviceName: (deviceId) => deviceId,
    platform: 'linux',
    log: (line) => logs.push(line),
    emit: () => {},
    freeBytes: async () => 100 * 1024 ** 3,
    ...overrides,
  });
  return { files, home, receiveDir, logs, paired, stop: () => files.stop() };
}

export interface Reply {
  status: number;
  body: Record<string, unknown>;
}

/** One HTTPS request to the transfer port, trusting any certificate (the attacker's view). */
export function request(port: number, method: string, urlPath: string, token: string | null, body?: Buffer): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string | number> = {};
    if (token) headers.authorization = `Bearer ${token}`;
    if (body) headers['content-length'] = body.length;
    const req = https.request({ host: '127.0.0.1', port, method, path: urlPath, rejectUnauthorized: false, agent: false, headers }, (res) => {
      let text = '';
      res.on('data', (d) => (text += d));
      res.on('end', () => {
        let parsed: Record<string, unknown> = {};
        try {
          parsed = JSON.parse(text);
        } catch {
          // Not JSON.
        }
        resolve({ status: res.statusCode ?? 0, body: parsed });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}
