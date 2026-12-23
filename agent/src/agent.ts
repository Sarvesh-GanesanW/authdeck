import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import packageJson from '../package.json';
import { runBackgroundCommand } from './actions/background';
import type { BuildContext, PlatformActions } from './actions/context';
import { linuxActions } from './actions/linux';
import { macActions } from './actions/mac';
import { ActionRunner } from './actions/runner';
import { windowsActions } from './actions/windows';
import { AppCatalog, type AppScanner } from './apps/catalog';
import { scanLinuxApps } from './apps/linux';
import { scanMacApps } from './apps/mac';
import { scanWindowsApps } from './apps/windows';
import { bannerText, lanAddresses } from './banner';
import { sendableFocus } from './resultLimits';
import {
  AGENT_LOCK_WAIT_MS,
  authdeckHome,
  generatePairSecret,
  generatePin,
  loadConfig,
  loadLinkKey,
  receiveDirFor,
  updateConfig,
  watchConfig,
  type AgentConfig,
  type ShellPreference,
  type TerminalPreference,
} from './config';
import { describePlan } from './plan';
import type { AgentEventListener } from './events';
import { EnvAgent } from './env/envAgent';
import { EnvCommandFailure, type SocketHandler } from './env/socketServer';
import type { EnvAgentControl, EnvAgentEventListener } from './envSocketContract';
import { newEnvSocketPath } from './envSocketPath';
import { DryRunExecutor, PlanExecutor } from './executor';
import { macHostAppName } from './failures';
import { putBackAllMovedAside } from './files';
import { FocusTracker, createFocusProbe, createFrontCheck, focusSupported } from './focus';
import { createFocusReturn, type FocusReturn } from './focusReturn';
import { currentPlatform, type HostContext } from './host';
import { LinuxIconResolver } from './icons/linux';
import { IconService } from './icons/service';
import { PAIRING_WINDOW_MS, Pairing, allowedWebsites, printableName, type PairingWindow } from './pairing';
import { WinHelper } from './platform/winHelper';
import { runProcess } from './proc';
import { DeckAgent, type AskHere } from './deck/deckAgent';
import { WebsiteControl } from './deck/control';
import { SiteKeys } from './deck/siteKeys';
import {
  DECK_FEATURE,
  DEFAULT_TRANSFER_PORT,
  ENV_FEATURE,
  FILE_TRANSFER_FEATURE,
  PROTOCOL_VERSION,
  SITE_KEYS_FEATURE,
  WORK_FEATURE,
  type AgentFeature,
  type AgentInfo,
  type Platform,
} from './protocol';
import { handleSend, type SendDeps } from './transfer/sendCommand';
import { FileTransfers, type FileTransfersDeps } from './transfer/service';
import type { TransferFaults } from './transfer/routes';
import { AgentServer, logSafe, type ServerDeps } from './server';
import { createToolLookup } from './which';
import { VaultAuthors } from './vaultAuthors';
import { personalVaultRoot, VaultStore } from './vaultStore';
import { VaultWatcher } from './vaultWatcher';
import { WorkRecipes } from './work/recipes';

export const AGENT_VERSION: string = packageJson.version;

const RESCAN_INTERVAL_MS = 10 * 60 * 1000;
const RUN_SCRIPT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** A pairing window that could not be closed when it ran out is tried again after this long. */
const WINDOW_RETRY_MS = 2000;

const PLATFORM_ACTIONS: Record<Platform, PlatformActions> = { macos: macActions, windows: windowsActions, linux: linuxActions };

