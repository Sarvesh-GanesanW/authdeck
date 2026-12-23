/**
 * Received files are marked as downloaded, as a browser marks them, so the system warns before
 * opening one that runs code: macOS gets the `com.apple.quarantine` attribute and Windows a
 * `Zone.Identifier` stream with ZoneId=3 (Internet). Linux has no such mark.
 *
 * Node has no API for extended attributes, so on macOS this runs /usr/bin/xattr with its plain
 * arguments (no shell). Windows streams are ordinary files to Node: `file:Zone.Identifier`.
 */
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import type { Platform } from '../protocol';

const XATTR = '/usr/bin/xattr';
const QUARANTINE_ATTRIBUTE = 'com.apple.quarantine';
/** "Downloaded, not yet opened" as browsers set it: flags; hex seconds; agent; event id. */
const QUARANTINE_FLAGS = '0081';
const AGENT_NAME = 'AuthDeck Agent';
const ZONE_IDENTIFIER = '[ZoneTransfer]\r\nZoneId=3\r\n';
const XATTR_TIMEOUT_MS = 5000;

/** Runs a program with arguments, no shell. Tests pass a stub. */
export type RunFile = (file: string, args: string[]) => Promise<void>;

export const runFile: RunFile = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { timeout: XATTR_TIMEOUT_MS, windowsHide: true }, (err) => (err ? reject(err) : resolve()));
  });

export function quarantineValue(now: number, eventId: string = crypto.randomUUID().toUpperCase()): string {
  return `${QUARANTINE_FLAGS};${Math.floor(now / 1000).toString(16)};${AGENT_NAME};${eventId}`;
}

export interface MarkDeps {
  platform: Platform;
  now: () => number;
  run?: RunFile;
  writeStream?: (file: string, text: string) => Promise<void>;
}

/** Marks `file` as received from elsewhere. Rejects when the mark could not be set; the file stays either way. */
export async function markReceived(file: string, deps: MarkDeps): Promise<void> {
  if (deps.platform === 'macos') {
    // -s acts on a symlink itself instead of following it onto another file.
    await (deps.run ?? runFile)(XATTR, ['-s', '-w', QUARANTINE_ATTRIBUTE, quarantineValue(deps.now()), file]);
    return;
  }
  if (deps.platform === 'windows') {
    await (deps.writeStream ?? ((target, text) => fsp.writeFile(target, text)))(`${file}:Zone.Identifier`, ZONE_IDENTIFIER);
  }
}
