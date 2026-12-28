/**
 * The transfer controller as the app runs it: the native module, the active computer's session
 * (net/connection.ts), saved state and the files that wait in AsyncStorage, and toasts. File transfer runs only in a phone
 * build that has the native module, never in the computer deck or the browser, and is offered
 * only for a computer whose agent lists FILE_TRANSFER_FEATURE.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState, Platform } from 'react-native';
import { useStore as useZustand } from 'zustand';
import { createStore } from 'zustand/vanilla';

import { AuthdeckTransfer, type AuthdeckTransferNative } from '../../modules/authdeck-transfer';
import { onFileEvent } from '../net/client';
import { connection } from '../net/connection';
import { device } from '../platform/device';
import type { FileMethod, FileMethods } from '../protocol';
import { useLive } from '../state/live';
import { useStore } from '../state/store';
import { type ChosenComputer, EMPTY_VIEW, type FileLink, type SavedTransfers, type TransferComputer, TransferController, type TransferView } from './controller';
import { askForNotificationsOnce } from './notifications';
import { dropCopies, roomForDownloads, sizeNow } from './phoneFiles';
import { photosLeftBehind } from './pickers';
import { Picking, type PickingState } from './picking';
import { readSavedTransfers } from './saved';
import { TRANSFER_SHOTS } from './shots';
import { transferOfferedFor, transfersCanRun } from './support';
import { readWaiting, waitingText } from './waiting';

const SAVED_KEY = 'authdeck.transfers.v1';
const WAITING_KEY = 'authdeck.transfers.waiting.v1';

/** Samples stay out of release builds: they are required only where the condition can be true. */
const samples = typeof __DEV__ !== 'undefined' && __DEV__ && TRANSFER_SHOTS ? (require('./samples') as typeof import('./samples')).sampleTransfers() : null;

const native: AuthdeckTransferNative | null = samples ? samples.native : AuthdeckTransfer;

/** File transfer can run here: a phone build with the native module (or the look build). */
export const transfersRunHere = transfersCanRun(device.runtime, native !== null, TRANSFER_SHOTS);

/**
 * connection.request is typed over protocol 2's methods; the session sends file methods and checks
 * their results (net/messages.ts). Only the controller calls it with these, and only for a
 * computer listing FILE_TRANSFER_FEATURE.
 */
const link: FileLink = samples?.link ?? {
  request: <M extends FileMethod>(method: M, params: FileMethods[M]['params']) =>
    (connection.request as unknown as (m: M, p: FileMethods[M]['params']) => Promise<FileMethods[M]['result']>)(method, params),
};

function connectedComputer(): TransferComputer | null {
  const { status, host, agent } = useLive.getState();
  if (status !== 'online' || !host || !agent || !transferOfferedFor(transfersRunHere, agent, useStore.getState().activeId)) return null;
  return { agentId: agent.agentId, name: agent.name, host };
}

function chosenComputer(): ChosenComputer | null {
  const { agent } = useLive.getState();
  if (!agent || !transferOfferedFor(transfersRunHere, agent, useStore.getState().activeId)) return null;
  return { agentId: agent.agentId, name: agent.name };
}

function computerName(agentId: string): string {
  return useStore.getState().computers.find((c) => c.agentId === agentId)?.name ?? 'The computer';
}

export const transfers: TransferController | null =
  native && transfersRunHere
    ? new TransferController({
        native,
        link,
        computer: connectedComputer,
        chosenComputer,
        computerName,
        storage: {
          load: async () => readSavedTransfers(await AsyncStorage.getItem(SAVED_KEY)),
          save: (saved: SavedTransfers) => AsyncStorage.setItem(SAVED_KEY, JSON.stringify(saved)),
        },
        waiting: {
          load: async () => readWaiting(await AsyncStorage.getItem(WAITING_KEY)),
          save: (waiting) => AsyncStorage.setItem(WAITING_KEY, waitingText(waiting)),
        },
        // The look build's files are made up, so the phone knows nothing of them.
        roomHere: samples ? undefined : roomForDownloads,
        sizeOf: samples ? undefined : sizeNow,
        onScreen: () => AppState.currentState === 'active',
        letGo: dropCopies,
        beforeTransfer: askForNotificationsOnce,
        say: (notice) => useLive.getState().showToast(notice),
      })
    : null;

/** Choosing photos, videos and files for the computer in use. */
export const picking = new Picking({
  hidesTheApp: () => Platform.OS === 'android',
  send: async (files) => transfers?.send(files),
  drop: dropCopies,
  leftBehind: photosLeftBehind,
  say: (notice) => useLive.getState().showToast(notice),
});

/** How far choosing files is. */
export const usePicking = (): PickingState => useZustand(picking.store, ({ state }) => state);

const report = (err: unknown) => console.warn('File transfer:', err instanceof Error ? err.message : String(err));

/** Starts the controller and follows the link, the active computer and shares; returns the stop. */
export function startTransfers(): () => void {
  const controller = transfers;
  if (!controller) return () => undefined;
  const offEvents = onFileEvent((message) => {
    if (message.event === 'file.offered') controller.offered(message.data).catch(report);
  });
  const offForget = connection.onForgetComputer((agentId) => controller.forgetComputer(agentId).catch(report));
  let started = false;
  let stopped = false;
  let computerKey = '';
  const followComputer = () => {
    if (!started || stopped) return;
    const computer = connectedComputer();
    const key = computer ? `${computer.agentId}@${computer.host}` : '';
    if (key === computerKey) return;
    computerKey = key;
    controller.computerChanged().catch(report);
  };
  const offLive = useLive.subscribe(followComputer);
  // Files that waited while the app was away go on, and a share that brought it here is taken up.
  const appState = AppState.addEventListener('change', (state) => {
    if (state !== 'active' || stopped) return;
    picking.cameToFront();
    if (started) controller.cameToFront().catch(report);
  });
  controller
    .start()
    .then(() => {
      if (stopped) return;
      started = true;
      followComputer();
      return picking.takeLeftBehind();
    })
    .catch(report);
  return () => {
    stopped = true;
    offEvents();
    offForget();
    offLive();
    appState.remove();
    controller.stop();
  };
}

/** The transfer list, offers and shares; empty where transfers don't run. */
export const transferStore = transfers?.store ?? createStore<TransferView>(() => EMPTY_VIEW);

/** Reads them, drawing anew when what `select` finds changes. */
export function useTransfers<T>(select: (view: TransferView) => T): T {
  return useZustand(transferStore, select);
}

/** "Send files" and the transfer settings show: transfers run here and the active computer serves them. */
export function useFileTransferOffered(): boolean {
  const agent = useLive((s) => s.agent);
  const activeId = useStore((s) => s.activeId);
  return transferOfferedFor(transfersRunHere, agent, activeId);
}
