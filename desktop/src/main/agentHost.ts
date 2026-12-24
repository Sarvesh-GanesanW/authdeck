import os from 'node:os';
import { Notification } from 'electron';
import { startAgent, type RunningAgent } from '../../../agent/src/agent';
import { lanAddresses, pairUrl } from '../../../agent/src/banner';
import { carryOverLegacyHome, loadConfig, loadLinkKey, receiveDirFor, type AgentConfig } from '../../../agent/src/config';
import { linkKeyWords } from '../../../agent/src/link/keys';
import type { AskHere } from '../../../agent/src/deck/deckAgent';
import type { EnvAgentEvent } from '../../../agent/src/envSocketContract';
import type { AgentEvent } from '../../../agent/src/events';
import { openPairingWindow } from '../../../agent/src/pairing';
import { PortInUseError } from '../../../agent/src/server';
import { receivingDevices } from '../../../agent/src/transfer/receivers';
import { GrantTracker, envActivityItem, type DesktopEndReason } from '../shared/envView';
import type { ActivityItem, ActivityOutcome, AgentStatus, DeviceView, EnvGrant, ReceiveDirView, ReceiverView, WebsitePin, WebsitesView } from '../shared/state';
import { TransferBook, isTransferEvent, shortFolder, type DeviceNames, type TransferNotice, type TransferRowView } from '../shared/transfers';
import { envControl, withEnvEvents } from './envBridge';
import { notificationOptions } from './notificationText';
import { qrImage } from './qr';

const ACTIVITY_LIMIT = 50;

/** A phone set a vault on this computer aside (vault.retire): the user hears of it even with the window closed. */
function vaultRetiredText(info: { deviceName: string | null; keptUntil: number }): string {
  const until = new Date(info.keptUntil).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
  return `Your AuthDeck vault was replaced from ${info.deviceName ?? 'a paired device'}. The old backup is kept until ${until}.`;
}

function notifyVaultRetired(info: { deviceName: string | null; keptUntil: number }): void {
  if (!Notification.isSupported()) return;
  new Notification(notificationOptions({ title: 'AuthDeck', body: vaultRetiredText(info) })).show();
}

export interface AgentHostDeps {
  startAgent: typeof startAgent;
  carryOverLegacyHome: typeof carryOverLegacyHome;
  onVaultRetired: typeof notifyVaultRetired;
  log: (line: string) => void;
  /** Asks at this computer before a marked key runs for a website. */
  onAsk?: AskHere;
}

const DEFAULT_DEPS: AgentHostDeps = {
  startAgent,
  carryOverLegacyHome,
  onVaultRetired: notifyVaultRetired,
  log: (line) => console.log(line),
};

/** Runs the agent in this process and keeps what the window and tray show about it. */
export class AgentHost {
  private agent: RunningAgent | null = null;
  private starting: Promise<void> | null = null;
  private stopping = false;
  private status: AgentStatus = { state: 'starting' };
  private sitePin: WebsitePin | null = null;
  private activity: ActivityItem[] = [];
  private readonly grants = new GrantTracker();
  private readonly transfers = new TransferBook(Date.now);
  /** The settings for a run of transfer events, which change none of them: not read from disk again for every file. */
  private settings: AgentConfig | null = null;
  private readonly deps: AgentHostDeps;

  constructor(
    private readonly home: string,
    private readonly hostAppName: string,
    /** Called after every change; `event` is set when an agent event caused it. */
    private readonly onChange: (event?: AgentEvent) => void,
    /** A transfer finished: show its notification; clicking one for a received file shows it in its folder. */
    private readonly notify: (notice: TransferNotice) => void = () => {},
    deps: Partial<AgentHostDeps> = {},
  ) {
    this.deps = { ...DEFAULT_DEPS, ...deps };
  }

  get running(): RunningAgent | null {
    return this.agent;
  }

  start(): Promise<void> {
    if (this.agent) return Promise.resolve();
    if (this.starting) return this.starting;
    let startPromise!: Promise<void>;
    startPromise = Promise.resolve()
      .then(() => this.runStart())
      .finally(() => {
        if (this.starting === startPromise) this.starting = null;
      });
    this.starting = startPromise;
    return startPromise;
  }

  private async runStart(): Promise<void> {
    this.status = { state: 'starting' };
    try {
      // Before the first onChange, which reads (and would otherwise create) the config.
      this.deps.carryOverLegacyHome();
      this.onChange();
      const options = {
        dryRun: false,
        hostAppName: this.hostAppName,
        onEvent: (event: AgentEvent) => this.handle(event),
        onVaultRetired: this.deps.onVaultRetired,
        onAsk: this.deps.onAsk,
      };
      const started = await this.deps.startAgent(withEnvEvents(options, (event) => this.handleEnv(event)), this.deps.log);
      if (this.stopping) {
        await started.stop();
        return;
      }
      this.agent = started;
      this.grants.update(envControl(this.agent)?.grants() ?? [], undefined, Date.now());
    } catch (err) {
      this.status = err instanceof PortInUseError ? { state: 'port-in-use', port: err.port } : { state: 'failed', message: (err as Error).message };
    }
    this.onChange();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    try {
      await this.starting;
      await this.agent?.stop();
      this.agent = null;
      this.grants.clear();
    } finally {
      this.stopping = false;
    }
  }

  config(): AgentConfig {
    return loadConfig(this.home);
  }

  agentStatus(): AgentStatus {
    return this.status;
  }

  recentActivity(): ActivityItem[] {
    return this.activity;
  }

