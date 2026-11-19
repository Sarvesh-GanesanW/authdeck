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
import { type FailureWords, failureWords, goneWords, noRoomForSeveral, noRoomOnComputer, noRoomOnPhone } from './words';

/** Parallel connections per transfer: the spike's choice for Wi-Fi (docs/file-transfer.md, decision 5). */
export const TRANSFER_CONNECTIONS = 4;

const GIB = 1024 ** 3;

/**
 * Downloads running at once. Saved offers, and stopped downloads being resumed or tried again, wait
 * in the queue past this. Only concurrency: storage is guarded by native's space check, which
 * counts what every open download (running, paused or waiting) still owes.
 */
export const MAX_RUNNING_DOWNLOADS = 3;
/** With auto-save on, a file bigger than this is asked about (the Incoming sheet), not saved silently. */
export const AUTO_SAVE_MAX_FILE_BYTES = 4 * GIB;
/** With auto-save on, a computer may send this much without asking within AUTO_SAVE_WINDOW_MS. */
export const AUTO_SAVE_MAX_WINDOW_BYTES = 8 * GIB;
export const AUTO_SAVE_WINDOW_MS = 10 * 60 * 1000;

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
  /** Resume or Try again is waiting for a free download slot. */
  queued?: boolean;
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

export interface TransferView {
  /** Newest first. */
  rows: TransferRow[];
  incoming: IncomingOffer[];
  /** Offers the person saved (or auto-save took) that wait for a free download slot, oldest first. */
  queued: IncomingOffer[];
  /** Files another app shared to AuthDeck, waiting for Send or Cancel. */
  shared: SharedItem[];
  /** Computers whose files are saved without asking. */
  autoSave: string[];
}

export const EMPTY_VIEW: TransferView = { rows: [], incoming: [], queued: [], shared: [], autoSave: [] };

const FINISHED: ReadonlySet<TransferState> = new Set(['done', 'failed', 'cancelled']);

export const isFinished = (row: TransferRow): boolean => FINISHED.has(row.state);

/** The computer answered that a transfer or offer no longer exists there. */
const isGone = (err: unknown): boolean => (err as LinkFailure | null)?.code === 'not_found';

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The native module rejected with this TransferError code. */
const nativeCode = (err: unknown): string | undefined => (err as { code?: unknown } | null)?.code as string | undefined;

const isOpenDownload = (row: TransferRow): boolean => row.direction === 'download' && !isFinished(row);

/** Bytes an open download still has to write. */
const owed = (row: TransferRow): number => Math.max(0, row.size - row.bytesDone);

/** A download stopped because this phone has no room (an upload's `insufficient_space` is the computer's). */
const isNoRoomHere = (code: TransferErrorCode, row: TransferRow): boolean => row.direction === 'download' && (code === 'insufficient_space' || code === 'disk_full');

