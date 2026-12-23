/**
 * File transfers as the phone runs them (docs/file-transfer.md): asks the computer over the link
 * (`file.offer`, `file.pull`, `file.token`, `file.cancel`), hands what it answers to the native
 * transfer module, and keeps the list the screens draw. No file byte passes through here.
 *
 * Everything outside (the native module, the link, saved state, the person's notices) comes in
 * through TransferDeps, so tests drive it with a fake module and a real agent.
 */
import { createStore, type StoreApi } from 'zustand/vanilla';

import type {
  AgentEndpoint,
  AuthdeckTransferNative,
  DoneEvent,
  FailedEvent,
  PausedEvent,
  ProgressEvent,
  SharedItem,
  TransferDirection,
  TransferErrorCode,
  TransferIdEvent,
  TransferRecord,
  TransferState,
} from '../../modules/authdeck-transfer';
import type { FileMethod, FileMethods, FileTicket } from '../protocol';
import { cleanFileName, type FailureWords, failureWords, type PauseReason, goneWords, noRoomForSeveral, noRoomOnComputer, noRoomOnPhone, swappedPullWords } from './words';

/** Parallel connections per transfer: the spike's choice for Wi-Fi (docs/file-transfer.md, decision 5). */
export const TRANSFER_CONNECTIONS = 4;

const GIB = 1024 ** 3;

/**
 * Transfers running at once, uploads and downloads together, to every computer. Each takes
 * TRANSFER_CONNECTIONS connections, and 3 x 4 stays within the 16 a computer allows one device.
 * Sends, saved offers, and stopped transfers being resumed or tried again wait in the queue past
 * this. Only concurrency: storage is guarded by native's space check, which counts what every open
 * download (running, paused or waiting) still owes.
 */
export const MAX_RUNNING_TRANSFERS = 3;

/**
 * Waits before the open app resumes a transfer the system paused. Android's own retry can sit
 * queued for many minutes after it stops a job; a fresh start from the open app runs at once.
 * The waits grow so a system that keeps stopping it isn't fought in a tight loop, and they start
 * over once the transfer moves data again.
 */
export const SYSTEM_PAUSE_RETRY_MS = [5_000, 30_000, 120_000] as const;
/** With auto-save on, a file bigger than this is asked about (the Incoming sheet), not saved silently. */
export const AUTO_SAVE_MAX_FILE_BYTES = 4 * GIB;
/** With auto-save on, a computer may send this much without asking within AUTO_SAVE_WINDOW_MS. */
export const AUTO_SAVE_MAX_WINDOW_BYTES = 8 * GIB;
export const AUTO_SAVE_WINDOW_MS = 10 * 60 * 1000;
/** Maximum pending incoming offers kept in the Incoming sheet at once. */
export const MAX_INCOMING_OFFERS = 64;
/** Maximum time to wait for native to unwind a cancelled transfer before retrying `forget()`. */
export const FORGET_SETTLE_TIMEOUT_MS = 5_000;

/** The link calls the controller makes; the app passes the active computer's session. */
export interface FileLink {
  request<M extends FileMethod>(method: M, params: FileMethods[M]['params']): Promise<FileMethods[M]['result']>;
}

/** The active computer, while it is connected and serves file transfer. */
export interface TransferComputer {
  agentId: string;
  name: string;
  /** The address the link uses; the transfer port is on the same host. */
  host: string;
}

/** A computer files can be queued for while its link is down: who, not where. */
export type ChosenComputer = Pick<TransferComputer, 'agentId' | 'name'>;

/** A link failure the controller tells apart: the computer said it has no such transfer or offer. */
export interface LinkFailure {
  code: string;
  message: string;
}

/** What is kept on the device between launches. */
export interface SavedTransfers {
  /** Which computer each transfer belongs to; an upload also keeps its source, to send it again. */
  owners: Record<string, { agentId: string; sourceUri?: string }>;
  /** Paused by the person: never resumed on its own. */
  pausedByPerson: string[];
  /** Computers whose files are saved without asking. */
  autoSave: string[];
  /** Cancels the computer hasn't heard about yet; sent when it is connected again. */
  cancels: { agentId: string; transferId: string }[];
}

export const EMPTY_SAVED: SavedTransfers = { owners: {}, pausedByPerson: [], autoSave: [], cancels: [] };

export interface TransferStorage {
  load(): Promise<SavedTransfers>;
  save(saved: SavedTransfers): Promise<void>;
}

export interface TransferNotice {
  tone: 'ok' | 'fail' | 'info';
  title: string;
  detail?: string;
}

export interface TransferDeps {
  native: AuthdeckTransferNative;
  link: FileLink;
  /** The active computer, or null while it is offline or doesn't serve file transfer. */
  computer(): TransferComputer | null;
  /**
   * The active computer even while its link is down, or null if it doesn't serve file transfer.
   * Picking files sends AuthDeck to the background, which drops the link; what was picked waits
   * for this computer instead of being refused.
   */
  chosenComputer(): ChosenComputer | null;
  /** A saved computer's name, for transfers whose computer isn't the active one. */
  computerName(agentId: string): string;
  storage: TransferStorage;
  /** Runs before every transfer starts; asks for notifications the first time on Android 13+. */
  beforeTransfer(): Promise<void>;
  say(notice: TransferNotice): void;
  /** Ms since the epoch; tests pass a clock. */
  now?(): number;
}

/** One transfer as the list shows it. */
export interface TransferRow {
  transferId: string;
  agentId: string | null;
  direction: TransferDirection;
  name: string;
  size: number;
  bytesDone: number;
  /** 0 unless running. */
  bytesPerSecond: number;
  state: TransferState;
  failure?: FailureWords;
  savedUri?: string;
  savedName?: string;
  /** Resume or Try again is waiting for a free transfer slot. */
  queued?: boolean;
  /** Why native paused it; kept only while paused, and not saved, so a restarted app shows a plain pause. */
  pauseReason?: PauseReason;
}

/** A file a computer offered this phone, waiting for Save or Decline. */
export interface IncomingOffer {
  offerId: string;
  agentId: string;
  computerName: string;
  name: string;
  size: number;
}

/** A file picked or shared on the phone, ready to offer. */
export interface OutgoingFile {
  uri: string;
  name: string;
  size: number;
}

/** A file the person sent that waits for a free slot; it is offered to its computer then. */
export interface QueuedSend {
  sendId: string;
  agentId: string;
  computerName: string;
  file: OutgoingFile;
}

export interface TransferView {
  /** Newest first. */
  rows: TransferRow[];
  incoming: IncomingOffer[];
  /** Offers the person saved (or auto-save took) that wait for a free slot, oldest first. */
  queued: IncomingOffer[];
  /** Files the person sent that wait for a free slot, oldest first. */
  queuedSends: QueuedSend[];
  /** Files another app shared to AuthDeck, waiting for Send or Cancel. */
  shared: SharedItem[];
  /** Computers whose files are saved without asking. */
  autoSave: string[];
}