  openGrants(): EnvGrant[] {
    return this.grants.grants;
  }

  /** End now in the window or the tray; the agent tells the device that allowed it. */
  endGrant(grantId: string): void {
    envControl(this.agent)?.endGrant(grantId);
  }

  /** End all in the window or the tray, or the computer locked or went to sleep. */
  endAllGrants(reason: DesktopEndReason): void {
    envControl(this.agent)?.endAllGrants(reason);
  }

  devices(): DeviceView[] {
    const connected = this.agent?.connectedDeviceIds() ?? new Set<string>();
    return this.config().devices.map((device) => ({
      deviceId: device.deviceId,
      deviceName: device.deviceName,
      form: device.form,
      connected: connected.has(device.deviceId),
      lastSeenAt: device.lastSeenAt,
      needsRepair: device.linkKey === undefined,
    }));
  }

  websites(): WebsitesView | null {
    return this.agent?.websites.view() ?? null;
  }

  websitePin(): WebsitePin | null {
    return this.sitePin;
  }

  /** Phones and tablets that can be sent files now, connected ones first. */
  receivers(): ReceiverView[] {
    if (this.agent?.transferPort == null) return [];
    const usable = this.devices().map((device) => ({ ...device, canConnect: !device.needsRepair }));
    return receivingDevices(usable, Date.now()).map(({ deviceId, deviceName, connected }) => ({ deviceId, deviceName, connected }));
  }

  receiveDir(config: AgentConfig = this.config()): string {
    return receiveDirFor(config, os.homedir());
  }

  receiveDirView(): ReceiveDirView | null {
    if (this.agent?.transferPort == null) return null;
    const full = this.receiveDir();
    return { full, short: shortFolder(full, os.homedir()) };
  }

  transferRows(): TransferRowView[] {
    return this.transfers.views(this.deviceNames());
  }

  savedFile(rowId: string): { path: string; folder: string } | null {
    return this.transfers.saved(rowId);
  }

  transferCancelIds(rowId: string): string[] {
    return this.transfers.cancelIds(rowId);
  }

  private deviceNames({ devices }: AgentConfig = this.config()): DeviceNames {
    const connected = this.agent?.connectedDeviceIds() ?? new Set<string>();
    return {
      name: (deviceId) => devices.find((device) => device.deviceId === deviceId)?.deviceName ?? 'A device',
      isConnected: (deviceId) => connected.has(deviceId),
    };
  }

  /** Re-reads the network so the QR code follows a change of Wi-Fi. */
  refreshAddresses(): void {
    if (this.status.state !== 'running') return;
    this.showRunning(this.status.port, lanAddresses(os.networkInterfaces()));
  }

  private showRunning(port: number, hosts: string[]): void {
    const config = this.config();
    // The agent made the key before it started listening; this only reads it.
    const linkKey = loadLinkKey(this.home).public;
    const window = openPairingWindow(config, Date.now());
    // A PIN for a website is shown beside that website, never as the PIN for a phone.
    this.sitePin = window?.site ? { site: window.site, pin: window.pin, closesAt: window.closesAt } : null;
    const pairing = window && !window.site
      ? { pin: window.pin, qr: qrImage(pairUrl({ name: config.name, port, hosts, linkKey, pairSecret: window.pairSecret })), closesAt: window.closesAt }
      : null;
    this.status = { state: 'running', port, hosts, keyWords: linkKeyWords(linkKey), pairing };
  }

  private addActivity(items: ActivityItem[]): void {
    this.activity = [...items, ...this.activity].slice(0, ACTIVITY_LIMIT);
  }

  private handleEnv(event: EnvAgentEvent): void {
    switch (event.type) {
      case 'env.activity':
        this.addActivity([envActivityItem(event.entry)]);
        break;
      case 'env.grants.changed':
        this.addActivity(this.grants.update(event.grants, event.ended, Date.now()));
        break;
    }
    this.onChange();
  }

  private handle(event: AgentEvent): void {
    if (!isTransferEvent(event)) this.settings = null;
    switch (event.type) {
      case 'listening':
        this.showRunning(event.port, event.hosts);
        break;
      case 'pairing.changed':
        if (this.status.state === 'running') this.showRunning(this.status.port, this.status.hosts);
        break;
      case 'action.started': {
        this.addActivity([{ kind: 'action', id: event.actionId, at: event.at, title: event.title, detail: event.detail, outcome: { state: 'running' }, ...(event.site ? { site: event.site } : {}) }]);
        break;
      }
      case 'action.finished': {
        const outcome: ActivityOutcome = event.ok
          ? { state: 'done', durationMs: event.durationMs, exitCode: event.exitCode }
          : { state: 'failed', durationMs: event.durationMs, failure: event.failure };
        this.activity = this.activity.map((item) => (item.kind === 'action' && item.id === event.actionId ? { ...item, outcome } : item));
        break;
      }
      case 'device.paired':
      case 'device.connected':
      case 'device.disconnected':
      case 'device.revoked':
      case 'websites.changed':
        break;
      case 'transfer.offered':
      case 'transfer.offerEnded':
      case 'transfer.progress':
      case 'transfer.ended': {
        this.settings ??= this.config();
        const receiveDir = event.type === 'transfer.ended' && event.receiveDir ? event.receiveDir : this.receiveDir(this.settings);
        const notice = this.transfers.apply(event, this.deviceNames(this.settings), receiveDir);
        if (notice) this.notify(notice);
        break;
      }
    }
    this.onChange(event);
  }
}
