/** The Websites view: which websites may show the deck, the project folders for Start work, and which keys ask first. */
import type { AnchorRect, DesktopApi, ViewState, WebsitesView } from '../shared/state';
import { icon, signDrawing } from './art';
import { button, dot, h, key, pinDigits, type Child } from './dom';
import { lastSeen, timeLeft } from './format';

type Website = WebsitesView['websites'][number];

/** What is typed and what is wrong with it live here, since every new state draws the view again. */
let address = '';
let problem = '';

/** "Works for 9:59", kept current by the countdown tick. */
export function websiteClock(closesAt: number): string {
  return `Works for ${timeLeft(closesAt, Date.now())}, on this website only.`;
}

export function websitesView(state: ViewState, view: WebsitesView, api: DesktopApi, redraw: () => void): Child[] {
  const rows = [...view.asked.map((origin) => askedRow(origin, api, redraw)), ...view.websites.map((site) => websiteRow(state, site, api))];
  const list = h('section', { class: 'sites-list', attrs: { 'aria-labelledby': 'sites-title' } }, [
    h('div', { class: 'part-head' }, [
      h('h2', { class: 'panel-title', attrs: { id: 'sites-title' } }, ['Websites that may show your deck']),
      h('p', {}, ['A website on this list shows your keys in a browser on this computer and can press them. It never sees what a key does, cannot make or change one, and never gets a two-factor code.']),
      ...addressField(api, redraw),
    ]),
    ...(rows.length > 0 ? [h('ul', {}, rows)] : []),
    ...(view.websites.length === 0
      ? [h('div', { class: 'canvas empty' }, [signDrawing('globe', 150), h('p', {}, ['No website may do that now. Type the address of yours above, as it is in the browser.'])])]
      : []),
  ]);
  const more = h('div', { class: 'sites-more' }, [foldersPart(view, api), ...(view.websites.length > 0 ? [askPart(view, api)] : [])]);
  return [h('div', { class: 'sites', attrs: { 'data-scroll': 'sites' } }, [list, more])];
}

