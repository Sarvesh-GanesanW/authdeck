/** The licences of what AuthDeck Agent is made with, for the window's page of them. */
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export const LICENCES_FILE = 'THIRD-PARTY-LICENCES.txt';

/** The installers put the file into the program's resources; run from source, it lies in desktop/. */
export function licencesPath(packaged: boolean, resourcesPath: string, mainDir: string): string {
  return path.join(packaged ? resourcesPath : path.join(mainDir, '..'), LICENCES_FILE);
}

/** The text, or null when it can't be read. */
export async function readLicences(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8');
  } catch (err) {
    console.error(`The licences could not be read: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}
