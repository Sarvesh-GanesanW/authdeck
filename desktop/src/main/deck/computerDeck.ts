import { Notification, clipboard, dialog, safeStorage, systemPreferences, type BrowserWindow, type IpcMain, type MessageBoxOptions } from 'electron';
import path from 'node:path';
import type { RunningAgent } from '../../../../agent/src/agent.ts';
import { pairUrl } from '../../../../agent/src/banner.ts';
import { loadLinkKey, type AgentConfig } from '../../../../agent/src/config.ts';
import type { DeckAgentAddress, DeckPlatform, DeckSecretProtection } from '../../shared/deckBridge.ts';
import { DECK_IPC } from '../../shared/deckIpc.ts';
import { isComputerDeck } from '../../shared/state.ts';
import type { WindowLook } from '../../shared/windowLook.ts';
import { ClipboardSecrets, type TextClipboard } from './clipboardSecret.ts';
import { registerDeckIpc } from './deckIpcHandlers.ts';
import { agentForUnpairing, checkAgentRunningForDeckPage, DeckResetCoordinator, RESET_DECK_CONFIRMATION, unpairComputerDecks, type DeckResetSteps } from './deckReset.ts';
import { clearDeckBrowserStorage } from './deckSession.ts';
import { DeckLock, type TouchId } from './deckLock.ts';
import { DeckRecordFile } from './deckRecord.ts';
import { DeckWindow } from './deckWindow.ts';
import { DeckError, KeyStoreUnavailableError } from './errors.ts';
import { SCRYPT_COST } from './passcode.ts';
import { type DeckMenuOpening, DeckPairingRequests, DeckUnpairedMark, PAIR_DECK_CONFIRMATION } from './deckPairingRequests.ts';
import { DECK_AGENT_HOST, DeckPairingTickets } from './pairingTicket.ts';
import { notificationOptions } from '../notificationText.ts';
import { DeckPrivateFiles } from './privateFiles.ts';
import { cachedProtection, secretProtection } from './protection.ts';
import type { Sealer } from './sealedFile.ts';
import { DeckSecretStore } from './secretStore.ts';
import { visibleDialogParent } from './windowLifecycle.ts';

/**
 * The deck's folder in AUTHDECK_HOME: secrets.bin (sealed: secrets and app lock), files/
 * (private), and `unpaired` while this computer has unpaired the deck.
 */
export const DECK_DIR_NAME = 'deck';
const UNPAIRED_MARK_NAME = 'unpaired';

/** The running agent and its config, as AgentHost keeps them. */
export interface DeckAgentSource {
  readonly running: RunningAgent | null;
  config(): AgentConfig;
}

/** The system services the deck uses; tests and the hidden check pass stand-ins. */
export interface DeckSystem {
  sealer: Sealer;
  protection: () => Promise<DeckSecretProtection>;
  touchId: TouchId;
  notify: (title: string, body: string, onClick: () => void) => void;
  clipboard: TextClipboard;
  /** Asks "Pair this deck with AuthDeck Agent?" in a dialog on `parent` (Cancel the default); true on Pair. */
  confirmPairAgain: (parent: BrowserWindow | null) => Promise<boolean>;
  /** Clears the deck window's browser storage. */
  clearBrowserStorage: () => Promise<void>;
  /** Asks "Reset the deck?" in a dialog on `parent` (Cancel the default); true on Reset. */
  confirmReset: (parent: BrowserWindow | null) => Promise<boolean>;
}

async function confirmResetDialog(parent: BrowserWindow | null): Promise<boolean> {
  const options: MessageBoxOptions = {
    type: 'warning',
    message: RESET_DECK_CONFIRMATION.message,
    detail: RESET_DECK_CONFIRMATION.detail,
    buttons: [...RESET_DECK_CONFIRMATION.buttons],
    defaultId: RESET_DECK_CONFIRMATION.cancelButton,
    cancelId: RESET_DECK_CONFIRMATION.cancelButton,
    noLink: true,
  };
  const visible = visibleDialogParent(parent);
  const { response } = visible ? await dialog.showMessageBox(visible, options) : await dialog.showMessageBox(options);
  return response === RESET_DECK_CONFIRMATION.resetButton;
}