function addressField(api: DesktopApi, redraw: () => void): Child[] {
  const add = (typed: string) =>
    void api.addWebsite(typed).then((wrong) => {
      problem = wrong ?? '';
      if (wrong === null && typed === address) address = '';
      redraw();
    });
  const input = key(
    h('input', {
      class: 'address',
      attrs: { type: 'text', id: 'site-address', placeholder: 'https://', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Address of the website', 'aria-describedby': 'site-problem', ...(problem ? { 'aria-invalid': 'true' } : {}) },
    }),
    'site-address',
  );
  input.value = address;
  input.addEventListener('input', () => {
    address = input.value;
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') add(address);
  });
  return [
    h('div', { class: 'address-row' }, [input, button([icon('plus'), 'Add'], { focusKey: 'site-add', onClick: () => add(address) })]),
    h('p', { class: 'field-problem', attrs: { id: 'site-problem', role: 'alert' } }, [problem]),
  ];
}

/** Tried to show the deck in the last minutes and was refused: one press puts it on the list, after a question. */
function askedRow(origin: string, api: DesktopApi, redraw: () => void): HTMLLIElement {
  const allow = button(['Allow'], {
    class: 'small',
    focusKey: `site-allow-${origin}`,
    attrs: { 'aria-label': `Allow ${origin}` },
    onClick: () =>
      void api.addWebsite(origin).then((wrong) => {
        problem = wrong ?? '';
        redraw();
      }),
  });
  const detail = h('span', { class: 'device-state warn' }, [icon('triangle-exclamation-point', 14), 'Asked to show your deck and was refused']);
  return h('li', { class: 'site' }, [h('div', { class: 'site-row' }, [icon('globe', 20), nameAnd(origin, detail), allow])]);
}

function nameAnd(name: string, detail: Child): HTMLElement {
  return h('div', { class: 'device-text' }, [h('span', { class: 'device-name', attrs: { title: name } }, [name]), detail]);
}

function takeAway(focusKey: string, label: string, onClick: () => void): HTMLButtonElement {
  return button([icon('unlink')], { class: 'square small ghost', focusKey, attrs: { 'aria-label': label, title: 'Take away' }, onClick });
}

/** "2 browsers", and how many keys the website has put on the phone. */
function websiteFacts(site: Website): string {
  const { length } = site.browsers;
  const browsers = length === 0 ? 'No browser connected yet' : length === 1 ? 'One browser' : `${length} browsers`;
  if (site.phoneKeys === 0) return browsers;
  return `${browsers}, ${site.phoneKeys === 1 ? 'one key' : `${site.phoneKeys} keys`} on your phone`;
}

function websiteRow(state: ViewState, site: Website, api: DesktopApi): HTMLLIElement {
  const { origin } = site;
  const pin = state.websitePin?.site === origin ? state.websitePin : null;
  // A page on this computer isn't on the list, so no PIN is made for it here.
  const listed = origin.startsWith('https://');
  const pinButton = button([pin ? 'Hide PIN' : 'Show PIN'], {
    // The next thing to do while no browser is connected, and the only filled button here.
    class: !pin && site.browsers.length === 0 && state.websitePin === null ? 'small primary' : 'small',
    focusKey: `site-pin-${origin}`,
    attrs: { 'aria-label': `${pin ? 'Hide' : 'Show'} the PIN for ${origin}` },
    onClick: () => api.showWebsitePin(pin ? null : origin),
  });
  const facts = websiteFacts(site);
  const head = h('div', { class: 'site-row' }, [
    icon('globe', 20),
    nameAnd(origin, h('span', { class: 'device-state' }, [h('span', { class: 'cut', attrs: { title: site.phoneKeys > 0 ? `${facts}, under Open app` : facts } }, [facts])])),
    ...(listed ? [pinButton] : []),
    takeAway(`site-remove-${origin}`, `Take ${origin} away`, () => api.removeWebsite(origin)),
  ]);
  return h('li', { class: 'site', attrs: { 'data-site': origin } }, [head, ...(pin ? [pinPart(pin.pin, pin.closesAt)] : []), ...site.browsers.map((browser) => browserRow(state, site, browser, api))]);
}

function pinPart(pin: string, closesAt: number): HTMLElement {
  const clock = h('p', { attrs: { role: 'timer', 'aria-live': 'off' } }, [websiteClock(closesAt)]);
  clock.dataset.siteEndsAt = String(closesAt);
  return h('div', { class: 'site-pin' }, [h('p', {}, ['Type this PIN on the website:']), pinDigits(pin), clock]);
}

function browserRow(state: ViewState, site: Website, browser: Website['browsers'][number], api: DesktopApi): HTMLElement {
  const connected = state.connectedBrowsers.includes(browser.deviceId);
  const seen = lastSeen(browser.lastSeenAt);
  return h('div', { class: 'site-browser' }, [
    dot(connected ? 'ok' : 'idle'),
    h('span', { class: 'browser-name', attrs: { title: browser.name } }, [browser.name]),
    h('span', { class: `browser-state ${connected ? 'ok' : ''}`.trim(), attrs: { title: seen.full } }, [connected ? 'Connected' : seen.short]),
    takeAway(`browser-remove-${browser.deviceId}`, `Take ${browser.name} away from ${site.origin}`, () => api.removeBrowser(browser.deviceId)),
  ]);
}

function foldersPart(view: WebsitesView, api: DesktopApi): HTMLElement {
  const rows = view.folders.map((folder) => {
    const editor = view.editors.find((e) => e.id === folder.editorId) ?? view.editors[0];
    const picker = editor
      ? [
          button([h('span', { class: 'cut' }, [editor.name]), icon('chevron-down', 14)], {
            class: 'picker',
            focusKey: `folder-editor-${folder.number}`,
            attrs: { 'aria-haspopup': 'menu', 'aria-label': `Editor for ${folder.name}: ${editor.name}`, title: `Opens in ${editor.name}` },
            onClick: (event) => api.chooseEditor(folder.number, anchorOf(event)),
          }),
        ]
      : [];
    const place = h('span', { class: 'path', attrs: { title: folder.path } }, [folder.path]);
    return h('li', { class: 'site' }, [h('div', { class: 'site-row' }, [icon('folder', 20), nameAnd(folder.name, place), ...picker, takeAway(`folder-remove-${folder.number}`, `Take the folder ${folder.name} away`, () => api.removeProjectFolder(folder.number))])]);
  });
  return h('section', { attrs: { 'aria-labelledby': 'folders-title' } }, [
    h('div', { class: 'part-head' }, [
      h('h2', { class: 'panel-title', attrs: { id: 'folders-title' } }, ['Project folders']),
      h('p', {}, ['Start work makes a branch in one of these folders and opens your editor there. A website sees the name of a folder, not where it is.']),
      button([icon('plus'), 'Add a folder'], { focusKey: 'folder-add', onClick: () => api.addProjectFolder() }),
    ]),
    ...(rows.length > 0 ? [h('ul', {}, rows)] : []),
  ]);
}

function askPart(view: WebsitesView, api: DesktopApi): HTMLElement {
  const rows = view.commandKeys.map((commandKey) => {
    const page = `On the page ${commandKey.page}`;
    const toggle = key(
      h(
        'button',
        {
          class: 'switch',
          attrs: {
            type: 'button',
            role: 'switch',
            'aria-checked': String(commandKey.asks),
            'aria-label': `Ask here first: ${commandKey.label}, page ${commandKey.page}`,
            ...(commandKey.askedByDevice ? { disabled: '', title: `Set on ${commandKey.from}` } : {}),
          },
          onClick: () => api.setAskFirst(commandKey.id, !commandKey.asks),
        },
        [h('span', { class: 'track', attrs: { 'aria-hidden': 'true' } })],
      ),
      `ask-${commandKey.id}`,
    );
    const text = h('div', { class: 'device-text' }, [
      h('span', { class: 'device-name', attrs: { title: `${commandKey.label}. ${page}` } }, [commandKey.label]),
      h('span', { class: 'path', attrs: { title: commandKey.command } }, [commandKey.command]),
    ]);
    return h('li', { class: 'site' }, [h('div', { class: 'site-row' }, [text, ...(commandKey.askedByDevice ? [h('span', { class: 'set-by', attrs: { title: `Set on ${commandKey.from}` } }, [`Set on ${commandKey.from}`])] : []), toggle])]);
  });
  const words = rows.length > 0 ? 'These keys run a command. Switch one on and this computer asks you before a website may press it.' : 'Keys that run a command appear here once your phone or tablet with AuthDeck has connected.';
  return h('section', { attrs: { 'aria-labelledby': 'ask-title' } }, [
    h('div', { class: 'part-head' }, [h('h2', { class: 'panel-title', attrs: { id: 'ask-title' } }, ['Ask here first']), h('p', {}, [words])]),
    ...(rows.length > 0 ? [h('ul', {}, rows)] : []),
  ]);
}

function anchorOf(event: Event): AnchorRect {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  return { left: rect.left, bottom: rect.bottom + 4 };
}
