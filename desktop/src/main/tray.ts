import { Menu, Tray, nativeImage, type MenuItemConstructorOptions } from 'electron';
import path from 'node:path';
import { grantTrayLines, liveGrants } from '../shared/envView';
import { clockTime } from '../renderer/format';
import type { ViewState } from '../shared/state';
import { escapeMenuLabel, sendFilesTrayItems } from './trayTransfers';

export interface TrayActions {
  open: () => void;
  /** Shows the computer deck (and makes it, the first time). */
  openDeck: () => void;
  pair: () => void;
  setStartAtSignIn: (enabled: boolean) => void;
  /** Ends every open env grant, as End all in the window does. */
  endGrants: () => void;
  /** Send Files to <device>…: the open dialog, then the files go to that device. */
  sendFiles: (deviceId: string) => void;
  quit: () => void;
}

/** macOS menus use title case; Windows and Linux menus use sentence case. */
const LABELS = {
  macos: { openDeck: 'Open Deck', pair: 'Pair a Device…', startAtSignIn: 'Start When I Sign In', endGrant: 'End Grant Now', endGrants: 'End All Grants' },
  other: { openDeck: 'Open deck', pair: 'Pair a device…', startAtSignIn: 'Start when I sign in', endGrant: 'End grant now', endGrants: 'End all grants' },
};

function agentLine(state: ViewState): string {
  switch (state.agent.state) {
    case 'starting':
      return 'AuthDeck Agent is starting';
    case 'running':
      return 'AuthDeck Agent is running';
    case 'port-in-use':
      return `AuthDeck Agent is stopped: port ${state.agent.port} is in use`;
    case 'failed':
      return 'AuthDeck Agent could not start';
  }
}

function deviceLines(state: ViewState): string[] {
  if (state.devices.length === 0) return ['No devices paired yet'];
  const connected = state.devices.filter((device) => device.connected);
  if (connected.length === 0) return ['No devices connected'];
  return connected.map((device) => `${device.deviceName} connected`);
}

/**
 * The sign for the bar it lies on. A Mac colours the one-colour sign itself. On Windows there is a dark and
 * a light one, for the two colours of the taskbar. On Linux nothing says what colour the panel has, so the
 * sign brings its own ground.
 */
function trayImage(resources: string, platform: ViewState['platform'], barIsDark: boolean): Electron.NativeImage {
  if (platform === 'linux') return nativeImage.createFromPath(path.join(resources, 'tray.png'));
  if (platform === 'windows') return nativeImage.createFromPath(path.join(resources, barIsDark ? 'trayOnDark.png' : 'trayOnLight.png'));
  const image = nativeImage.createFromPath(path.join(resources, 'trayTemplate.png'));
  image.setTemplateImage(true);
  return image;
}

export class AgentTray {
  private readonly tray: Tray;
  private readonly isMac: boolean;
  private lastTooltip = 'AuthDeck Agent';
  private lastMenuKey: string | null = null;

  constructor(
    private readonly resources: string,
    private readonly platform: ViewState['platform'],
    private readonly actions: TrayActions,
    private barIsDark = true,
  ) {
    this.isMac = platform === 'macos';
    this.tray = new Tray(trayImage(resources, platform, barIsDark));
    this.tray.setToolTip(this.lastTooltip);
    // On macOS a click opens the menu; on Windows a click opens the window and right-click the menu.
    if (!this.isMac) this.tray.on('click', () => this.actions.open());
  }

  /** Windows: takes the sign for a dark or a light taskbar. */
  lieOn(barIsDark: boolean): void {
    if (this.platform !== 'windows' || barIsDark === this.barIsDark) return;
    this.barIsDark = barIsDark;
    this.tray.setImage(trayImage(this.resources, this.platform, barIsDark));
  }

  /** A live grant shows in the tooltip and as status lines, with an item to end it. */
  update(state: ViewState): void {
    const labels = this.isMac ? LABELS.macos : LABELS.other;
    const now = Date.now();
    const grantLines = grantTrayLines(state.grants, now, clockTime);
    const statusLabels = [agentLine(state), ...deviceLines(state), ...grantLines].map((label) => escapeMenuLabel(label, this.isMac));
    const openGrants = liveGrants(state.grants, now).length;
    const endGrantLabel = openGrants > 0 ? (openGrants === 1 ? labels.endGrant : labels.endGrants) : null;
    const tooltip = grantLines.length > 0 ? `AuthDeck Agent: ${grantLines.join(', ')}` : 'AuthDeck Agent';
    if (tooltip !== this.lastTooltip) {
      this.lastTooltip = tooltip;
      this.tray.setToolTip(tooltip);
    }
    const receivers = state.receiveDir !== null ? state.receivers : [];
    const menuKey = JSON.stringify({
      statusLabels,
      endGrantLabel,
      receivers: receivers.map((receiver) => [receiver.deviceId, receiver.deviceName]),
      startAtSignIn: state.startAtSignIn,
    });
    if (menuKey === this.lastMenuKey) return;
    this.lastMenuKey = menuKey;
    const status = statusLabels.map((label): MenuItemConstructorOptions => ({ label, enabled: false }));
    const endGrants: MenuItemConstructorOptions[] = endGrantLabel ? [{ label: endGrantLabel, click: this.actions.endGrants }] : [];
    const template: MenuItemConstructorOptions[] = [
      ...status,
      ...endGrants,
      { type: 'separator' },
      { label: 'Open AuthDeck Agent', click: this.actions.open },
      { label: labels.openDeck, click: this.actions.openDeck },
      { label: labels.pair, click: this.actions.pair },
      ...sendFilesTrayItems(receivers, this.isMac, this.actions.sendFiles),
      { type: 'separator' },
      { label: labels.startAtSignIn, type: 'checkbox', checked: state.startAtSignIn, click: (item) => this.actions.setStartAtSignIn(item.checked) },
      { type: 'separator' },
      { label: 'Quit AuthDeck Agent', accelerator: this.isMac ? 'Command+Q' : undefined, click: this.actions.quit },
    ];
    this.tray.setContextMenu(Menu.buildFromTemplate(template));
  }
}