async function confirmPairAgainDialog(parent: BrowserWindow | null): Promise<boolean> {
  const options: MessageBoxOptions = {
    type: 'question',
    message: PAIR_DECK_CONFIRMATION.message,
    detail: PAIR_DECK_CONFIRMATION.detail,
    buttons: [...PAIR_DECK_CONFIRMATION.buttons],
    defaultId: PAIR_DECK_CONFIRMATION.cancelButton,
    cancelId: PAIR_DECK_CONFIRMATION.cancelButton,
    noLink: true,
  };
  const visible = visibleDialogParent(parent);
  const { response } = visible ? await dialog.showMessageBox(visible, options) : await dialog.showMessageBox(options);
  return response === PAIR_DECK_CONFIRMATION.pairButton;
}

export interface ComputerDeckOptions {
  home: string;
  platform: DeckPlatform;
  /** The folder of main.cjs: the preload and the web export (deck/) sit beside it. */
  outDir: string;
  icon?: string;
  agentHost: DeckAgentSource;
  /** True while the agent window shows its pairing view (another device may be pairing). */
  agentWindowServesPairing: () => boolean;
  isQuitting: () => boolean;
  onShownOrHidden: () => void;
  look: () => WindowLook;
  /** A reset from the deck page closed the deck: the agent window shows its devices list. */
  showAgentWindow: () => void;
  system?: DeckSystem;
}

async function keyStoreAvailable(): Promise<void> {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new KeyStoreUnavailableError("the computer's key store is not available");
}

/**
 * Electron safeStorage. The async calls, since the sync ones are deprecated in Electron 45. An
 * unavailable store is checked first, so a locked keyring isn't taken for a damaged record.
 */
export const safeStorageSealer: Sealer = {
  async seal(text) {
    await keyStoreAvailable();
    return safeStorage.encryptStringAsync(text);
  },
  async open(sealed) {
    await keyStoreAvailable();
    return (await safeStorage.decryptStringAsync(Buffer.from(sealed))).result;
  },
};

function electronSystem(platform: DeckPlatform, icon?: string): DeckSystem {
  // Kept until clicked or closed, so a notification isn't collected while it is on screen.
  const live = new Set<Notification>();
  return {
    sealer: safeStorageSealer,
    clipboard: { readText: () => clipboard.readText(), writeText: (text) => clipboard.writeText(text), clear: () => clipboard.clear() },
    protection: cachedProtection(() =>
      safeStorage.isAsyncEncryptionAvailable().then((available) =>
        secretProtection({ platform, available, linuxBackend: platform === 'linux' ? safeStorage.getSelectedStorageBackend() : '' }),
      ),
    ),
    touchId: {
      canPrompt: () => platform === 'macos' && systemPreferences.canPromptTouchID(),
      prompt: (reason) => systemPreferences.promptTouchID(reason),
    },
    notify: (title, body, onClick) => {
      if (!Notification.isSupported()) return;
      const notification = new Notification(notificationOptions({ title, body }, process.platform, icon));
      live.add(notification);
      notification.on('click', () => {
        live.delete(notification);
        onClick();
      });
      notification.on('close', () => live.delete(notification));
      notification.show();
    },
    confirmPairAgain: confirmPairAgainDialog,
    clearBrowserStorage: clearDeckBrowserStorage,
    confirmReset: confirmResetDialog,
  };
}

/**
 * The computer deck in the main process: its window, and everything its bridge may ask for
 * (secrets, files, app lock, the pairing ticket, attention). Made once at start-up; the window
 * itself appears only when opened, or hidden when the deck is already paired.
 */