export const EMPTY_VIEW: TransferView = { rows: [], incoming: [], queued: [], queuedSends: [], shared: [], autoSave: [] };

const FINISHED: ReadonlySet<TransferState> = new Set(['done', 'failed', 'cancelled']);

export const isFinished = (row: TransferRow): boolean => FINISHED.has(row.state);

/** [row] with [patch] applied; a pause reason only lasts while the row stays paused. */
function patched(row: TransferRow, patch: Partial<TransferRow>): TransferRow {
  const next = { ...row, ...patch };
  if (next.state !== 'paused') delete next.pauseReason;
  return next;
}

/** The computer answered that a transfer or offer no longer exists there. */
const isGone = (err: unknown): boolean => (err as LinkFailure | null)?.code === 'not_found';

/** The link dropped or timed out before the computer answered, so the offer may arrive again on reconnect. */
const isTransientLinkError = (err: unknown): boolean => {
  const code = (err as LinkFailure | null)?.code;
  return code === 'offline' || code === 'timeout';
};

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The native module rejected with this TransferError code. */
const nativeCode = (err: unknown): string | undefined => (err as { code?: unknown } | null)?.code as string | undefined;

/** Native rejected `forget()` because the cancelled transfer is still unwinding on its worker thread. */
const isStillStopping = (err: unknown): boolean => {
  const code = nativeCode(err);
  return code === 'not_allowed' || code === 'bad_input';
};

interface TerminalWaiter {
  untilSettled(timeoutMs: number): Promise<void>;
  dispose(): void;
}

const isOpenDownload = (row: TransferRow): boolean => row.direction === 'download' && !isFinished(row);

/** Bytes an open download still has to write. */
const owed = (row: TransferRow): number => Math.max(0, row.size - row.bytesDone);

/** A download stopped because this phone has no room (an upload's `insufficient_space` is the computer's). */
const isNoRoomHere = (code: TransferErrorCode, row: TransferRow): boolean => row.direction === 'download' && (code === 'insufficient_space' || code === 'disk_full');

/** `provide` for a transfer native runs and waits on for a token, `resume` for a stopped one. */
type ResumeHow = 'provide' | 'resume';

/** A stopped transfer waiting for a slot; `retry` when Try again queued it. */
interface QueuedResume {
  transferId: string;
  how: ResumeHow;
  retry: boolean;
}

/** The next new transfer to open: a saved offer to pull or a send to offer. */
type QueuedStart = { kind: 'pull'; offer: IncomingOffer } | { kind: 'send'; send: QueuedSend };

interface NoRoom {
  name: string;
  needed: number;
  free: number;
}

/** One Send's files: their refusals are told in one notice once the last of them was offered. */
interface SendBatch {
  computer: ChosenComputer;
  sendIds: Set<string>;
  noRoom: NoRoom[];
}

/** The pull reply names the file and size the offer did (its name cleaned as the offer's was). */
function pullMatchesOffer(ticket: FileMethods['file.pull']['result'], offer: IncomingOffer): boolean {
  return cleanFileName(ticket.name) === offer.name && ticket.size === offer.size;
}

function isRefusal(reply: FileMethods['file.offer']['result']): reply is Extract<FileMethods['file.offer']['result'], { refused: string }> {
  return 'refused' in reply;
}

export class TransferController {
  readonly store: StoreApi<TransferView> = createStore<TransferView>(() => EMPTY_VIEW);
  private saved: SavedTransfers = EMPTY_SAVED;
  /** Transfers being given a fresh token or resumed right now, so two triggers don't both ask. */
  private readonly resuming = new Set<string>();
  private readonly offers = new Set<string>();
  private unsubscribers: (() => void)[] = [];
  private starting: Promise<void> | null = null;
  /** `file.pull`s and `file.offer`s asked and not yet handed to native: each holds a slot. */
  private opening = 0;
  /** Stopped transfers waiting for a slot to resume, oldest first; their rows show `queued`. */
  private resumeQueue: QueuedResume[] = [];
  /** When each queued offer or send joined the queue, so they start oldest first. */
  private readonly queuedAt = new Map<string, number>();
  private queueCount = 0;
  private sendCount = 0;
  private readonly sendBatches: SendBatch[] = [];
  /** Resumes tried for each system-paused transfer since it last moved data. */
  private readonly systemRetries = new Map<string, number>();
  private readonly systemRetryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** What auto-save took from each computer lately, for AUTO_SAVE_MAX_WINDOW_BYTES. */
  private autoSaved: { agentId: string; at: number; size: number }[] = [];
  /** Bumped each time a computer is forgotten, so a pull or offer under way for it stops. */
  private readonly forgets = new Map<string, number>();
  /** Transfers whose `native.startUpload`/`startDownload` call is currently in flight (slot held by `opening`). */
  private readonly startingNative = new Set<string>();
  /** Transfers cancelled locally because the computer answered `not_found`, so async `onCancelled` keeps `'failed'`. */
  private readonly goneCancelled = new Set<string>();
  /** Transfers whose cancel was initiated locally (app Cancel, forgetComputer, isGone) so `onCancelled` doesn't send `file.cancel`. */
  private readonly locallyCancelled = new Set<string>();
  /** Waiters notified when native emits `onDone`, `onFailed`, or `onCancelled` for a transfer. */
  private readonly terminalWaiters = new Map<string, Set<() => void>>();
  /** Serialized write queue for `storage.save`, coalescing concurrent updates to the latest `this.saved`. */
  private persistChain: Promise<void> = Promise.resolve();
  private persistQueued: Promise<void> | null = null;

  constructor(private readonly deps: TransferDeps) {}

  /** Loads saved state and native's transfers, listens to native, and picks up shared files. */
  start(): Promise<void> {
    this.starting ??= this.load();
    return this.starting;
  }

  private async load(): Promise<void> {
    this.listen();
    const fromDisk = { ...EMPTY_SAVED, ...(await this.deps.storage.load()) };
    this.saved = {
      owners: { ...fromDisk.owners, ...this.saved.owners },
      pausedByPerson: [...new Set([...fromDisk.pausedByPerson, ...this.saved.pausedByPerson])],
      autoSave: [...new Set([...fromDisk.autoSave, ...this.saved.autoSave])],
      cancels: [
        ...fromDisk.cancels,
        ...this.saved.cancels.filter((c) => !fromDisk.cancels.some((d) => d.agentId === c.agentId && d.transferId === c.transferId)),
      ],
    };
    this.update({ autoSave: this.saved.autoSave });
    const records = await this.deps.native.listTransfers();
    const existing = this.view().rows;
    const existingIds = new Set(existing.map((row) => row.transferId));
    const loaded = records
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .filter((record) => !existingIds.has(record.transferId))
      .map((record) => this.rowFrom(record));
    this.update({ rows: [...existing, ...loaded] });
    await this.takeShared();
    await this.computerChanged();
  }

