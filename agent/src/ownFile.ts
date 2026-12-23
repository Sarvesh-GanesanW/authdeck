/** A small JSON file of the agent's own, readable by its owner only, for lists that don't belong in agent.json. */
import fs from 'node:fs';
import path from 'node:path';
import { writeOwnerOnly } from './config';

/** The stored value, or null when there is none or it can't be read: these lists can be made again. */
export function readOwnFile(home: string, name: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(path.join(home, name), 'utf8')) as unknown;
  } catch {
    return null;
  }
}

export function writeOwnFile(home: string, name: string, value: unknown): void {
  writeOwnerOnly(home, path.join(home, name), `${JSON.stringify(value)}\n`);
}

export function removeOwnFile(home: string, name: string): void {
  fs.rmSync(path.join(home, name), { force: true });
}
