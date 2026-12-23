import { grantBanner, type GrantRowView } from '../shared/envView';
import { formatBytes, formatRate, percentDone, timeLeftWords } from '../../../agent/src/transfer/progressWords.ts';
import { isComputerDeck, showsPairing, showsWebsites, usableDevices, type ActivityItem, type CliPathState, type DesktopApi, type DeviceView, type QrImage, type ReceiveDirView, type ViewState } from '../shared/state';
import { WORD_GAP } from '../../../app/src/ui/wordGap';
import type { TransferRowView } from '../shared/transfers';
import { icon, landDrawing, logo, shape, signDrawing } from './art';
import { button, dot, h, key, pinDigits, textField, type Child } from './dom';
import { backgroundPlace, clockTime, cliPathView, lastSeen, outcomeView, showInFolderLabel, statusOf, timeLeft, type OutcomeView, type Tone } from './format';
import type { IconName } from './icons';
import { closeLicences, licencesPage, openLicences, showsLicences } from './licences';
import { websiteClock, websitesView } from './websites';

declare global {
  interface Window {
    authdeck: DesktopApi;
  }
}

const api = window.authdeck;
const COPIED_FEEDBACK_MS = 1500;
const COUNTDOWN_TICK_MS = 1000;

export let latest: ViewState | null = null;
let copiedUntil = 0;

function renderHeader(state: ViewState): void {
  const status = statusOf({ agent: state.agent, pairedDevices: usableDevices(state), needsAccessibility: state.needsAccessibility });
  const chip = document.getElementById('status')!;
  chip.className = `status ${status.tone}`;
  chip.setAttribute('title', status.text);
  document.getElementById('status-text')!.textContent = status.text;
  const leaves = showsLicences() || showsWebsites(state) || (showsPairing(state) && usableDevices(state) > 0);
  document.getElementById('back-slot')!.hidden = !leaves;
  // One way at a time: the button stands where Done stands in a view that is left with it.
  document.getElementById('websites')!.hidden = state.agent.state !== 'running' || leaves;
  renderSettings(state.receiveDir);
}

/** The settings button by the status: its tooltip says where received files go, in full. */
function renderSettings(receiveDir: ReceiveDirView | null): void {
  document.getElementById('settings')!.hidden = receiveDir === null;
  if (!receiveDir) return;
  const settings = document.getElementById('settings')!;
  const words = `Settings. Received files are saved to ${receiveDir.full}`;
  settings.title = words;
  settings.setAttribute('aria-label', words);
}

/** The QR code on white, so every camera reads it, or a drawing of the same size while pairing is closed. */
function qrCode(computerName: string, qr: QrImage | null): HTMLElement {
  if (!qr) {
    return h('figure', { class: 'frame' }, [h('div', { class: 'qr closed', attrs: { role: 'img', 'aria-label': 'No QR code: pairing is closed' } }, [signDrawing('lock', 196)])]);
  }
  const svg = shape('svg', { viewBox: `0 0 ${qr.size} ${qr.size}`, role: 'img', 'aria-label': `Pairing QR code for ${computerName}`, 'shape-rendering': 'crispEdges' }, [shape('path', { d: qr.path })]);
  return h('figure', { class: 'frame' }, [h('div', { class: 'qr' }, [svg])]);
}

/** A line that asks for attention, in copper, with the sign for it. */
function caution(words: string, className = ''): HTMLParagraphElement {
  return h('p', { class: `caution ${className}`.trim() }, [icon('triangle-exclamation-point'), h('span', {}, [words])]);
}

/** "Pairing open for 9:59", kept current by the countdown tick without redrawing the view. */
function pairingClock(closesAt: number | null): string {
  return closesAt === null ? 'Pairing is closed. Open it again to show a new PIN and QR code.' : `Pairing open for ${timeLeft(closesAt, Date.now())}`;
}