export class ComputerDeck {
  readonly window: DeckWindow;
  // Replaced by a reset, so nothing of the old storage stays in memory.
  private record!: DeckRecordFile;
  private secrets!: DeckSecretStore;
  private files!: DeckPrivateFiles;
  private lock!: DeckLock;
  private readonly tickets: DeckPairingTickets;
  private readonly pairingRequests: DeckPairingRequests;
  /** Shared mutex and IPC reset gate across both agent-window and deck-page resets. */
  private readonly resetCoordinator = new DeckResetCoordinator();
  private readonly clipboard: ClipboardSecrets;
  private readonly system: DeckSystem;

  private readonly options: ComputerDeckOptions;

  constructor(options: ComputerDeckOptions) {
    this.options = options;
    const system = options.system ?? electronSystem(options.platform, options.icon);
    this.system = system;
    this.openStorage();
    this.clipboard = new ClipboardSecrets({ clipboard: system.clipboard });
    this.tickets = new DeckPairingTickets({
      agent: () => options.agentHost.running,
      pairLink: (pairSecret, port) =>
        pairUrl({ name: options.agentHost.config().name, port, hosts: [DECK_AGENT_HOST], linkKey: loadLinkKey(options.home).public, pairSecret }),
      agentWindowServesPairing: options.agentWindowServesPairing,
    });
    this.pairingRequests = new DeckPairingRequests({
      tickets: this.tickets,
      unpaired: new DeckUnpairedMark(path.join(this.dir, UNPAIRED_MARK_NAME)),
      isPaired: () => this.isPaired(),
      confirmPairAgain: () => system.confirmPairAgain(visibleDialogParent(this.window.browserWindow) ?? null),
    });
    this.window = new DeckWindow({
      platform: options.platform,
      preload: path.join(options.outDir, 'deckPreload.cjs'),
      exportRoot: path.join(options.outDir, 'deck'),
      agentPort: () => this.agentPort(),
      computerName: () => options.agentHost.config().name,
      look: options.look,
      icon: options.icon,
      isQuitting: options.isQuitting,
      onShownOrHidden: options.onShownOrHidden,
      notify: system.notify,
      onClosed: () => {
        this.tickets.disarm();
        this.tickets.done();
      },
    });
  }

  /** `<home>/deck`: the sealed record and files/. */
  private get dir(): string {
    return path.join(this.options.home, DECK_DIR_NAME);
  }

  private openStorage(): void {
    const record = new DeckRecordFile({ record: path.join(this.dir, 'secrets.bin'), legacyLock: path.join(this.dir, 'lock.bin') }, this.system.sealer);
    const lock = new DeckLock({ file: record.lock, touchId: this.system.touchId, cost: SCRYPT_COST });
    this.record = record;
    this.lock = lock;
    this.secrets = new DeckSecretStore({ file: record.secrets, protection: this.system.protection, isLocked: () => lock.isLocked(), lock });
    this.files = new DeckPrivateFiles(path.join(this.dir, 'files'));
  }

  /**
   * Reset deck from the deck's row in the agent window: asks in a dialog on `parent`, then forgets
   * the deck's storage and browser storage and unpairs it. Resolves false when they cancelled.
   */
  reset(parent: BrowserWindow | null): Promise<boolean> {
    return this.resetCoordinator.fromAgentWindow(this.resetSteps(visibleDialogParent(parent) ?? null, () => this.window.destroy()));
  }

  /**
   * Reset deck asked for by the deck page: the same reset and confirmation, on the deck window,
   * which closes once confirmed, as from the row; the agent window then shows.
   */
  private resetFromDeckPage(): Promise<boolean> {
    const steps = this.resetSteps(visibleDialogParent(this.window.browserWindow) ?? null, () => this.window.destroy());
    return this.resetCoordinator.fromDeckPage(
      {
        ...steps,
        checkCanUnpair: () => checkAgentRunningForDeckPage(this.options.agentHost.running),
      },
      { showAgentWindow: this.options.showAgentWindow },
    );
  }