  stop(): void {
    this.unsubscribers.forEach((off) => off());
    this.unsubscribers = [];
    this.systemRetryTimers.forEach((timer) => clearTimeout(timer));
    this.systemRetryTimers.clear();
    for (const waiters of this.terminalWaiters.values()) waiters.forEach((resolve) => resolve());
    this.terminalWaiters.clear();
    this.goneCancelled.clear();
    this.locallyCancelled.clear();
    this.starting = null;
  }

  /**
   * The active computer connected, changed or went away. On a connected computer: send the
   * cancels it missed, then resume its transfers that wait for it (not the ones the person paused).
   */
  async computerChanged(): Promise<void> {
    const computer = this.deps.computer();
    if (!computer) return;
    await this.sendMissedCancels(computer);
    const waiting = this.view().rows.filter(
      (row) => row.agentId === computer.agentId && (row.state === 'waiting-token' || (row.state === 'paused' && !this.saved.pausedByPerson.includes(row.transferId))),
    );
    for (const row of waiting) await this.resumeWithinCap(row, 'resume');
    await this.startQueued();
  }

  // ---- phone to computer -------------------------------------------------------------------

  /** Queues each file for the active computer; each is offered and uploaded once a slot is free. */
  async send(files: readonly OutgoingFile[]): Promise<void> {
    if (files.length === 0) return;
    // The picker just sent AuthDeck to the background, so the link is often still reconnecting:
    // the files wait in the queue and start once the computer is back (computerChanged).
    const computer = this.deps.computer() ?? this.deps.chosenComputer();
    if (!computer) {
      this.requireComputer();
      return;
    }
    await this.deps.beforeTransfer();
    const sends = files.map((file): QueuedSend => ({
      sendId: `send-${++this.sendCount}`,
      agentId: computer.agentId,
      computerName: computer.name,
      file: { ...file, name: cleanFileName(file.name) },
    }));
    this.sendBatches.push({ computer, sendIds: new Set(sends.map((queued) => queued.sendId)), noRoom: [] });
    sends.forEach((queued) => this.markQueued(queued.sendId));
    this.update({ queuedSends: [...this.view().queuedSends, ...sends] });
    await this.startQueued();
  }

  /** Cancel on a send waiting in the queue: it leaves without the computer hearing of it. */
  cancelQueuedSend(sendId: string): void {
    if (!this.view().queuedSends.some((queued) => queued.sendId === sendId)) return;
    this.update({ queuedSends: this.view().queuedSends.filter((queued) => queued.sendId !== sendId) });
    this.sendSettled(sendId);
  }

  /** Offers one queued file and starts the upload the computer accepts. */
  private async offerUpload(queued: QueuedSend, computer: TransferComputer): Promise<void> {
    const { file } = queued;
    const forgetsBefore = this.forgetsOf(computer.agentId);
    try {
      const reply = await this.deps.link.request('file.offer', { name: file.name, size: file.size });
      if (this.forgetsOf(computer.agentId) !== forgetsBefore) return;
      if (isRefusal(reply)) {
        this.batchOf(queued.sendId)?.noRoom.push({ name: file.name, needed: reply.needed, free: reply.free });
        return;
      }
      const name = cleanFileName(reply.name);
      // Record owner and row before starting native so fast native events are never dropped.
      this.own(reply.transferId, { agentId: computer.agentId, sourceUri: file.uri });
      this.putRow({ transferId: reply.transferId, agentId: computer.agentId, direction: 'upload', name, size: reply.size, bytesDone: 0, bytesPerSecond: 0, state: 'running' });
      this.startingNative.add(reply.transferId);
      try {
        await this.deps.native.startUpload({
          host: computer.host,
          port: reply.port,
          spkiSha256: reply.spkiSha256,
          transferId: reply.transferId,
          token: reply.token,
          chunkSize: reply.chunkSize,
          connections: TRANSFER_CONNECTIONS,
          sourceUri: file.uri,
          name,
          size: reply.size,
        });
      } catch (err) {
        await this.dropLocalTransfer(reply.transferId);
        if (this.forgetsOf(computer.agentId) === forgetsBefore) {
          await this.cancelOpened(reply.transferId);
          throw err;
        }
        return;
      } finally {
        this.startingNative.delete(reply.transferId);
      }
      if (await this.stoppedAsForgotten(computer.agentId, forgetsBefore, reply.transferId)) return;
    } catch (err) {
      this.deps.say({ tone: 'fail', title: `Couldn't send ${file.name}`, detail: errorText(err) });
    } finally {
      this.sendSettled(queued.sendId);
    }
  }

  private batchOf(sendId: string): SendBatch | undefined {
    return this.sendBatches.find((batch) => batch.sendIds.has(sendId));
  }

  /** A send was offered or cancelled; after its batch's last one, say which found no room. */
  private sendSettled(sendId: string): void {
    this.queuedAt.delete(sendId);
    const batch = this.batchOf(sendId);
    if (!batch) return;
    batch.sendIds.delete(sendId);
    if (batch.sendIds.size > 0) return;
    this.sendBatches.splice(this.sendBatches.indexOf(batch), 1);
    this.sayNoRoom(batch.computer, batch.noRoom);
  }

  private sayNoRoom(computer: ChosenComputer, noRoom: NoRoom[]): void {
    if (noRoom.length === 0) return;
    const first = noRoom[0]!;
    if (noRoom.length === 1) {
      this.deps.say({ tone: 'fail', ...noRoomOnComputer(computer.name, first.name, first.needed, first.free) });
      return;
    }
    // Each offer is checked alone, so the room they need together is their sizes plus one reserve.
    const free = Math.min(...noRoom.map((n) => n.free));
    const needed = Math.max(...noRoom.map((n) => n.needed));
    this.deps.say({ tone: 'fail', ...noRoomForSeveral(computer.name, noRoom.length, needed, free) });
  }

  // ---- files another app shared --------------------------------------------------------------

  /** Files shared to AuthDeck since the last look; they wait in `shared` for the person's Send. */
  async takeShared(): Promise<void> {
    const items = await this.deps.native.takeSharedItems();
    if (items.length > 0) this.addShared(items);
  }

  async sendShared(): Promise<void> {
    const items = this.view().shared;
    this.update({ shared: [] });
    await this.send(items.map((item) => ({ uri: item.uri, name: item.name, size: item.size })));
  }

