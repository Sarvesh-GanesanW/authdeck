/**
 * Shared set-up for review 2's file-transfer PoCs: a FileTransfers instance on a review port
 * (47790–47799), its home and receive folder under the repo's .t/ftattacks2 folder, removed
 * afterwards. Link methods are called directly (handleLink), standing in for a signed-in device.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FileTransfers, type FileTransfersDeps } from '../../src/transfer/service';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SCRATCH_ROOT = path.join(REPO_ROOT, '.t', 'ftattacks2');
export const REVIEW2_PORTS = { cleanup: 47790, record: 47791, inPlace: 47792, sockets: 47793 } as const;

const made: string[] = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
  if (fs.existsSync(SCRATCH_ROOT) && fs.readdirSync(SCRATCH_ROOT).length === 0) fs.rmdirSync(SCRATCH_ROOT);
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
  stop: () => Promise<void>;
}

export async function startRig(port: number, overrides: Partial<FileTransfersDeps> & { receiveDir?: () => string; home?: string } = {}): Promise<Rig> {
  const root = scratchDir(`p${port}`);
  const home = overrides.home ?? path.join(root, 'home');
  const receiveDir = overrides.receiveDir?.() ?? path.join(root, 'Received');
  const logs: string[] = [];
  const files = await FileTransfers.start({
    home,
    port,
    host: '127.0.0.1',
    receiveDir: () => receiveDir,
    isPaired: () => true,
    deviceName: (deviceId) => deviceId,
    platform: 'linux',
    log: (line) => logs.push(line),
    emit: () => {},
    freeBytes: async () => 100 * 1024 ** 3,
    markReceived: async () => {},
    ...overrides,
  });
  return { files, home, receiveDir, logs, stop: () => files.stop() };
}

export interface Reply {
  status: number;
  body: Record<string, unknown>;
}

/** One HTTPS request to the transfer port, trusting any certificate. */
export function request(port: number, method: string, urlPath: string, token: string | null, body?: Buffer, agent: https.Agent | false = false): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string | number> = {};
    if (token) headers.authorization = `Bearer ${token}`;
    if (body) headers['content-length'] = body.length;
    const req = https.request({ host: '127.0.0.1', port, method, path: urlPath, rejectUnauthorized: false, agent, headers }, (res) => {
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

export const sha256 = (bytes: Buffer): string => crypto.createHash('sha256').update(bytes).digest('hex');