function addressRow(state: ViewState, hosts: string[], port: number, open: boolean): Child[] {
  const newPin = button([icon('refresh-cw'), open ? 'New PIN' : 'Open pairing'], { class: open ? '' : 'primary', focusKey: 'new-pin', onClick: () => api.openPairing() });
  // With no network there is no address to show or copy.
  if (hosts.length === 0) return [h('div', { class: 'address-row' }, [caution('Connect this computer to Wi-Fi or Ethernet'), newPin])];
  const address = `${hosts[0]}:${port}`;
  const copied = Date.now() < copiedUntil;
  const copy = button([icon(copied ? 'check' : 'copy')], {
    class: 'square',
    focusKey: 'copy',
    attrs: { 'aria-label': copied ? 'Address copied' : 'Copy address', title: copied ? 'Address copied' : 'Copy address' },
    onClick: () => {
      api.copyAddress();
      copiedUntil = Date.now() + COPIED_FEEDBACK_MS;
      render();
      setTimeout(render, COPIED_FEEDBACK_MS);
    },
  });
  return [h('div', { class: 'address-row' }, [h('div', { class: 'address', attrs: { role: 'group', 'aria-label': 'Address', title: address } }, [address]), copy, newPin])];
}

function pairView(state: ViewState): Child[] {
  if (state.agent.state !== 'running') return [];
  const { hosts, port, pairing, keyWords } = state.agent;
  const text = h('section', { class: 'pair-text' }, [
    h('h2', {}, ['Pair your tablet or phone']),
    ...repairNote(state),
    h('p', {}, ['Open AuthDeck on it and scan this code.']),
    h('p', {}, [`Or pick ${state.computerName} in the app and type this PIN:`]),
    pinDigits(pairing?.pin ?? null),
    h('p', { class: 'clock', attrs: { id: 'pairing-clock', role: 'timer', 'aria-live': 'off' } }, [pairingClock(pairing?.closesAt ?? null)]),
    ...addressRow(state, hosts, port, pairing !== null),
    h('p', { class: 'key-words' }, [
      h('span', { class: 'key-words-label' }, ['Key words']),
      // Six words in two lines of three, so they fit the pairing column.
      h('strong', {}, [keyWords.slice(0, 3).join(WORD_GAP)]),
      h('strong', {}, [keyWords.slice(3).join(WORD_GAP)]),
      h('span', { class: 'key-words-note' }, [`After pairing, the app shows the same words for ${state.computerName}.`]),
    ]),
  ]);
  return [h('div', { class: 'canvas pair', attrs: { 'data-scroll': 'pair' } }, [qrCode(state.computerName, pairing?.qr ?? null), text])];
}

/** Shown while devices paired before the update still need to pair again. */
function repairNote(state: ViewState): Child[] {
  const waiting = state.devices.filter((device) => device.needsRepair).map((device) => device.deviceName);
  if (waiting.length === 0) return [];
  return [caution(`AuthDeck now encrypts the connection, so ${waiting.join(', ')} must pair once more. Keys and pages stay on the device.`, 'repair')];
}

/** "Open a deck here" until the deck is paired, then "Open deck". Both fit the devices column on one line. */
function deckButton(state: ViewState, compact = false): HTMLElement {
  const label = state.devices.some(isComputerDeck) ? 'Open deck' : 'Open a deck here';
  return button([icon('laptop'), label], { class: compact ? 'small' : '', focusKey: 'open-deck', onClick: () => api.openDeck() });
}

function deviceIcon(device: DeviceView): IconName {
  if (isComputerDeck(device)) return 'laptop';
  return device.form === 'phone' ? 'smartphone' : 'tablet';
}

function deviceState(device: DeviceView): HTMLElement {
  if (device.needsRepair) {
    return h('span', { class: 'device-state warn', attrs: { title: 'AuthDeck now encrypts the connection. Pair this device again from the app.' } }, [icon('triangle-exclamation-point', 14), 'Must pair again']);
  }
  if (device.connected) return h('span', { class: 'device-state ok' }, [dot('ok'), 'Connected']);
  const seen = lastSeen(device.lastSeenAt);
  return h('span', { class: 'device-state', attrs: { title: seen.full } }, [dot('idle'), seen.short]);
}