  dismissShared(): void {
    const uris = this.view().shared.map((item) => item.uri);
    this.update({ shared: [] });
    if (uris.length === 0) return;
    try {
      void this.deps.native.dismissShared?.(uris)?.catch(() => undefined);
    } catch {
      // Best-effort cleanup of staged shared-inbox files.
    }
  }

  private addShared(items: SharedItem[]): void {
    const known = new Set(this.view().shared.map((item) => item.uri));
    const added = items.filter((item) => !known.has(item.uri)).map((item) => ({ ...item, name: cleanFileName(item.name) }));
    this.update({ shared: [...this.view().shared, ...added] });
  }

  // ---- computer to phone ---------------------------------------------------------------------

  /**
   * A computer offered a file (`file.offered`, sent again on every sign-in until answered). With
   * auto-save on it is queued without asking, unless it is too big for that (AUTO_SAVE_MAX_*).
   */
  async offered(offer: { offerId: string; name: string; size: number }): Promise<void> {
    await this.start();
    const computer = this.deps.computer();
    if (!computer || this.offers.has(offer.offerId)) return;
    const incoming: IncomingOffer = { offerId: offer.offerId, name: cleanFileName(offer.name), size: offer.size, agentId: computer.agentId, computerName: computer.name };
    if (!this.autoSaveTakes(incoming)) {
      if (this.view().incoming.length >= MAX_INCOMING_OFFERS) return;
      this.offers.add(offer.offerId);
      this.update({ incoming: [...this.view().incoming, incoming] });
      return;
    }
    this.offers.add(offer.offerId);
    this.autoSaved.push({ agentId: incoming.agentId, at: this.now(), size: incoming.size });
    this.markQueued(incoming.offerId);
    this.update({ queued: [...this.view().queued, incoming] });
    await this.startQueued();
  }

  /** Auto-save is on for the offer's computer and the offer stays within what it saves unasked. */
  private autoSaveTakes(offer: IncomingOffer): boolean {
    if (!this.saved.autoSave.includes(offer.agentId) || offer.size > AUTO_SAVE_MAX_FILE_BYTES) return false;
    const since = this.now() - AUTO_SAVE_WINDOW_MS;
    this.autoSaved = this.autoSaved.filter((taken) => taken.at > since);
    const lately = this.autoSaved.filter((taken) => taken.agentId === offer.agentId).reduce((sum, taken) => sum + taken.size, 0);
    return lately + offer.size <= AUTO_SAVE_MAX_WINDOW_BYTES;
  }

  /** Save on an offer: it joins the queue, and starts when a download slot is free. */
  async save(offerId: string): Promise<void> {
    const offer = this.view().incoming.find((o) => o.offerId === offerId);
    if (!offer) return;
    if (!this.requireComputer(offer.agentId)) return;
    this.markQueued(offerId);
    this.update({ incoming: this.view().incoming.filter((o) => o.offerId !== offerId), queued: [...this.view().queued, offer] });
    await this.startQueued();
  }

  async saveAll(): Promise<void> {
    for (const offer of this.view().incoming) await this.save(offer.offerId);
  }

  /**
   * Starts queued work of the connected computer while fewer than MAX_RUNNING_TRANSFERS run:
   * stopped transfers first (they are older), then saved offers and sends, oldest first. Each slot
   * is taken before the first await, so starts that run together never pass the cap.
   */
  private async startQueued(): Promise<void> {
    while (this.runningTransfers() < MAX_RUNNING_TRANSFERS) {
      const computer = this.deps.computer();
      if (!computer) return;
      const resume = this.takeQueuedResume(computer);
      if (resume) {
        await this.resumeQueued(resume);
        continue;
      }
      const next = this.takeQueuedStart(computer);
      if (!next) return;
      this.opening++;
      try {
        if (next.kind === 'pull') await this.pull(next.offer, computer);
        else await this.offerUpload(next.send, computer);
      } finally {
        this.opening--;
      }
    }
  }

  private markQueued(key: string): void {
    this.queuedAt.set(key, ++this.queueCount);
  }

  /** Takes the connected computer's oldest saved offer or send off its queue. */
  private takeQueuedStart(computer: TransferComputer): QueuedStart | undefined {
    const offer = this.view().queued.find((o) => o.agentId === computer.agentId);
    const send = this.view().queuedSends.find((queued) => queued.agentId === computer.agentId);
    const order = (key: string) => this.queuedAt.get(key) ?? 0;
    if (offer && (!send || order(offer.offerId) <= order(send.sendId))) {
      this.queuedAt.delete(offer.offerId);
      this.update({ queued: this.view().queued.filter((o) => o.offerId !== offer.offerId) });
      return { kind: 'pull', offer };
    }
    if (!send) return undefined;
    this.update({ queuedSends: this.view().queuedSends.filter((queued) => queued.sendId !== send.sendId) });
    return { kind: 'send', send };
  }

  /** A queued resume got its slot; a queued Try again on an upload the computer forgot sends it afresh. */
  private async resumeQueued(resume: QueuedResume): Promise<void> {
    const resumed = await this.refreshAndResume(resume.transferId, resume.how);
    const row = this.row(resume.transferId);
    if (resumed === 'gone' && resume.retry && row) await this.retryGone(row);
  }

  /** The oldest queued resume of the connected computer whose row still waits; drops stale ones. */
  private takeQueuedResume(computer: TransferComputer): QueuedResume | undefined {
    const next = this.resumeQueue.find(({ transferId }) => this.row(transferId)?.agentId === computer.agentId);
    if (!next) return undefined;
    this.unqueueResume(next.transferId);
    const row = this.row(next.transferId);
    return row && row.state !== 'running' && row.state !== 'done' && row.state !== 'cancelled' ? next : this.takeQueuedResume(computer);
  }

  private unqueueResume(transferId: string): void {
    this.resumeQueue = this.resumeQueue.filter((entry) => entry.transferId !== transferId);
    if (this.row(transferId)?.queued) this.patchRow(transferId, { queued: false });
  }

  /**
   * Transfers moving now, either way and to any computer: running ones, ones being resumed, and
   * pulls and offers under way. Paused, waiting and failed transfers leave their slot free.
   */
  private runningTransfers(): number {
    const moving = this.view().rows.filter(
      (row) => !this.startingNative.has(row.transferId) && (row.state === 'running' || this.resuming.has(row.transferId)),
    );
    return this.opening + moving.length;
  }

