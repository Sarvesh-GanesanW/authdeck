/**
 * File transfer in the agent (docs/file-transfer.md): the file.* link methods, offers from the
 * computer, the HTTPS transfer port, and the timers that end transfers nobody finishes. The link
 * carries control messages only; bytes go over the transfer port, pinned and token-authorised.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { AgentError, badRequest, rateLimited } from '../errors';
import type { OfferLabel, TransferEvent, TransferLabel } from '../events';
import {
  DEFAULT_TRANSFER_CHUNK_SIZE,
  type FileEndpoint,
  type FileEventMessage,
  type FileMethods,
  type FileTicket,
  type Platform,
} from '../protocol';
import { logSafe } from '../server';
import { FILE_REQUEST_CEILING, FILE_REQUEST_RATE, RequestAllowance } from './allowance';
import { loadOrCreateIdentity, type TlsIdentity } from './cert';
import { CLEANUP_INTERVAL_MS, removeStaleParts, STALE_PART_MS } from './cleanup';
import { FinishedTransfers } from './finished';
import { TransferHttpsServer } from './httpsServer';
import { InvalidNameError, sanitizeName } from './names';
import { OfferStore, type Offer } from './offers';
import { ProgressReporter } from './progress';
import { markReceived } from './quarantine';
import {
  chunkCount,
  doneBytes,
  fileIdentity,
  isValidChunkSize,
  MAX_FILE_SIZE,
  newTransferId,
  openForSending,
  openSource,
  partFileFor,
  preallocatePart,
  SourceChangedError,
  TRANSFER_ID,
  UnsafePartialDirError,
  type OpenPart,
  TransferStore,
  type DownloadRecord,
  type FileIdentity,
  type TransferRecord,
  type UploadRecord,
} from './records';
import { TransferRoutes, type TransferFaults } from './routes';
import { checkSpace, freeBytesOnDisk } from './space';
import { TokenStore, type TokenTimes } from './tokens';

export { FILE_REQUEST_CEILING, FILE_REQUEST_RATE, MAX_FILE_SIZE };
/** An offer, or an upload, that no request ever started ends after this. */
export const UNSTARTED_TTL_MS = 10 * 60 * 1000;
/**
 * A phone that took one file takes the others one after the other, and may sleep or be out of range
 * in between: what is in its line waits this long after the last one it took.
 */
export const OFFER_IN_LINE_TTL_MS = 24 * 60 * 60 * 1000;
const SWEEP_INTERVAL_MS = 60 * 1000;
/** A name longer than this is not a file name. Sanitizing cuts it to 240 bytes anyway. */
const MAX_RAW_NAME_LENGTH = 4096;
const MAX_REQUEST_ID_LENGTH = 64;
/** Open transfers per device; it finishes or cancels some before starting more. */
export const MAX_OPEN_TRANSFERS_PER_DEVICE = 16;
/** When a device with all of them open may ask again: one of them may be through by then. */
const TOO_MANY_OPEN_RETRY_MS = 5_000;
/** Offers waiting for one device: as many as the app lists (MAX_INCOMING_OFFERS). */
export const MAX_OFFERS_PER_DEVICE = 1000;
/** A file that is being put in its place when the agent stops gets this long; a big one is checked again after the start. */
const STOP_WAITS_MS = 2_000;
/** Apps before 0.6.1 list this many and pass over the rest, so each is sent again once it is among the first. */
const OFFERS_LISTED_BEFORE_061 = 64;

/** How server.ts reaches a device's sessions. */
export interface FileLinkPort {
  sendTo(deviceId: string, message: FileEventMessage): void;
  connected(): Set<string>;
}

/** What server.ts calls. */
export interface FileLinkHandler {
  bind(port: FileLinkPort): void;
  /** A file.* method from a signed-in device. Throws AgentError. */
  handleLink(deviceId: string, method: string, params: Record<string, unknown>): Promise<unknown>;
  /** A device signed in: it gets the offers still waiting for it. */
  deviceSignedIn(deviceId: string): void;
  /** A device was unpaired: its offers and transfers end, and its transfer connections close. */
  deviceUnpaired(deviceId: string): void;
}

export interface FileTransfersDeps {
  /** The agent home: the TLS identity and the transfer records live there. */
  home: string;
  /** The transfer port to listen on (0 for any free one). */
  port: number;
  /** Where uploads go, read on each offer. */
  receiveDir: () => string;
  isPaired: (deviceId: string) => boolean;
  /** A device's name, for log lines. */
  deviceName: (deviceId: string) => string;
  platform: Platform;
  log: (line: string) => void;
  emit: (event: TransferEvent) => void;
  /** Defaults to 0.0.0.0 (tests pass 127.0.0.1). */
  host?: string;
  now?: () => number;
  tokenTimes?: TokenTimes;
  /** Test-only faults on the transfer port. */
  faults?: TransferFaults;
  /** Marks a received file as downloaded (quarantine.ts). Tests stub it. */
  markReceived?: (file: string) => Promise<void>;
  freeBytes?: (folder: string) => Promise<number>;
}