/** On the computer deck's row: the way out when its storage on this computer is damaged. */
function resetDeckButton(): HTMLElement {
  return button([icon('refresh-cw')], {
    class: 'square ghost',
    focusKey: 'reset-deck',
    attrs: { 'aria-label': 'Reset deck', title: 'Reset deck' },
    onClick: () => api.resetDeck(),
  });
}

/**
 * The deck only ever runs on this computer (the agent refuses it from anywhere else), so its row
 * is just "Deck": the computer's name, or even "This computer", is cut short by the row's two
 * buttons in the narrow column. The full name stays in the tooltip.
 */
function deviceTitle(device: DeviceView): string {
  return isComputerDeck(device) ? 'Deck' : device.deviceName;
}

function deviceRow(device: DeviceView): HTMLLIElement {
  const deck = isComputerDeck(device);
  return h('li', { class: 'device', attrs: { 'data-device': device.deviceId } }, [
    icon(deviceIcon(device), 20),
    h('div', { class: 'device-text' }, [
      h('span', { class: 'device-name', attrs: { title: deck ? `The deck on ${device.deviceName}` : device.deviceName } }, [deviceTitle(device)]),
      deviceState(device),
    ]),
    h('div', { class: 'device-actions' }, [
      ...(deck ? [resetDeckButton()] : []),
      button([icon('unlink')], {
        class: 'square ghost',
        focusKey: `unpair-${device.deviceId}`,
        attrs: { 'aria-label': deck ? 'Unpair the deck on this computer' : `Unpair ${device.deviceName}`, title: 'Unpair' },
        onClick: () => api.unpair(device.deviceId),
      }),
    ]),
  ]);
}

function activityOutcome(item: ActivityItem): OutcomeView {
  return item.kind === 'action' ? outcomeView(item.outcome) : item.outcome;
}

/** The sign beside an outcome, so it isn't said by colour alone. A quiet one has none. */
function outcomeSign(item: ActivityItem, tone: Tone): Node[] {
  if (item.kind === 'action' && item.outcome.state === 'running') return [icon('clock', 14)];
  const signs: Record<Tone, IconName | null> = { ok: 'check', warn: 'triangle-exclamation-point', bad: 'circle-x', idle: null };
  const name = signs[tone];
  return name ? [icon(name, 14)] : [];
}

/** Env rows carry a key before the title, as in the design. */
function activityRow(item: ActivityItem): HTMLLIElement {
  const outcome = activityOutcome(item);
  const result = h('span', { class: `result ${outcome.tone}`, attrs: { title: outcome.explanation ?? outcome.text } }, [...outcomeSign(item, outcome.tone), h('span', {}, [outcome.text])]);
  const title: Child[] = item.kind === 'env' ? [icon('key-round', 14), h('span', {}, [item.title])] : [item.title];
  return h('li', { class: 'row' }, [
    h('span', { class: 'time' }, [clockTime(item.at)]),
    h('span', { class: 'what' }, [
      h('span', { class: `what-title ${item.kind === 'env' ? 'env' : ''}`.trim(), attrs: { title: item.title } }, title),
      ...(item.kind === 'action' && item.site ? [h('span', { class: 'what-detail', attrs: { title: item.site } }, [`Pressed on ${item.site}`])] : []),
      // What a key ran is read by the machine; what happened to an env set is a sentence.
      h('span', { class: `what-detail ${item.kind === 'action' ? 'code' : ''}`.trim(), attrs: { title: item.detail } }, [item.detail]),
    ]),
    result,
  ]);
}