  /** Resumes a stopped transfer, or queues it (its row shows `queued`) while MAX_RUNNING_TRANSFERS run. */
  private async resumeWithinCap(row: TransferRow, how: ResumeHow, retry = false): Promise<'ok' | 'gone' | 'later' | 'queued'> {
    if (this.runningTransfers() >= MAX_RUNNING_TRANSFERS) {
      if (!this.resumeQueue.some((entry) => entry.transferId === row.transferId)) this.resumeQueue.push({ transferId: row.transferId, how, retry });
      this.patchRow(row.transferId, { queued: true });
      return 'queued';
    }
    return this.refreshAndResume(row.transferId, how);
  }

  /** Starts the next queued transfer after a slot freed; failures there are told to the person. */
  private startNextQueued(): void {
    this.startQueued().catch((err: unknown) => this.deps.say({ tone: 'fail', title: "Couldn't start the next file", detail: errorText(err) }));
  }

  private async pull(offer: IncomingOffer, computer: TransferComputer): Promise<void> {
    const forgetsBefore = this.forgetsOf(computer.agentId);
    await this.deps.beforeTransfer();
    let ticket: FileMethods['file.pull']['result'];
    try {
      ticket = await this.deps.link.request('file.pull', { offerId: offer.offerId });
    } catch (err) {
      if (isTransientLinkError(err)) this.offers.delete(offer.offerId);
      this.deps.say({ tone: 'fail', title: `Couldn't save ${offer.name}`, detail: isGone(err) ? goneWords('download', offer.computerName).message : errorText(err) });
      return;
    }
    if (this.forgetsOf(computer.agentId) !== forgetsBefore) return;
    if (!pullMatchesOffer(ticket, offer)) {
      await this.refuseSwappedPull(offer, ticket);
      return;
    }
    // Record owner and row before starting native so fast native events are never dropped.
    this.own(ticket.transferId, { agentId: computer.agentId });
    this.putRow({ transferId: ticket.transferId, agentId: computer.agentId, direction: 'download', name: offer.name, size: offer.size, bytesDone: 0, bytesPerSecond: 0, state: 'running' });
    this.startingNative.add(ticket.transferId);
    try {
      await this.deps.native.startDownload({
        host: computer.host,
        port: ticket.port,
        spkiSha256: ticket.spkiSha256,
        transferId: ticket.transferId,
        token: ticket.token,
        chunkSize: ticket.chunkSize,
        connections: TRANSFER_CONNECTIONS,
        name: offer.name,
        size: offer.size,
      });
    } catch (err) {
      await this.dropLocalTransfer(ticket.transferId);
      if (this.forgetsOf(computer.agentId) === forgetsBefore) await this.downloadDidNotStart(offer, ticket, err);
      return;
    } finally {
      this.startingNative.delete(ticket.transferId);
    }
    if (await this.stoppedAsForgotten(computer.agentId, forgetsBefore, ticket.transferId)) return;
  }

  /**
   * The computer's `file.pull` named another file or size than the offer the person (or auto-save)
   * approved: nothing is saved, and the computer drops the transfer it opened.
   */
  private async refuseSwappedPull(offer: IncomingOffer, ticket: FileMethods['file.pull']['result']): Promise<void> {
    this.deps.say({ tone: 'fail', ...swappedPullWords(offer.computerName, offer.name) });
    await this.cancelOpened(ticket.transferId);
  }

  /** Tells the computer to drop a transfer the phone won't run; it times out there otherwise. */
  private async cancelOpened(transferId: string): Promise<void> {
    await this.deps.link.request('file.cancel', { transferId }).catch(() => undefined);
  }

  /** Native refused the download: say why, and let the computer drop the transfer it opened. */
  private async downloadDidNotStart(offer: IncomingOffer, ticket: FileMethods['file.pull']['result'], err: unknown): Promise<void> {
    const words =
      nativeCode(err) === 'insufficient_space' ? noRoomOnPhone(offer.name, offer.size + this.owedByOpenDownloads()) : { title: `Couldn't save ${offer.name}`, detail: errorText(err) };
    this.deps.say({ tone: 'fail', ...words });
    await this.cancelOpened(ticket.transferId);
  }

  private owedByOpenDownloads(exceptId?: string): number {
    return this.view()
      .rows.filter((row) => isOpenDownload(row) && row.transferId !== exceptId)
      .reduce((sum, row) => sum + owed(row), 0);
  }

  /** Decline on an offer waiting for the person, or Cancel on one waiting in the queue. */
  async decline(offerId: string): Promise<void> {
    const { incoming, queued } = this.view();
    const offer = incoming.find((o) => o.offerId === offerId) ?? queued.find((o) => o.offerId === offerId);
    if (!offer) return;
    this.queuedAt.delete(offerId);
    this.update({ incoming: incoming.filter((o) => o.offerId !== offerId), queued: queued.filter((o) => o.offerId !== offerId) });
    try {
      await this.deps.link.request('file.cancel', { offerId });
    } catch (err) {
      // The offer ends on the computer by itself after 10 minutes, and is not shown here again.
      if (!isGone(err)) this.deps.say({ tone: 'info', title: `${offer.computerName} wasn't told`, detail: `${offer.name} stays offered there until it times out.` });
    }
  }

  async setAutoSave(agentId: string, on: boolean): Promise<void> {
    const others = this.saved.autoSave.filter((id) => id !== agentId);
    await this.persist({ ...this.saved, autoSave: on ? [...others, agentId] : others });
    this.update({ autoSave: this.saved.autoSave });
  }

  // ---- the person's buttons ------------------------------------------------------------------

  async pause(transferId: string): Promise<void> {
    await this.persist({ ...this.saved, pausedByPerson: [...this.saved.pausedByPerson.filter((id) => id !== transferId), transferId] });
    await this.deps.native.pause(transferId);
  }

  async resume(transferId: string): Promise<void> {
    await this.persist({ ...this.saved, pausedByPerson: this.saved.pausedByPerson.filter((id) => id !== transferId) });
    const row = this.row(transferId);
    if (!row?.agentId || !this.requireComputer(row.agentId)) return;
    await this.resumeWithinCap(row, 'resume');
  }

  /** Stops the transfer on the phone and tells the computer to drop its side. */
  async cancel(transferId: string): Promise<void> {
    const row = this.row(transferId);
    this.unqueueResume(transferId);
    this.clearSystemRetryTimer(transferId);
    this.locallyCancelled.add(transferId);
    try {
      await this.deps.native.cancel(transferId);
    } catch (err) {
      this.locallyCancelled.delete(transferId);
      throw err;
    }
    if (!row?.agentId) return;
    await this.cancelOnComputer(row.agentId, transferId);
  }

  /** Tells the computer to drop a cancelled transfer now, or remembers to tell it on reconnect. */
  private async cancelOnComputer(agentId: string, transferId: string): Promise<void> {
    const computer = this.deps.computer();
    if (computer?.agentId === agentId) {
      try {
        await this.deps.link.request('file.cancel', { transferId });
        return;
      } catch (err) {
        if (isGone(err)) return;
      }
    }
    if (this.saved.cancels.some((c) => c.agentId === agentId && c.transferId === transferId)) return;
    await this.persist({ ...this.saved, cancels: [...this.saved.cancels, { agentId, transferId }] });
  }

