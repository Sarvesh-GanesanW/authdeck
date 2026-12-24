/**
 * Sending files to a phone from the agent window and the tray, and what the Activity rows' buttons
 * do: Cancel, Show in Finder, and Save received files to. Electron's dialogs, menus and shell come
 * in as `ui`, so tests run it with stubs and nothing shows on screen.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ReceiverView } from '../shared/state.ts';

/** Files sent in one go: as many as the agent lets wait for one device (MAX_OFFERS_PER_DEVICE). */
export const MAX_FILES_AT_ONCE = 1000;
/** Reasons listed in one dialog; a longer list wouldn't fit on the screen. */
const REASONS_SHOWN = 10;

/** The part of RunningAgent this needs. */
export interface SendingAgent {
  offerToDevice(deviceId: string, file: string): Promise<{ offerId: string; name: string; size: number }>;
  cancelTransfer(id: string): Promise<boolean>;
  setReceiveDir(folder: string): void;
}

export interface SendingUi {
  /** An open dialog for several files; empty when cancelled. */
  pickFiles(): Promise<string[]>;
  /** A folder picker starting at `current`; null when cancelled. */
  pickFolder(current: string): Promise<string | null>;
  /** A small native menu of devices to send `fileCount` files to; null when dismissed. */
  chooseReceiver(receivers: ReceiverView[], fileCount: number): Promise<ReceiverView | null>;
  showError(message: string, detail: string): Promise<void>;
  showItemInFolder(file: string): void;
}

export interface SendingFiles {
  realpath(file: string): Promise<string>;
  /** True for an existing folder this process can create files in. */
  isWritableFolder(folder: string): Promise<boolean>;
  /** True for a regular file (not a folder, device, socket or pipe); false when it is gone. */
  isRegularFile(file: string): Promise<boolean>;
}

/**
 * True when `folder` exists as a directory and this process can create files in it.
 * On Windows, `fs.access(..., W_OK)` ignores NTFS ACLs on directories, so we probe by creating
 * and removing a short random file inside `folder`.
 */
export async function isWritableFolder(folder: string, platform: NodeJS.Platform = process.platform): Promise<boolean> {
  const stats = await fs.promises.stat(folder).catch(() => null);
  if (!stats?.isDirectory()) return false;
  if (platform !== 'win32') {
    return fs.promises.access(folder, fs.constants.W_OK).then(() => true, () => false);
  }
  const probe = path.join(folder, `.authdeck-write-probe-${crypto.randomBytes(8).toString('hex')}`);
  let handle: fs.promises.FileHandle | null = null;
  try {
    handle = await fs.promises.open(probe, 'wx');
    return true;
  } catch {
    return false;
  } finally {
    if (handle) {
      await handle.close().catch(() => {});
      await fs.promises.unlink(probe).catch(() => {});
    }
  }
}

/** SendingFiles on this computer's disk. */
export const diskFiles: SendingFiles = {
  realpath: (file) => fs.promises.realpath(file),
  isWritableFolder: (folder) => isWritableFolder(folder),
  isRegularFile: async (file) => (await fs.promises.stat(file).catch(() => null))?.isFile() ?? false,
};

/** Why a path is not sent: the agent's own folder (keys, pairings), or not a regular file. */
type SendRefusal = 'agent-home' | 'not-a-file';

const REFUSAL_WORDS: Record<SendRefusal, string> = {
  'agent-home': "is one of AuthDeck Agent's own files, which never leave this computer.",
  'not-a-file': 'is not a file AuthDeck can send. Pick a file, not a folder.',
};

export interface FileSendingDeps {
  agent(): SendingAgent | null;
  receivers(): ReceiverView[];
  receiveDir(): string;
  /** The agent's ids to cancel a row by; none once it has ended. */
  cancelIds(rowId: string): string[];
  /** Where a finished receive was saved, and the receive folder at the time. */
  saved(rowId: string): { path: string; folder: string } | null;
  ui: SendingUi;
  files: SendingFiles;
  /** The receive folder changed: publish the new state. */
  changed(): void;
  /** The running agent's home (its keys, pairings and settings): nothing in it is ever sent. */
  agentHome(): string;
  /** Where a refused path is noted (the console), without the path. */
  log(line: string): void;
}