/** The result column of a transfer row: what can be done with it now, or how it ended. */
function transferResult(row: TransferRowView, state: ViewState): HTMLElement {
  if (row.state === 'waiting' || row.state === 'moving') {
    return button(['Cancel'], { class: 'small row-action', focusKey: `cancel-${row.rowId}`, attrs: { 'aria-label': `Cancel ${row.name}` }, onClick: () => api.cancelTransfer(row.rowId) });
  }
  if (row.canShow) {
    const label = showInFolderLabel(state.platform);
    return button([label], { class: 'small row-action', focusKey: `show-${row.rowId}`, attrs: { 'aria-label': `${label}: ${row.name}` }, onClick: () => api.showReceivedFile(row.rowId) });
  }
  const sending = row.direction === 'send';
  const ending: Record<'done' | 'failed' | 'cancelled', { tone: Tone; text: string }> = {
    done: { tone: 'ok', text: sending ? 'Sent' : 'Received' },
    failed: { tone: 'bad', text: sending ? 'Not sent' : 'Not received' },
    cancelled: { tone: 'idle', text: 'Cancelled' },
  };
  const { tone, text } = ending[row.state];
  const sign: Child[] = tone === 'ok' ? [icon('check', 14)] : tone === 'bad' ? [icon('circle-x', 14)] : [];
  return h('span', { class: `result ${tone}`, attrs: { title: row.reason ?? text } }, [...sign, h('span', {}, [text])]);
}

/** The line under a transfer's name: progress, what it waits for, or how it ended. */
function transferDetail(row: TransferRowView): { text: string; title: string } {
  const sizes = `${formatBytes(row.bytesDone)} of ${formatBytes(row.size)}`;
  switch (row.state) {
    case 'waiting':
      return {
        text: `Waiting for ${row.deviceName}`,
        title: row.deviceConnected ? `${row.deviceName} has been asked to take it.` : `${row.deviceName} is offline. It gets the file when it connects, within 10 minutes.`,
      };
    case 'moving': {
      const parts = [`${percentDone(row.bytesDone, row.size)}%`];
      if (row.bytesPerSecond > 0) parts.push(formatRate(row.bytesPerSecond));
      const left = timeLeftWords(row.size - row.bytesDone, row.bytesPerSecond);
      if (left) parts.push(left);
      return { text: parts.join(', '), title: `${sizes}, ${row.direction === 'send' ? 'to' : 'from'} ${row.deviceName}` };
    }
    case 'done': {
      const text = `${row.direction === 'send' ? 'To' : 'From'} ${row.deviceName}, ${formatBytes(row.size)}`;
      return { text, title: text };
    }
    case 'failed':
    case 'cancelled':
      return { text: row.reason ?? 'Stopped', title: row.reason ?? 'Stopped' };
  }
}

function progressBar(row: TransferRowView): HTMLElement {
  const percent = percentDone(row.bytesDone, row.size);
  const fill = h('span', { class: 'bar-fill' });
  fill.style.width = `${percent}%`;
  return h('span', { class: 'bar', attrs: { role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(percent), 'aria-label': `${row.name}: ${percent}%` } }, [fill]);
}

/** A file sent or received: its name, a progress bar while it moves, and Cancel or Show in Finder. */
function transferRow(row: TransferRowView, state: ViewState): HTMLLIElement {
  const detail = transferDetail(row);
  const what: Child[] = [
    h('span', { class: 'what-title transfer', attrs: { title: row.name } }, [icon(row.direction === 'send' ? 'upload' : 'download', 16), h('span', {}, [row.name])]),
    ...(row.state === 'moving' ? [progressBar(row)] : []),
    h('span', { class: 'what-detail', attrs: { title: detail.title } }, [detail.text]),
  ];
  return h('li', { class: 'row', attrs: { 'data-file': row.rowId } }, [h('span', { class: 'time' }, [clockTime(row.at)]), h('span', { class: 'what' }, what), transferResult(row, state)]);
}

/** "9:12 left", kept current by the countdown tick without redrawing the view. */
function grantClock(endsAt: number): HTMLSpanElement {
  const clock = h('span', { class: 'grant-left', attrs: { role: 'timer', 'aria-live': 'off' } }, [grantLeft(endsAt)]);
  clock.dataset.endsAt = String(endsAt);
  return clock;
}