  /** Try again on a failed transfer: resume where it stopped, or send an upload afresh if the computer forgot it. */
  async retry(transferId: string): Promise<void> {
    const row = this.row(transferId);
    if (!row?.agentId || !this.requireComputer(row.agentId)) return;
    const resumed = await this.resumeWithinCap(row, 'resume', true);
    if (resumed === 'later') this.deps.say({ tone: 'fail', title: `Couldn't reach ${this.nameFor(row)}`, detail: 'Try again in a moment.' });
    if (resumed === 'gone') await this.retryGone(row);
  }

  /** Try again found the transfer gone on the computer: an upload is sent afresh, a download can't be. */
  private async retryGone(row: TransferRow): Promise<void> {
    const source = this.saved.owners[row.transferId]?.sourceUri;
    if (row.direction !== 'upload' || !source || !row.agentId) {
      this.patchRow(row.transferId, { state: 'failed', failure: goneWords(row.direction, this.nameFor(row)) });
      return;
    }
    await this.remove(row.transferId);
    await this.send([{ uri: source, name: row.name, size: row.size }]);
  }

  /** Drops a finished, failed or cancelled transfer from the list. */
  async remove(transferId: string): Promise<void> {
    this.unqueueResume(transferId);
    this.clearSystemRetryTimer(transferId);
    await this.forgetSettled(transferId);
    this.goneCancelled.delete(transferId);
    this.locallyCancelled.delete(transferId);
    await this.dropLocalTransfer(transferId);
  }

  async clearFinished(): Promise<void> {
    for (const row of this.view().rows.filter(isFinished)) await this.remove(row.transferId);
  }

  /**
   * The person forgot (unpaired) a computer: stop and forget its transfers on the phone, drop its
   * offers, queued saves, missed cancels and auto-save. Nothing is sent to it: its tokens end with
   * the pairing.
   */
  async forgetComputer(agentId: string): Promise<void> {
    await this.start();
    this.forgets.set(agentId, this.forgetsOf(agentId) + 1);
    const notStopped: string[] = [];
    for (const row of this.view().rows.filter((r) => r.agentId === agentId)) {
      if (this.startingNative.has(row.transferId)) continue;
      this.clearSystemRetryTimer(row.transferId);
      this.locallyCancelled.add(row.transferId);
      try {
        await this.cancelAndForget(row.transferId, !isFinished(row));
      } catch {
        this.locallyCancelled.delete(row.transferId);
        notStopped.push(row.transferId);
      }
    }
    await this.dropComputer(agentId, notStopped);
    if (notStopped.length > 0) {
      this.deps.say({ tone: 'fail', title: `Couldn't stop ${notStopped.length === 1 ? 'a transfer' : `${notStopped.length} transfers`}`, detail: 'Cancel them in Transfers.' });
    }
    this.startNextQueued();
  }

  /** Drops what the phone keeps for a forgotten computer, except the rows native would not stop. */
  private async dropComputer(agentId: string, keep: readonly string[]): Promise<void> {
    const dropped = new Set(this.view().rows.filter((r) => r.agentId === agentId && !keep.includes(r.transferId)).map((r) => r.transferId));
    for (const transferId of dropped) this.goneCancelled.delete(transferId);
    const owners = Object.fromEntries(Object.entries(this.saved.owners).filter(([transferId]) => !dropped.has(transferId)));
    await this.persist({
      owners,
      pausedByPerson: this.saved.pausedByPerson.filter((id) => !dropped.has(id)),
      autoSave: this.saved.autoSave.filter((id) => id !== agentId),
      cancels: this.saved.cancels.filter((c) => c.agentId !== agentId),
    });
    this.autoSaved = this.autoSaved.filter((taken) => taken.agentId !== agentId);
    this.resumeQueue = this.resumeQueue.filter((entry) => !dropped.has(entry.transferId));
    const { rows, incoming, queued, queuedSends } = this.view();
    for (const batch of this.sendBatches.filter((b) => b.computer.agentId === agentId)) this.sendBatches.splice(this.sendBatches.indexOf(batch), 1);
    [...queued, ...incoming]
      .filter((o) => o.agentId === agentId)
      .forEach((o) => {
        this.queuedAt.delete(o.offerId);
        this.offers.delete(o.offerId);
      });
    queuedSends.filter((q) => q.agentId === agentId).forEach((q) => this.queuedAt.delete(q.sendId));
    this.update({
      rows: rows.filter((row) => !dropped.has(row.transferId)),
      incoming: incoming.filter((o) => o.agentId !== agentId),
      queued: queued.filter((o) => o.agentId !== agentId),
      queuedSends: queuedSends.filter((queued) => queued.agentId !== agentId),
      autoSave: this.saved.autoSave,
    });
  }

  // ---- native events -------------------------------------------------------------------------

  private listen(): void {
    const { native } = this.deps;
    const subs = [
      native.addListener('onProgress', (e: ProgressEvent) => this.progressed(e)),
      native.addListener('onDone', (e: DoneEvent) => this.slotFreed(() => this.finished(e))),
      native.addListener('onFailed', (e: FailedEvent) => this.slotFreed(() => this.failed(e.transferId, e.code))),
      native.addListener('onCancelled', (e: TransferIdEvent) => this.slotFreed(() => this.cancelled(e.transferId))),
      native.addListener('onPaused', (e: PausedEvent) => this.slotFreed(() => this.paused(e))),
      native.addListener('onNeedsToken', (e: TransferIdEvent) => void this.needsToken(e.transferId)),
      native.addListener('onShared', (e: { items: SharedItem[] }) => this.addShared(e.items)),
    ];
    this.unsubscribers.push(...subs.map((sub) => () => sub.remove()));
  }

  /** Ignore late worker-thread progress events once a transfer is no longer running. */
  private progressed(e: ProgressEvent): void {
    const row = this.row(e.transferId);
    if (!row || row.state !== 'running') return;
    this.systemRetries.delete(e.transferId);
    this.patchRow(e.transferId, { bytesDone: e.bytesDone, size: e.bytesTotal, bytesPerSecond: e.bytesPerSecond });
  }

  private paused(e: PausedEvent): void {
    if (!this.row(e.transferId)) return;
    this.patchRow(e.transferId, { state: 'paused', bytesPerSecond: 0, pauseReason: e.reason });
    if (e.reason === 'person') {
      this.clearSystemRetryTimer(e.transferId);
      // A pause tapped on the Android notification arrives here without pause() having run.
      if (!this.saved.pausedByPerson.includes(e.transferId)) {
        void this.persist({ ...this.saved, pausedByPerson: [...this.saved.pausedByPerson, e.transferId] }).catch(() => undefined);
      }
      return;
    }
    this.retryAfterSystemPause(e.transferId);
  }