type Params = Record<string, unknown>;

const labelOf = (record: TransferRecord): TransferLabel => ({ transferId: record.id, deviceId: record.deviceId, direction: record.direction, name: record.name });
const offerLabelOf = (offer: Offer): OfferLabel => ({ offerId: offer.offerId, deviceId: offer.deviceId, name: offer.name, size: offer.size });

/** Hears every transfer event; returns the function that stops listening. */
export type TransferEventListener = (event: TransferEvent) => void;

const tooManyOpen = (): AgentError =>
  rateLimited(`This device already has ${MAX_OPEN_TRANSFERS_PER_DEVICE} transfers open. Finish or cancel some first.`, TOO_MANY_OPEN_RETRY_MS);

/** The refusal a device gets once it is no longer paired (the same as the link's). */
const notPaired = (): AgentError =>
  new AgentError('unauthorized', 'This device is not paired with the computer anymore.', 'Pair again with the QR code or the PIN shown on the computer.');

function errorCode(err: unknown): string {
  return (err as NodeJS.ErrnoException)?.code ?? (err as Error)?.name ?? 'error';
}

/** A Node file-system error: its message names the paths involved. */
const isFileSystemError = (err: unknown): boolean => err instanceof Error && typeof (err as NodeJS.ErrnoException).syscall === 'string';

/** The first 8 characters of a transfer id: enough to find it in the log, and no path. */
const shortId = (id: unknown): string => (typeof id === 'string' && TRANSFER_ID.test(id) ? id.slice(0, 8) : '-');

/** Case-insensitive file systems are the default on macOS and Windows. */
const FOLDS_CASE = process.platform === 'darwin' || process.platform === 'win32';

