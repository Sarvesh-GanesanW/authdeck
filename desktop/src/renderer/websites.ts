/** The Websites view: which websites may show the deck, the project folders for Start work, and which keys ask first. */
import type { AnchorRect, DesktopApi, ViewState, WebsitesView } from '../shared/state';
import { lastSeen } from './format';
import type { Child, Tools } from './renderer';

/** What is typed and what is wrong with it live here, since every new state draws the view again. */
let address = '';
let problem = '';

/** "Works for 9:59", kept current by the countdown tick. */
export function websiteClock(left: string): string {
  return `Works for ${left}, on this website only.`;
}

export function websitesView(state: ViewState, view: WebsitesView, api: DesktopApi, ui: Tools): Child[] {
  const cards = [...view.asked.map((origin) => askedCard(origin, api, ui)), ...view.websites.map((site) => siteCard(state, site, api, ui))];
  const ask = view.websites.length > 0 ? askPart(view, api, ui) : [];
  return [ui.h('div', { class: 'sites well c2' }, [...addressPart(view, api, ui), ...cards, ...foldersPart(view, api, ui), ...ask])];
}

function addressPart(view: WebsitesView, api: DesktopApi, ui: Tools): Child[] {
  const { h } = ui;
  const add = (typed: string) =>
    void api.addWebsite(typed).then((wrong) => {
      problem = wrong ?? '';
      if (wrong === null && typed === address) address = '';
      ui.render();
    });
  const input = ui.key(h('input', { class: 'field c1', attrs: { type: 'text', id: 'site-address', placeholder: 'https://', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Address of the website', 'aria-describedby': 'site-problem' } }), 'site-address');
  input.value = address;
  input.addEventListener('input', () => {
    address = input.value;
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') add(address);
  });
  return [
    h('h2', { class: 'panel-title' }, ['Websites that may show your deck']),
    h('p', { class: 'sites-note' }, [
      `${view.websites.length === 0 ? 'No website may do that now. ' : ''}A website on this list shows your keys in a browser on this computer and can press them. It never sees what a key does, cannot make or change one, and never gets a two-factor code.`,
    ]),
    h('div', {}, [
      h('div', { class: 'address-row' }, [input, ui.raised(ui.button(['Add'], { focusKey: 'site-add', onClick: () => add(address) }))]),
      h('p', { class: 'sites-problem', attrs: { id: 'site-problem', role: 'alert' } }, [problem]),
    ]),
  ];
}

function card(ui: Tools, title: string, detail: Child[], buttons: Child[], below: Child[] = []): HTMLElement {
  const { h } = ui;
  return ui.raised(
    h('div', { class: 'site c1' }, [
      h('div', { class: 'site-row' }, [
        h('div', { class: 'device-text' }, [h('span', { class: 'device-name', attrs: { title } }, [title]), h('span', { class: 'device-state' }, detail)]),
        ...buttons,
      ]),
      ...below,
    ]),
  );
}

function askedCard(origin: string, api: DesktopApi, ui: Tools): HTMLElement {
  const allow = ui.button(['Allow'], {
    class: 'compact',
    focusKey: `site-allow-${origin}`,
    attrs: { 'aria-label': `Allow ${origin}` },
    onClick: () =>
      void api.addWebsite(origin).then((wrong) => {
        problem = wrong ?? '';
        ui.render();
      }),
  });
  return card(ui, origin, [ui.h('span', { class: 'lamp warn' }), 'Asked to show your deck and was refused'], [allow]);
}

function siteCard(state: ViewState, site: WebsitesView['websites'][number], api: DesktopApi, ui: Tools): HTMLElement {
  const { h } = ui;
  const pin = state.websitePin?.site === site.origin ? state.websitePin : null;
  const open = site.browsers.filter((b) => state.connectedBrowsers.includes(b.deviceId)).length;
  const newest = site.browsers.map((b) => b.lastSeenAt).sort().at(-1);
  const words = open > 0 ? 'Connected' : newest ? lastSeen(newest).short : 'No browser connected yet';
  const onPhone = site.phoneKeys > 0 ? `. ${site.phoneKeys === 1 ? 'One key' : `${site.phoneKeys} keys`} of its own on your phone, under Open app` : '';
  // A page on this computer isn't on the list; only its browsers can be taken away.
  const listed = site.origin.startsWith('https://');
  const buttons: Child[] = [];
  if (listed) {
    buttons.push(ui.button([pin ? 'Hide PIN' : 'Show PIN'], { class: 'compact', focusKey: `site-pin-${site.origin}`, attrs: { 'aria-label': `${pin ? 'Hide' : 'Show'} the PIN for ${site.origin}` }, onClick: () => api.showWebsitePin(pin ? null : site.origin) }));
  }
  buttons.push(ui.button([ui.icon('unlink')], { class: 'sq small quiet', focusKey: `site-remove-${site.origin}`, attrs: { 'aria-label': `Take ${site.origin} away`, title: 'Take away' }, onClick: () => api.removeWebsite(site.origin) }));
  const below: Child[] = [];
  if (pin) {
    const clock = h('p', { class: 'sites-note', attrs: { role: 'timer', 'aria-live': 'off' } }, [websiteClock(ui.timeLeft(pin.closesAt))]);
    clock.dataset.siteEndsAt = String(pin.closesAt);
    below.push(h('p', { class: 'sites-note' }, ['Type this PIN on the website:']), ui.pinCaps(pin.pin), clock);
  }
  return card(ui, site.origin, [h('span', { class: `lamp ${open > 0 ? 'ok' : ''}`.trim() }), `${words}${onPhone}`], buttons, below);
}

function foldersPart(view: WebsitesView, api: DesktopApi, ui: Tools): Child[] {
  const { h } = ui;
  const cards = view.folders.map((folder) => {
    const editor = view.editors.find((e) => e.id === folder.editorId) ?? view.editors[0];
    const buttons: Child[] = [];
    if (editor) {
      buttons.push(
        ui.button([editor.name, ui.icon('chevronDown')], {
          class: 'picker quiet compact',
          focusKey: `folder-editor-${folder.number}`,
          attrs: { 'aria-haspopup': 'menu', 'aria-label': `Editor for ${folder.name}: ${editor.name}`, title: 'Editor that opens this folder' },
          onClick: (event) => api.chooseEditor(folder.number, anchorOf(event)),
        }),
      );
    }
    buttons.push(ui.button([ui.icon('unlink')], { class: 'sq small quiet', focusKey: `folder-remove-${folder.number}`, attrs: { 'aria-label': `Take the folder ${folder.name} away`, title: 'Take away' }, onClick: () => api.removeProjectFolder(folder.number) }));
    return card(ui, folder.name, [h('span', { class: 'site-path', attrs: { title: folder.path } }, [folder.path])], buttons);
  });
  return [
    h('h2', { class: 'panel-title' }, ['Project folders']),
    h('p', { class: 'sites-note' }, ['Start work makes a branch in one of these folders and opens your editor there. A website sees the name of a folder, not where it is.']),
    ...cards,
    h('div', { class: 'site-add' }, [ui.raised(ui.button([ui.icon('plus'), 'Add a folder'], { focusKey: 'folder-add', onClick: () => api.addProjectFolder() }))]),
  ];
}

function askPart(view: WebsitesView, api: DesktopApi, ui: Tools): Child[] {
  const { h } = ui;
  const rows = view.commandKeys.map((commandKey) => {
    const title = `${commandKey.label} \u00b7 ${commandKey.page}`;
    const toggle = ui.key(
      h('button', {
        class: 'track c1',
        attrs: { type: 'button', role: 'switch', 'aria-checked': String(commandKey.asks), 'aria-label': `Ask here first: ${title}`, ...(commandKey.askedByDevice ? { disabled: '', title: `Set on ${commandKey.from}` } : {}) },
        onClick: () => api.setAskFirst(commandKey.id, !commandKey.asks),
      }, [h('span', { class: 'knob c1' })]),
      `ask-${commandKey.id}`,
    );
    return h('div', { class: 'site-row ask' }, [h('div', { class: 'device-text' }, [h('span', { class: 'device-name', attrs: { title } }, [title]), h('span', { class: 'site-path', attrs: { title: commandKey.command } }, [commandKey.command])]), toggle]);
  });
  return [
    h('h2', { class: 'panel-title' }, ['Ask here first']),
    h('p', { class: 'sites-note' }, [rows.length > 0 ? 'These keys run a command. Switch one on and this computer asks you before a website may press it.' : 'Keys that run a command appear here once your phone or tablet with AuthDeck has connected.']),
    ...rows,
  ];
}

function anchorOf(event: Event): AnchorRect {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  return { left: rect.left, bottom: rect.bottom + 4 };
}