  private cancelled(transferId: string): void {
    const wasGone = this.goneCancelled.delete(transferId);
    const wasLocal = this.locallyCancelled.delete(transferId);
    this.unqueueResume(transferId);
    this.clearSystemRetryTimer(transferId);
    if (!wasGone) this.patchRow(transferId, { state: 'cancelled', bytesPerSecond: 0 });
    const agentId = this.row(transferId)?.agentId ?? this.saved.owners[transferId]?.agentId ?? null;
    // A stop tapped on the Android notification cancels native directly; tell the computer too.
    if (!wasLocal && !wasGone && agentId) {
      void this.cancelOnComputer(agentId, transferId).catch(() => undefined);
    }
    this.notifyTerminal(transferId);
  }

  private clearSystemRetryTimer(transferId: string): void {
    const timer = this.systemRetryTimers.get(transferId);
    if (timer === undefined) return;
    clearTimeout(timer);
    this.systemRetryTimers.delete(transferId);
  }

  /** Resumes a transfer the system paused after the next wait in SYSTEM_PAUSE_RETRY_MS; none once they run out. */
  private retryAfterSystemPause(transferId: string): void {
    const tries = this.systemRetries.get(transferId) ?? 0;
    const wait = SYSTEM_PAUSE_RETRY_MS[tries];
    if (wait === undefined || this.systemRetryTimers.has(transferId)) return;
    this.systemRetries.set(transferId, tries + 1);
    const timer = setTimeout(() => {
      this.systemRetryTimers.delete(transferId);
      this.resumeSystemPaused(transferId).catch((err: unknown) =>
        this.deps.say({ tone: 'fail', title: "Couldn't resume a paused file", detail: errorText(err) }),
      );
    }, wait);
    this.systemRetryTimers.set(transferId, timer);
  }

  /**
   * Resumes the transfer if it still waits on the system and its computer is connected. Offline,
   * it stays paused: computerChanged resumes it when the link is back.
   */
  private async resumeSystemPaused(transferId: string): Promise<void> {
    const row = this.row(transferId);
    if (!row || row.state !== 'paused' || row.pauseReason === 'person' || this.saved.pausedByPerson.includes(transferId)) return;
    if (this.deps.computer()?.agentId !== row.agentId) return;
    await this.resumeWithinCap(row, 'resume');
  }

  private slotFreed(record: () => void): void {
    record();
    this.startNextQueued();
  }

  private finished(e: DoneEvent): void {
    this.clearSystemRetryTimer(e.transferId);
    this.goneCancelled.delete(e.transferId);
    this.locallyCancelled.delete(e.transferId);
    this.patchRow(e.transferId, { state: 'done', bytesDone: e.size, size: e.size, bytesPerSecond: 0, savedUri: e.savedUri, savedName: e.savedName });
    this.notifyTerminal(e.transferId);
  }

  private failed(transferId: string, code: TransferErrorCode): void {
    this.clearSystemRetryTimer(transferId);
    this.goneCancelled.delete(transferId);
    this.locallyCancelled.delete(transferId);
    const row = this.row(transferId);
    if (row) {
      const failure = this.failureFor(code, row);
      this.patchRow(transferId, { state: 'failed', bytesPerSecond: 0, failure });
      if (isNoRoomHere(code, row)) this.deps.say({ tone: 'fail', ...noRoomOnPhone(row.name, this.roomNeeded(row)) });
    }
    this.notifyTerminal(transferId);
  }

  private failureFor(code: TransferErrorCode, row: TransferRow): FailureWords {
    if (!isNoRoomHere(code, row)) return failureWords(code, row.direction, this.nameFor(row));
    const words = noRoomOnPhone(row.name, this.roomNeeded(row));
    return { message: `${words.title}. ${words.detail}`, canRetry: true };
  }

  /** What a download that didn't fit needs free: what is left of it and of the other open downloads. */
  private roomNeeded(row: TransferRow): number {
    return owed(row) + this.owedByOpenDownloads(row.transferId);
  }

  /** Native waits for a fresh token: the transfer gives up its slot and asks again through the cap. */
  private async needsToken(transferId: string): Promise<void> {
    this.patchRow(transferId, { state: 'waiting-token', bytesPerSecond: 0 });
    const row = this.row(transferId);
    if (row?.agentId && this.deps.computer()?.agentId === row.agentId) await this.resumeWithinCap(row, 'provide');
    // Otherwise it resumes when that computer connects; meanwhile its slot is free.
    await this.startQueued();
  }

  /**
   * Asks the computer for a fresh token and hands it to native: `provide` for a transfer native is
   * running and waiting on, `resume` for one that is paused or was loaded from disk. Returns 'gone'
   * when the computer no longer has the transfer.
   */
  private async refreshAndResume(transferId: string, how: ResumeHow): Promise<'ok' | 'gone' | 'later'> {
    if (this.resuming.has(transferId)) return 'later';
    const computer = this.deps.computer();
    if (!computer) return 'later';
    this.resuming.add(transferId);
    try {
      const ticket: FileTicket = await this.deps.link.request('file.token', { transferId });
      const endpoint: AgentEndpoint = { host: computer.host, port: ticket.port, spkiSha256: ticket.spkiSha256 };
      if (how === 'provide') await this.deps.native.provideToken(transferId, ticket.token, endpoint);
      else await this.deps.native.resume(transferId, ticket.token, endpoint);
      this.goneCancelled.delete(transferId);
      this.locallyCancelled.delete(transferId);
      // Running from here, so the slot stays taken until native says otherwise.
      this.patchRow(transferId, { state: 'running', failure: undefined });
      return 'ok';
    } catch (err) {
      if (isGone(err)) {
        this.goneCancelled.add(transferId);
        this.locallyCancelled.add(transferId);
        await this.deps.native.cancel(transferId).catch(() => undefined);
        const row = this.row(transferId);
        if (row) this.patchRow(transferId, { state: 'failed', bytesPerSecond: 0, failure: goneWords(row.direction, this.nameFor(row)) });
        return 'gone';
      }
      // Offline or busy: the transfer keeps waiting, and the next connection tries again.
      return 'later';
    } finally {
      this.resuming.delete(transferId);
    }
  }