export interface AgentOptions {
  port?: number;
  dryRun: boolean;
  /** Receives structured events alongside the log lines. */
  onEvent?: AgentEventListener;
  /** The app macOS asks permission for, when the agent runs inside one (the desktop app). */
  hostAppName?: string;
  /** Told when a device retired a vault on this computer; the desktop app shows a notification. The log has a line either way. */
  onVaultRetired?: ServerDeps['onVaultRetired'];
  /** Env activity and grant changes, for the desktop app's Activity list and grant banner. */
  onEnvEvent?: EnvAgentEventListener;
  /**
   * The file-transfer port. Defaults to agent.json's `transferPort` (47475); with `port: 0` (an
   * agent on any free port, as tests run it) it defaults to 0 too, so it never takes the real one.
   */
  transferPort?: number;
  /** Tests only: faults on the transfer port (reliability tests). */
  transferFaults?: TransferFaults;
  /** Asks at this computer before a marked key runs for a website. Without it such a key is refused. */
  onAsk?: AskHere;
  /** Another address for the socket of env sets; tests give their own. */
  envSocket?: string;
}

export interface RunningAgent {
  port: number;
  stop: () => Promise<void>;
  /** Opens pairing for 10 minutes with a new PIN and QR secret (again, if it was open). */
  openPairing: () => PairingWindow;
  /** Closes pairing; the PIN and QR code shown no longer work. */
  closePairing: () => void;
  /** The open pairing window with its PIN and QR secret, or null while pairing is closed. */
  pairingWindow: () => PairingWindow | null;
  /** Unpairs one device and cuts off its connections. Returns false when it was not paired. */
  revokeDevice: (deviceId: string) => boolean;
  connectedDeviceIds: () => Set<string>;
  /** Saves the preference and uses it for the next command. */
  setTerminal: (terminal: TerminalPreference) => void;
  setShell: (shell: ShellPreference) => void;
  /** Saves the shared folder for team vaults (null to stop using one) and watches it. */
  setTeamFolder: (folder: string | null) => void;
  /** The websites that may show the deck, their browsers, the project folders and the marks on keys. */
  websites: WebsiteControl;
  /** Env sets: open grants, End now, and ending every grant on lock or sleep. Inert when env sets couldn't start. */
  env: EnvAgentControl;
  /** The bound file-transfer port, or null when file transfer is off (the log says why). */
  transferPort: number | null;
  /**
   * "Send to phone": puts a file up for a paired device, which gets `file.offered` now or when it
   * next connects, for 10 minutes. Rejects with a message for the user when it can't.
   */
  offerToDevice: (deviceId: string, path: string) => Promise<{ offerId: string; name: string; size: number }>;
  /** Cancel on the computer: ends an offer (offerId) or a transfer (transferId). False when neither is open. */
  cancelTransfer: (id: string) => Promise<boolean>;
  /** Saves where received files go (an absolute folder), used from the next offer on. */
  setReceiveDir: (folder: string) => void;
}

/** What RunningAgent.env does when env sets couldn't start: there are never any grants. */
const ENV_OFF: EnvAgentControl = { grants: () => [], endGrant: () => false, endAllGrants: () => {} };

/**
 * Starts file transfer (the TLS identity and the transfer port). On failure the agent runs
 * without it, says why in the log, and doesn't list FILE_TRANSFER_FEATURE.
 */
async function startFileTransfers(deps: FileTransfersDeps, log: (line: string) => void): Promise<FileTransfers | null> {
  try {
    return await FileTransfers.start(deps);
  } catch (err) {
    // A file-system error's message names a path; the log gets its code.
    const code = (err as NodeJS.ErrnoException).code;
    log(`File transfer is off: ${code ? `the AuthDeck folder could not be used (${code}).` : (err as Error).message}`);
    return null;
  }
}

/**
 * Starts env sets (the registry and the local socket). On failure the agent runs without them,
 * says why in the log, and doesn't list ENV_FEATURE.
 */
async function startEnv(home: string, computerName: string, options: AgentOptions, log: (line: string) => void, handleSend: SocketHandler): Promise<EnvAgent | null> {
  let env: EnvAgent;
  try {
    env = new EnvAgent({
      home,
      socketPath: options.envSocket ?? newEnvSocketPath(home, process.platform),
      platform: process.platform,
      agentVersion: AGENT_VERSION,
      log,
      onEvent: options.onEnvEvent,
      handleSend,
      computerName,
    });
    await env.start();
  } catch (err) {
    log(`Env sets are off: ${(err as Error).message}`);
    return null;
  }
  return env;
}

