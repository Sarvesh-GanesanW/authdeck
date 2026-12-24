/**
 * File transfers as the phone runs them (docs/file-transfer.md): asks the computer over the link
 * (`file.offer`, `file.pull`, `file.token`, `file.cancel`), hands what it answers to the native
 * transfer module, and keeps the list the screens draw. No file byte passes through here.
 *
 * No file is lost on the way: what the computer, the connection or the phone's system holds back
 * stays in the queue and is asked for again (holds.ts), what can't be moved stays in `unsent` with
 * its reason until the person tries it again, and both are kept on the device (waiting.ts).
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
import { Holds } from './holds';
import { type SavedWaiting, WAITING_KEPT_MS } from './waiting';
import {
  cleanFileName,
  type FailureWords,
  failureWords,
  freshStartWords,
  goneWords,
  noRoomForSeveral,
  noRoomHereReason,
  noRoomOnComputer,
  noRoomOnPhone,
  noRoomOnPhoneForSeveral,
  noRoomThereReason,
  notMovedWords,
  type PauseReason,
  swappedPullWords,
  waitedLongReason,
} from './words';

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
 * Waits before the open app resumes a transfer the system paused, or whose way to the computer broke
 * while the computer still answers. Android's own retry can sit
 * queued for many minutes after it stops a job; a fresh start from the open app runs at once.
 * The waits grow so a system that keeps stopping it isn't fought in a tight loop, and they start
 * over once the transfer moves data again.
 */
export const SYSTEM_PAUSE_RETRY_MS = [5_000, 30_000, 120_000] as const;
/** A running transfer that moved nothing for this long shows no speed: as long as native looks back to measure it. */
const STANDSTILL_MS = 3_000;
/** With auto-save on, a file bigger than this is asked about (the Incoming sheet), not saved silently. */
export const AUTO_SAVE_MAX_FILE_BYTES = 4 * GIB;
/** With auto-save on, a computer may send this much without asking within AUTO_SAVE_WINDOW_MS. */
export const AUTO_SAVE_MAX_WINDOW_BYTES = 8 * GIB;
export const AUTO_SAVE_WINDOW_MS = 10 * 60 * 1000;
/** Offers of one computer that wait for the person at once: as many as an agent lets wait for one device. */
export const MAX_INCOMING_OFFERS = 1000;
/** Finished transfers kept in the list. Older ones are forgotten in steps, so that neither the list nor what is saved of it grows without end. */
export const KEPT_FINISHED = 500;
const FORGET_STEP = 50;
/** What waits is written at most this often: a thousand files that start one after the other are not a thousand writes. */
export const SAVE_WAITING_EVERY_MS = 1_000;
/** Android starts nothing new while the app is off screen: files wait this long, or until the app is in front again. */
const OFF_SCREEN_WAIT_MS = 30_000;
/**
 * Downloads that could not start here and keep their place on the computer, so that they can be tried
 * again. The next ones are given up there: a device has 16 places, and other files need them too.
 */
const MAX_KEPT_OPEN = 4;
/** So often a computer may say in a row that it takes no more before the list quotes it: a short wait needs no word. */
const REFUSALS_TO_QUOTE = 3;
/** So often Android may refuse to start a file while the app is on screen before the person hears of it. */
const MAX_REFUSALS_ON_SCREEN = 3;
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

/** A link failure the controller tells apart: the computer has no such transfer or offer, it is asked too much, or nobody answered. */
export interface LinkFailure {
  code: string;
  message: string;
  /** With `rate_limited`: how long the computer wants to be left alone. */
  retryAfterMs?: number;
}

/** What the person cancelled, for the computer to drop: a transfer, or an offer not taken yet. */
type Cancelled = { agentId: string; transferId: string } | { agentId: string; offerId: string };

/** What is kept on the device between launches. */
export interface SavedTransfers {
  /**
   * Which computer each transfer belongs to; an upload also keeps its source, to send it again.
   * `gone`: the computer gave it up. Native can only cancel it then, but the person never did.
   */
  owners: Record<string, { agentId: string; sourceUri?: string; gone?: boolean }>;
  /** Paused by the person: never resumed on its own. */
  pausedByPerson: string[];
  /** Computers whose files are saved without asking. */
  autoSave: string[];
  /** Cancels the computer hasn't heard about yet; sent when it is connected again. */
  cancels: Cancelled[];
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
  /** Where the files that wait are kept between launches. */
  waiting?: { load(): Promise<SavedWaiting | null>; save(waiting: SavedWaiting): Promise<void> };
  /** Bytes that downloads may still take on this phone, or null when it doesn't say. */
  roomHere?(): number | null;
  /** The size a picked file has now, or null when it can't be told, or not in a moment. With [isWrong] the known size is known to be wrong, and measuring may take its time. */
  sizeOf?(uri: string, isWrong: boolean): number | null;
  /** The app is on screen. */
  onScreen?(): boolean;
  /** These files have arrived, or the person gave up on them: a copy that was only made to be sent can go. */
  letGo?(files: readonly { uri: string }[]): void;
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
  /** What stopped a failed one. */
  failedBy?: TransferErrorCode;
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
  /** Unlike any other, also after a restart: the computer knows a request by it whose reply got lost. */
  sendId: string;
  agentId: string;
  computerName: string;
  file: OutgoingFile;
}

/** A file that could not be sent or saved. It stays in the list with the reason until it is tried again or removed. */
export interface UnsentFile {
  /** What it was in the queue: the send's id or the offer's. */
  key: string;
  agentId: string;
  computerName: string;
  direction: TransferDirection;
  name: string;
  size: number;
  /** Why, in the person's words. */
  reason: string;
  /** False when trying again can't help, as when the computer no longer has the file. */
  canRetry: boolean;
  /** Uploads: what is sent. */
  uri?: string;
}

export interface TransferView {
  /** Newest first. */
  rows: TransferRow[];
  incoming: IncomingOffer[];
  /** Offers the person saved (or auto-save took) that wait to start, oldest first. */
  queued: IncomingOffer[];
  /** Files the person sent that wait to start, oldest first. */
  queuedSends: QueuedSend[];
  /** Files that could not be moved, oldest first. */
  unsent: UnsentFile[];
  /** What a computer says that takes no more files for now, once it has said so a few times in a row. */
  held: { agentId: string; words: string } | null;
  /** Files another app shared to AuthDeck, waiting for Send or Cancel. */
  shared: SharedItem[];
  /** Computers whose files are saved without asking. */
  autoSave: string[];
}

export const EMPTY_VIEW: TransferView = { rows: [], incoming: [], queued: [], queuedSends: [], unsent: [], held: null, shared: [], autoSave: [] };

const FINISHED: ReadonlySet<TransferState> = new Set(['done', 'failed', 'cancelled']);

export const isFinished = (row: TransferRow): boolean => FINISHED.has(row.state);

/** Nothing more comes of it. One that failed can still be tried again. */
const isOver = (row: TransferRow): boolean => row.state === 'done' || row.state === 'cancelled';

/** [row] with [patch] applied; a pause reason only lasts while the row stays paused. */
function patched(row: TransferRow, patch: Partial<TransferRow>): TransferRow {
  const next = { ...row, ...patch };
  if (next.state !== 'paused') delete next.pauseReason;
  return next;
}

/** The computer answered that a transfer or offer no longer exists there. */
const isGone = (err: unknown): boolean => (err as LinkFailure | null)?.code === 'not_found';

/** The computer is asked too much, or the link broke off before it answered: nothing is wrong with the file, so it waits. */
const isReasonToWait = (err: unknown): boolean => ['rate_limited', 'offline', 'timeout'].includes((err as LinkFailure | null)?.code ?? '');

const toldWait = (err: unknown): number | undefined => (err as LinkFailure | null)?.retryAfterMs;