  private async sendMissedCancels(computer: TransferComputer): Promise<void> {
    const mine = this.saved.cancels.filter((c) => c.agentId === computer.agentId);
    if (mine.length === 0) return;
    const sent: string[] = [];
    for (const { transferId } of mine) {
      try {
        await this.deps.link.request('file.cancel', { transferId });
        sent.push(transferId);
      } catch (err) {
        if (isGone(err)) sent.push(transferId);
      }
    }
    await this.persist({ ...this.saved, cancels: this.saved.cancels.filter((c) => !sent.includes(c.transferId)) });
  }

  // ---- state ---------------------------------------------------------------------------------

  view(): TransferView {
    return this.store.getState();
  }

  private row(transferId: string): TransferRow | undefined {
    return this.view().rows.find((row) => row.transferId === transferId);
  }

  private nameFor(row: TransferRow): string {
    return row.agentId ? this.deps.computerName(row.agentId) : 'The computer';
  }

  private update(patch: Partial<TransferView>): void {
    this.store.setState(patch);
  }

  private putRow(row: TransferRow): void {
    this.update({ rows: [row, ...this.view().rows.filter((r) => r.transferId !== row.transferId)] });
  }

  private patchRow(transferId: string, patch: Partial<TransferRow>): void {
    if (!this.row(transferId)) return;
    this.update({ rows: this.view().rows.map((row) => (row.transferId === transferId ? patched(row, patch) : row)) });
  }

  private rowFrom(record: TransferRecord): TransferRow {
    const agentId = this.saved.owners[record.transferId]?.agentId ?? null;
    const row: TransferRow = {
      transferId: record.transferId,
      agentId,
      direction: record.direction,
      name: cleanFileName(record.name),
      size: record.size,
      bytesDone: record.bytesDone,
      bytesPerSecond: 0,
      state: record.state,
      savedUri: record.savedUri,
    };
    if (record.state === 'failed' && record.error) row.failure = this.failureFor(record.error, row);
    return row;
  }

  private own(transferId: string, owner: SavedTransfers['owners'][string]): void {
    void this.persist({ ...this.saved, owners: { ...this.saved.owners, [transferId]: owner } }).catch(() => undefined);
  }

  /** Removes a transfer's local row and saved ownership/pause entries. */
  private async dropLocalTransfer(transferId: string): Promise<void> {
    const { [transferId]: _dropped, ...owners } = this.saved.owners;
    const hadSaved = transferId in this.saved.owners || this.saved.pausedByPerson.includes(transferId);
    if (hadSaved) {
      await this.persist({ ...this.saved, owners, pausedByPerson: this.saved.pausedByPerson.filter((id) => id !== transferId) });
    }
    this.update({ rows: this.view().rows.filter((row) => row.transferId !== transferId) });
  }

  private notifyTerminal(transferId: string): void {
    const waiters = this.terminalWaiters.get(transferId);
    if (!waiters) return;
    this.terminalWaiters.delete(transferId);
    waiters.forEach((resolve) => resolve());
  }

  private waitForTerminal(transferId: string): TerminalWaiter {
    let settled = false;
    let wake: (() => void) | null = null;
    const onTerminal = () => {
      settled = true;
      wake?.();
      wake = null;
    };
    const set = this.terminalWaiters.get(transferId) ?? new Set();
    set.add(onTerminal);
    this.terminalWaiters.set(transferId, set);
    return {
      untilSettled(timeoutMs: number): Promise<void> {
        if (settled) return Promise.resolve();
        return new Promise((resolve) => {
          const timer = setTimeout(() => {
            wake = null;
            resolve();
          }, timeoutMs);
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      },
      dispose: () => {
        wake?.();
        wake = null;
        const current = this.terminalWaiters.get(transferId);
        if (!current) return;
        current.delete(onTerminal);
        if (current.size === 0) this.terminalWaiters.delete(transferId);
      },
    };
  }

  /** Forgets a transfer in native, waiting for its terminal event once if native is still unwinding. */
  private async forgetSettled(transferId: string, waiter?: TerminalWaiter): Promise<void> {
    const ownWaiter = waiter ? null : this.waitForTerminal(transferId);
    const active = waiter ?? ownWaiter!;
    try {
      await this.deps.native.forget(transferId);
    } catch (err) {
      if (!isStillStopping(err)) throw err;
      await active.untilSettled(FORGET_SETTLE_TIMEOUT_MS);
      await this.deps.native.forget(transferId);
    } finally {
      ownWaiter?.dispose();
    }
  }

  /** Stops (if needed) and forgets a transfer in native, waiting for async cancellation unwind if needed. */
  private async cancelAndForget(transferId: string, cancelFirst: boolean): Promise<void> {
    if (!cancelFirst) {
      await this.forgetSettled(transferId);
      return;
    }
    const waiter = this.waitForTerminal(transferId);
    try {
      try {
        await this.deps.native.cancel(transferId);
      } catch (err) {
        // On iOS, cancel() rejects with `not_allowed` if the transfer just reached `done`; forget() will still succeed.
        if (nativeCode(err) !== 'not_allowed') throw err;
      }
      await this.forgetSettled(transferId, waiter);
    } finally {
      waiter.dispose();
    }
  }

  /** The computer was forgotten while a transfer to it started: stop that transfer on the phone. */
  private async stoppedAsForgotten(agentId: string, forgetsBefore: number, transferId: string): Promise<boolean> {
    if (this.forgetsOf(agentId) === forgetsBefore) return false;
    this.locallyCancelled.add(transferId);
    try {
      await this.cancelAndForget(transferId, true);
      await this.dropLocalTransfer(transferId);
    } catch {
      this.locallyCancelled.delete(transferId);
      this.deps.say({ tone: 'fail', title: "Couldn't stop a transfer", detail: 'Cancel it in Transfers.' });
    }
    return true;
  }

  private forgetsOf(agentId: string): number {
    return this.forgets.get(agentId) ?? 0;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Serializes storage writes and coalesces concurrent updates to always commit the latest state. */
  private persist(next: SavedTransfers): Promise<void> {
    this.saved = next;
    if (this.persistQueued) return this.persistQueued;
    const run = this.persistChain.then(async () => {
      this.persistQueued = null;
      await this.deps.storage.save(this.saved);
    });
    this.persistQueued = run;
    this.persistChain = run.catch(() => undefined);
    return run;
  }

  /** The active computer when it is connected (and, given an id, is that one); else says why not. */
  private requireComputer(agentId?: string): TransferComputer | null {
    const computer = this.deps.computer();
    if (computer && (!agentId || computer.agentId === agentId)) return computer;
    const name = agentId ? this.deps.computerName(agentId) : 'The computer';
    this.deps.say({
      tone: 'info',
      title: computer ? `Switch to ${name} first` : `${name} isn't connected`,
      detail: computer ? `This transfer belongs to ${name}. Choose it from your computers, then try again.` : 'AuthDeck keeps trying to reconnect. Check that AuthDeck Agent is running.',
    });
    return null;
  }
}