function grantLeft(endsAt: number): string {
  return `${timeLeft(endsAt, Date.now())} left`;
}

function endNowButton(grantId: string, setName: string): HTMLButtonElement {
  return button(['End now'], {
    class: 'small',
    focusKey: `end-grant-${grantId}`,
    attrs: { 'aria-label': `End now: ${setName}` },
    onClick: () => api.endGrant(grantId),
  });
}

function grantRow(row: GrantRowView): HTMLLIElement {
  return h('li', { class: 'grant-row' }, [
    h('span', { class: 'what' }, [
      h('span', { class: 'what-title', attrs: { title: row.title } }, [row.title]),
      h('span', { class: 'what-detail', attrs: { title: row.detail } }, [row.detail]),
    ]),
    grantClock(row.endsAt),
    endNowButton(row.grantId, row.setName),
  ]);
}

/** While a grant is open: which set, which device, the time left, and End now (End all with several). */
function grantBannerView(state: ViewState): Child[] {
  const view = grantBanner(state.grants, Date.now(), clockTime);
  if (!view) return [];
  if (view.kind === 'one') {
    return [
      h('div', { class: 'banner', attrs: { role: 'status', 'aria-label': 'Open env grant' } }, [
        icon('key-round', 22),
        h('div', { class: 'banner-text' }, [h('h2', {}, [view.title]), h('p', {}, [`${view.detail} `, grantClock(view.endsAt), '.'])]),
        endNowButton(view.grantId, view.setName),
      ]),
    ];
  }
  const endAll = button(['End all'], { class: 'small', focusKey: 'end-all-grants', onClick: () => api.endAllGrants() });
  return [
    h('div', { class: 'banner grants', attrs: { role: 'status', 'aria-label': 'Open env grants' } }, [
      h('div', { class: 'grants-head' }, [icon('key-round', 22), h('h2', {}, [view.title]), endAll]),
      h('ol', { class: 'grant-list', attrs: { 'data-scroll': 'grants' } }, view.rows.map(grantRow)),
    ]),
  ];
}

function accessibilityBanner(): HTMLElement {
  return h('div', { class: 'banner', attrs: { role: 'alert' } }, [
    icon('triangle-exclamation-point', 22),
    h('div', { class: 'banner-text' }, [
      h('h2', {}, ['Turn on Accessibility for AuthDeck Agent']),
      h('p', {}, ['macOS blocks key presses and typed text until you allow it. Opening apps, links and commands still works.']),
    ]),
    button(['Open System Settings', icon('external-link')], { class: 'primary', focusKey: 'open-settings', onClick: () => api.openAccessibilitySettings() }),
  ]);
}

/** Send files…: an open dialog; with no device able to receive it stays, greyed, and says why. */
function sendFilesButton(state: ViewState): HTMLElement {
  const none = state.receiveDir === null ? 'File transfer is off. The agent\'s log says why.' : state.receivers.length === 0 ? 'No phone or tablet can receive files yet. Open AuthDeck on one so it connects.' : null;
  const send = button([icon('upload'), 'Send files…'], { focusKey: 'send-files', attrs: { title: none ?? 'Send files to your phone or tablet. You can also drop them on this window.' }, onClick: () => api.pickFilesToSend() });
  send.disabled = none !== null;
  return send;
}

