import type { ActionFailure } from '../../../agent/src/events';
import type { WebsitesView } from '../../../agent/src/deck/control';
import type { DeviceForm, EnvGrant, Platform } from '../../../agent/src/protocol';
import type { TransferRowView } from './transfers';

export type { EnvGrant, Platform, WebsitesView };

export type AgentStatus =
  | { state: 'starting' }
  | { state: 'running'; port: number; hosts: string[]; keyWords: string[]; pairing: PairingView | null }
  | { state: 'port-in-use'; port: number }
  | { state: 'failed'; message: string };

/** The open pairing window: its PIN and QR code work until `closesAt` (ms since the epoch). */
export interface PairingView {
  pin: string;
  qr: QrImage;
  closesAt: number;
}

/** A QR code as one SVG path over a size × size grid. */
export interface QrImage {
  size: number;
  path: string;
}

export interface DeviceView {
  deviceId: string;
  deviceName: string;
  /** Unknown for devices paired by an older app. */
  form?: DeviceForm;
  connected: boolean;
  lastSeenAt: string;
  /** Paired before the connection was encrypted; it cannot connect until it pairs again. */
  needsRepair: boolean;
}

export type ActivityOutcome =
  | { state: 'running' }
  | { state: 'done'; durationMs: number; exitCode?: number }
  | { state: 'failed'; durationMs: number; failure: ActionFailure };

/** A PIN that works for one website only, until `closesAt`. */
export interface WebsitePin {
  site: string;
  pin: string;
  closesAt: number;
}

export interface ActivityEntry {
  id: number;
  at: number;
  /** The website that asked for it, when one did. */
  site?: string;
  title: string;
  detail: string;
  outcome: ActivityOutcome;
}

/** A row about env sets: the words come from the agent, or from the desktop app for a grant that ended. */
export interface EnvActivityRow {
  at: number;
  title: string;
  detail: string;
  outcome: { text: string; tone: 'ok' | 'warn' | 'bad' | 'idle' };
}

/** One line of the Activity list: an action a device ran, or an env set request, answer or grant end. */
export type ActivityItem = ({ kind: 'action' } & ActivityEntry) | ({ kind: 'env' } & EnvActivityRow);

/**
 * The `authdeck` command on the PATH. `location` is the file or folder it lives in.
 * stale: ours, but for another copy of the app (it was moved). taken: another program's file.
 * Linux only: `onPath` is false while ~/.local/bin is not on the PATH yet.
 */
export type CliPathState =
  | { state: 'absent'; location: string }
  | { state: 'installed'; location: string; onPath: boolean }
  | { state: 'stale'; location: string }
  | { state: 'taken'; location: string };

export interface CommandRunnerChoice {
  value: string;
  label: string;
}

/** Where `command` keys run: the macOS terminal app or the Windows shell. Null on Linux. */
export interface CommandRunner {
  current: string;
  choices: CommandRunnerChoice[];
}

export interface ViewState {
  platform: Platform;
  version: string;
  computerName: string;
  agent: AgentStatus;
  devices: DeviceView[];
  activity: ActivityItem[];
  /** Open env grants on this computer, soonest to end first. */
  grants: EnvGrant[];
  /** Null when this build has no `authdeck` command to offer. */
  cliPath: CliPathState | null;
  startAtSignIn: boolean;
  commandRunner: CommandRunner | null;
  needsAccessibility: boolean;
  /** The person asked to pair another device while some are already paired. */
  pairingRequested: boolean;
  /** File transfers, newest first; the Activity panel shows them among its rows. */
  transfers: TransferRowView[];
  /** Phones and tablets files can be sent to now (canReceiveFiles), connected ones first. */
  receivers: ReceiverView[];
  /** Where received files are saved; null while file transfer is off. */
  receiveDir: ReceiveDirView | null;
  /** The websites that may show the deck, with project folders and marked keys. Null while no agent runs. */
  websites: WebsitesView | null;
  websitePin: WebsitePin | null;
  /** Browsers of websites with an open connection. */
  connectedBrowsers: string[];
  /** The person opened the Websites view. */
  websitesRequested: boolean;
}

export interface ReceiverView {
  deviceId: string;
  deviceName: string;
  connected: boolean;
}

/** What the right mouse button was pressed on: a row of a device, a file or a website, or none of them. */
export interface MenuTarget {
  deviceId?: string;
  rowId?: string;
  site?: string;
}

/** Where it was pressed, in the window. */
export interface MenuPoint {
  x: number;
  y: number;
}

export interface ReceiveDirView {
  /** "~/Downloads/AuthDeck". */
  short: string;
  full: string;
}

/** Whether the window shows the Websites view. */
export function showsWebsites(state: ViewState): boolean {
  return state.agent.state === 'running' && state.websitesRequested && state.websites !== null;
}