function loginShell(): string | undefined {
  try {
    return os.userInfo().shell ?? undefined;
  } catch {
    return undefined;
  }
}

function scannerFor(host: HostContext): AppScanner {
  switch (host.platform) {
    case 'macos':
      return () => scanMacApps(host.home);
    case 'windows':
      return scanWindowsApps;
    case 'linux':
      return () => scanLinuxApps(host);
  }
}

/** Paired device ids that were removed or re-keyed between two snapshots of agent.json. */
function revokedDeviceIds(previous: AgentConfig, current: AgentConfig): Set<string> {
  const currentKeys = new Map<string, string>();
  for (const device of current.devices) {
    if (device.linkKey !== undefined) currentKeys.set(device.deviceId, device.linkKey);
  }
  const revoked = new Set<string>();
  for (const device of previous.devices) {
    if (device.linkKey === undefined) continue;
    if (currentKeys.get(device.deviceId) !== device.linkKey) revoked.add(device.deviceId);
  }
  return revoked;
}

/** Terminal scripts written for Windows terminal windows are only needed for a moment. */
function removeOldRunScripts(dir: string): void {
  for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    const file = path.join(dir, name);
    try {
      if (Date.now() - fs.statSync(file).mtimeMs > RUN_SCRIPT_MAX_AGE_MS) fs.rmSync(file);
    } catch {
      // Still in use or already gone.
    }
  }
}