/** Codes of transfers the network ended: they go on by themselves after a while, and when the computer is back. */
const NETWORK_CODES: ReadonlySet<TransferErrorCode | undefined> = new Set(['unreachable', 'too_many_retries']);

const brokeOff = (row: TransferRow): boolean => row.state === 'failed' && NETWORK_CODES.has(row.failedBy);

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The native module rejected with this TransferError code. */
const nativeCode = (err: unknown): string | undefined => (err as { code?: unknown } | null)?.code as string | undefined;

/** Native found another size than the one that was offered: Android calls it a wrong size, an iPhone a file that changed. */
const isNotAsOffered = (err: unknown): boolean => ['bad_input', 'source_changed'].includes(nativeCode(err) ?? '');

/** Native rejected `forget()` because the cancelled transfer is still unwinding on its worker thread. */
const isStillStopping = (err: unknown): boolean => {
  const code = nativeCode(err);
  return code === 'not_allowed' || code === 'bad_input';
};

/** Native knows no such transfer: it was forgotten before. */
const isForgotten = (err: unknown): boolean => nativeCode(err) === 'unknown_transfer';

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

/** A file that waits to start: a saved offer to pull or a send to offer. */
type QueuedStart = { kind: 'pull'; offer: IncomingOffer } | { kind: 'send'; send: QueuedSend };

const keyOf = (start: QueuedStart): string => (start.kind === 'pull' ? start.offer.offerId : start.send.sendId);

/** Why a waiting file can't be moved now. */
interface NotMoved {
  reason: string;
  canRetry: boolean;
  /** Too little room, on the computer for an upload and on this phone for a download. */
  noRoom?: { needed: number; free: number };
  /** The notice, where the reason alone doesn't make a good one. */
  notice?: { title: string; detail: string };
}

/** Files sent or saved together: what became of those that didn't start is told in one notice, once the last of them was tried. */
interface Batch {
  direction: TransferDirection;
  computer: ChosenComputer;
  keys: Set<string>;
  notMoved: (NotMoved & { name: string; size: number })[];
}

/** What came of resuming a transfer: it runs, its computer no longer has it, it waits its turn, or nothing could be done now. */
type Resumed = 'ok' | 'gone' | 'queued' | 'later';

const directionOf = (start: QueuedStart): TransferDirection => (start.kind === 'pull' ? 'download' : 'upload');

function unsentFrom(start: QueuedStart, { reason, canRetry }: NotMoved): UnsentFile {
  const why = { key: keyOf(start), direction: directionOf(start), reason, canRetry };
  if (start.kind === 'pull') {
    const { agentId, computerName, name, size } = start.offer;
    return { agentId, computerName, name, size, ...why };
  }
  const { agentId, computerName, file } = start.send;
  return { agentId, computerName, ...file, ...why };
}

/** The way back: an unsent file as it waited. */
function startFrom({ key, agentId, computerName, name, size, uri }: UnsentFile): QueuedStart {
  if (uri === undefined) return { kind: 'pull', offer: { offerId: key, agentId, computerName, name, size } };
  return { kind: 'send', send: { sendId: key, agentId, computerName, file: { uri, name, size } } };
}

