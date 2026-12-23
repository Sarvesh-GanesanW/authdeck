/**
 * The agent's side of `authdeck send` (envSocketContract.ts SendParams): picks the device, offers
 * each file, reports every change of state as a progress line, and answers once each file has
 * arrived, was declined, expired or was cancelled. The command closing the socket cancels the rest.
 */
import path from 'node:path';

import type { TransferEvent } from '../events';
import { SEND_MAX_FILES, type SendFileProgress, type SendFileState, type SendResult } from '../envSocketContract';
import { EnvCommandFailure, type SocketRequest } from '../env/socketServer';
import { receivingDevices, type ReceiverCandidate } from './receivers';
import type { TransferEventListener } from './service';

/** What `send` needs from the agent. */
export interface SendDeps {
  /** Every paired device, with whether it is connected now. */
  devices(): ReceiverCandidate[];
  offerToDevice(deviceId: string, path: string): Promise<{ offerId: string; name: string; size: number }>;
  cancelOnComputer(id: string): Promise<boolean>;
  subscribe(listener: TransferEventListener): () => void;
  now(): number;
}

const FINAL_STATES: ReadonlySet<SendFileState> = new Set(['done', 'declined', 'expired', 'cancelled', 'changed']);

function failure(error: ConstructorParameters<typeof EnvCommandFailure>[0]): EnvCommandFailure {
  return new EnvCommandFailure(error);
}

function readParams(params: Record<string, unknown>): { paths: string[]; device: string | null } {
  const { paths, device } = params;
  if (!Array.isArray(paths) || paths.length === 0 || paths.length > SEND_MAX_FILES || !paths.every((p) => typeof p === 'string' && path.isAbsolute(p))) {
    throw failure({ code: 'usage', detail: `Name from 1 to ${SEND_MAX_FILES} files to send.`, help: 'send' });
  }
  if (device !== null && (typeof device !== 'string' || device.trim() === '')) throw failure({ code: 'usage', detail: '--device needs a device name.', help: 'send' });
  return { paths: paths as string[], device: device as string | null };
}

/** --device matches a paired phone or tablet by name, ignoring case; an offline one still gets the offer. */
export function chooseReceiver(devices: readonly ReceiverCandidate[], wanted: string | null, now: number): ReceiverCandidate {
  const receivers = receivingDevices(devices, now);
  if (wanted === null) {
    if (receivers.length === 1) return receivers[0]!;
    if (receivers.length === 0) throw failure({ code: 'no-receiver' });
    throw failure({ code: 'several-receivers', devices: receivers.map((d) => d.deviceName) });
  }
  const key = wanted.trim().toLocaleLowerCase();
  const named = devices.filter((d) => d.canConnect && d.form !== 'computer' && d.deviceName.toLocaleLowerCase() === key);
  if (named.length === 1) return named[0]!;
  if (named.length > 1) throw failure({ code: 'failed', detail: `${named.length} paired devices are named ${named[0]!.deviceName}. Unpair the one you no longer use in AuthDeck Agent, then try again.` });
  throw failure({ code: 'unknown-receiver', device: wanted, devices: receivers.map((d) => d.deviceName) });
}

/** Handles one `send` socket request. */
export async function handleSend(deps: SendDeps, request: SocketRequest): Promise<SendResult> {
  const { paths, device: wanted } = readParams(request.params);
  const device = chooseReceiver(deps.devices(), wanted, deps.now());
  const files: SendFileProgress[] = [];
  /** offerId or transferId → the file's index. */
  const byId = new Map<string, number>();
  /** Per file, what cancels it now: its offer, then its download once taken. */
  const cancelIds: string[] = [];
  let allEnded: () => void = () => {};
  const ended = new Promise<void>((resolve) => (allEnded = resolve));
  const isConnected = () => deps.devices().some((d) => d.deviceId === device.deviceId && d.connected);
  const report = (index: number, change: Partial<SendFileProgress>) => {
    const file = files[index]!;
    if (FINAL_STATES.has(file.state)) return;
    Object.assign(file, change);
    request.progress({ stage: 'sending', device: device.deviceName, connected: isConnected(), file: { ...file } });
    if (files.length === paths.length && files.every((f) => FINAL_STATES.has(f.state))) allEnded();
  };

  const listener = (event: TransferEvent) => {
    switch (event.type) {
      case 'transfer.offerEnded': {
        const index = byId.get(event.offerId);
        if (index === undefined) return;
        if (event.outcome === 'accepted' && event.transferId) {
          byId.set(event.transferId, index);
          cancelIds[index] = event.transferId;
          report(index, { state: 'sending' });
        } else if (event.outcome !== 'accepted') {
          report(index, { state: event.outcome });
        }
        return;
      }
      case 'transfer.progress': {
        const index = byId.get(event.transferId);
        if (index !== undefined) report(index, { state: 'sending', bytesDone: event.bytesDone, bytesPerSecond: event.bytesPerSecond });
        return;
      }
      case 'transfer.ended': {
        const index = byId.get(event.transferId);
        if (index === undefined) return;
        report(index, event.outcome === 'done' ? { state: 'done', bytesDone: files[index]!.size } : { state: event.outcome });
        return;
      }
      case 'transfer.offered':
        return;
    }
  };
  const unsubscribe = deps.subscribe(listener);
  const cancelOpen = () => {
    for (const [index, id] of cancelIds.entries()) {
      if (!FINAL_STATES.has(files[index]!.state)) void deps.cancelOnComputer(id).catch(() => {});
    }
  };
  request.signal.addEventListener('abort', cancelOpen);
  try {
    for (const [index, file] of paths.entries()) {
      if (request.signal.aborted) break;
      let offered: { offerId: string; name: string; size: number };
      try {
        offered = await deps.offerToDevice(device.deviceId, file);
      } catch (err) {
        cancelOpen();
        throw failure({ code: 'failed', detail: (err as Error).message });
      }
      files.push({ index, name: offered.name, size: offered.size, state: 'waiting', bytesDone: 0, bytesPerSecond: 0 });
      byId.set(offered.offerId, index);
      cancelIds[index] = offered.offerId;
      report(index, {});
    }
    // An offer still being made when the command went away is withdrawn here.
    if (request.signal.aborted) cancelOpen();
    else await Promise.race([ended, new Promise<void>((resolve) => request.signal.addEventListener('abort', () => resolve()))]);
    return { device: device.deviceName, files };
  } finally {
    unsubscribe();
    request.signal.removeEventListener('abort', cancelOpen);
  }
}
