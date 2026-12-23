/**
 * A stand-in for the native transfer module (modules/authdeck-transfer): records every call, keeps
 * the records `listTransfers` returns, and lets a test fire the module's events.
 */
import type { AgentEndpoint, AuthdeckTransferNative, DownloadStart, SharedItem, TransferRecord, UploadStart } from '../../modules/authdeck-transfer';

type Listener = (event: never) => void;

export type NativeCall =
  | { method: 'startUpload'; start: UploadStart }
  | { method: 'startDownload'; start: DownloadStart }
  | { method: 'provideToken'; transferId: string; token: string; endpoint?: AgentEndpoint }
  | { method: 'resume'; transferId: string; token?: string; endpoint?: AgentEndpoint }
  | { method: 'pause'; transferId: string }
  | { method: 'cancel'; transferId: string }
  | { method: 'forget'; transferId: string }
  | { method: 'dismissShared'; uris: string[] };

export class FakeTransferModule implements AuthdeckTransferNative {
  readonly calls: NativeCall[] = [];
  records: TransferRecord[] = [];
  sharedWaiting: SharedItem[] = [];
  private readonly listeners = new Map<string, Set<Listener>>();

  async startUpload(start: UploadStart): Promise<void> {
    this.calls.push({ method: 'startUpload', start });
  }
  async startDownload(start: DownloadStart): Promise<void> {
    this.calls.push({ method: 'startDownload', start });
  }
  async provideToken(transferId: string, token: string, endpoint?: AgentEndpoint): Promise<void> {
    this.calls.push({ method: 'provideToken', transferId, token, endpoint });
  }
  async pause(transferId: string): Promise<void> {
    this.calls.push({ method: 'pause', transferId });
  }
  async resume(transferId: string, token?: string, endpoint?: AgentEndpoint): Promise<void> {
    this.calls.push({ method: 'resume', transferId, token, endpoint });
  }
  async cancel(transferId: string): Promise<void> {
    this.calls.push({ method: 'cancel', transferId });
  }
  async forget(transferId: string): Promise<void> {
    this.calls.push({ method: 'forget', transferId });
  }
  async listTransfers(): Promise<TransferRecord[]> {
    return this.records.map((record) => ({ ...record }));
  }
  async takeSharedItems(): Promise<SharedItem[]> {
    const items = this.sharedWaiting;
    this.sharedWaiting = [];
    return items;
  }
  async dismissShared(uris: string[]): Promise<void> {
    this.calls.push({ method: 'dismissShared', uris });
  }
  addListener(event: string, listener: Listener) {
    const set = this.listeners.get(event) ?? new Set();
    set.add(listener);
    this.listeners.set(event, set);
    return { remove: () => void set.delete(listener) };
  }

  /** Fires a native event, as the module would. */
  emit(event: string, payload: unknown): void {
    this.listeners.get(event)?.forEach((listener) => (listener as (e: unknown) => void)(payload));
  }

  callsOf<M extends NativeCall['method']>(method: M): Extract<NativeCall, { method: M }>[] {
    return this.calls.filter((call): call is Extract<NativeCall, { method: M }> => call.method === method);
  }

  listenerCount(): number {
    return [...this.listeners.values()].reduce((n, set) => n + set.size, 0);
  }
}

/** A native record as listTransfers returns it. */
export function aRecord(patch: Partial<TransferRecord> & Pick<TransferRecord, 'transferId'>): TransferRecord {
  return { direction: 'upload', name: 'clip.mov', size: 100, bytesDone: 40, state: 'paused', host: '127.0.0.1', port: 47475, updatedAt: 1, ...patch };
}
