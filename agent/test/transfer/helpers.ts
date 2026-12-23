import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after } from 'node:test';

/** Ports the file-transfer tests may use (never the real agent's 47474 or 47475). Each test file takes its own. */
export const TEST_PORTS = { reliabilityLink: 47690, reliabilityTransfer: 47691, reliabilityControl: 47692, serviceLink: 47693, serviceTransfer: 47694, agentLink: 47695, agentTransfer: 47696 } as const;

const made: string[] = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

/** A temp folder removed when the test file ends. */
export function tempDir(prefix = 'authdeck-ft-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
}