  private resetSteps(parent: BrowserWindow | null, closeWindow: () => void): DeckResetSteps {
    const agentHost = this.options.agentHost;
    return {
      confirm: () => this.system.confirmReset(parent),
      checkCanUnpair: () => void agentForUnpairing(agentHost.running),
      closeWindow: () => {
        this.tickets.disarm();
        this.tickets.done();
        closeWindow();
      },
      retireStorage: async () => {
        await Promise.all([this.record.retire(), this.files.retire(), this.clipboard.clearPending().catch(() => undefined)]);
      },
      deckDir: this.dir,
      clearBrowserStorage: () => this.system.clearBrowserStorage(),
      reopenStorage: () => this.openStorage(),
      unpairDeck: () => unpairComputerDecks(agentForUnpairing(agentHost.running), agentHost.config().devices),
    };
  }

  /** Open Deck in the tray menu: arms a ticket only for a deck this computer never unpaired; says which window to show. */
  openedFromMenu(): DeckMenuOpening {
    return this.pairingRequests.openedFromMenu();
  }

  /** "Open a deck here" in the agent window: a person asking outright, so it arms even after an unpairing. */
  askedToUseDeck(): void {
    this.pairingRequests.askedToUseDeck();
  }

  /** This computer unpaired the deck: Open Deck no longer pairs it until a person asks outright. */
  unpairedHere(): void {
    this.pairingRequests.unpairedHere();
  }

  /** The deck paired with this agent before. */
  isPaired(): boolean {
    return this.options.agentHost.config().devices.some(isComputerDeck);
  }

  registerIpc(ipcMain: Pick<IpcMain, 'handle'>): void {
    registerDeckIpc(ipcMain, {
      isFromDeck: (event) => this.window.isFromDeck(event),
      resetGate: this.resetCoordinator.gate,
      agent: {
        address: () => this.address(),
        pairingTicket: () => this.tickets.ticket(),
        pairingDone: () => this.tickets.done(),
        askToPairAgain: () => this.pairingRequests.pairAgain(),
      },
      // Through `this`, so calls after a reset reach the new storage.
      secrets: {
        protection: () => this.secrets.protection(),
        get: (name) => this.secrets.get(name),
        set: (name, value) => this.secrets.set(name, value),
        delete: (name) => this.secrets.delete(name),
      },
      files: {
        readText: (filePath) => this.files.readText(filePath),
        writeText: (filePath, text, options) => this.files.writeText(filePath, text, options),
        list: (folder) => this.files.list(folder),
        remove: (filePath) => this.files.remove(filePath),
        removeFolder: (folder) => this.files.removeFolder(folder),
      },
      lock: {
        state: () => this.lock.state(),
        confirm: (input) => this.lock.confirm(input),
        setPasscode: (input) => this.lock.setPasscode(input),
        setEnabled: (enabled) => this.lock.setEnabled(enabled),
        relock: () => this.lock.relock(),
      },
      window: {
        requestAttention: (attention) => this.window.requestAttention(attention),
        protectContent: (on) => this.window.protectContent(on),
        isVisible: () => this.window.isVisible(),
      },
      clipboard: {
        writeSecret: (text, clearAfterMs) => this.clipboard.writeSecret(text, clearAfterMs),
      },
      deck: {
        askToReset: () => this.resetFromDeckPage(),
      },
    });
  }

  /** The computer locked or went to sleep: the unlock ends, and the deck hears of it to lock its own screens. */
  relockFromSystem(): void {
    this.lock.relockFromSystem();
    this.window.send(DECK_IPC.lockRelocked);
  }

  /** The app is quitting: a copied code still on the clipboard goes with it. */
  clearClipboardOnQuit(): Promise<void> {
    return this.clipboard.clearPending();
  }

  private agentPort(): number {
    return this.options.agentHost.running?.port ?? this.options.agentHost.config().port;
  }

  private address(): DeckAgentAddress {
    const agent = this.options.agentHost.running;
    if (!agent) throw new DeckError('agent-not-running', 'AuthDeck Agent is still starting, or could not start. Open the agent window to see why.');
    return { host: DECK_AGENT_HOST, port: agent.port };
  }
}