export async function startAgent(options: AgentOptions, write: (line: string) => void = console.log): Promise<RunningAgent> {
  // A line may quote what a website, a phone or a repo sent, so none can drive a terminal or look like two lines.
  const log = (line: string) => write(logSafe(line));
  const home = authdeckHome();
  putBackAllMovedAside(home);
  const config = loadConfig(home);
  const port = options.port ?? config.port;
  // launchd starts the agent without SHELL; commands should still get the user's login shell.
  const env = { ...process.env, SHELL: process.env.SHELL || loginShell() };
  const emit: AgentEventListener = options.onEvent ?? (() => {});
  const host: HostContext = { platform: currentPlatform(), home: os.homedir(), env, hasTool: createToolLookup(env) };
  // Kept in step with agent.json by the config watch below, so a renamed computer gives the same
  // name in discovery, the handshake and the QR code, and /hello never reads the file.
  let computerName = config.name;
  const agentInfo: AgentInfo = {
    agentId: config.agentId,
    get name() {
      return computerName;
    },
    platform: host.platform,
    version: AGENT_VERSION,
    protocol: PROTOCOL_VERSION,
  };

  let server: AgentServer | null = null;
  // agent.json as last read or written. The pairing check before every request reads this, not the
  // file: this process's writes land here at once, other processes' through the watch below.
  let cachedConfig = config;
  const readConfig = () => cachedConfig;
  const siteKeys = new SiteKeys({
    home,
    config: readConfig,
    changed: () => {
      server?.broadcast('apps.changed', {});
      emit({ type: 'websites.changed' });
    },
    log,
  });
  const catalog = new AppCatalog(scannerFor(host), () => server?.broadcast('apps.changed', {}), () => siteKeys.entries());
  const winHelper = host.platform === 'windows' ? new WinHelper(home) : null;
  const scratchDir = path.join(home, 'run');
  removeOldRunScripts(scratchDir);
  const ctx: BuildContext = { ...host, terminal: config.terminal, shell: config.shell, scratchDir, newId: () => crypto.randomUUID() };
  const hostAppName = options.hostAppName ?? macHostAppName(env);
  const focusReturn: FocusReturn = options.dryRun
    ? { supported: true, returnFocus: async () => log('  [dry-run] bring back the app that was in front before the deck') }
    : createFocusReturn({ ...host, ownPid: process.pid, runCommand: runProcess, winHelper, hostAppName });

  const focusDeps = { platform: host.platform, env: host.env, hasTool: host.hasTool, apps: () => catalog.snapshot(), winHelper };
  const runner = new ActionRunner({
    ctx,
    actions: PLATFORM_ACTIONS[host.platform],
    catalog,
    executor: options.dryRun ? new DryRunExecutor((lines) => lines.split('\n').forEach(log)) : new PlanExecutor({ hostAppName, winHelper }),
    runBackground: options.dryRun
      ? async (shell, cwd, timeoutSec) => {
          const [line] = describePlan([{ kind: 'run', cmd: shell.cmd, args: shell.args, purpose: 'run the command', failure: 'plain' }]);
          log(`  [dry-run] ${line}  (in ${cwd}, timeout ${timeoutSec} s)`);
          return { exitCode: 0, output: '' };
        }
      : runBackgroundCommand,
    log,
    focusReturn,
    siteKeys,
    isInFront: options.dryRun ? async () => true : createFrontCheck(focusDeps),
  });

  let focusErrorLogged = false;
  const focus = new FocusTracker(
    createFocusProbe(focusDeps),
    (info) => server?.broadcast('focus', sendableFocus(info)),
    focusSupported(focusDeps),
    (err) => {
      if (focusErrorLogged) return;
      focusErrorLogged = true;
      log(`Could not read the focused app (further errors hidden): ${(err as Error).message}`);
    },
  );

  // `authdeck send` shares env's socket, which starts before file transfer does.
  let files: FileTransfers | null = null;
  const handleSendRequest: SocketHandler = (request) => {
    if (!files) throw new EnvCommandFailure({ code: 'transfer-off' });
    return handleSend(sendDeps(files), request);
  };
  const sendDeps = (transfers: FileTransfers): SendDeps => ({
    devices: () => {
      const connected = server?.connectedDeviceIds() ?? new Set<string>();
      return cachedConfig.devices.map((d) => ({ ...d, canConnect: d.linkKey !== undefined, connected: connected.has(d.deviceId) }));
    },
    offerToDevice: (deviceId, file) => transfers.offerToDevice(deviceId, file),
    cancelOnComputer: (id) => transfers.cancelOnComputer(id),
    subscribe: (listener) => transfers.subscribe(listener),
    now: Date.now,
  });
  const envAgent = await startEnv(home, config.name, options, log, async (request) => handleSendRequest(request));
  const features: AgentFeature[] = [...(envAgent ? [ENV_FEATURE] as const : []), DECK_FEATURE, WORK_FEATURE, SITE_KEYS_FEATURE];

  const linkKey = loadLinkKey(home);
  let shownWindow: string | null = null;
  let windowTimer: NodeJS.Timeout | null = null;
  // Tells the host about a changed window once, whoever changed it, and closes it when it runs out.
  const pairingMaybeChanged = () => {
    const window = pairing.window();
    const key = JSON.stringify(window);
    if (key === shownWindow) return;
    shownWindow = key;
    if (windowTimer) clearTimeout(windowTimer);
    windowTimer = window ? setTimeout(() => expireWindow(window.closesAt), Math.max(0, window.closesAt - Date.now())) : null;
    windowTimer?.unref();
    emit({ type: 'pairing.changed' });
  };
  // Runs in a timer: a failure is logged and tried again shortly, never thrown.
  const expireWindow = (closesAt: number) => {
    try {
      pairing.expireWindow(closesAt);
    } catch (err) {
      log(`Could not close pairing when it ran out: ${(err as Error).message}. Trying again.`);
      windowTimer = setTimeout(() => expireWindow(closesAt), WINDOW_RETRY_MS);
      windowTimer.unref();
    }
  };
  // The agent never waits long for agent.json: a write that can't get the lock fails at once.
  let deck: DeckAgent | null = null;
  const notifyRevoked = (deviceIds: Iterable<string>) => {
    for (const deviceId of deviceIds) {
      envAgent?.deviceUnpaired(deviceId);
      files?.deviceUnpaired(deviceId);
      emit({ type: 'device.revoked', deviceId });
    }
  };
  const reloadConfig = () => {
    const previous = cachedConfig;
    cachedConfig = loadConfig(home);
    computerName = cachedConfig.name;
    const revoked = revokedDeviceIds(previous, cachedConfig);
    if (server) {
      for (const deviceId of server.dropUnpaired()) revoked.add(deviceId);
    }
    notifyRevoked(revoked);
    deck?.settingsChanged();
  };
  const update = (change: (config: AgentConfig) => void) => {
    cachedConfig = updateConfig(home, change, AGENT_LOCK_WAIT_MS);
    deck?.settingsChanged();
    return cachedConfig;
  };
  const pairing = new Pairing({
    load: () => loadConfig(home),
    update,
    cached: () => cachedConfig,
    refresh: reloadConfig,
    newPin: generatePin,
    newPairSecret: generatePairSecret,
    onPairingChanged: pairingMaybeChanged,
  });
  // A PIN or QR code shown before this start never works again.
  pairing.closeWindow();
  let teamFolder = config.teamFolder ? path.resolve(config.teamFolder) : null;
  const vaults = new VaultStore({ personal: personalVaultRoot(home), team: () => teamFolder }, log);
  const vaultWatcher = new VaultWatcher({
    roots: () => vaults.watchRoots().map((r) => r.root),
    onChange: (vaultId) => server?.broadcast('vault.changed', { vaultId }),
    log,
  });
  const transferPort = options.transferPort ?? (options.port === 0 ? 0 : (config.transferPort ?? DEFAULT_TRANSFER_PORT));
  files = await startFileTransfers(
    {
      home,
      port: transferPort,
      receiveDir: () => receiveDirFor(cachedConfig, host.home),
      isPaired: (deviceId) => cachedConfig.devices.some((d) => d.deviceId === deviceId && d.linkKey !== undefined),
      deviceName: (deviceId) => printableName(cachedConfig.devices.find((d) => d.deviceId === deviceId)?.deviceName ?? 'A device'),
      platform: host.platform,
      log,
      emit,
      faults: options.transferFaults,
    },
    log,
  );
  if (files) features.push(FILE_TRANSFER_FEATURE);
  agentInfo.features = features;
  // Cut it off first: even if agent.json can't be written right now, it is out at once.
  const revokeDevice = (deviceId: string): boolean => {
    server?.disconnectDevice(deviceId);
    if (!pairing.revoke(deviceId)) return false;
    envAgent?.deviceUnpaired(deviceId);
    files?.deviceUnpaired(deviceId);
    emit({ type: 'device.revoked', deviceId });
    return true;
  };
  const icons = new IconService(path.join(home, 'icons'), host.platform === 'linux' ? new LinuxIconResolver(host.env, host.home) : null);
  const work = new WorkRecipes({ home, config: readConfig, catalog, runner, dryRun: options.dryRun, log });
  deck = new DeckAgent({ home, platform: host.platform, config: readConfig, catalog, icons, runner, work, siteKeys, ask: options.onAsk, log, emit });
  const websites = new WebsiteControl({
    config: readConfig,
    update,
    catalog,
    commandKeys: () => deck?.commandKeys() ?? [],
    phoneKeys: (site) => siteKeys.countOf(site),
    openPairing: (site) => pairing.openWindow(PAIRING_WINDOW_MS, site),
    closePairing: () => pairing.closeWindow(),
    dropUnpaired: () => {
      for (const deviceId of server?.dropUnpaired() ?? []) emit({ type: 'device.revoked', deviceId });
    },
    changed: () => emit({ type: 'websites.changed' }),
  });
  server = new AgentServer({
    agentInfo,
    port,
    home: host.home,
    platform: host.platform,
    pairing,
    linkKey,
    catalog,
    icons,
    runner,
    focus,
    vaults,
    vaultAuthors: VaultAuthors.load(home, log),
    unpairDevice: (deviceId) => {
      const deviceName = cachedConfig.devices.find((d) => d.deviceId === deviceId)?.deviceName ?? 'A device';
      return revokeDevice(deviceId) ? { deviceName } : null;
    },
    onVaultRetired: options.onVaultRetired,
    log,
    emit,
    env: envAgent ?? undefined,
    files: files ?? undefined,
    deck,
    websites: () => allowedWebsites(cachedConfig),
    onWebsiteRefused: (origin) => websites.refused(origin),
  });
  let boundPort: number;
  try {
    boundPort = await server.listen();
  } catch (err) {
    await envAgent?.stop();
    await files?.stop();
    throw err;
  }
  // A setup step that throws after this point must not leave the port bound with no agent behind it.
  let stopWatchingConfig: () => void = () => {};
  try {
    vaultWatcher.start();
    // `devices --revoke-all` and `pair` from a terminal write agent.json; act on them right away.
    stopWatchingConfig = watchConfig(home, () => {
      try {
        reloadConfig();
        pairingMaybeChanged();
      } catch (err) {
        // agent.json mid-change or unreadable: the next change, or the keepalive check, catches up.
        log(`Could not read the changed agent.json: ${(err as Error).message}`);
      }
    });
    const addresses = lanAddresses(os.networkInterfaces());
    write(bannerText({ name: loadConfig(home).name, version: AGENT_VERSION, port: boundPort, addresses, dryRun: options.dryRun, linkKey: linkKey.public }));
    emit({ type: 'listening', port: boundPort, hosts: addresses });
  } catch (err) {
    stopWatchingConfig();
    vaultWatcher.stop();
    await envAgent?.stop();
    await files?.stop();
    await server.close().catch(() => {});
    throw err;
  }

  const scan = () =>
    catalog.rescan().catch((err: Error) => log(`Could not list installed apps: ${err.message}`));
  void scan().then(() => log(`Found ${catalog.snapshot().length} apps.`));
  const rescanTimer = setInterval(() => void scan(), RESCAN_INTERVAL_MS);
  rescanTimer.unref();

  return {
    port: boundPort,
    stop: async () => {
      clearInterval(rescanTimer);
      if (windowTimer) clearTimeout(windowTimer);
      stopWatchingConfig();
      vaultWatcher.stop();
      winHelper?.stop();
      await envAgent?.stop();
      await files?.stop();
      await server.close();
    },
    openPairing: () => pairing.openWindow(PAIRING_WINDOW_MS),
    closePairing: () => pairing.closeWindow(),
    pairingWindow: () => pairing.window(),
    revokeDevice,
    connectedDeviceIds: () => server.connectedDeviceIds(),
    setTerminal: (terminal) => {
      update((latest) => (latest.terminal = terminal));
      ctx.terminal = terminal;
    },
    setShell: (shell) => {
      update((latest) => (latest.shell = shell));
      ctx.shell = shell;
    },
    setTeamFolder: (folder) => {
      teamFolder = folder ? path.resolve(folder) : null;
      update((latest) => {
        if (teamFolder) latest.teamFolder = teamFolder;
        else delete latest.teamFolder;
      });
      vaultWatcher.start();
    },
    websites,
    env: envAgent ?? ENV_OFF,
    transferPort: files?.port ?? null,
    offerToDevice: (deviceId, path) => {
      if (!files) return Promise.reject(new Error('File transfer is off on this computer. The agent\'s log says why.'));
      return files.offerToDevice(deviceId, path);
    },
    cancelTransfer: (id) => files?.cancelOnComputer(id) ?? Promise.resolve(false),
    setReceiveDir: (folder) => {
      update((latest) => (latest.receiveDir = path.resolve(folder)));
    },
  };
}