/** True when `file` is inside `folder` (both already resolved). */
export function isInsideFolder(file: string, folder: string): boolean {
  const relative = path.relative(folder, file);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export class FileSending {
  private readonly deps: FileSendingDeps;

  constructor(deps: FileSendingDeps) {
    this.deps = deps;
  }

  /**
   * Offers `paths` to `deviceId`, or to the only device that can receive, or to the one picked
   * from a menu when there are several. Says what failed, file by file.
   */
  async send(paths: string[], deviceId?: string): Promise<void> {
    if (paths.length === 0) return;
    const agent = this.deps.agent();
    if (!agent) return this.deps.ui.showError('File transfer is not running', 'AuthDeck Agent has not started. Try again in a moment.');
    if (paths.length > MAX_FILES_AT_ONCE) {
      const [most, chosen] = [MAX_FILES_AT_ONCE, paths.length].map((n) => n.toLocaleString('en-US'));
      return this.deps.ui.showError(`AuthDeck sends up to ${most} files at a time`, `These are ${chosen}, and none was sent. Send them in smaller groups.`);
    }
    const { sendable, failures } = await this.sendablePaths(paths);
    let receiver: ReceiverView | null = null;
    if (sendable.length > 0) {
      receiver = await this.receiverFor(sendable.length, deviceId);
      if (!receiver) return;
      failures.push(...(await this.offerAll(agent, receiver, sendable)));
    }
    if (failures.length === 0) return;
    const what = failures.length === 1 ? 'a file' : `${failures.length} files`;
    const reasons = [...new Set(failures)];
    const more = reasons.length > REASONS_SHOWN + 1 ? [`and ${reasons.length - REASONS_SHOWN} more.`] : [];
    const listed = more.length > 0 ? reasons.slice(0, REASONS_SHOWN) : reasons;
    await this.deps.ui.showError(`Could not send ${what}${receiver ? ` to ${receiver.deviceName}` : ''}`, [...listed, ...more].join('\n'));
  }

  /** Offers each file to `receiver`; returns the agent's reason for each it refused. */
  private async offerAll(agent: SendingAgent, receiver: ReceiverView, files: string[]): Promise<string[]> {
    const failures: string[] = [];
    for (const file of files) {
      try {
        await agent.offerToDevice(receiver.deviceId, file);
      } catch (err) {
        failures.push((err as Error).message);
      }
    }
    return failures;
  }

  /**
   * The paths that may be sent, resolved, and why each other one may not. The window is sandboxed,
   * but a renderer running its own code could still name any path here; the agent checks again.
   */
  private async sendablePaths(paths: string[]): Promise<{ sendable: string[]; failures: string[] }> {
    const sendable: string[] = [];
    const failures: string[] = [];
    const home = await this.deps.files.realpath(this.deps.agentHome()).catch(() => this.deps.agentHome());
    for (const file of paths) {
      const real = await this.deps.files.realpath(file).catch(() => null);
      const refusal = real === null ? 'not-a-file' : await this.refusalFor(real, home);
      if (refusal) failures.push(this.refused(file, refusal));
      // The resolved path, so a link swapped after this check still can't point elsewhere.
      else if (real !== null) sendable.push(real);
    }
    return { sendable, failures };
  }

  /** Notes a refusal without the path, and returns what the person is told. */
  private refused(file: string, refusal: SendRefusal): string {
    this.deps.log(`File transfer: refused a path to send (${refusal}).`);
    return `${path.basename(file)} ${REFUSAL_WORDS[refusal]}`;
  }

  private async refusalFor(real: string, home: string): Promise<SendRefusal | null> {
    if (real === home || isInsideFolder(real, home)) return 'agent-home';
    return (await this.deps.files.isRegularFile(real)) ? null : 'not-a-file';
  }

  /** Send Files…: the open dialog, then send. */
  async pickAndSend(deviceId?: string): Promise<void> {
    const paths = await this.deps.ui.pickFiles();
    await this.send(paths, deviceId);
  }

  async cancel(rowId: string): Promise<void> {
    for (const id of this.deps.cancelIds(rowId)) await this.deps.agent()?.cancelTransfer(id);
  }

  /** Show in Finder: only a file that is still inside the receive folder it was saved to. */
  async showReceived(rowId: string): Promise<void> {
    const saved = this.deps.saved(rowId);
    if (!saved) return;
    const file = await this.fileInFolder(saved);
    if (file) return this.deps.ui.showItemInFolder(file);
    await this.deps.ui.showError(`Can't show ${path.basename(saved.path)}`, 'It is no longer in the folder it was saved to. It may have been moved or deleted.');
  }

  /** Save received files to: a folder picker, then agent.json's receiveDir. */
  async chooseReceiveDir(): Promise<void> {
    const agent = this.deps.agent();
    if (!agent) return;
    const folder = await this.deps.ui.pickFolder(this.deps.receiveDir());
    if (!folder) return;
    if (!path.isAbsolute(folder) || !(await this.deps.files.isWritableFolder(folder))) {
      return this.deps.ui.showError(`Can't save files in ${path.basename(folder) || folder}`, 'AuthDeck Agent can\'t create files there. Pick another folder.');
    }
    try {
      agent.setReceiveDir(folder);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      await this.deps.ui.showError(
        'Could not save the receive folder',
        `${detail}\n\nReceived files will keep going to the previous folder. Try again in a moment.`,
      );
      return;
    }
    this.deps.changed();
  }

  private async receiverFor(fileCount: number, deviceId: string | undefined): Promise<ReceiverView | null> {
    const receivers = this.deps.receivers();
    if (deviceId !== undefined) {
      const named = receivers.find((receiver) => receiver.deviceId === deviceId);
      if (!named) await this.deps.ui.showError('That device can no longer receive files', 'Open AuthDeck on it so it connects, or pair it again, then try again.');
      return named ?? null;
    }
    if (receivers.length === 1) return receivers[0]!;
    if (receivers.length === 0) {
      await this.deps.ui.showError('No phone or tablet can receive files', 'Pair a phone or tablet, or open AuthDeck on one so it connects, then try again.');
      return null;
    }
    return this.deps.ui.chooseReceiver(receivers, fileCount);
  }

  private async fileInFolder(saved: { path: string; folder: string }): Promise<string | null> {
    try {
      const [file, folder] = await Promise.all([this.deps.files.realpath(saved.path), this.deps.files.realpath(saved.folder)]);
      return isInsideFolder(file, folder) ? file : null;
    } catch {
      // Gone: moved or deleted since it arrived.
      return null;
    }
  }
}