const isSameCancel = (a: Cancelled, b: Cancelled): boolean =>
  a.agentId === b.agentId && ('transferId' in a ? 'transferId' in b && a.transferId === b.transferId : 'offerId' in b && a.offerId === b.offerId);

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
  /** Waiting files the computer is being asked about, or that are being handed to native, by key: each holds a slot. */
  private readonly opening = new Set<string>();
  /** Stopped transfers waiting for a slot to resume, oldest first; their rows show `queued`. */
  private resumeQueue: QueuedResume[] = [];
  /** When each queued offer or send joined the queue, so they start oldest first. */
  private readonly queuedAt = new Map<string, number>();
  private queueCount = 0;
  private readonly batches: Batch[] = [];
  /** Computers whose files wait before they are asked about again. */
  private readonly holds = new Holds();
  private holdTimer: ReturnType<typeof setTimeout> | undefined;
  /** Files being handed to native, by key: until it has them, a restart of the app would find them nowhere else. */
  private readonly handing = new Map<string, { start: QueuedStart; transferId: string }>();
  /** Downloads the computer opened and Android would not start yet, by offer: they need a fresh token, not a second pull. */
  private readonly opened = new Map<string, FileMethods['file.pull']['result']>();
  /** Sends measured anew, because native found another size than the one offered: once is enough. */
  private readonly measured = new Set<string>();
  /** Bytes a download needed when native last said there is no room, where the app can't measure it itself: no file that needs as much is pulled in vain. */
  private didNotFit: number | null = null;
  /** Starts Android refused one after the other while the app was on screen. */
  private refusalsOnScreen = 0;
  /** What waited when the app ended, read once: after a stop() and a new start() it is all here still. */
  private keptWaiting: Promise<SavedWaiting | null> | null = null;
  /** Rows from before a stop(): what became of them since, only native knows. */
  private unheard = new Map<string, TransferRow>();
  /** What waited when the app ended has been read, so the list may be written. */
  private waitingRead = false;
  /** The files that joined the queue up to this one (see `queuedAt`) have been in the list on disk. */
  private savedUpTo = 0;
  private waitingSavedAt = 0;
  private waitingTimer: ReturnType<typeof setTimeout> | undefined;
  private waitingChain: Promise<void> = Promise.resolve();
  /** Resumes tried for each system-paused transfer since it last moved data. */
  private readonly systemRetries = new Map<string, number>();
  private readonly systemRetryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** For each transfer that moved data a moment ago: takes its speed off the row if nothing follows. */
  private readonly standstillTimers = new Map<string, ReturnType<typeof setTimeout>>();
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
  /** Stopped transfers whose file joined the queue again as a new one. */
  private readonly sentAfresh = new Set<string>();
  private isForgettingOldest = false;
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
      cancels: [...fromDisk.cancels, ...this.saved.cancels.filter((c) => !fromDisk.cancels.some((d) => isSameCancel(c, d)))],
    };
    this.update({ autoSave: this.saved.autoSave });
    this.keptWaiting ??= this.deps.waiting?.load().catch(() => null) ?? Promise.resolve(null);
    const kept = await this.keptWaiting;
    const records = await this.deps.native.listTransfers();
    // A row made while this was read is newer than its record.
    const existing = this.view().rows.filter((row) => !this.unheard.has(row.transferId));
    const existingIds = new Set(existing.map((row) => row.transferId));
    const loaded = records
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .filter((record) => !existingIds.has(record.transferId))
      .map((record) => ({ ...this.rowFrom(record), savedName: this.unheard.get(record.transferId)?.savedName }));
    this.unheard.clear();
    this.update({ rows: [...existing, ...loaded] });
    this.letGo(loaded.filter(isOver).map((row) => this.sourceOf(row)));
    if (!this.waitingRead) {
      if (kept) this.takeUp(this.withoutBegun(kept, records));
      this.waitingRead = true;
      this.waitingChanged();
    }
    await this.takeShared();
    await this.computerChanged();
    await this.forgetOldest();
  }

  /**
   * What waits is written a moment after it changed, so a file that started right before the app was
   * ended may still be in it. Native has that file already, changed after the list was written: each
   * such transfer stands for one file, however many are alike.
   */
  private withoutBegun(kept: SavedWaiting, records: readonly TransferRecord[]): SavedWaiting {
    const known = new Set(records.map((record) => record.transferId));
    const earlier = new Set(kept.underWay);
    const begun = records
      .filter((record) => record.updatedAt >= kept.at && !earlier.has(record.transferId))
      .map((record) => ({ ...record, ...this.saved.owners[record.transferId] }));
    const hasBegun = (transferId: string | undefined, isIt: (record: (typeof begun)[number]) => boolean): boolean => {
      if (transferId !== undefined) return known.has(transferId);
      const at = begun.findIndex(isIt);
      if (at >= 0) begun.splice(at, 1);
      return at >= 0;
    };
    return {
      ...kept,
      sends: kept.sends.filter(({ agentId, file, transferId }) => !hasBegun(transferId, (b) => b.agentId === agentId && b.sourceUri === file.uri)),
      saves: kept.saves.filter((offer) => !hasBegun(offer.transferId, (b) => b.direction === 'download' && b.agentId === offer.agentId && b.name === offer.name && b.size === offer.size)),
    };
  }

  /** The files that waited, or could not be moved, when the app ended. Past WAITING_KEPT_MS they ask before they go. */
  private takeUp(kept: SavedWaiting): void {
    const named = <T extends { agentId: string }>(item: T) => ({ ...item, computerName: this.deps.computerName(item.agentId) });
    const unsent = kept.unsent.map(named);
    const starts: QueuedStart[] = [
      ...kept.saves.map(({ transferId: _handedOver, ...offer }): QueuedStart => ({ kind: 'pull', offer: named(offer) })),
      ...kept.sends.map(({ agentId, sendId, file }): QueuedStart => ({ kind: 'send', send: { ...named({ agentId }), sendId: sendId ?? this.newSendId(), file } })),
    ];
    // The computer sends its offers again on sign-in; these are answered already.
    for (const offer of kept.saves) this.offers.add(offer.offerId);
    for (const file of kept.unsent) if (file.direction === 'download') this.offers.add(file.key);
    const waitedLong = this.now() - kept.at > WAITING_KEPT_MS;
    const asking = waitedLong ? starts.map((start) => unsentFrom(start, { reason: waitedLongReason(directionOf(start)), canRetry: true })) : [];
    this.update({ unsent: [...unsent, ...asking, ...this.view().unsent] });
    if (!waitedLong) this.enqueue(starts);
  }

  stop(): void {
    this.unsubscribers.forEach((off) => off());
    this.unsubscribers = [];
    this.systemRetryTimers.forEach((timer) => clearTimeout(timer));
    this.systemRetryTimers.clear();
    this.standstillTimers.forEach((timer) => clearTimeout(timer));
    this.standstillTimers.clear();
    clearTimeout(this.holdTimer);
    this.holdTimer = undefined;
    if (this.waitingTimer !== undefined) this.saveWaiting();
    this.unheard = new Map(this.view().rows.map((row) => [row.transferId, row]));
    for (const waiters of this.terminalWaiters.values()) waiters.forEach((resolve) => resolve());
    this.terminalWaiters.clear();
    this.goneCancelled.clear();
    this.locallyCancelled.clear();
    this.starting = null;
  }

  /**
   * The active computer connected, changed or went away. On a connected computer: send the
   * cancels it missed, then resume its transfers that wait for it (not the ones the person paused)
   * and those the network ended, then start what waits.
   */
  async computerChanged(): Promise<void> {
    const computer = this.deps.computer();
    if (!computer) return;
    this.release(computer.agentId);
    await this.sendMissedCancels(computer);
    const waiting = this.view().rows.filter(
      (row) => row.agentId === computer.agentId && (row.state === 'waiting-token' || brokeOff(row) || (row.state === 'paused' && !this.saved.pausedByPerson.includes(row.transferId))),
    );
    for (const row of waiting) await this.resumeWithinCap(row, 'resume');
    await this.startQueued();
  }

  /**
   * The app is on screen again. What the phone's system held back goes on at once: a phone that
   * slept stopped the timers here, and Android starts new transfers only for an app in front.
   */
  async cameToFront(): Promise<void> {
    this.refusalsOnScreen = 0;
    this.didNotFit = null;
    this.systemRetries.clear();
    await this.takeShared();
    await this.computerChanged();
  }

  // ---- phone to computer -------------------------------------------------------------------

  /** Queues each file for the active computer; each is offered and uploaded once a slot is free. */
  async send(files: readonly OutgoingFile[]): Promise<void> {
    if (files.length === 0) return;
    const computer = this.receiver();
    if (!computer) {
      // Not dropped: they wait with the files other apps shared, for Send once there is a computer.
      this.addShared(files.map((file) => ({ ...file, mimeType: null })));
      this.requireComputer();
      return;
    }
    this.enqueue(
      files.map((file) => ({
        kind: 'send',
        send: { sendId: this.newSendId(), agentId: computer.agentId, computerName: computer.name, file: { ...file, name: cleanFileName(file.name) } },
      })),
    );
    // The app may be ended right now, and nobody else knows of these files.
    if (this.waitingRead) this.saveWaiting();
    await this.askFirst();
    await this.startQueued();
  }

  /**
   * The computer files are sent to. The picker just sent AuthDeck to the background, so its link is
   * often still down: the files wait in the queue and start once it is back (computerChanged).
   */
  private receiver(): ChosenComputer | null {
    return this.deps.computer() ?? this.deps.chosenComputer();
  }

  private newSendId(): string {
    const some = () => Math.random().toString(36).slice(2, 10);
    return some() + some();
  }

  /** Asks for notifications the first time. A transfer runs with and without them. */
  private async askFirst(): Promise<void> {
    await this.deps.beforeTransfer().catch(() => undefined);
  }

  /** Cancel on a send waiting in the queue: it leaves without the computer hearing of it. */
  cancelQueuedSend(sendId: string): void {
    const send = this.view().queuedSends.find((queued) => queued.sendId === sendId);
    if (!this.takeOff(sendId)) return;
    this.settled(sendId);
    this.letGo([send?.file.uri]);
  }

  /** Cancel for everything that waits to start, either way. */
  async cancelWaiting(): Promise<void> {
    const sends = this.view().queuedSends;
    this.update({ queuedSends: [] });
    for (const { sendId } of sends) this.settled(sendId);
    this.letGo(sends.map(({ file }) => file.uri));
    await this.declineAll(this.view().queued.map((offer) => offer.offerId));
  }

  /** Offers one waiting file and starts the upload the computer accepts. */
  private async offerUpload(next: QueuedStart & { kind: 'send' }, computer: TransferComputer): Promise<void> {
    const { sendId, file } = next.send;
    const forgetsBefore = this.forgetsOf(computer.agentId);
    let reply: FileMethods['file.offer']['result'];
    try {
      // It may have changed while it waited, and the computer takes exactly the size it was told.
      reply = await this.deps.link.request('file.offer', { name: file.name, size: this.deps.sizeOf?.(file.uri, false) ?? file.size, requestId: sendId });
    } catch (err) {
      if (this.forgetsOf(computer.agentId) === forgetsBefore) this.notTaken(next, computer, err);
      return;
    }
    this.release(computer.agentId);
    if (this.forgetsOf(computer.agentId) !== forgetsBefore) return;
    if (isRefusal(reply)) {
      this.notMoved(next, { reason: noRoomThereReason(computer.name, reply.needed, reply.free), canRetry: true, noRoom: reply });
      return;
    }
    if (!this.handOver(next, reply.transferId)) {
      await this.cancelOnComputer([{ agentId: computer.agentId, transferId: reply.transferId }]);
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
      if (this.forgetsOf(computer.agentId) !== forgetsBefore) return;
      const isOtherSize = isNotAsOffered(err);
      const keepsChanging = isOtherSize && this.measured.has(sendId);
      const anew = isOtherSize && !keepsChanging ? this.measuredAnew(next, reply.size) : null;
      this.handing.delete(sendId);
      this.putBack(anew ?? next);
      if (!anew && !this.waitsForFront(computer, err)) {
        this.notMoved(next, { reason: (keepsChanging && freshStartWords('source_changed', computer.name)?.message) || errorText(err), canRetry: true });
      }
      // One the computer doesn't hear of ends there after 10 minutes. It is not told later: by then
      // the file may be on its way in that same transfer, which it gets again for its requestId.
      await this.deps.link.request('file.cancel', { transferId: reply.transferId }).catch(() => undefined);
      return;
    } finally {
      this.startingNative.delete(reply.transferId);
      this.handedOver(sendId);
    }
    this.refusalsOnScreen = 0;
    if (!(await this.stoppedAsForgotten(computer.agentId, forgetsBefore, reply.transferId))) this.settled(sendId);
  }

  /** The file as it is now, to be offered once more, or null when it has the size that was offered. */
  private measuredAnew({ send }: QueuedStart & { kind: 'send' }, offered: number): QueuedStart | null {
    const size = this.deps.sizeOf?.(send.file.uri, true) ?? offered;
    if (size === offered) return null;
    this.measured.add(send.sendId);
    return { kind: 'send', send: { ...send, file: { ...send.file, size } } };
  }

  // ---- what waits, and what can't be moved ---------------------------------------------------

  /** Adds files to the end of the queue. Those sent together are one batch; saved ones join the computer's open one. */
  private enqueue(starts: readonly QueuedStart[]): void {
    const { queued, queuedSends } = this.view();
    const batches = new Map<string, Batch>();
    for (const start of starts) {
      const direction = directionOf(start);
      const { agentId, computerName } = start.kind === 'pull' ? start.offer : start.send;
      const batchKey = `${direction} ${agentId}`;
      let batch = batches.get(batchKey) ?? (direction === 'download' ? this.batches.find((b) => b.direction === direction && b.computer.agentId === agentId) : undefined);
      if (!batch) this.batches.push((batch = { direction, computer: { agentId, name: computerName }, keys: new Set(), notMoved: [] }));
      batches.set(batchKey, batch);
      batch.keys.add(keyOf(start));
      this.queuedAt.set(keyOf(start), ++this.queueCount);
    }
    this.update({
      queued: [...queued, ...starts.flatMap((start) => (start.kind === 'pull' ? [start.offer] : []))],
      queuedSends: [...queuedSends, ...starts.flatMap((start) => (start.kind === 'send' ? [start.send] : []))],
    });
  }

  /** Takes a file off the queue; false when it is no longer in it, because it was cancelled or its computer forgotten. */
  private takeOff(key: string): boolean {
    const { queued, queuedSends } = this.view();
    const left = { queued: queued.filter((o) => o.offerId !== key), queuedSends: queuedSends.filter((q) => q.sendId !== key) };
    if (left.queued.length === queued.length && left.queuedSends.length === queuedSends.length) return false;
    this.update(left);
    return true;
  }

  /** Takes a file off the queue to give it to native as [transferId]; false when it is no longer in the queue. */
  private handOver(start: QueuedStart, transferId: string): boolean {
    this.handing.set(keyOf(start), { start, transferId });
    if (this.takeOff(keyOf(start))) return true;
    this.handing.delete(keyOf(start));
    return false;
  }

  private handedOver(key: string): void {
    if (this.handing.delete(key)) this.waitingChanged();
  }

  /** Puts a file back where it stood in the queue. */
  private putBack(start: QueuedStart): void {
    const { queued, queuedSends } = this.view();
    const order = (key: string) => this.queuedAt.get(key) ?? 0;
    if (start.kind === 'pull') this.update({ queued: [...queued, start.offer].sort((a, b) => order(a.offerId) - order(b.offerId)) });
    else this.update({ queuedSends: [...queuedSends, start.send].sort((a, b) => order(a.sendId) - order(b.sendId)) });
  }

  /** The computer didn't take a request for a waiting file: the file waits on, or can't be moved. */
  private notTaken(start: QueuedStart, computer: TransferComputer, err: unknown): void {
    if (isReasonToWait(err)) {
      this.holdAfter(computer.agentId, err);
      return;
    }
    const gone = start.kind === 'pull' && isGone(err);
    this.notMoved(start, { reason: gone ? goneWords('download', computer.name).message : errorText(err), canRetry: !gone });
  }

  /**
   * Android refused to start a transfer because the app is not on screen: it waits, and goes on when
   * the app is in front again. False when the reason is another, or it is refused on screen as well.
   */
  private waitsForFront(computer: TransferComputer, err: unknown): boolean {
    if (nativeCode(err) !== 'not_allowed') return false;
    if (this.deps.onScreen?.() && ++this.refusalsOnScreen >= MAX_REFUSALS_ON_SCREEN) return false;
    this.hold(computer.agentId, OFF_SCREEN_WAIT_MS);
    return true;
  }

  /** The file leaves the queue and stays in the list with the reason; its batch tells it. */
  private notMoved(start: QueuedStart, why: NotMoved): void {
    const key = keyOf(start);
    if (!this.takeOff(key)) return;
    const file = unsentFrom(start, why);
    this.update({ unsent: [...this.view().unsent, file] });
    this.batchOf(key)?.notMoved.push({ ...why, name: file.name, size: file.size });
    this.settled(key);
  }

  private batchOf(key: string): Batch | undefined {
    return this.batches.find((batch) => batch.keys.has(key));
  }

  /** A waiting file started, was cancelled or can't be moved; after its batch's last one, tell what didn't start. */
  private settled(key: string): void {
    this.queuedAt.delete(key);
    this.opened.delete(key);
    this.measured.delete(key);
    const batch = this.batchOf(key);
    if (!batch) return;
    batch.keys.delete(key);
    if (batch.keys.size > 0) return;
    this.batches.splice(this.batches.indexOf(batch), 1);
    this.tell(batch);
  }

  private tell({ direction, computer, notMoved }: Batch): void {
    const noRoom = notMoved.filter((file) => file.noRoom);
    const others = notMoved.filter((file) => !file.noRoom);
    if (noRoom.length > 0) this.deps.say({ tone: 'fail', ...(direction === 'upload' ? this.noRoomThere(computer, noRoom) : this.noRoomHere(noRoom)) });
    if (others.length > 0) this.deps.say({ tone: 'fail', ...((others.length === 1 && others[0]!.notice) || notMovedWords(direction, others)) });
  }

  private noRoomThere(computer: ChosenComputer, files: Batch['notMoved']): { title: string; detail: string } {
    const [first] = files;
    if (files.length === 1) return noRoomOnComputer(computer.name, first!.name, first!.noRoom!.needed, first!.noRoom!.free);
    // Each offer is checked alone, so the room they need together is their sizes plus one reserve.
    const free = Math.min(...files.map((file) => file.noRoom!.free));
    const needed = Math.max(...files.map((file) => file.noRoom!.needed));
    return noRoomForSeveral(computer.name, files.length, needed, free);
  }

  private noRoomHere(files: Batch['notMoved']): { title: string; detail: string } {
    if (files.length === 1) return noRoomOnPhone(files[0]!.name, files[0]!.noRoom!.needed);
    return noRoomOnPhoneForSeveral(files.length, files.reduce((sum, file) => sum + file.size, 0) + this.owedByOpenDownloads());
  }

  /** The one button for everything that could not be moved: it joins the queue again, and transfers that stopped on their way go on. */
  async tryAllAgain(): Promise<void> {
    const { unsent, rows } = this.view();
    this.didNotFit = null;
    this.update({ unsent: unsent.filter((file) => !file.canRetry) });
    this.enqueue(unsent.filter((file) => file.canRetry).map(startFrom));
    for (const row of rows.filter((r) => r.state === 'failed' && r.failure?.canRetry && !r.queued)) await this.tryRowAgain(row);
    await this.startQueued();
  }

  /** Remove on a file that could not be moved. An offer still waits on its computer, which hears that it isn't wanted. */
  async removeUnsent(key: string): Promise<void> {
    await this.dropUnsent(this.view().unsent.filter((file) => file.key === key));
  }

  /** Remove all, for files that could not be moved and transfers that stopped on their way. */
  async removeStopped(): Promise<void> {
    await this.dropUnsent(this.view().unsent);
    await this.removeRows(this.view().rows.filter((row) => row.state === 'failed'));
  }

  private async dropUnsent(files: readonly UnsentFile[]): Promise<void> {
    this.update({ unsent: this.view().unsent.filter((file) => !files.includes(file)) });
    this.letGo(files.map((file) => file.uri));
    const offers = files.filter((file) => file.direction === 'download' && file.canRetry);
    const cancels = offers.map((file) => this.cancelOf(file.agentId, file.key));
    offers.forEach((file) => this.opened.delete(file.key));
    await this.cancelOnComputer(cancels);
  }

  /** What the computer has to drop for an offer nobody wants any more: the transfer it became, if it did. */
  private cancelOf(agentId: string, offerId: string): Cancelled {
    const opened = this.opened.get(offerId);
    return opened ? { agentId, transferId: opened.transferId } : { agentId, offerId };
  }

  /** This computer is asked about no further file for the time it told, or a while. */
  private hold(agentId: string, toldMs?: number): void {
    this.holds.hold(agentId, this.now(), toldMs);
    this.isHeld(agentId);
  }

  /** The computer took no request, or nobody answered: its files wait, and the list says why if that goes on. */
  private holdAfter(agentId: string, err: unknown): void {
    this.hold(agentId, toldWait(err));
    if ((err as LinkFailure).code === 'rate_limited' && this.holds.refusals(agentId) >= REFUSALS_TO_QUOTE) this.update({ held: { agentId, words: errorText(err) } });
  }

  private release(agentId: string): void {
    this.holds.release(agentId);
    clearTimeout(this.holdTimer);
    this.holdTimer = undefined;
    if (this.view().held?.agentId === agentId) this.update({ held: null });
  }

  /**
   * The computer's files still wait; whoever finds that out sees to it that they go on. Android
   * stops timers while the app is in the background, so native's events look here as well.
   */
  private isHeld(agentId: string): boolean {
    const left = this.holds.msLeft(agentId, this.now());
    if (left === 0) return false;
    this.holdTimer ??= setTimeout(() => {
      this.holdTimer = undefined;
      this.startNextQueued();
    }, left);
    return true;
  }

  /** What waits changed. It is written by the clock where it can be, because timers stand still in the background. */
  private waitingChanged(): void {
    if (!this.waitingRead) return;
    if (Math.abs(this.now() - this.waitingSavedAt) >= SAVE_WAITING_EVERY_MS) this.saveWaiting();
    else this.waitingTimer ??= setTimeout(() => this.saveWaiting(), SAVE_WAITING_EVERY_MS);
  }

  private saveWaiting(): void {
    clearTimeout(this.waitingTimer);
    this.waitingTimer = undefined;
    this.waitingSavedAt = this.now();
    this.savedUpTo = this.queueCount;
    const { rows, queued, queuedSends, unsent } = this.view();
    const unnamed = <T extends { computerName: string }>({ computerName: _name, ...rest }: T) => rest;
    const handing = [...this.handing.values()];
    const waiting: SavedWaiting = {
      at: this.now(),
      sends: [
        ...handing.flatMap(({ start, transferId }) => (start.kind === 'send' ? [{ ...unnamed(start.send), transferId }] : [])),
        ...queuedSends.map(unnamed),
      ],
      saves: [...handing.flatMap(({ start, transferId }) => (start.kind === 'pull' ? [{ ...unnamed(start.offer), transferId }] : [])), ...queued.map(unnamed)],
      unsent: unsent.map(unnamed),
      underWay: rows.filter((row) => !isFinished(row)).map((row) => row.transferId),
    };
    this.waitingChain = this.waitingChain.then(() => this.deps.waiting?.save(waiting)).catch(() => undefined);
  }

  // ---- files another app shared --------------------------------------------------------------

  /** Files shared to AuthDeck since the last look; they wait in `shared` for the person's Send. */
  async takeShared(): Promise<void> {
    const items = await this.deps.native.takeSharedItems();
    if (items.length > 0) this.addShared(items);
  }

  async sendShared(): Promise<void> {
    const items = this.view().shared;
    if (!this.receiver()) {
      this.requireComputer();
      return;
    }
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
      if (this.view().incoming.filter((o) => o.agentId === incoming.agentId).length >= MAX_INCOMING_OFFERS) return;
      this.offers.add(offer.offerId);
      this.update({ incoming: [...this.view().incoming, incoming] });
      return;
    }
    this.offers.add(offer.offerId);
    this.autoSaved.push({ agentId: incoming.agentId, at: this.now(), size: incoming.size });
    this.enqueue([{ kind: 'pull', offer: incoming }]);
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
    await this.saveOffers(this.view().incoming.filter((o) => o.offerId === offerId));
  }

  /** Save all: the offers named, or every one that waits. */
  async saveAll(offerIds?: readonly string[]): Promise<void> {
    const saved = offerIds && new Set(offerIds);
    await this.saveOffers(this.view().incoming.filter((o) => saved?.has(o.offerId) ?? true));
  }

  private async saveOffers(offers: readonly IncomingOffer[]): Promise<void> {
    const connected = new Set([...new Set(offers.map((o) => o.agentId))].filter((agentId) => this.requireComputer(agentId)));
    const saved = new Set(offers.filter((o) => connected.has(o.agentId)));
    if (saved.size === 0) return;
    this.update({ incoming: this.view().incoming.filter((o) => !saved.has(o)) });
    this.enqueue([...saved].map((offer) => ({ kind: 'pull', offer })));
    await this.startQueued();
  }

  /**
   * Starts queued work of the connected computer while fewer than MAX_RUNNING_TRANSFERS run:
   * stopped transfers first (they are older), then saved offers and sends, oldest first. Each slot
   * is taken before the first await, so starts that run together never pass the cap. A file stays in
   * the queue until it has a row of its own, so whatever goes wrong before that costs it nothing.
   */
  private async startQueued(): Promise<void> {
    while (this.runningTransfers() < MAX_RUNNING_TRANSFERS) {
      const computer = this.deps.computer();
      if (!computer || this.isHeld(computer.agentId)) return;
      const resume = this.takeQueuedResume(computer);
      if (resume) {
        await this.resumeQueued(resume);
        continue;
      }
      const next = this.nextToStart(computer);
      if (!next) return;
      this.opening.add(keyOf(next));
      try {
        if (next.kind === 'pull') await this.pull(next, computer);
        else await this.offerUpload(next, computer);
      } finally {
        this.opening.delete(keyOf(next));
      }
    }
  }

  /** The connected computer's oldest saved offer or send that isn't being opened yet. */
  private nextToStart(computer: TransferComputer): QueuedStart | undefined {
    const offer = this.view().queued.find((o) => o.agentId === computer.agentId && !this.opening.has(o.offerId));
    const send = this.view().queuedSends.find((queued) => queued.agentId === computer.agentId && !this.opening.has(queued.sendId));
    const order = (key: string) => this.queuedAt.get(key) ?? 0;
    if (offer && (!send || order(offer.offerId) <= order(send.sendId))) return { kind: 'pull', offer };
    return send && { kind: 'send', send };
  }

  /** A queued resume got its slot; a queued Try again on an upload the computer forgot sends it afresh. */
  private async resumeQueued(resume: QueuedResume): Promise<void> {
    const resumed = await this.refreshAndResume(resume.transferId, resume.how, resume.retry);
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
    return this.opening.size + moving.length;
  }

  /** Resumes a stopped transfer, or queues it (its row shows `queued`) while MAX_RUNNING_TRANSFERS run or its computer's files wait. */
  private async resumeWithinCap(row: TransferRow, how: ResumeHow, retry = false): Promise<Resumed> {
    if (this.runningTransfers() >= MAX_RUNNING_TRANSFERS || (row.agentId && this.isHeld(row.agentId))) return this.queueResume({ transferId: row.transferId, how, retry });
    return this.refreshAndResume(row.transferId, how, retry);
  }

  private queueResume(entry: QueuedResume): 'queued' {
    if (!this.resumeQueue.some(({ transferId }) => transferId === entry.transferId)) this.resumeQueue.push(entry);
    this.patchRow(entry.transferId, { queued: true });
    return 'queued';
  }

  /** Starts the next queued transfer after a slot freed; failures there are told to the person. */
  private startNextQueued(): void {
    this.startQueued().catch((err: unknown) => this.deps.say({ tone: 'fail', title: "Couldn't start the next file", detail: errorText(err) }));
  }

  private async pull(next: QueuedStart & { kind: 'pull' }, computer: TransferComputer): Promise<void> {
    const { offer } = next;
    const forgetsBefore = this.forgetsOf(computer.agentId);
    await this.askFirst();
    // The computer counts a pulled file as taken: if the app ended now, nobody else would remember it.
    if (this.waitingRead && (this.queuedAt.get(offer.offerId) ?? 0) > this.savedUpTo) this.saveWaiting();
    await this.waitingChain;
    const noRoom = this.noRoomFor(offer);
    if (noRoom) {
      this.notMoved(next, { reason: noRoomHereReason(noRoom.needed), canRetry: true, noRoom });
      return;
    }
    let ticket: FileMethods['file.pull']['result'];
    try {
      ticket = await this.ticketFor(offer);
    } catch (err) {
      if (this.forgetsOf(computer.agentId) === forgetsBefore) this.notTaken(next, computer, err);
      return;
    }
    this.release(computer.agentId);
    if (this.forgetsOf(computer.agentId) !== forgetsBefore) return;
    if (!pullMatchesOffer(ticket, offer)) {
      const notice = swappedPullWords(offer.computerName, offer.name);
      this.notMoved(next, { reason: notice.detail, canRetry: false, notice });
      await this.cancelOnComputer([{ agentId: computer.agentId, transferId: ticket.transferId }]);
      return;
    }
    if (!this.handOver(next, ticket.transferId)) {
      await this.cancelOnComputer([{ agentId: computer.agentId, transferId: ticket.transferId }]);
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
      if (this.forgetsOf(computer.agentId) !== forgetsBefore) return;
      this.handing.delete(offer.offerId);
      this.putBack(next);
      if (this.waitsForFront(computer, err)) {
        this.opened.set(offer.offerId, ticket);
        return;
      }
      const isFull = nativeCode(err) === 'insufficient_space';
      const needed = offer.size + this.owedByOpenDownloads();
      if (isFull) this.didNotFit = needed;
      const why = { reason: isFull ? noRoomHereReason(needed) : errorText(err), noRoom: isFull ? { needed, free: 0 } : undefined };
      if (this.view().unsent.filter((file) => this.opened.has(file.key)).length < MAX_KEPT_OPEN) {
        this.notMoved(next, { ...why, canRetry: true });
        this.opened.set(offer.offerId, ticket);
        return;
      }
      this.notMoved(next, { ...why, reason: `${why.reason} ${goneWords('download', computer.name).message}`, canRetry: false });
      await this.cancelOnComputer([{ agentId: computer.agentId, transferId: ticket.transferId }]);
      return;
    } finally {
      this.startingNative.delete(ticket.transferId);
      this.handedOver(offer.offerId);
    }
    this.refusalsOnScreen = 0;
    if (!(await this.stoppedAsForgotten(computer.agentId, forgetsBefore, ticket.transferId))) this.settled(offer.offerId);
  }

  /** The way into a saved offer's file: a pull, or a fresh token for one that was pulled and could not start then. */
  private async ticketFor(offer: IncomingOffer): Promise<FileMethods['file.pull']['result']> {
    const opened = this.opened.get(offer.offerId);
    if (!opened) return this.deps.link.request('file.pull', { offerId: offer.offerId });
    return { ...opened, ...(await this.deps.link.request('file.token', { transferId: opened.transferId })) };
  }

  /**
   * What a saved offer lacks in room on this phone, or null. Seen before the pull, which uses the
   * offer up: until then the file can still be had once there is room. Native looks again itself.
   */
  private noRoomFor(offer: IncomingOffer): { needed: number; free: number } | null {
    const free = this.deps.roomHere?.() ?? null;
    const needed = offer.size + this.owedByOpenDownloads();
    const fits = free === null ? this.didNotFit === null || needed < this.didNotFit : needed <= free;
    return fits ? null : { needed, free: free ?? 0 };
  }

  private owedByOpenDownloads(exceptId?: string): number {
    return this.view()
      .rows.filter((row) => isOpenDownload(row) && row.transferId !== exceptId)
      .reduce((sum, row) => sum + owed(row), 0);
  }

  /** Decline on an offer waiting for the person, or Cancel on one waiting in the queue. */
  async decline(offerId: string): Promise<void> {
    await this.declineAll([offerId]);
  }

  /** Declines offers together; a computer that can't be reached hears of it once it is back. */
  async declineAll(offerIds: readonly string[]): Promise<void> {
    const { incoming, queued } = this.view();
    const declined = new Set(offerIds);
    const offers = [...incoming, ...queued].filter((o) => declined.has(o.offerId));
    const cancels = offers.map(({ agentId, offerId }) => this.cancelOf(agentId, offerId));
    this.update({ incoming: incoming.filter((o) => !declined.has(o.offerId)), queued: queued.filter((o) => !declined.has(o.offerId)) });
    offers.forEach((o) => this.settled(o.offerId));
    await this.cancelOnComputer(cancels);
  }

  async setAutoSave(agentId: string, on: boolean): Promise<void> {
    const others = this.saved.autoSave.filter((id) => id !== agentId);
    await this.write({ ...this.saved, autoSave: on ? [...others, agentId] : others });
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
    await this.cancelOnComputer([{ agentId: row.agentId, transferId }]);
  }

  /** Tells the computer to drop what was cancelled now, or remembers to tell it on reconnect. */
  private async cancelOnComputer(cancels: readonly Cancelled[]): Promise<void> {
    const missed = (await this.sendCancels(cancels)).filter((c) => !this.saved.cancels.some((known) => isSameCancel(known, c)));
    if (missed.length > 0) await this.persist({ ...this.saved, cancels: [...this.saved.cancels, ...missed] });
  }

  /** Sends cancels one after the other and returns those their computer didn't hear. */
  private async sendCancels(cancels: readonly Cancelled[]): Promise<Cancelled[]> {
    const missed: Cancelled[] = [];
    let isAnswering = true;
    for (const cancel of cancels) {
      const { agentId, ...what } = cancel;
      if (isAnswering && this.deps.computer()?.agentId === agentId) {
        try {
          await this.deps.link.request('file.cancel', what);
          continue;
        } catch (err) {
          if (isGone(err)) continue;
          // One that nobody answers is enough: a thousand of them would take hours to run out of time.
          if (isReasonToWait(err)) isAnswering = false;
        }
      }
      missed.push(cancel);
    }
    return missed;
  }

  /** Try again on a failed transfer: resume where it stopped, or send an upload afresh if the computer forgot it. */
  async retry(transferId: string): Promise<void> {
    const row = this.row(transferId);
    if (!row?.agentId || !this.requireComputer(row.agentId)) return;
    const resumed = await this.tryRowAgain(row);
    if (resumed === 'later') this.deps.say({ tone: 'fail', title: `Couldn't reach ${this.nameFor(row)}`, detail: 'Try again in a moment.' });
  }

  private async tryRowAgain(row: TransferRow): Promise<Resumed> {
    if (row.failedBy === 'source_changed' && row.agentId && this.sourceOf(row)) {
      // Half of the old file and half of the new one is neither: what the computer has of it goes.
      await this.cancelOnComputer([{ agentId: row.agentId, transferId: row.transferId }]);
      await this.retryGone(row);
      return 'ok';
    }
    if (this.deps.computer()?.agentId !== row.agentId) return this.queueResume({ transferId: row.transferId, how: 'resume', retry: true });
    const resumed = await this.resumeWithinCap(row, 'resume', true);
    if (resumed === 'gone') await this.retryGone(row);
    return resumed;
  }

  /** What an upload reads, while the phone knows it. */
  private sourceOf(row: TransferRow): string | undefined {
    return row.direction === 'upload' ? this.saved.owners[row.transferId]?.sourceUri : undefined;
  }

  /** Try again found the transfer gone on the computer: an upload is sent afresh, a download can't be. */
  private async retryGone(row: TransferRow): Promise<void> {
    const source = this.sourceOf(row);
    if (!source || !row.agentId) {
      this.patchRow(row.transferId, { state: 'failed', failure: goneWords(row.direction, this.nameFor(row)) });
      return;
    }
    // Tapped twice it is still one file: its row stays until native has let go of the old transfer.
    if (this.sentAfresh.has(row.transferId)) return;
    this.sentAfresh.add(row.transferId);
    const send = { sendId: this.newSendId(), agentId: row.agentId, computerName: this.nameFor(row), file: { uri: source, name: row.name, size: row.size } };
    this.enqueue([{ kind: 'send', send }]);
    try {
      await this.removeAll([row.transferId]);
    } finally {
      await this.startQueued();
    }
  }

  /** Drops a finished, failed or cancelled transfer from the list. */
  async remove(transferId: string): Promise<void> {
    await this.removeRows(this.view().rows.filter((row) => row.transferId === transferId));
  }

  /** Clear finished: what arrived and what was cancelled. A file that stopped on its way is the person's to try again or remove. */
  async clearFinished(): Promise<void> {
    await this.removeRows(this.view().rows.filter(isOver));
  }

  /** The computer keeps a transfer that stopped open, for a phone that comes back to it: it hears that none will. */
  private async removeRows(rows: readonly TransferRow[]): Promise<void> {
    const open = rows.flatMap(({ state, failedBy, agentId, transferId }) => (state === 'failed' && failedBy !== 'transfer_unknown' && agentId ? [{ agentId, transferId }] : []));
    const sources = rows.map((row) => this.sourceOf(row));
    await this.removeAll(rows.map((row) => row.transferId));
    this.letGo(sources);
    await this.cancelOnComputer(open);
  }

  /** Drops ended transfers from native and from the list, in one write. One that native won't let go stays, and is told. */
  private async removeAll(transferIds: readonly string[]): Promise<void> {
    const removed: string[] = [];
    let kept: unknown;
    for (const transferId of transferIds) {
      this.unqueueResume(transferId);
      this.clearSystemRetryTimer(transferId);
      try {
        await this.forgetSettled(transferId);
        removed.push(transferId);
      } catch (err) {
        kept ??= err;
        continue;
      }
      this.goneCancelled.delete(transferId);
      this.locallyCancelled.delete(transferId);
    }
    await this.dropLocalTransfers(removed);
    if (kept !== undefined) throw kept;
  }

  /** Keeps the newest KEPT_FINISHED that are done or cancelled. Failed ones stay: they are the person's to try again. */
  private async forgetOldest(): Promise<void> {
    const over = this.view().rows.filter(isOver).slice(KEPT_FINISHED);
    // More files arrive while this runs, and each of them asks for it again.
    if (this.isForgettingOldest || over.length < FORGET_STEP) return;
    this.isForgettingOldest = true;
    await this.removeAll(over.map((row) => row.transferId)).catch(() => undefined);
    this.isForgettingOldest = false;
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
    const sources = [...dropped].map((transferId) => this.saved.owners[transferId]?.sourceUri);
    const owners = Object.fromEntries(Object.entries(this.saved.owners).filter(([transferId]) => !dropped.has(transferId)));
    await this.persist({
      owners,
      pausedByPerson: this.saved.pausedByPerson.filter((id) => !dropped.has(id)),
      autoSave: this.saved.autoSave.filter((id) => id !== agentId),
      cancels: this.saved.cancels.filter((c) => c.agentId !== agentId),
    });
    this.autoSaved = this.autoSaved.filter((taken) => taken.agentId !== agentId);
    this.resumeQueue = this.resumeQueue.filter((entry) => !dropped.has(entry.transferId));
    this.release(agentId);
    const { rows, incoming, queued, queuedSends, unsent } = this.view();
    for (const batch of this.batches.filter((b) => b.computer.agentId === agentId)) this.batches.splice(this.batches.indexOf(batch), 1);
    for (const [key, { start }] of this.handing) if ((start.kind === 'pull' ? start.offer : start.send).agentId === agentId) this.handing.delete(key);
    const offerIds = [...queued, ...incoming].filter((o) => o.agentId === agentId).map((o) => o.offerId);
    const keys = [...queuedSends.filter((q) => q.agentId === agentId).map((q) => q.sendId), ...unsent.filter((file) => file.agentId === agentId).map((file) => file.key)];
    for (const key of [...offerIds, ...keys]) {
      this.queuedAt.delete(key);
      this.offers.delete(key);
      this.opened.delete(key);
    }
    this.update({
      rows: rows.filter((row) => !dropped.has(row.transferId)),
      incoming: incoming.filter((o) => o.agentId !== agentId),
      queued: queued.filter((o) => o.agentId !== agentId),
      queuedSends: queuedSends.filter((queued) => queued.agentId !== agentId),
      unsent: unsent.filter((file) => file.agentId !== agentId),
      autoSave: this.saved.autoSave,
    });
    this.letGo([...sources, ...queuedSends.filter((queued) => queued.agentId === agentId).map((queued) => queued.file.uri), ...unsent.filter((file) => file.agentId === agentId).map((file) => file.uri)]);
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
    this.watchForStandstill(e.transferId);
    // In the background this may be the only thing that moves: see isHeld.
    if (this.holds.any) this.startNextQueued();
  }

  /** Native reports only what moves, so a speed would stay on the row for as long as the connection hangs. */
  private watchForStandstill(transferId: string): void {
    clearTimeout(this.standstillTimers.get(transferId));
    const timer = setTimeout(() => {
      this.standstillTimers.delete(transferId);
      if (this.row(transferId)?.bytesPerSecond) this.patchRow(transferId, { bytesPerSecond: 0 });
    }, STANDSTILL_MS);
    this.standstillTimers.set(transferId, timer);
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
    this.retryAfterPause(e.transferId);
  }

  private cancelled(transferId: string): void {
    const wasGone = this.goneCancelled.delete(transferId);
    const wasLocal = this.locallyCancelled.delete(transferId);
    this.unqueueResume(transferId);
    this.clearSystemRetryTimer(transferId);
    if (!wasGone) {
      this.patchRow(transferId, { state: 'cancelled', bytesPerSecond: 0 });
      this.letGo([this.saved.owners[transferId]?.sourceUri]);
    }
    const agentId = this.row(transferId)?.agentId ?? this.saved.owners[transferId]?.agentId ?? null;
    // A stop tapped on the Android notification cancels native directly; tell the computer too.
    if (!wasLocal && !wasGone && agentId) {
      void this.cancelOnComputer([{ agentId, transferId }]).catch(() => undefined);
    }
    this.notifyTerminal(transferId);
  }

  private clearSystemRetryTimer(transferId: string): void {
    const timer = this.systemRetryTimers.get(transferId);
    if (timer === undefined) return;
    clearTimeout(timer);
    this.systemRetryTimers.delete(transferId);
  }

  /** Resumes a transfer the system paused, or whose way broke, after the next wait in SYSTEM_PAUSE_RETRY_MS; none once they run out. */
  private retryAfterPause(transferId: string): void {
    const tries = this.systemRetries.get(transferId) ?? 0;
    const wait = SYSTEM_PAUSE_RETRY_MS[tries];
    if (wait === undefined || this.systemRetryTimers.has(transferId)) return;
    this.systemRetries.set(transferId, tries + 1);
    const timer = setTimeout(() => {
      this.systemRetryTimers.delete(transferId);
      this.resumeStopped(transferId).catch((err: unknown) =>
        this.deps.say({ tone: 'fail', title: "Couldn't resume a paused file", detail: errorText(err) }),
      );
    }, wait);
    this.systemRetryTimers.set(transferId, timer);
  }

  /**
   * Resumes the transfer if it still waits on the system or a token, or stands where its way broke, and its
   * computer is connected. Offline, it stays: computerChanged resumes it when the link is back.
   */
  private async resumeStopped(transferId: string): Promise<void> {
    const row = this.row(transferId);
    if (!row || !(row.state === 'paused' || row.state === 'waiting-token' || brokeOff(row)) || row.pauseReason === 'person' || this.saved.pausedByPerson.includes(transferId)) return;
    if (this.deps.computer()?.agentId !== row.agentId) return;
    await this.resumeWithinCap(row, row.state === 'waiting-token' ? 'provide' : 'resume');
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
    this.letGo([this.saved.owners[e.transferId]?.sourceUri]);
    this.notifyTerminal(e.transferId);
    void this.forgetOldest();
  }

  /** Files that arrived, or that the person gave up on. One that is still sent some other way stays. */
  private letGo(uris: readonly (string | undefined)[]): void {
    const { queuedSends, unsent, rows } = this.view();
    const isNeeded = (uri: string) =>
      queuedSends.some(({ file }) => file.uri === uri) || unsent.some((file) => file.uri === uri) || rows.some((row) => !isOver(row) && this.sourceOf(row) === uri);
    const files = uris.flatMap((uri) => (uri === undefined || isNeeded(uri) ? [] : [{ uri }]));
    if (files.length > 0) this.deps.letGo?.(files);
  }

  private failed(transferId: string, code: TransferErrorCode): void {
    this.clearSystemRetryTimer(transferId);
    this.goneCancelled.delete(transferId);
    this.locallyCancelled.delete(transferId);
    const row = this.row(transferId);
    if (row) {
      const failure = this.failureFor(code, row);
      this.patchRow(transferId, { state: 'failed', bytesPerSecond: 0, failure, failedBy: code });
      // The link may never have noticed, and then no new connection sets it going again.
      if (NETWORK_CODES.has(code)) this.retryAfterPause(transferId);
      if (isNoRoomHere(code, row)) this.deps.say({ tone: 'fail', ...noRoomOnPhone(row.name, this.roomNeeded(row)) });
    }
    this.notifyTerminal(transferId);
  }

  private failureFor(code: TransferErrorCode, row: TransferRow): FailureWords {
    if (!isNoRoomHere(code, row)) return (this.sourceOf(row) && freshStartWords(code, this.nameFor(row))) || failureWords(code, row.direction, this.nameFor(row));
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
   * when the computer no longer has the transfer, and 'queued' when it has to wait its turn.
   */
  private async refreshAndResume(transferId: string, how: ResumeHow, retry = false): Promise<Resumed> {
    if (this.resuming.has(transferId)) return 'later';
    const computer = this.deps.computer();
    if (!computer) return 'later';
    this.unqueueResume(transferId);
    this.resuming.add(transferId);
    try {
      const ticket: FileTicket = await this.deps.link.request('file.token', { transferId });
      this.release(computer.agentId);
      const endpoint: AgentEndpoint = { host: computer.host, port: ticket.port, spkiSha256: ticket.spkiSha256 };
      if (how === 'provide') await this.deps.native.provideToken(transferId, ticket.token, endpoint);
      else await this.deps.native.resume(transferId, ticket.token, endpoint);
      this.goneCancelled.delete(transferId);
      this.locallyCancelled.delete(transferId);
      // Running from here, so the slot stays taken until native says otherwise.
      this.patchRow(transferId, { state: 'running', failure: undefined, failedBy: undefined });
      return 'ok';
    } catch (err) {
      if (isGone(err)) {
        this.goneCancelled.add(transferId);
        this.locallyCancelled.add(transferId);
        await this.deps.native.cancel(transferId).catch(() => undefined);
        const row = this.row(transferId);
        if (row) this.patchRow(transferId, { state: 'failed', bytesPerSecond: 0, failure: this.failureFor('transfer_unknown', row), failedBy: 'transfer_unknown' });
        const owner = this.saved.owners[transferId];
        if (owner) this.own(transferId, { ...owner, gone: true });
        return 'gone';
      }
      if (isReasonToWait(err)) {
        this.holdAfter(computer.agentId, err);
        return this.queueResume({ transferId, how, retry });
      }
      // The phone would not start it, or the computer had a fault: it keeps waiting and is tried again after a while.
      this.retryAfterPause(transferId);
      return 'later';
    } finally {
      this.resuming.delete(transferId);
    }
  }

  private async sendMissedCancels(computer: TransferComputer): Promise<void> {
    const mine = this.saved.cancels.filter((c) => c.agentId === computer.agentId);
    if (mine.length === 0) return;
    const missed = await this.sendCancels(mine);
    await this.persist({ ...this.saved, cancels: this.saved.cancels.filter((c) => !mine.includes(c) || missed.includes(c)) });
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
    if (patch.queued ?? patch.queuedSends ?? patch.unsent) this.waitingChanged();
  }

  private putRow(row: TransferRow): void {
    this.update({ rows: [row, ...this.view().rows.filter((r) => r.transferId !== row.transferId)] });
  }

  private patchRow(transferId: string, patch: Partial<TransferRow>): void {
    if (!this.row(transferId)) return;
    this.update({ rows: this.view().rows.map((row) => (row.transferId === transferId ? patched(row, patch) : row)) });
  }

  private rowFrom(record: TransferRecord): TransferRow {
    const { agentId = null, gone = false } = this.saved.owners[record.transferId] ?? {};
    const isGivenUp = gone && record.state === 'cancelled';
    const error = isGivenUp ? 'transfer_unknown' : record.error;
    const row: TransferRow = {
      transferId: record.transferId,
      agentId,
      direction: record.direction,
      name: cleanFileName(record.name),
      size: record.size,
      bytesDone: record.bytesDone,
      bytesPerSecond: 0,
      state: isGivenUp ? 'failed' : record.state,
      savedUri: record.savedUri,
    };
    if (row.state === 'failed' && error) {
      row.failure = this.failureFor(error, row);
      row.failedBy = error;
    }
    return row;
  }

  private own(transferId: string, owner: SavedTransfers['owners'][string]): void {
    void this.persist({ ...this.saved, owners: { ...this.saved.owners, [transferId]: owner } }).catch(() => undefined);
  }

  /** Removes a transfer's local row and saved ownership/pause entries. */
  private async dropLocalTransfer(transferId: string): Promise<void> {
    await this.dropLocalTransfers([transferId]);
  }

  private async dropLocalTransfers(transferIds: readonly string[]): Promise<void> {
    const dropped = new Set(transferIds);
    if (transferIds.some((id) => id in this.saved.owners || this.saved.pausedByPerson.includes(id))) {
      const owners = Object.fromEntries(Object.entries(this.saved.owners).filter(([id]) => !dropped.has(id)));
      await this.persist({ ...this.saved, owners, pausedByPerson: this.saved.pausedByPerson.filter((id) => !dropped.has(id)) });
    }
    this.update({ rows: this.view().rows.filter((row) => !dropped.has(row.transferId)) });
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
    const forget = () =>
      this.deps.native.forget(transferId).catch((err: unknown) => {
        if (!isForgotten(err)) throw err;
      });
    try {
      await forget();
    } catch (err) {
      if (!isStillStopping(err)) throw err;
      await active.untilSettled(FORGET_SETTLE_TIMEOUT_MS);
      await forget();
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

  /** Keeps what the transfers need after a restart. A phone too full for that still moves its files. */
  private persist(next: SavedTransfers): Promise<void> {
    return this.write(next).catch(() => undefined);
  }

  /** Serializes storage writes and coalesces concurrent updates to always commit the latest state. */
  private write(next: SavedTransfers): Promise<void> {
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