function pairedView(state: ViewState): Child[] {
  const devices = h('section', { class: 'devices', attrs: { 'aria-labelledby': 'devices-title' } }, [
    h('h2', { class: 'panel-title', attrs: { id: 'devices-title' } }, ['Devices']),
    h('ul', { class: 'device-list', attrs: { 'data-scroll': 'devices' } }, state.devices.map(deviceRow)),
    h('div', { class: 'device-buttons' }, [
      sendFilesButton(state),
      button([icon('plus'), 'Pair another device'], { focusKey: 'pair-another', onClick: () => api.setPairingRequested(true) }),
      deckButton(state),
    ]),
  ]);
  const rows = [
    ...state.activity.map((item) => ({ at: item.at, row: activityRow(item) })),
    ...state.transfers.map((transfer) => ({ at: transfer.at, row: transferRow(transfer, state) })),
  ].sort((a, b) => b.at - a.at);
  const emptyText = canAcceptDrop(state) ? 'Nothing yet. Press a key on your device, or drop files here to send them to it.' : 'Nothing yet. Press a key on your device and it shows up here.';
  const list =
    rows.length > 0
      ? h('ol', { attrs: { 'data-scroll': 'activity' } }, rows.map(({ row }) => row))
      : h('div', { class: 'canvas empty' }, [landDrawing('empty', 214), h('p', {}, [emptyText])]);
  const activity = h('section', { class: 'activity', attrs: { 'aria-labelledby': 'activity-title' } }, [
    h('div', { class: 'activity-head' }, [h('h2', { class: 'panel-title', attrs: { id: 'activity-title' } }, ['Activity']), h('span', {}, ['What your devices ran, newest first'])]),
    list,
  ]);
  const panels = h('div', { class: 'panels' }, [devices, activity]);
  return [...(state.needsAccessibility ? [accessibilityBanner()] : []), ...grantBannerView(state), panels];
}

function noticeView(title: string, body: string, retry: boolean): Child[] {
  const text: Child[] = [h('h2', {}, [title]), h('p', {}, [body])];
  if (retry) text.push(button(['Try again'], { class: 'primary', focusKey: 'retry', onClick: () => api.retryStart() }));
  return [h('div', { class: 'canvas notice', attrs: { 'data-scroll': 'notice' } }, [signDrawing('triangle-exclamation-point', 168), h('div', { class: 'notice-text' }, text)])];
}

function mainView(state: ViewState): Child[] {
  const licences = licencesPage();
  if (licences) return [licences];
  const { agent } = state;
  switch (agent.state) {
    case 'starting':
      return [h('div', { class: 'canvas starting' }, [landDrawing('wait'), h('p', {}, ['Starting the agent…'])])];
    case 'port-in-use':
      return noticeView(
        `Port ${agent.port} is already in use`,
        'Another AuthDeck agent is probably running on this computer, for example the command-line agent started from a terminal. Quit it, then try again.',
        true,
      );
    case 'failed':
      return noticeView('The agent could not start', agent.message, true);
    case 'running':
      if (state.websites && showsWebsites(state)) return websitesView(state, state.websites, api, render);
      return showsPairing(state) ? pairView(state) : pairedView(state);
  }
}

function footer(state: ViewState): Child[] {
  // The whole of switch and words is the thing to press.
  const toggle = key(
    h('button', {
      class: 'switch',
      attrs: { type: 'button', role: 'switch', 'aria-checked': String(state.startAtSignIn) },
      onClick: () => api.setStartAtSignIn(!state.startAtSignIn),
    }, [h('span', { class: 'track', attrs: { 'aria-hidden': 'true' } }), 'Start when I sign in']),
    'start-at-sign-in',
  );
  const children: Child[] = [toggle];
  if (showsPairing(state)) {
    const place = backgroundPlace(state.platform);
    const note = `Closing this window keeps the agent running in ${place}.`;
    // A narrow window has room for the short form only.
    children.push(h('span', { class: 'note', attrs: { title: note } }, [h('span', { class: 'note-long' }, [note]), h('span', { class: 'note-short' }, [`Stays running in ${place}.`])]));
    // No phone or tablet: the computer itself can be the deck.
    if (state.agent.state === 'running') children.push(deckButton(state, true));
    return children;
  }
  const runner = state.commandRunner;
  if (runner && state.agent.state === 'running') {
    const currentLabel = runner.choices.find((choice) => choice.value === runner.current)?.label ?? runner.current;
    const picker = button([currentLabel, icon('chevron-down', 14)], {
      class: 'picker',
      focusKey: 'runner',
      // The label beside it hides in a narrow window.
      attrs: { id: 'runner', 'aria-haspopup': 'menu', title: `Run commands in ${currentLabel}` },
      onClick: (event) => {
        const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
        api.chooseCommandRunner({ left: rect.left, bottom: rect.bottom + 4 });
      },
    });
    children.push(h('label', { class: 'runner-label', attrs: { for: 'runner' } }, ['Run commands in']), picker);
  }
  if (state.cliPath && state.agent.state === 'running') children.push(cliPathControl(state.cliPath));
  children.push(h('span', { class: 'note', attrs: { title: `Version ${state.version}` } }, [h('span', { class: 'version-word' }, ['Version ']), state.version]));
  children.push(button(['Licences'], { class: 'small ghost', focusKey: 'licences', onClick: () => openLicences(api, drawNow) }));
  return children;
}

