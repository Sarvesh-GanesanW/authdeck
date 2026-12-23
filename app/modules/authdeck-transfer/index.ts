/**
 * AuthDeck's file transfer engine: moves file bytes between the phone and AuthDeck Agent in native
 * code, over HTTPS pinned to the paired agent's key (docs/file-transfer.md).
 *
 * Why native: the Noise link's cipher runs in JavaScript and would cap transfers at a few MB/s.
 * Here no file byte crosses the JS bridge: native streams file -> socket and socket -> file,
 * hashing each chunk as it goes.
 *
 * Who does what:
 * - JavaScript talks to the agent over the Noise link (`file.offer`, `file.pull`, `file.token`,
 *   `file.cancel`) and hands native what it got back: transfer id, one-time token, port and the
 *   agent's key pin. JavaScript never sees file contents.
 * - Native runs the chunk loop (parallel connections, per-chunk SHA-256, resume, retries with
 *   backoff 250 ms doubling to 4 s, 10 attempts), keeps each transfer's state on disk so it
 *   survives the app being killed, and runs it as a background job (Android: user-initiated data
 *   transfer job; iOS: BGContinuedProcessingTask on 26+, beginBackgroundTask before).
 *
 * Contract (both platforms):
 * - Every method validates its input and rejects with a `TransferError` code; nothing else throws.
 * - A transfer emits any number of `onProgress`, then exactly one of `onDone`, `onFailed` or
 *   `onCancelled`. `onPaused` and `onNeedsToken` may come before that, any number of times.
 * - `onNeedsToken`: the agent answered 401 (the token ended, or the agent restarted). Native waits
 *   with the transfer paused until `provideToken`; JavaScript gets one with `file.token`. If the
 *   app's JavaScript isn't running, the transfer stays paused and resumes when the app opens
 *   (`listTransfers` shows it as `waiting-token`).
 * - A pin mismatch fails at once with `pin_mismatch` and sends nothing.
 * - `cancel` stops the transfer and deletes everything native holds for it (partial download,
 *   state file). JavaScript also sends `file.cancel` so the agent drops its side.
 * - Ids are the agent's transfer ids: 32 lowercase hex characters.
 * - Downloads are saved where the person finds them: Android `Downloads/AuthDeck` through
 *   MediaStore; iOS the app's Documents folder, shown in the Files app. A name already taken
 *   becomes "name (1).ext".
 */
import { requireOptionalNativeModule, type EventSubscription } from 'expo';

/** Where the agent's transfer port is, and how to trust it. Comes with every link reply. */
export interface AgentEndpoint {
  /** The address the Noise link uses (an IP address on the local network). */
  host: string;
  port: number;
  /** Lowercase hex SHA-256 of the agent certificate's SubjectPublicKeyInfo. */
  spkiSha256: string;
}

interface TransferStart extends AgentEndpoint {
  transferId: string;
  /** `ft1_…`, from `file.offer` / `file.pull` / `file.token`. Never logged. */
  token: string;
  /** Bytes per chunk; the agent's reply decides it (16 MiB by default). */
  chunkSize: number;
  /** Parallel connections, 1–8 (4 by default). */
  connections: number;
}

export interface UploadStart extends TransferStart {
  /** A `content://` URI (Android) or `file://` URL (iOS), from a picker or the share sheet. */
  sourceUri: string;
  /** The name the agent saved it under (sanitized by the agent), for notifications. */
  name: string;
  size: number;
}

export interface DownloadStart extends TransferStart {
  /** The agent's sanitized name; native picks "name (1).ext" if it is taken. */
  name: string;
  size: number;
}

export type TransferDirection = 'upload' | 'download';

export type TransferState = 'running' | 'paused' | 'waiting-token' | 'failed' | 'done' | 'cancelled';

/** What native keeps on disk for each transfer it hasn't been told to forget. */
export interface TransferRecord {
  transferId: string;
  direction: TransferDirection;
  name: string;
  size: number;
  bytesDone: number;
  state: TransferState;
  host: string;
  port: number;
  /** When it last changed, ms since the epoch. */
  updatedAt: number;
  /** Set once done: where a download was saved (a `content://` URI or `file://` URL). */
  savedUri?: string;
  /** Set when failed. */
  error?: TransferErrorCode;
}

export type TransferErrorCode =
  | 'bad_input'
  | 'source_unreadable'
  | 'pin_mismatch'
  | 'unreachable'
  | 'insufficient_space'
  | 'disk_full'
  | 'transfer_unknown'
  | 'source_changed'
  | 'chunk_mismatch'
  | 'too_many_retries'
  | 'not_allowed'
  | 'unknown_transfer'
  | 'internal';

export type ProgressEvent = {
  transferId: string;
  bytesDone: number;
  bytesTotal: number;
  /** Over the last few seconds. */
  bytesPerSecond: number;
};
export type DoneEvent = { transferId: string; size: number; savedUri?: string; savedName?: string };
export type FailedEvent = { transferId: string; code: TransferErrorCode; message: string };
export type TransferIdEvent = { transferId: string };
export type PausedEvent = { transferId: string; reason: 'person' | 'network' | 'background-limit' };

/** A file another app shared to AuthDeck (Android share sheet, iOS share extension). */
export interface SharedItem {
  uri: string;
  name: string;
  size: number;
  mimeType: string | null;
}

type Events = {
  onProgress: (event: ProgressEvent) => void;
  onDone: (event: DoneEvent) => void;
  onFailed: (event: FailedEvent) => void;
  onCancelled: (event: TransferIdEvent) => void;
  onPaused: (event: PausedEvent) => void;
  onNeedsToken: (event: TransferIdEvent) => void;
  /** Another app shared files while AuthDeck was open. */
  onShared: (event: { items: SharedItem[] }) => void;
};

export interface AuthdeckTransferNative {
  /** Starts (or, for an id native already knows, resumes) an upload. Resolves once queued. */
  startUpload(start: UploadStart): Promise<void>;
  startDownload(start: DownloadStart): Promise<void>;
  /** A fresh token after `onNeedsToken`; the transfer carries on (updating host/port/pin if changed). */
  provideToken(transferId: string, token: string, endpoint?: AgentEndpoint): Promise<void>;
  pause(transferId: string): Promise<void>;
  /** Resumes a paused transfer; pass a token (and updated endpoint) if the old one may have ended. */
  resume(transferId: string, token?: string, endpoint?: AgentEndpoint): Promise<void>;
  cancel(transferId: string): Promise<void>;
  /** Drops a finished, failed or cancelled transfer from `listTransfers`. */
  forget(transferId: string): Promise<void>;
  listTransfers(): Promise<TransferRecord[]>;
  /** Files shared to AuthDeck since the last call (the app may have been started by the share). */
  takeSharedItems(): Promise<SharedItem[]>;
  /** Deletes staged shared-inbox files that the person dismissed without sending. */
  dismissShared?(uris: string[]): Promise<void>;
  addListener<E extends keyof Events>(event: E, listener: Events[E]): EventSubscription;
}

/** The native module, or null where it isn't built in (web, tests, an older build). */
export const AuthdeckTransfer = requireOptionalNativeModule<AuthdeckTransferNative>('AuthdeckTransfer');