/** `provide` for a transfer native runs and waits on for a token, `resume` for a stopped one. */
type ResumeHow = 'provide' | 'resume';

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
  /** `file.pull`s asked and not yet handed to native: they hold a download slot. */
  private pulling = 0;
  /** Stopped downloads waiting for a slot to resume, oldest first; their rows show `queued`. */
  private resumeQueue: { transferId: string; how: ResumeHow }[] = [];
  /** What auto-save took from each computer lately, for AUTO_SAVE_MAX_WINDOW_BYTES. */
  private autoSaved: { agentId: string; at: number; size: number }[] = [];
  /** Bumped each time a computer is forgotten, so a pull or offer under way for it stops. */
  private readonly forgets = new Map<string, number>();

  constructor(private readonly deps: TransferDeps) {}

  /** Loads saved state and native's transfers, listens to native, and picks up shared files. */
  start(): Promise<void> {
    this.starting ??= this.load();
    return this.starting;
  }

  private async load(): Promise<void> {
    this.listen();
    this.saved = { ...EMPTY_SAVED, ...(await this.deps.storage.load()) };
    this.update({ autoSave: this.saved.autoSave });
    const records = await this.deps.native.listTransfers();
    this.update({ rows: records.sort((a, b) => b.updatedAt - a.updatedAt).map((record) => this.rowFrom(record)) });
    await this.takeShared();
    await this.computerChanged();
  }

  stop(): void {
    this.unsubscribers.forEach((off) => off());
    this.unsubscribers = [];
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

  /** Offers each file to the active computer and starts the uploads it accepts. */
  async send(files: readonly OutgoingFile[]): Promise<void> {
    if (files.length === 0) return;
    const computer = this.requireComputer();
    if (!computer) return;
    await this.deps.beforeTransfer();
    const forgetsBefore = this.forgetsOf(computer.agentId);
    const noRoom: { name: string; needed: number; free: number }[] = [];
    for (const file of files) {
      try {
        const reply = await this.deps.link.request('file.offer', { name: file.name, size: file.size });
        if (this.forgetsOf(computer.agentId) !== forgetsBefore) return;
        if (isRefusal(reply)) {
          noRoom.push({ name: file.name, needed: reply.needed, free: reply.free });
          continue;
        }
        await this.deps.native.startUpload({
          host: computer.host,
          port: reply.port,
          spkiSha256: reply.spkiSha256,
          transferId: reply.transferId,
          token: reply.token,
          chunkSize: reply.chunkSize,
          connections: TRANSFER_CONNECTIONS,
          sourceUri: file.uri,
          name: reply.name,
          size: reply.size,
        });
        if (await this.stoppedAsForgotten(computer.agentId, forgetsBefore, reply.transferId)) return;
        this.own(reply.transferId, { agentId: computer.agentId, sourceUri: file.uri });
        this.putRow({ transferId: reply.transferId, agentId: computer.agentId, direction: 'upload', name: reply.name, size: reply.size, bytesDone: 0, bytesPerSecond: 0, state: 'running' });
      } catch (err) {
        this.deps.say({ tone: 'fail', title: `Couldn't send ${file.name}`, detail: errorText(err) });
      }
    }
    this.sayNoRoom(computer, noRoom);
  }

  private sayNoRoom(computer: TransferComputer, noRoom: { name: string; needed: number; free: number }[]): void {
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
    this.update({ shared: [] });
  }

  private addShared(items: SharedItem[]): void {
    const known = new Set(this.view().shared.map((item) => item.uri));
    this.update({ shared: [...this.view().shared, ...items.filter((item) => !known.has(item.uri))] });
  }

  // ---- computer to phone ---------------------------------------------------------------------

  /**
   * A computer offered a file (`file.offered`, sent again on every sign-in until answered). With
   * auto-save on it is queued without asking, unless it is too big for that (AUTO_SAVE_MAX_*).
   */
  async offered(offer: { offerId: string; name: string; size: number }): Promise<void> {
    const computer = this.deps.computer();
    if (!computer || this.offers.has(offer.offerId)) return;
    this.offers.add(offer.offerId);
    const incoming: IncomingOffer = { ...offer, agentId: computer.agentId, computerName: computer.name };
    if (!this.autoSaveTakes(incoming)) {
      this.update({ incoming: [...this.view().incoming, incoming] });
      return;
    }
    this.autoSaved.push({ agentId: incoming.agentId, at: this.now(), size: incoming.size });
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
    this.update({ incoming: this.view().incoming.filter((o) => o.offerId !== offerId), queued: [...this.view().queued, offer] });
    await this.startQueued();
  }

  async saveAll(): Promise<void> {
    for (const offer of this.view().incoming) await this.save(offer.offerId);
  }

  /**
   * Starts queued work of the connected computer while fewer than MAX_RUNNING_DOWNLOADS run:
   * stopped downloads first (they are older), then saved offers. Each slot is taken before the
   * first await, so saves and resumes that run together never pass the cap.
   */
  private async startQueued(): Promise<void> {
    while (this.runningDownloads() < MAX_RUNNING_DOWNLOADS) {
      const computer = this.deps.computer();
      if (!computer) return;
      const resume = this.takeQueuedResume(computer);
      if (resume) {
        await this.refreshAndResume(resume.transferId, resume.how);
        continue;
      }
      const next = this.view().queued.find((o) => o.agentId === computer.agentId);
      if (!next) return;
      this.update({ queued: this.view().queued.filter((o) => o.offerId !== next.offerId) });
      this.pulling++;
      try {
        await this.pull(next, computer);
      } finally {
        this.pulling--;
      }
    }
  }

  /** The oldest queued resume of the connected computer whose row still waits; drops stale ones. */
  private takeQueuedResume(computer: TransferComputer): { transferId: string; how: ResumeHow } | undefined {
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
   * Downloads moving now: the connected computer's running ones, ones being resumed, and pulls
   * under way. Paused, waiting and offline computers' downloads leave their slot free.
   */
  private runningDownloads(): number {
    const connected = this.deps.computer()?.agentId;
    const moving = this.view().rows.filter((row) => row.direction === 'download' && ((row.state === 'running' && row.agentId === connected) || this.resuming.has(row.transferId)));
    return this.pulling + moving.length;
  }

  /**
   * Resumes a stopped transfer; a download waits in the queue (its row shows `queued`) while
   * MAX_RUNNING_DOWNLOADS run. Uploads are not capped.
   */
  private async resumeWithinCap(row: TransferRow, how: ResumeHow): Promise<'ok' | 'gone' | 'later' | 'queued'> {
    if (row.direction === 'download' && this.runningDownloads() >= MAX_RUNNING_DOWNLOADS) {
      if (!this.resumeQueue.some((entry) => entry.transferId === row.transferId)) this.resumeQueue.push({ transferId: row.transferId, how });
      this.patchRow(row.transferId, { queued: true });
      return 'queued';
    }
    return this.refreshAndResume(row.transferId, how);
  }

  /** Starts the next queued download after a slot freed; failures there are told to the person. */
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
      this.deps.say({ tone: 'fail', title: `Couldn't save ${offer.name}`, detail: isGone(err) ? goneWords('download', offer.computerName).message : errorText(err) });
      return;
    }
    if (this.forgetsOf(computer.agentId) !== forgetsBefore) return;
    try {
      await this.deps.native.startDownload({
        host: computer.host,
        port: ticket.port,
        spkiSha256: ticket.spkiSha256,
        transferId: ticket.transferId,
        token: ticket.token,
        chunkSize: ticket.chunkSize,
        connections: TRANSFER_CONNECTIONS,
        name: ticket.name,
        size: ticket.size,
      });
    } catch (err) {
      await this.downloadDidNotStart(offer, ticket, err);
      return;
    }
    if (await this.stoppedAsForgotten(computer.agentId, forgetsBefore, ticket.transferId)) return;
    this.own(ticket.transferId, { agentId: computer.agentId });
    this.putRow({ transferId: ticket.transferId, agentId: computer.agentId, direction: 'download', name: ticket.name, size: ticket.size, bytesDone: 0, bytesPerSecond: 0, state: 'running' });
  }

  /** Native refused the download: say why, and let the computer drop the transfer it opened. */
  private async downloadDidNotStart(offer: IncomingOffer, ticket: FileMethods['file.pull']['result'], err: unknown): Promise<void> {
    const words =
      nativeCode(err) === 'insufficient_space' ? noRoomOnPhone(ticket.name, ticket.size + this.owedByOpenDownloads()) : { title: `Couldn't save ${offer.name}`, detail: errorText(err) };
    this.deps.say({ tone: 'fail', ...words });
    await this.deps.link.request('file.cancel', { transferId: ticket.transferId }).catch(() => undefined); // it times out there otherwise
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
    await this.deps.native.cancel(transferId);
    if (!row?.agentId) return;
    const computer = this.deps.computer();
    if (computer?.agentId === row.agentId) {
      try {
        await this.deps.link.request('file.cancel', { transferId });
        return;
      } catch (err) {
        if (isGone(err)) return;
      }
    }
    await this.persist({ ...this.saved, cancels: [...this.saved.cancels, { agentId: row.agentId, transferId }] });
  }

  /** Try again on a failed transfer: resume where it stopped, or send an upload afresh if the computer forgot it. */
  async retry(transferId: string): Promise<void> {
    const row = this.row(transferId);
    if (!row?.agentId || !this.requireComputer(row.agentId)) return;
    const resumed = await this.resumeWithinCap(row, 'resume');
    if (resumed === 'later') this.deps.say({ tone: 'fail', title: `Couldn't reach ${this.nameFor(row)}`, detail: 'Try again in a moment.' });
    if (resumed !== 'gone') return;
    const source = this.saved.owners[transferId]?.sourceUri;
    if (row.direction !== 'upload' || !source) {
      this.patchRow(transferId, { state: 'failed', failure: goneWords(row.direction, this.deps.computerName(row.agentId)) });
      return;
    }
    await this.remove(transferId);
    await this.send([{ uri: source, name: row.name, size: row.size }]);
  }

  /** Drops a finished, failed or cancelled transfer from the list. */
  async remove(transferId: string): Promise<void> {
    this.unqueueResume(transferId);
    await this.deps.native.forget(transferId);
    const { [transferId]: _dropped, ...owners } = this.saved.owners;
    await this.persist({ ...this.saved, owners, pausedByPerson: this.saved.pausedByPerson.filter((id) => id !== transferId) });
    this.update({ rows: this.view().rows.filter((row) => row.transferId !== transferId) });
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
      try {
        if (!isFinished(row)) await this.deps.native.cancel(row.transferId);
        await this.deps.native.forget(row.transferId);
      } catch {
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
    const owners = Object.fromEntries(Object.entries(this.saved.owners).filter(([transferId]) => !dropped.has(transferId)));
    await this.persist({
      owners,
      pausedByPerson: this.saved.pausedByPerson.filter((id) => !dropped.has(id)),
      autoSave: this.saved.autoSave.filter((id) => id !== agentId),
      cancels: this.saved.cancels.filter((c) => c.agentId !== agentId),
    });
    this.autoSaved = this.autoSaved.filter((taken) => taken.agentId !== agentId);
    this.resumeQueue = this.resumeQueue.filter((entry) => !dropped.has(entry.transferId));
    const { rows, incoming, queued } = this.view();
    this.update({
      rows: rows.filter((row) => !dropped.has(row.transferId)),
      incoming: incoming.filter((o) => o.agentId !== agentId),
      queued: queued.filter((o) => o.agentId !== agentId),
      autoSave: this.saved.autoSave,
    });
  }

  // ---- native events -------------------------------------------------------------------------

  private listen(): void {
    const { native } = this.deps;
    const subs = [
      native.addListener('onProgress', (e: ProgressEvent) => this.patchRow(e.transferId, { bytesDone: e.bytesDone, size: e.bytesTotal, bytesPerSecond: e.bytesPerSecond, state: 'running' })),
      native.addListener('onDone', (e: DoneEvent) => this.slotFreed(() => this.finished(e))),
      native.addListener('onFailed', (e: FailedEvent) => this.slotFreed(() => this.failed(e.transferId, e.code))),
      native.addListener('onCancelled', (e: TransferIdEvent) => this.slotFreed(() => this.patchRow(e.transferId, { state: 'cancelled', bytesPerSecond: 0 }))),
      native.addListener('onPaused', (e: PausedEvent) => this.slotFreed(() => this.patchRow(e.transferId, { state: 'paused', bytesPerSecond: 0 }))),
      native.addListener('onNeedsToken', (e: TransferIdEvent) => void this.needsToken(e.transferId)),
      native.addListener('onShared', (e: { items: SharedItem[] }) => this.addShared(e.items)),
    ];
    this.unsubscribers.push(...subs.map((sub) => () => sub.remove()));
  }

  /** A transfer ended or stopped: record it, then a queued download may take its slot. */
  private slotFreed(record: () => void): void {
    record();
    this.startNextQueued();
  }

  private finished(e: DoneEvent): void {
    this.patchRow(e.transferId, { state: 'done', bytesDone: e.size, size: e.size, bytesPerSecond: 0, savedUri: e.savedUri, savedName: e.savedName });
  }

  private failed(transferId: string, code: TransferErrorCode): void {
    const row = this.row(transferId);
    if (!row) return;
    const failure = this.failureFor(code, row);
    this.patchRow(transferId, { state: 'failed', bytesPerSecond: 0, failure });
    if (isNoRoomHere(code, row)) this.deps.say({ tone: 'fail', ...noRoomOnPhone(row.name, this.roomNeeded(row)) });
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
    this.resuming.add(transferId);
    try {
      const ticket: FileTicket = await this.deps.link.request('file.token', { transferId });
      if (how === 'provide') await this.deps.native.provideToken(transferId, ticket.token);
      else await this.deps.native.resume(transferId, ticket.token);
      // Running from here, so the slot stays taken until native says otherwise.
      this.patchRow(transferId, { state: 'running', failure: undefined });
      return 'ok';
    } catch (err) {
      if (isGone(err)) {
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
    this.update({ rows: this.view().rows.map((row) => (row.transferId === transferId ? { ...row, ...patch } : row)) });
  }

  private rowFrom(record: TransferRecord): TransferRow {
    const agentId = this.saved.owners[record.transferId]?.agentId ?? null;
    const row: TransferRow = {
      transferId: record.transferId,
      agentId,
      direction: record.direction,
      name: record.name,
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
    void this.persist({ ...this.saved, owners: { ...this.saved.owners, [transferId]: owner } });
  }

  /** The computer was forgotten while a transfer to it started: stop that transfer on the phone. */
  private async stoppedAsForgotten(agentId: string, forgetsBefore: number, transferId: string): Promise<boolean> {
    if (this.forgetsOf(agentId) === forgetsBefore) return false;
    await this.deps.native.cancel(transferId);
    await this.deps.native.forget(transferId);
    return true;
  }

  private forgetsOf(agentId: string): number {
    return this.forgets.get(agentId) ?? 0;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private async persist(next: SavedTransfers): Promise<void> {
    this.saved = next;
    await this.deps.storage.save(next);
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