/** "authdeck command ● on your PATH", as in the design; it opens the menu to put it there or remove it. */
function cliPathControl(cliPath: CliPathState): HTMLElement {
  const view = cliPathView(cliPath);
  return button([h('code', {}, ['authdeck']), dot(view.tone), h('span', { class: 'cli-state' }, [view.text]), icon('chevron-down', 14)], {
    class: 'picker cli-path',
    focusKey: 'cli-path',
    attrs: { 'aria-haspopup': 'menu', 'aria-label': `authdeck command: ${view.text}`, title: view.title },
    onClick: (event) => {
      const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
      api.chooseCliPath({ left: rect.left, bottom: rect.bottom + 4 });
    },
  });
}

/** How far each list was scrolled, so a new state from the agent doesn't jump it back to the top. */
function scrollPlaces(): Map<string, number> {
  return new Map([...document.querySelectorAll<HTMLElement>('[data-scroll]')].map((element) => [element.dataset.scroll!, element.scrollTop]));
}

/** True when dropping files on the window can send them right now. */
function canAcceptDrop(state: ViewState | null): boolean {
  return state !== null && state.receiveDir !== null && state.receivers.length > 0;
}

/** Dragging files over the window shows where they will go; dropping sends them. */
function dropHint(state: ViewState | null): string {
  if (!state || state.receiveDir === null) return 'File transfer is off';
  if (state.receivers.length === 0) return 'No phone or tablet can receive files yet';
  if (state.receivers.length === 1) return `Drop to send to ${state.receivers[0]!.deviceName}`;
  return 'Drop to send to a phone or tablet';
}

function carriesFiles(event: DragEvent): boolean {
  return event.dataTransfer?.types.includes('Files') ?? false;
}

function watchDrops(): void {
  const overlay = document.getElementById('drop')!;
  const text = document.getElementById('drop-text')!;
  // dragenter and dragleave fire for every child crossed; the count says when the drag left the window.
  let depth = 0;
  const hide = () => {
    depth = 0;
    overlay.hidden = true;
  };
  document.addEventListener('dragenter', (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    depth++;
    text.textContent = dropHint(latest);
    overlay.hidden = false;
  });
  document.addEventListener('dragover', (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    event.dataTransfer!.dropEffect = canAcceptDrop(latest) ? 'copy' : 'none';
  });
  document.addEventListener('dragleave', (event) => {
    if (!carriesFiles(event)) return;
    depth = Math.max(0, depth - 1);
    if (depth === 0) overlay.hidden = true;
  });
  document.addEventListener('drop', (event) => {
    event.preventDefault();
    hide();
    const files = [...(event.dataTransfer?.files ?? [])];
    if (files.length > 0 && latest?.agent.state === 'running') api.sendDroppedFiles(files);
  });
}

/** A button is held down. Drawing now would take it away before it is let go, and the click with it. */
let held = false;
/** Something new came in while a button was held down. */
let behind = false;