/** Devices that can connect: those paired before the link was encrypted must pair again. */
export function usableDevices(state: ViewState): number {
  return state.devices.filter((device) => !device.needsRepair).length;
}

/** Whether the window shows the pairing view (no device can connect yet, or one was asked for). */
export function showsPairing(state: ViewState): boolean {
  return state.agent.state === 'running' && !showsWebsites(state) && (usableDevices(state) === 0 || state.pairingRequested);
}

export interface AnchorRect {
  left: number;
  bottom: number;
}

/** What the preload script exposes to the window as `window.authdeck`. */
export interface DesktopApi {
  onState(listener: (state: ViewState) => void): void;
  /** Opens pairing again with a new PIN and QR code. */
  openPairing(): void;
  copyAddress(): void;
  unpair(deviceId: string): void;
  setPairingRequested(requested: boolean): void;
  setStartAtSignIn(enabled: boolean): void;
  chooseCommandRunner(anchor: AnchorRect): void;
  openAccessibilitySettings(): void;
  retryStart(): void;
  /** End now: ends one env grant and tells the device that allowed it. */
  endGrant(grantId: string): void;
  endAllGrants(): void;
  /** Opens the menu that puts the `authdeck` command on the PATH or removes it. */
  chooseCliPath(anchor: AnchorRect): void;
  /** Opens the computer deck window (pairing it first if it isn't paired yet). */
  openDeck(): void;
  /** Reset deck: asks, then forgets the computer deck's storage and unpairs it. */
  resetDeck(): void;
  /** Files dropped on the window: sent to the only device that can receive, or the one picked from a menu. */
  sendDroppedFiles(files: File[]): void;
  /** Send files…: an open dialog, then the same as a drop. */
  pickFilesToSend(): void;
  /** Cancel on a waiting or moving transfer row. */
  cancelTransfer(rowId: string): void;
  /** Show in Finder (Explorer, Files) on a received file's row. */
  showReceivedFile(rowId: string): void;
  /** The settings menu by the status: Save received files to (a folder picker for agent.json's receiveDir). */
  openSettings(anchor: AnchorRect): void;
  /** The right mouse button: the menu of what lies under it. */
  openMenu(target: MenuTarget, at: MenuPoint): void;
  setWebsitesRequested(requested: boolean): void;
  /** Asks to be sure, then puts the website on the list. Resolves with what is wrong with the address, or null. */
  addWebsite(address: string): Promise<string | null>;
  /** Asks, then takes the website off the list with all its browsers. */
  removeWebsite(origin: string): void;
  /** Asks, then forgets one browser of a website. */
  removeBrowser(deviceId: string): void;
  /** Shows a PIN that only this website can use; with null, takes it back. */
  showWebsitePin(origin: string | null): void;
  addProjectFolder(): void;
  removeProjectFolder(number: number): void;
  chooseEditor(number: number, anchor: AnchorRect): void;
  setAskFirst(keyId: string, asks: boolean): void;
  /** The text of the licences, or null when it can't be read. */
  readLicences(): Promise<string | null>;
}

export const IPC = {
  state: 'authdeck:state',
  ready: 'authdeck:ready',
  openPairing: 'authdeck:open-pairing',
  copyAddress: 'authdeck:copy-address',
  unpair: 'authdeck:unpair',
  setPairingRequested: 'authdeck:set-pairing-requested',
  setStartAtSignIn: 'authdeck:set-start-at-sign-in',
  chooseCommandRunner: 'authdeck:choose-command-runner',
  openAccessibilitySettings: 'authdeck:open-accessibility-settings',
  retryStart: 'authdeck:retry-start',
  endGrant: 'authdeck:end-grant',
  endAllGrants: 'authdeck:end-all-grants',
  chooseCliPath: 'authdeck:choose-cli-path',
  openDeck: 'authdeck:open-deck',
  resetDeck: 'authdeck:reset-deck',
  sendFiles: 'authdeck:send-files',
  pickFilesToSend: 'authdeck:pick-files-to-send',
  cancelTransfer: 'authdeck:cancel-transfer',
  showReceivedFile: 'authdeck:show-received-file',
  openSettings: 'authdeck:open-settings',
  openMenu: 'authdeck:open-menu',
  setWebsitesRequested: 'authdeck:set-websites-requested',
  addWebsite: 'authdeck:add-website',
  removeWebsite: 'authdeck:remove-website',
  removeBrowser: 'authdeck:remove-browser',
  showWebsitePin: 'authdeck:show-website-pin',
  addProjectFolder: 'authdeck:add-project-folder',
  removeProjectFolder: 'authdeck:remove-project-folder',
  chooseEditor: 'authdeck:choose-editor',
  setAskFirst: 'authdeck:set-ask-first',
  licences: 'authdeck:licences',
} as const;

/** The computer deck pairs as form 'computer', and nothing else does. */
export function isComputerDeck(device: { form?: DeviceForm }): boolean {
  return device.form === 'computer';
}