/** Whether `file` is `folder` or inside it; both are real paths. */
function isInside(file: string, folder: string): boolean {
  const relative = path.relative(FOLDS_CASE ? folder.toLowerCase() : folder, FOLDS_CASE ? file.toLowerCase() : file);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

export class FileTransfers implements FileLinkHandler {
  private readonly tokens: TokenStore;
  private readonly transfers: TransferStore;
  private readonly routes: TransferRoutes;
  private readonly server: TransferHttpsServer;
  private readonly progress: ProgressReporter<TransferLabel>;
  /** Oldest first. */
  private readonly offers = new Map<string, Offer>();
  private readonly savedOffers: OfferStore;
  private nextPlace = 0;
  private readonly finished: FinishedTransfers;
  private readonly allowances = new Map<string, RequestAllowance>();
  /** The file.* requests each open transfer took, given back to its device when the file has arrived. */
  private readonly requestsOf = new Map<string, number>();
  /** When each device last took a file from this computer. */
  private readonly lastTaken = new Map<string, number>();
  /**
   * The transfer each pulled offer (by its id) and each file a device offered (by the device and its
   * `requestId`) became, until the device begins it.
   */
  private readonly becameTransfer = new Map<string, string>();
  private readonly now: () => number;
  private link: FileLinkPort = { sendTo: () => {}, connected: () => new Set() };
  private readonly listeners = new Set<TransferEventListener>();
  /** Offers run one at a time, so two can't both pass the free-space check on the same bytes. */
  private offerQueue: Promise<unknown> = Promise.resolve();
  private timers: NodeJS.Timeout[] = [];
  private boundPort = 0;
  /** Lines quote names a device sent: they go out without control or format characters. */
  private readonly log: (line: string) => void;

  private constructor(
    private readonly deps: FileTransfersDeps,
    private readonly identity: TlsIdentity,
  ) {
    this.now = deps.now ?? Date.now;
    this.log = (line) => deps.log(logSafe(line));
    this.tokens = new TokenStore(deps.tokenTimes, this.now);
    this.transfers = new TransferStore(deps.home, (file) => this.log(`File transfer: dropped an unreadable transfer record (${file}).`));
    this.savedOffers = new OfferStore(deps.home);
    this.finished = new FinishedTransfers(this.now, (id) => {
      this.transfers.dropFinished(id).catch((err: unknown) => this.log(`File transfer: could not delete the record of a finished transfer (${errorCode(err)}).`));
    });
    for (const record of this.transfers.finishedBefore.splice(0)) this.finished.addFromBefore(record);
    for (const record of this.transfers.all()) if (record.openedFor !== undefined) this.becameTransfer.set(record.openedFor, record.id);
    this.progress = new ProgressReporter((progress, label) => this.emit({ type: 'transfer.progress', ...label, ...progress }), this.now);
    this.routes = new TransferRoutes({
      tokens: this.tokens,
      transfers: this.transfers,
      finished: this.finished,
      faults: deps.faults ?? {},
      now: this.now,
      isPaired: deps.isPaired,
      claimConnection: (key, deviceId) => this.server.limits.claim(key, deviceId),
      progress: {
        set: (record, bytesDone) => {
          if (this.transfers.get(record.id) !== record) return;
          this.progress.set(record.id, bytesDone, record.size, labelOf(record));
        },
        add: (record, bytes) => {
          if (this.transfers.get(record.id) !== record) return;
          if (!this.progress.has(record.id)) this.progress.set(record.id, doneBytes(record), record.size, labelOf(record));
          this.progress.add(record.id, bytes);
        },
      },
      markPart: (record) => this.markPart(record),
      uploaded: (record, savedAs) => this.uploaded(record, savedAs),
      downloaded: (record) => this.ended(record, 'done'),
      // Called inside `exclusive(record.id)` (from placeUpload or putChunk after leaving chunksInFlight).
      failed: (record) => this.endTransferNow(record, 'cancelled'),
      log: this.log,
    });
    this.server = new TransferHttpsServer(identity, this.routes.handler, this.now);
  }

  /**
   * Makes or loads the TLS identity, loads the open transfers, and listens on the transfer port.
   * Throws when the port is taken (TransferPortInUseError) or the identity can't be used.
   */
  static async start(deps: FileTransfersDeps): Promise<FileTransfers> {
    const transfers = new FileTransfers(deps, loadOrCreateIdentity(deps.home));
    transfers.boundPort = await transfers.server.listen(deps.port, deps.host);
    transfers.timers = [
      setInterval(() => transfers.sweep(), SWEEP_INTERVAL_MS),
      setInterval(() => void transfers.cleanUp(), CLEANUP_INTERVAL_MS),
    ];
    for (const timer of transfers.timers) timer.unref();
    transfers.putUpAgain();
    void transfers.cleanUp();
    return transfers;
  }

  /** What waited for a device when the agent ended waits again, for ten minutes or until the device takes the next file. */
  private putUpAgain(): void {
    const now = this.now();
    for (const offer of this.savedOffers.load(now - OFFER_IN_LINE_TTL_MS)) {
      this.offers.set(offer.offerId, { ...offer, createdAt: now });
      this.nextPlace = offer.place + 1;
      this.emit({ type: 'transfer.offered', ...offerLabelOf(offer) });
    }
  }

  get port(): number {
    return this.boundPort;
  }

  get endpoint(): FileEndpoint {
    return { port: this.boundPort, spkiSha256: this.identity.spkiSha256 };
  }

  async stop(): Promise<void> {
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
    await this.server.close();
    await this.routes.finishesSettled(STOP_WAITS_MS);
    await this.routes.closeAllFiles();
    await this.savedOffers.settled();
  }

  bind(port: FileLinkPort): void {
    this.link = port;
  }

  async handleLink(deviceId: string, method: string, params: Params): Promise<unknown> {
    this.allowanceOf(deviceId).take(method === 'file.cancel');
    try {
      return await this.dispatch(deviceId, method, params);
    } catch (err) {
      if (!isFileSystemError(err)) throw err;
      throw this.fileSystemFailure(method, params.transferId ?? params.offerId, err);
    }
  }

  /**
   * A file-system error inside a file.* method. Its message and stack name full paths, so the log
   * gets only its code and the transfer's short id, and the device a plain AgentError.
   */
  private fileSystemFailure(method: string, transferId: unknown, err: unknown): AgentError {
    this.log(`File transfer: ${method} failed on the computer (${errorCode(err)}, transfer ${shortId(transferId)}).`);
    return new AgentError('failed', 'The computer could not read or write the file.', 'Check the folder for received files in AuthDeck Agent, then try again.');
  }

  private dispatch(deviceId: string, method: string, params: Params): Promise<unknown> {
    switch (method as keyof FileMethods) {
      case 'file.offer':
        return this.serialized(() => this.offerUpload(deviceId, params));
      case 'file.pull':
        return this.serialized(() => this.pull(deviceId, params));
      case 'file.token':
        return this.newToken(deviceId, params);
      case 'file.cancel':
        return this.cancel(deviceId, params);
      default:
        throw badRequest(`"${method}" is not a method this agent knows. Update the AuthDeck agent on the computer.`);
    }
  }

  deviceSignedIn(deviceId: string): void {
    for (const offer of this.offers.values()) if (offer.deviceId === deviceId) this.sendOffer(offer);
  }

  deviceUnpaired(deviceId: string): void {
    for (const offer of [...this.offers.values()]) if (offer.deviceId === deviceId) this.endOffer(offer, 'cancelled');
    this.tokens.revokeDevice(deviceId);
    this.finished.forgetDevice(deviceId);
    this.server.limits.closeDevice(deviceId);
    for (const record of this.transfers.all()) {
      if (record.deviceId === deviceId) void this.endTransfer(record, 'cancelled').catch((err: unknown) => this.log(`File transfer: ending a transfer failed (${errorCode(err)}).`));
    }
    this.allowances.delete(deviceId);
    this.lastTaken.delete(deviceId);
  }

  /**
   * Puts a file on this computer up for a paired device: it gets `file.offered` now if it is
   * connected, or when it next signs in, for 10 minutes, and longer once it takes files
   * (`offerEndsAt`). The device pulls it with `file.pull`.
   */
  async offerToDevice(deviceId: string, sourcePath: string): Promise<{ offerId: string; name: string; size: number }> {
    if (!this.deps.isPaired(deviceId)) throw new Error('That device is not paired with this computer. Pair it again, then send the file.');
    const shown = path.basename(path.resolve(sourcePath));
    const real = await fsp.realpath(sourcePath).catch(() => null);
    if (real === null) throw new Error(`${shown} is not a file that can be read. Pick a file, not a folder.`);
    if (isInside(real, await this.realHome())) {
      throw new Error(`${shown} is one of AuthDeck Agent's own files (its keys and settings), which are never sent. Pick another file.`);
    }
    const source = await this.readSource(real, shown);
    if (this.offersFor(deviceId).length >= MAX_OFFERS_PER_DEVICE) {
      throw new Error(`${MAX_OFFERS_PER_DEVICE.toLocaleString('en-US')} files are already waiting for that device. Wait for it to take them.`);
    }
    const offer: Offer = {
      offerId: newTransferId(),
      deviceId,
      sourcePath: real,
      sourceIdentity: source.identity,
      name: sanitizeName(shown),
      size: source.size,
      mtimeMs: source.mtimeMs,
      createdAt: this.now(),
      place: this.nextPlace++,
    };
    this.offers.set(offer.offerId, offer);
    await this.savedOffers.save(offer);
    // Cancelled, or the device unpaired, in that moment: it has been dropped already.
    if (this.offers.get(offer.offerId) !== offer) return { offerId: offer.offerId, name: offer.name, size: offer.size };
    this.log(`File transfer: offered "${offer.name}" (${offer.size} bytes) to ${this.deps.deviceName(deviceId)}.`);
    this.emit({ type: 'transfer.offered', ...offerLabelOf(offer) });
    if (this.link.connected().has(deviceId)) this.sendOffer(offer);
    return { offerId: offer.offerId, name: offer.name, size: offer.size };
  }

  /** The agent home with links resolved; the home itself as given when it doesn't exist yet. */
  private async realHome(): Promise<string> {
    return fsp.realpath(this.deps.home).catch(() => path.resolve(this.deps.home));
  }

  /** Opens the file to be offered once: it must be a readable regular file of at most 1 TiB. */
  private async readSource(real: string, shown: string): Promise<{ identity: FileIdentity; size: number; mtimeMs: number }> {
    const handle = await openForSending(real).catch(() => {
      throw new Error(`AuthDeck Agent can't read ${shown}. Check its permissions.`);
    });
    try {
      const stats = await handle.stat();
      if (!stats.isFile()) throw new Error(`${shown} is not a file that can be read. Pick a file, not a folder.`);
      if (stats.size > MAX_FILE_SIZE) throw new Error(`${shown} is over 1 TiB, which is more than AuthDeck sends.`);
      return { identity: await fileIdentity(handle), size: stats.size, mtimeMs: stats.mtimeMs };
    } finally {
      await handle.close();
    }
  }

  /**
   * Cancel on the computer: ends an offer (by its offerId) or a transfer (by its transferId) in
   * either direction. Returns false when neither is open, as when it ended meanwhile.
   */
  async cancelOnComputer(id: string): Promise<boolean> {
    const offer = this.offers.get(id);
    if (offer) {
      this.log(`File transfer: the offer of "${offer.name}" was cancelled on the computer.`);
      this.endOffer(offer, 'cancelled');
      return true;
    }
    const record = this.transfers.get(id);
    if (!record) return false;
    await this.endTransfer(record, 'cancelled');
    return true;
  }

  /** Hears every transfer event as the host does (for `authdeck send`). Returns the unsubscribe. */
  subscribe(listener: TransferEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Ends offers and transfers nobody started, and forgets dead tokens. Runs every minute. */
  sweep(): void {
    const now = this.now();
    this.tokens.sweep();
    this.finished.sweep();
    for (const key of this.becameTransfer.keys()) if (!this.notBegun(key)) this.becameTransfer.delete(key);
    for (const offer of [...this.offers.values()]) if (now >= this.offerEndsAt(offer)) this.endOffer(offer, 'expired');
    for (const record of this.transfers.all()) {
      // An upload nobody started holds room for its bytes. A download holds only its open file: the
      // phone said yes to it, and starts it once it can.
      const waitsFor = record.direction === 'upload' ? UNSTARTED_TTL_MS : OFFER_IN_LINE_TTL_MS;
      if (record.startedAt === null && now - record.createdAt >= waitsFor) {
        void this.endTransfer(record, 'expired').catch((err: unknown) => this.log(`File transfer: ending a transfer failed (${errorCode(err)}).`));
      }
    }
  }

  /** 10 minutes after it was put up, unless the device has taken files since: then it is in the device's line. */
  private offerEndsAt(offer: Offer): number {
    const lastTaken = this.lastTaken.get(offer.deviceId);
    return lastTaken !== undefined && lastTaken >= offer.createdAt ? lastTaken + OFFER_IN_LINE_TTL_MS : offer.createdAt + UNSTARTED_TTL_MS;
  }

  /** Ends transfers idle for a week and deletes `.part` files idle for a week. At start-up and daily. */
  async cleanUp(): Promise<void> {
    const now = this.now();
    try {
      for (const record of this.transfers.all()) {
        if (now - record.activeAt >= STALE_PART_MS) await this.endTransfer(record, 'expired');
      }
      const uploads = this.transfers.all().filter((record): record is UploadRecord => record.direction === 'upload');
      const keep = new Set(uploads.map((record) => record.partFile));
      const folders = new Set([this.deps.receiveDir(), ...uploads.map((record) => record.receiveDir)]);
      let removed = 0;
      for (const folder of folders) removed += await removeStaleParts(folder, now, keep);
      if (removed > 0) this.log(`File transfer: deleted ${removed} unfinished file${removed === 1 ? '' : 's'} idle for a week.`);
    } catch (err) {
      this.log(`File transfer: clean-up failed (${errorCode(err)}); it runs again tomorrow.`);
    }
  }

  // Link methods ----------------------------------------------------------------------------------

  private serialized<T>(task: () => Promise<T>): Promise<T> {
    const run = this.offerQueue.then(task, task);
    this.offerQueue = run.catch(() => undefined);
    return run;
  }

  private ticket(record: TransferRecord): FileTicket {
    if (this.transfers.get(record.id) === record) this.requestsOf.set(record.id, (this.requestsOf.get(record.id) ?? 0) + 1);
    return { ...this.endpoint, transferId: record.id, token: this.tokens.issue({ transferId: record.id, deviceId: record.deviceId }) };
  }

  private chunkSizeFrom(params: Params): number {
    const chunkSize = params.chunkSize ?? DEFAULT_TRANSFER_CHUNK_SIZE;
    if (!isValidChunkSize(chunkSize)) throw badRequest('"chunkSize" must be a whole number of bytes from 1 MiB to 64 MiB.');
    return chunkSize;
  }

  private async offerUpload(deviceId: string, params: Params): Promise<FileMethods['file.offer']['result']> {
    const { name, size } = params;
    if (typeof name !== 'string' || name.length > MAX_RAW_NAME_LENGTH) throw badRequest('"name" must be the file\'s name.');
    if (!Number.isSafeInteger(size) || (size as number) < 0 || (size as number) > MAX_FILE_SIZE) throw badRequest('"size" must be a whole number of bytes, up to 1 TiB.');
    const chunkSize = this.chunkSizeFrom(params);
    const request = this.requestFrom(deviceId, params);
    let safeName: string;
    try {
      safeName = sanitizeName(name);
    } catch (err) {
      if (err instanceof InvalidNameError) throw badRequest(err.message);
      throw err;
    }
    const before = request === null ? undefined : this.notBegun(request);
    if (before && before.name === safeName && before.size === size && before.chunkSize === chunkSize) {
      before.createdAt = this.now();
      return { ...this.ticket(before), name: safeName, size: before.size, chunkSize };
    }
    // The file is another one by now, and nobody will send the old one.
    if (before) await this.endTransfer(before, 'cancelled');
    if (this.openFor(deviceId) >= MAX_OPEN_TRANSFERS_PER_DEVICE) throw tooManyOpen();
    const receiveDir = this.deps.receiveDir();
    try {
      await fsp.mkdir(receiveDir, { recursive: true });
    } catch (err) {
      this.log(`File transfer: could not make the receive folder (${errorCode(err)}).`);
      throw new AgentError('failed', 'The computer could not open the folder for received files.', 'Pick another folder under "Save received files to" in AuthDeck Agent.');
    }
    const space = checkSpace(size as number, await (this.deps.freeBytes ?? freeBytesOnDisk)(receiveDir), this.transfers.all());
    if (!space.ok) {
      this.log(`File transfer: refused "${safeName}" from ${this.deps.deviceName(deviceId)}: not enough free space.`);
      return { ...this.endpoint, refused: 'insufficient_space', needed: space.needed, free: space.free };
    }
    const id = newTransferId();
    const partFile = partFileFor(receiveDir, id);
    const part = await this.createPart(partFile, size as number, id);
    if (!this.deps.isPaired(deviceId)) {
      // Unpaired while this offer waited on the disk: deviceUnpaired could not see it yet.
      await part.handle.close();
      await fsp.rm(partFile, { force: true });
      throw notPaired();
    }
    const now = this.now();
    const record: UploadRecord = {
      id,
      direction: 'upload',
      deviceId,
      name: safeName,
      size: size as number,
      chunkSize,
      chunkSha256: new Array<string | null>(chunkCount(size as number, chunkSize)).fill(null),
      createdAt: now,
      startedAt: null,
      activeAt: now,
      receiveDir,
      partFile,
      partIdentity: part.identity,
      // Windows has no POSIX owner to check, whatever the volume: always re-hashed at finish.
      partPrivate: part.isPrivate && this.deps.platform !== 'windows',
      ...(request !== null ? { openedFor: request } : {}),
    };
    this.routes.adoptFile(id, part.handle);
    try {
      await this.transfers.add(record);
    } catch (err) {
      await this.transfers.remove(id).catch(() => {});
      await this.routes.closeFile(id);
      await fsp.rm(partFile, { force: true }).catch(() => {});
      throw err;
    }
    if (this.transfers.get(record.id) !== record || !this.deps.isPaired(deviceId)) {
      await this.endTransfer(record, 'cancelled');
      throw notPaired();
    }
    if (request !== null) this.becameTransfer.set(request, record.id);
    this.log(`File transfer: ${this.deps.deviceName(deviceId)} is sending "${safeName}" (${size} bytes).`);
    return { ...this.ticket(record), name: safeName, size: record.size, chunkSize };
  }

  /** What `becameTransfer` keeps an upload under: no device can name another one's. */
  private requestFrom(deviceId: string, { requestId }: Params): string | null {
    if (requestId === undefined) return null;
    if (typeof requestId !== 'string' || requestId.length > MAX_REQUEST_ID_LENGTH) throw badRequest(`"requestId" must be text of up to ${MAX_REQUEST_ID_LENGTH} characters.`);
    return JSON.stringify([deviceId, requestId]);
  }

  /** The transfer that came of a request, while the device has not begun it on the transfer port: then it may never have heard the reply. */
  private notBegun(key: string): TransferRecord | undefined {
    const record = this.transfers.get(this.becameTransfer.get(key) ?? '');
    return record?.startedAt === null ? record : undefined;
  }

  /** The transfer a pulled offer became, while the device may pull or decline the offer once more. */
  private pulledNotBegun(offerId: unknown): DownloadRecord | undefined {
    const record = typeof offerId === 'string' ? this.notBegun(offerId) : undefined;
    return record?.direction === 'download' ? record : undefined;
  }

  private async pull(deviceId: string, params: Params): Promise<FileMethods['file.pull']['result']> {
    const pulled = this.pulledNotBegun(params.offerId);
    if (pulled?.deviceId === deviceId) return { ...this.ticket(pulled), name: pulled.name, size: pulled.size, chunkSize: pulled.chunkSize };
    const offer = typeof params.offerId === 'string' ? this.offers.get(params.offerId) : undefined;
    if (!offer || offer.deviceId !== deviceId) throw new AgentError('not_found', 'That file is no longer offered.', 'Send it again from the computer.');
    const chunkSize = this.chunkSizeFrom(params);
    if (this.openFor(deviceId) >= MAX_OPEN_TRANSFERS_PER_DEVICE) throw tooManyOpen();
    this.removeOffer(offer);
    let source: fsp.FileHandle | null;
    try {
      source = await this.openOffered(offer);
    } catch (err) {
      this.emit({ type: 'transfer.offerEnded', ...offerLabelOf(offer), outcome: 'cancelled' });
      throw err;
    }
    if (!this.deps.isPaired(deviceId)) {
      await source?.close();
      this.emit({ type: 'transfer.offerEnded', ...offerLabelOf(offer), outcome: 'cancelled' });
      throw notPaired();
    }
    if (!source) {
      this.emit({ type: 'transfer.offerEnded', ...offerLabelOf(offer), outcome: 'changed' });
      throw new AgentError('not_found', 'The file changed or moved on the computer since it was offered.', 'Send it again from the computer.');
    }
    const now = this.now();
    const record: DownloadRecord = {
      id: newTransferId(),
      direction: 'download',
      deviceId,
      name: offer.name,
      size: offer.size,
      chunkSize,
      chunkSha256: new Array<string | null>(chunkCount(offer.size, chunkSize)).fill(null),
      createdAt: now,
      startedAt: null,
      activeAt: now,
      sourcePath: offer.sourcePath,
      sourceMtimeMs: offer.mtimeMs,
      sourceIdentity: offer.sourceIdentity,
      openedFor: offer.offerId,
    };
    this.routes.adoptFile(record.id, source);
    try {
      await this.transfers.add(record);
    } catch (err) {
      await this.transfers.remove(record.id).catch(() => {});
      await this.routes.closeFile(record.id);
      this.emit({ type: 'transfer.offerEnded', ...offerLabelOf(offer), outcome: 'cancelled' });
      throw err;
    }
    if (this.transfers.get(record.id) !== record || !this.deps.isPaired(deviceId)) {
      await this.endTransfer(record, 'cancelled');
      this.emit({ type: 'transfer.offerEnded', ...offerLabelOf(offer), outcome: 'cancelled' });
      throw notPaired();
    }
    // Before the device hears of its transfer: offered again after a restart, it would take the file twice.
    await this.savedOffers.settled();
    this.lastTaken.set(deviceId, now);
    this.becameTransfer.set(offer.offerId, record.id);
    this.emit({ type: 'transfer.offerEnded', ...offerLabelOf(offer), outcome: 'accepted', transferId: record.id });
    return { ...this.ticket(record), name: record.name, size: record.size, chunkSize };
  }

  /** The offered file opened for the transfer, or null when it changed or moved since the offer. */
  private async openOffered(offer: Offer): Promise<fsp.FileHandle | null> {
    try {
      return await openSource({ sourcePath: offer.sourcePath, sourceIdentity: offer.sourceIdentity, size: offer.size, sourceMtimeMs: offer.mtimeMs });
    } catch (err) {
      if (err instanceof SourceChangedError) return null;
      throw err;
    }
  }

  private async newToken(deviceId: string, params: Params): Promise<FileTicket> {
    // One that is through already, too: the phone may not know it (finished.ts).
    const record = typeof params.transferId === 'string' ? (this.transfers.get(params.transferId) ?? (await this.finished.recall(params.transferId, deviceId))) : undefined;
    // Another device's transfer looks the same as none at all.
    if (!record || record.deviceId !== deviceId) throw new AgentError('not_found', 'The computer has no such transfer.', 'Start the transfer again.');
    record.activeAt = this.now();
    return this.ticket(record);
  }

  /** Idempotent: an unknown id, or another device's, is left alone and answered the same way. */
  private async cancel(deviceId: string, params: Params): Promise<FileEndpoint> {
    const { transferId, offerId } = params;
    if (typeof transferId === 'string' && TRANSFER_ID.test(transferId)) {
      const record = this.transfers.get(transferId);
      if (record?.deviceId === deviceId) await this.endTransfer(record, 'cancelled');
    } else if (typeof offerId === 'string' && TRANSFER_ID.test(offerId)) {
      const offer = this.offers.get(offerId);
      if (offer?.deviceId === deviceId) this.endOffer(offer, 'declined');
      await this.savedOffers.settled();
      const pulled = this.pulledNotBegun(offerId);
      if (pulled?.deviceId === deviceId) await this.endTransfer(pulled, 'cancelled');
    } else {
      throw badRequest('Send the "transferId" to cancel, or the "offerId" to decline.');
    }
    return this.endpoint;
  }

  private async createPart(partFile: string, size: number, id: string): Promise<OpenPart> {
    try {
      return await preallocatePart(partFile, size);
    } catch (err) {
      if (!(err instanceof UnsafePartialDirError)) throw this.fileSystemFailure('file.offer', id, err);
      this.log(`File transfer: refused an upload: ${err.message}`);
      throw new AgentError('failed', 'The computer could not use its folder for unfinished files.', err.message);
    }
  }

  // Endings ---------------------------------------------------------------------------------------

  private sendOffer(offer: Offer): void {
    this.link.sendTo(offer.deviceId, { event: 'file.offered', data: { offerId: offer.offerId, name: offer.name, size: offer.size } });
  }

  private offersFor(deviceId: string): Offer[] {
    return [...this.offers.values()].filter((offer) => offer.deviceId === deviceId);
  }

  private openFor(deviceId: string): number {
    return this.transfers.all().filter((record) => record.deviceId === deviceId).length;
  }

  /** Takes an offer off its device's line; the one that moves up into an older app's list is sent again. */
  private removeOffer(offer: Offer): boolean {
    if (!this.offers.delete(offer.offerId)) return false;
    void this.savedOffers.drop(offer.offerId);
    const { deviceId } = offer;
    const movedUp = this.offersFor(deviceId)[OFFERS_LISTED_BEFORE_061 - 1];
    if (movedUp && this.deps.isPaired(deviceId) && this.link.connected().has(deviceId)) this.sendOffer(movedUp);
    return true;
  }

  private endOffer(offer: Offer, outcome: 'declined' | 'expired' | 'cancelled'): void {
    if (!this.removeOffer(offer)) return;
    if (outcome !== 'cancelled') this.log(`File transfer: "${offer.name}" was ${outcome === 'declined' ? 'declined' : 'not taken in time'} by ${this.deps.deviceName(offer.deviceId)}.`);
    this.emit({ type: 'transfer.offerEnded', ...offerLabelOf(offer), outcome });
  }

  private emit(event: TransferEvent): void {
    this.deps.emit(event);
    for (const listener of this.listeners) listener(event);
  }

  private allowanceOf(deviceId: string): RequestAllowance {
    let allowance = this.allowances.get(deviceId);
    if (!allowance) this.allowances.set(deviceId, (allowance = new RequestAllowance(this.now)));
    return allowance;
  }

  /** Ends a transfer that did not finish, after any finish of it already running. */
  private endTransfer(record: TransferRecord, outcome: 'cancelled' | 'expired'): Promise<void> {
    return this.routes.exclusive(record.id, () => this.endTransferNow(record, outcome));
  }

  /** Ends a transfer that did not finish: its tokens, its open file, its `.part` and its record. */
  private async endTransferNow(record: TransferRecord, outcome: 'cancelled' | 'expired'): Promise<void> {
    if (this.transfers.get(record.id) !== record) return;
    this.tokens.revokeTransfer(record.id);
    await this.transfers.remove(record.id);
    await this.routes.abortInFlight(record.id);
    await this.routes.closeFile(record.id);
    if (record.direction === 'upload') {
      await fsp.rm(record.partFile, { force: true }).catch((err: unknown) => {
        this.log(`File transfer: could not delete an unfinished file yet (${errorCode(err)}); clean-up retries it.`);
      });
    }
    this.log(`File transfer: "${record.name}" ${outcome === 'cancelled' ? 'was cancelled' : 'expired unfinished'}.`);
    this.ended(record, outcome);
  }

  private async markPart(record: UploadRecord): Promise<void> {
    try {
      await (this.deps.markReceived ?? ((file) => markReceived(file, { platform: this.deps.platform, now: this.now })))(record.partFile);
    } catch (err) {
      this.log(`File transfer: could not mark "${record.name}" as downloaded (${errorCode(err)}); open it with care.`);
    }
  }

  private async uploaded(record: UploadRecord, savedAs: string): Promise<void> {
    const savedPath = path.join(record.receiveDir, savedAs);
    this.log(`File transfer: saved "${savedAs}" from ${this.deps.deviceName(record.deviceId)} (${record.size} bytes).`);
    this.ended(record, 'done', savedPath, record.receiveDir);
  }

  private ended(record: TransferRecord, outcome: 'done' | 'cancelled' | 'expired', savedPath?: string, receiveDir?: string): void {
    if (outcome === 'done') this.progress.finish(record.id);
    else this.progress.forget(record.id);
    const requests = this.requestsOf.get(record.id) ?? 0;
    this.requestsOf.delete(record.id);
    if (outcome === 'done') this.allowanceOf(record.deviceId).giveBack(requests);
    if (outcome === 'done' && record.direction === 'download') this.lastTaken.set(record.deviceId, this.now());
    if (outcome === 'done' && record.direction === 'download') this.log(`File transfer: ${this.deps.deviceName(record.deviceId)} received "${record.name}".`);
    this.emit({
      type: 'transfer.ended',
      ...labelOf(record),
      outcome,
      ...(savedPath !== undefined ? { savedPath } : {}),
      ...(receiveDir !== undefined ? { receiveDir } : {}),
    });
  }
}