/** For what a button does inside the window itself: the click is here, so nothing is left to wait for. */
function drawNow(): void {
  held = false;
  render();
}

function watchPresses(): void {
  const onButton = (event: Event) => (event.target as Element | null)?.closest?.('button') != null;
  const release = () => {
    held = false;
    if (behind) render();
  };
  document.addEventListener('pointerdown', (event) => (held = event.button === 0 && onButton(event)), true);
  document.addEventListener('keydown', (event) => (held ||= event.key === ' ' && onButton(event)), true);
  // The click comes right behind pointerup and keyup, after the button itself has heard of it. Where
  // the button was left before it was let go, there is no click.
  document.addEventListener('click', release);
  for (const end of ['pointerup', 'pointercancel', 'keyup']) document.addEventListener(end, () => held && setTimeout(release), true);
  window.addEventListener('blur', release);
}

function render(): void {
  behind = held;
  if (!latest || held) return;
  const active = document.activeElement as HTMLElement | null;
  const focused = active?.dataset.focusKey;
  const field = textField(active);
  const caret = field && ([field.selectionStart, field.selectionEnd] as const);
  const places = scrollPlaces();
  document.getElementById('app')!.dataset.platform = latest.platform;
  renderHeader(latest);
  const view = document.getElementById('view')!;
  // The licences stay as they are: drawn again they would lose where a reader is.
  if (licencesPage()?.parentElement !== view) view.replaceChildren(...mainView(latest));
  document.getElementById('footer')!.replaceChildren(...footer(latest));
  for (const element of document.querySelectorAll<HTMLElement>('[data-scroll]')) element.scrollTop = places.get(element.dataset.scroll!) ?? 0;
  if (!focused) return;
  const again = document.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(focused)}"]`);
  again?.focus({ preventScroll: true });
  if (caret) textField(again)?.setSelectionRange(...caret);
}

document.getElementById('logo')!.append(logo(22));
document.getElementById('back')!.addEventListener('click', () => {
  if (showsLicences()) {
    closeLicences();
    drawNow();
    document.querySelector<HTMLElement>('[data-focus-key="licences"]')?.focus();
  } else if (latest && showsWebsites(latest)) api.setWebsitesRequested(false);
  else api.setPairingRequested(false);
});
document.getElementById('websites')!.addEventListener('click', () => api.setWebsitesRequested(true));
document.getElementById('settings')!.append(icon('settings'));
document.getElementById('settings')!.addEventListener('click', (event) => {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  api.openSettings({ left: rect.left, bottom: rect.bottom + 4 });
});
watchDrops();
watchPresses();
// The keyboard's menu key comes here too, with the place of what has the focus.
document.addEventListener('contextmenu', (event) => {
  const on = event.target as Element;
  // A text field has the menu for cutting, copying and pasting (main.ts).
  if (textField(on)) return;
  event.preventDefault();
  const deviceId = on.closest<HTMLElement>('[data-device]')?.dataset.device;
  const rowId = on.closest<HTMLElement>('[data-file]')?.dataset.file;
  const site = on.closest<HTMLElement>('[data-site]')?.dataset.site;
  api.openMenu({ ...(deviceId ? { deviceId } : {}), ...(rowId ? { rowId } : {}), ...(site ? { site } : {}) }, { x: event.clientX, y: event.clientY });
});
setInterval(() => {
  const clock = document.getElementById('pairing-clock');
  if (clock && latest?.agent.state === 'running') clock.textContent = pairingClock(latest.agent.pairing?.closesAt ?? null);
  for (const grant of document.querySelectorAll<HTMLElement>('[data-ends-at]')) grant.textContent = grantLeft(Number(grant.dataset.endsAt));
  for (const pin of document.querySelectorAll<HTMLElement>('[data-site-ends-at]')) pin.textContent = websiteClock(Number(pin.dataset.siteEndsAt));
}, COUNTDOWN_TICK_MS);
api.onState((state) => {
  latest = state;
  render();
});
