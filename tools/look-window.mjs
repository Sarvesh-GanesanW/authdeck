/**
 * The parts of the look that belong to the computer deck: the app in a window, with a mouse and a
 * keyboard and AuthDeck Agent's side made up (look-deck.mjs). `h` is what try-look.mjs lends them.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** Gives back the parts, and `withAgent` for the one that needs an agent. */
export function windowParts(h) {
  const { PATIENCE, PARTS, savedState, work } = h;
  const cutKeys = { cut: [/Internationalisation/, /…$/] };
  const PASSCODE = 'only for tests';

  /** What the keyboard is on, by its name. */
  const focused = (t) => t.page.evaluate(() => {
    const e = document.activeElement;
    return e && e !== document.body ? (e.getAttribute('aria-label') ?? e.textContent ?? '').trim() : '';
  });
  /** Whether what the keyboard is on has the ring, or the line of a field. */
  const marked = (t) => t.page.evaluate(() => {
    const e = document.activeElement;
    if (!e || e === document.body) return false;
    return /INPUT|TEXTAREA/.test(e.tagName) || (parseFloat(getComputedStyle(e).outlineWidth) >= 2 && getComputedStyle(e).outlineStyle !== 'none');
  });
  /** Where the writing goes in a sheet that has only just come: its field asks for the keyboard a picture or two later. */
  const startsAt = async (t, field) => {
    let at = await focused(t);
    for (let turn = 0; turn < 20 && at !== field; turn++) {
      await t.page.waitForTimeout(25);
      at = await focused(t);
    }
    t.expect(at === field, `the passcode sheet starts at "${at}"`);
  };
  const type = async (t, key, times = 1) => {
    for (let i = 0; i < times; i++) await t.page.keyboard.press(key);
    await t.page.waitForTimeout(40);
  };
  const menu = (t) => t.page.getByRole('menu').filter({ visible: true });
  /** Types the deck's passcode if it is asked for; right after it was given it isn't asked for again. */
  const passcode = async (t) => {
    const field = t.page.getByRole('textbox', { name: 'Passcode', exact: true }).filter({ visible: true });
    if (!(await field.waitFor({ timeout: 3000 }).then(() => true, () => false))) return;
    await field.fill(PASSCODE);
    await type(t, 'Enter');
  };
  const dialogs = (t) => t.page.getByRole('dialog').filter({ visible: true }).count();
  const rightClick = async (t, target) => {
    await target.click({ button: 'right' });
    await menu(t).waitFor({ timeout: PATIENCE });
    await t.settle();
  };

  /** Goes round with Tab: every stop has to be seen, marked and named, and nothing may be missed out. */
  const walk = async (t, where, most = 60) => {
    const names = [];
    for (let i = 0; i < most; i++) {
      await type(t, 'Tab');
      const name = await focused(t);
      if (name === '') break;
      const state = await t.page.evaluate(() => {
        const e = document.activeElement;
        const r = e.getBoundingClientRect();
        return { inside: r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight, seen: e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) };
      });
      t.expect(state.inside && state.seen, `${where}: Tab goes to "${name}", which is out of sight`);
      t.expect(await marked(t), `${where}: "${name}" has no ring`);
      if (names[0] === name && names.length > 1) break;
      names.push(name);
    }
    return names;
  };

  /** From the page of codes to a vault with its phrase checked. The passcode is set already or asked for on the way. */
  const makeVault = async (t, { looks = false } = {}) => {
    await t.page.getByRole('tab', { name: /^2FA/ }).click();
    await t.press('Set up');
    await t.press('Set up a new vault');
    if (looks) {
      await t.reads('Keys and secrets are on this computer');
      await t.look('Notice about keys, the first time');
      await t.press('I understand');
      await t.reads('Set a deck passcode');
      await t.write('New passcode', PASSCODE);
      await t.write('Type it again', PASSCODE);
      await type(t, 'Enter');
    }
    await t.button("I've written them down").waitFor({ timeout: 60_000 });
    if (looks) await t.look('The recovery phrase, in a window');
    const words = await t.page.evaluate(() =>
      Object.fromEntries([...document.querySelectorAll('[aria-label^="Word "]')].map((e) => /^Word (\d+): (.+)$/.exec(e.getAttribute('aria-label'))).filter(Boolean).map((m) => [m[1], m[2]])),
    );
    t.expect(Object.keys(words).length === 12, `the phrase shows ${Object.keys(words).length} words`);
    if (looks) {
      t.expect((await t.page.evaluate(() => window.lookDeck.protected.at(-1))) === true, 'the window is not kept out of pictures while the phrase is shown');
      // Tab stays inside the sheet that is drawn in the page itself.
      const inside = await walk(t, 'The recovery phrase', 12);
      t.expect(inside.length > 0 && !inside.some((name) => /^(Settings|Edit|Code|Git)/.test(name)), `Tab leaves the phrase: ${inside.join(', ')}`);
    }
    await t.press("I've written them down");
    await t.settle();
    if (looks) await t.look('Checking the phrase, in a window');
    for (const field of await t.page.getByRole('textbox', { name: /^Word \d+$/ }).filter({ visible: true }).all()) {
      await field.fill(words[/\d+/.exec(await field.getAttribute('aria-label'))[0]]);
    }
    await t.press('Check words');
    await t.press('Done');
    await t.reads('No accounts yet');
  };

  const parts = {
    async 'window pairing'(t) {
      await t.open(null, '', {}, { tickets: ['wait'] });
      await t.reads('Pairing with this computer…');
      await t.look('Deck, pairing');

      await t.open(null, '', {}, { tickets: ['not-armed'], pairAnswers: [false, 'wait'] });
      await t.reads(/didn't hand the deck a pairing code/);
      await t.look('Deck, pairing not asked for');
      await type(t, 'Tab');
      t.expect((await focused(t)) === 'Pair' && (await marked(t)), `Tab goes to "${await focused(t)}" instead of Pair`);
      await type(t, 'Enter');
      await t.reads(/didn't hand the deck a pairing code/);
      await t.press('Pair');
      await t.page.locator('[role="button"][aria-label="Pair"][aria-disabled="true"]').waitFor({ timeout: PATIENCE });
      await t.look('Deck, asking in the dialog');

      for (const [code, words] of [['pairing-busy', /pairing another device/], ['agent-not-running', /isn't running yet/]]) {
        await t.open(null, '', {}, { tickets: [code], pairAnswers: ['fail'] });
        await t.reads(words);
        await t.look(`Deck, pairing failed: ${code}`);
        await t.press('Try again');
        await t.reads(/couldn't ask to pair the deck/);
      }
      await t.look('Deck, it could not ask');
    },

    async 'window storage'(t) {
      await t.open(savedState(t.scheme), '', {}, { damaged: true, resetAnswers: [false, 'fail'] });
      await t.reads("The deck can't open its storage");
      await t.look('Damaged storage');
      const stops = await walk(t, 'Damaged storage', 3);
      t.expect(stops[0] === 'Try again' && stops[1] === 'Reset deck', `Tab goes to ${stops.join(', ')}`);
      await t.press('Try again');
      await t.reads(/still can't be opened/);
      await t.look('Damaged storage, still');
      await t.press('Reset deck');
      await t.gone(/still can't be opened/);
      await t.press('Reset deck');
      await t.reads(/couldn't ask to reset the deck/);
      await t.look('Damaged storage, it could not ask');
      await t.page.evaluate(() => (window.lookDeck.damaged = false));
      await t.press('Try again');
      await t.button(/^Command palette/, false).waitFor({ timeout: PATIENCE });
    },

    /** The deck with a mouse and with a keyboard alone. */
    async 'window deck'(t) {
      await t.open(savedState(t.scheme));
      await t.button(/^Stop/, false).waitFor({ timeout: PATIENCE });
      await t.look('Deck in a window', cutKeys);
      const size = await t.button(/^Stop/, false).boundingBox();
      t.expect(size.width <= 330 && size.height <= 262, `a key is ${Math.round(size.width)} by ${Math.round(size.height)}`);

      // Round with Tab: the header first, then the keys as they lie, and nothing from the pages beside it.
      const stops = await walk(t, 'Deck');
      const at = (name) => stops.findIndex((s) => s.startsWith(name));
      t.expect(at('Settings') >= 0 && at('Command palette') > at('Settings') && at('Find in files') === at('Command palette') + 1, `Tab goes: ${stops.join(', ')}`);
      t.expect(at('Pull') < 0, 'Tab goes to a key of another page');

      // Arrows from key to key.
      await t.button(/^Command palette/, false).focus();
      await type(t, 'ArrowRight');
      t.expect((await focused(t)).startsWith('Find in files'), `the right arrow goes to "${await focused(t)}"`);
      await type(t, 'ArrowDown');
      const below = await focused(t);
      t.expect(below !== '' && !below.startsWith('Find in files'), 'the down arrow goes nowhere');
      await type(t, 'ArrowUp');
      t.expect((await focused(t)).startsWith('Find in files'), `the up arrow goes to "${await focused(t)}"`);

      // The menu of a key: at the mouse, walked with the arrows, closed with Esc.
      const box = await t.button(/^Stop/, false).boundingBox();
      await rightClick(t, t.button(/^Stop/, false));
      const opened = await menu(t).boundingBox();
      const mouse = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      t.expect(Math.abs(opened.x - mouse.x) < 250 && (Math.abs(opened.y - mouse.y) < 12 || Math.abs(opened.y + opened.height - mouse.y) < 12), 'the menu of a key does not open at the mouse');
      await t.look('Menu of a key, mouse', cutKeys);
      await type(t, 'ArrowDown');
      const first = await focused(t);
      await type(t, 'ArrowDown');
      t.expect(first !== '' && (await focused(t)) !== first, 'the arrows do not walk through the menu');
      await type(t, 'Escape');
      await menu(t).waitFor({ state: 'hidden', timeout: PATIENCE });

      // The same with the keyboard.
      await t.button(/^Stop/, false).focus();
      await type(t, 'Shift+F10');
      await menu(t).waitFor({ timeout: PATIENCE });
      await t.page.getByRole('menuitem', { name: 'Duplicate' }).click();
      await t.settle();
      t.expect((await t.page.getByRole('button', { name: /^Stop/ }).filter({ visible: true }).count()) === 2, 'Duplicate did not make a second key');

      // The menus of a page and of the empty place beside the keys.
      await rightClick(t, t.page.getByRole('tab', { name: /^Git/ }));
      await t.look('Menu of a page', cutKeys);
      await t.page.getByRole('menuitem', { name: 'Page settings' }).click();
      await t.reads('Spots for keys');
      await t.look('A page, in a window');
      await type(t, 'Escape');
      await t.gone('Spots for keys');
      await t.page.getByRole('tab', { name: /^Git/ }).focus();
      await type(t, 'ArrowRight');
      t.expect((await focused(t)).startsWith('Empty'), `the right arrow goes from Git to "${await focused(t)}"`);
      await type(t, 'Enter');
      await t.reads('No keys on this page');
      await t.look('Empty page in a window');
      const empty = await t.page.getByText('No keys on this page').filter({ visible: true }).first().boundingBox();
      await t.page.mouse.click(empty.x + 4, empty.y + 4, { button: 'right' });
      await menu(t).waitFor({ timeout: PATIENCE });
      await t.page.getByRole('menuitem', { name: 'Edit keys' }).click();
      await t.button('Done').waitFor({ timeout: PATIENCE });
      // Until the menu is gone Esc belongs to it.
      await t.settle();
      await type(t, 'Escape');
      await t.button('Edit').waitFor({ timeout: PATIENCE });
    },

    /** The row with the window buttons: other colours, another size, full screen, and a Linux with its own frame. */
    async 'window frame'(t) {
      const bar = t.page.locator('[data-window-bar]');
      const paper = () => t.page.evaluate(() => document.querySelector('meta[name="theme-color"]')?.content);
      await t.open(savedState(t.scheme));
      await t.button(/^Stop/, false).waitFor({ timeout: PATIENCE });
      await t.look('The frame of the deck', cutKeys);
      const before = await paper();
      await t.press('Settings');
      const other = t.scheme === 'tide' ? 'Paper' : 'Tide';
      await t.page.getByRole('radio', { name: other }).filter({ visible: true }).first().click();
      await t.look(`The frame in other colours: ${other}`, cutKeys);
      t.expect((await paper()) !== before, 'the frame keeps its colour when others are chosen');
      await type(t, 'Escape');
      await t.settle();

      await t.page.evaluate(() => window.lookDeck.setFullScreen(true));
      await bar.waitFor({ state: 'detached', timeout: PATIENCE });
      await t.look('The deck on the full screen', cutKeys);
      await t.page.evaluate(() => window.lookDeck.setFullScreen(false));
      await bar.waitFor({ timeout: PATIENCE });
      const size = t.page.viewportSize();
      await t.page.setViewportSize({ width: size.width + 60, height: size.height });
      await t.look('The deck, wider', cutKeys);
      await t.page.setViewportSize(size);

      // A menu right under the row stays below it.
      const edge = await t.button('Settings').boundingBox();
      await t.page.mouse.click(edge.x - 6, 39, { button: 'right' });
      if (await menu(t).waitFor({ timeout: 3000 }).then(() => true, () => false)) await t.look('A menu at the top', cutKeys);
      else t.problem('the right mouse button under the row opens no menu');

      await t.open(savedState(t.scheme), '', {}, { platform: 'linux' });
      await t.button(/^Stop/, false).waitFor({ timeout: PATIENCE });
      t.expect((await bar.count()) === 0, 'Linux gets a second frame');
      await t.look('The deck on Linux', cutKeys);
    },

    'window editing': (t) => PARTS.edit(t),
    'window notices': (t) => PARTS.notices(t),
    'window licences': (t) => PARTS.licences(t),

    async 'window settings'(t) {
      const platform = { paper: 'windows', graphite: 'macos', tide: 'linux' }[t.scheme];
      await t.open(savedState(t.scheme), '', {}, { platform, touchId: platform === 'macos' });
      await t.press('Settings');
      await t.reads('Deck passcode');
      await t.look('Settings in a window');
      t.expect((await t.page.getByText('A light tap when you press keys').filter({ visible: true }).count()) === 0, 'a computer is offered a light tap');
      await t.press('Read');
      await t.reads('Keys and secrets are on this computer');
      await t.look(`Notice about keys: ${platform}`);
      await type(t, 'Escape');
      await t.gone('Keys and secrets are on this computer');
      t.expect((await dialogs(t)) === 1, 'Esc closed more than the notice');

      // A first passcode: too short, not the same twice, then right.
      await t.press('Set');
      await t.reads('Set a deck passcode');
      await startsAt(t, 'New passcode');
      await t.look('Setting a passcode');
      await t.write('New passcode', 'short');
      await t.write('Type it again', 'short');
      await t.press('Save passcode');
      await t.reads(/at least 6|6 or more characters\.$|6 characters/);
      await t.look('A passcode that is too short');
      await t.write('New passcode', PASSCODE);
      await t.write('Type it again', `${PASSCODE}?`);
      await type(t, 'Enter');
      await t.look('Two different passcodes');
      await t.write('Type it again', PASSCODE);
      await type(t, 'Enter');
      await t.gone('Set a deck passcode');
      t.expect((await t.page.evaluate(() => window.lookDeck.passcode)) === PASSCODE, 'the passcode was not set');

      // Changing it with a wrong one, until the pause.
      await t.press('Change');
      await t.look('Changing the passcode');
      await t.write('New passcode', 'another for tests');
      await t.write('Type it again', 'another for tests');
      for (let i = 0; i < 5; i++) {
        await t.write('Current passcode', `wrong ${i}`);
        await t.press('Save passcode');
        await t.settle();
        if (i === 0) {
          t.expect((await focused(t)) === 'Current passcode', `after a wrong passcode the writing goes to "${await focused(t)}"`);
          await t.look('A wrong passcode');
        }
      }
      await t.reads(/Too many wrong passcodes/);
      await t.look('Too many wrong passcodes', { cut: [] });
      await type(t, 'Escape');
      await t.gone('Change the deck passcode');

      await t.press('Manage');
      await t.reads('This deck pairs only with AuthDeck Agent on this computer.');
      await t.look('This computer');
      await t.press('Forget Workbench');
      await t.look('Forget this computer?');
      await t.press('Cancel');
      await t.settle();
      await type(t, 'Escape');
      await t.settle();
      await type(t, 'Escape');
      await t.settle();
      t.expect((await dialogs(t)) === 0, 'Esc does not close the settings');
    },

    /** The real vault in the deck: made, filled, locked and opened again. Nothing of it is a sample. */
    async 'window vault'(t) {
      await t.open(savedState(t.scheme));
      await t.page.getByRole('tab', { name: /^2FA/ }).click();
      await t.reads('2FA codes on your deck');
      await t.look('Codes before there is a vault, in a window', cutKeys);
      await t.press('Set up');
      await t.reads('Two-factor codes on your deck');
      await t.look('Setting up the vault, in a window');
      await type(t, 'Escape');
      await t.gone('Two-factor codes on your deck');
      await makeVault(t, { looks: true });
      await t.look('Vault without accounts, in a window', { cut: [/…$/] });

      const add = async (name, who) => {
        await t.press('Add account');
        await t.write('Setup link', `otpauth://totp/${name}:${who}?secret=JBSWY3DPEHPK3PXP&issuer=${name}`);
        await t.press('Read the link');
        await t.reads(new RegExp(`^Found ${name}`));
        await t.press(/^Add/, 'button', false);
        await t.settle();
      };
      await add('GitHub', 'someone@example.test');
      await t.page.getByRole('button', { name: /^GitHub/ }).filter({ visible: true }).first().waitFor({ timeout: PATIENCE });
      await t.look('Vault with an account, in a window', { cut: [/…$/, /@/] });
      await type(t, 'Escape');
      await t.button('Settings').waitFor({ timeout: PATIENCE });

      // The automatic lock: everything shut, and the passcode again.
      await t.press('Settings');
      await t.reads('Locks by itself');
      t.expect((await t.page.getByRole('switch', { name: 'App lock' }).getAttribute('aria-checked')) === 'true', 'app lock is not on for a new vault');
      await t.look('Settings with a vault, in a window');
      await t.press('Open vault');
      await t.reads('Accounts');
      await t.page.evaluate(() => {
        window.lookDeck.unlocked = false;
        for (const listener of window.lookDeck.relocked) listener();
      });
      await t.reads('Vault locked');
      // The message about the account goes up under the row of the window when its time is over.
      await t.gone('Added GitHub');
      await t.look('Vault, locked by itself', { cut: [/…$/, /@/] });
      await t.page.waitForFunction(() => window.lookDeck.enabled && !window.lookDeck.unlocked, null, { timeout: PATIENCE });
      await t.press('Unlock');
      await t.reads('Enter the deck passcode');
      await startsAt(t, 'Passcode');
      await t.look('Enter the passcode');
      await t.write('Passcode', 'not this one');
      await type(t, 'Enter');
      await t.reads(/isn't right|wrong|didn't match|not the/i);
      await t.settle();
      t.expect((await focused(t)) === 'Passcode', `after a wrong passcode the writing goes to "${await focused(t)}"`);
      await t.look('Enter the passcode, a wrong one');
      await t.write('Passcode', PASSCODE);
      await type(t, 'Enter');
      await t.reads('Accounts');

      // No keyring: nothing can be set up, and it says why.
      await t.open(savedState(t.scheme), '', {}, { platform: 'linux', protection: 'none' });
      await t.page.getByRole('tab', { name: /^2FA/ }).click();
      await t.press('Set up');
      await t.reads(/keyring/);
      await t.look('No keyring on this computer');

      // Moving codes here says what it means first.
      await t.open(savedState(t.scheme), '', { 'authdeck-deck-keys-notice-v1': '1' }, { passcode: PASSCODE });
      await t.page.getByRole('tab', { name: /^2FA/ }).click();
      await t.press('Set up');
      await t.press('Restore with recovery phrase');
      await t.settle();
      await t.look('Restoring in a window');
    },
  };

  /** The deck and an agent of this repository together, `agent` as try-look.mjs starts it. */
  async function withAgent(t, agent) {
    await t.open(null, '', { 'authdeck-deck-keys-notice-v1': '1' }, { tickets: ['agent'], passcode: PASSCODE });
    await t.button('Edit').waitFor({ timeout: 90_000 });
    await t.look('The starter deck, in a window', { cut: [/./] });
    await t.page.getByRole('tab', { name: /^Git/ }).click();
    await t.settle();
    await t.button(/^Status/, false).focus();
    await type(t, 'Enter');
    await t.reads(/^Status finished in/);
    t.expect(/git status/.test(agent.log()), 'the agent never heard of the key that was pressed');
    await t.look('After a key pressed with Enter', { cut: [/./] });
    await t.press('Settings');
    await t.reads('Connected');
    await t.look('Settings with the agent, in a window', { cut: [/^[0-9a-f:.]+$/] });
    await type(t, 'Escape');
    await t.settle();
    await makeVault(t);
    await type(t, 'Escape');
    await t.settle();

    // A project on this computer makes an env set, then asks for it.
    const project = path.join(work, `project-${t.device.replace(/ /g, '-')}`);
    fs.mkdirSync(project);
    execFileSync('git', ['init', '-q'], { cwd: project });
    fs.writeFileSync(path.join(project, '.env'), 'API_URL=http://localhost:4000\nMAIL_KEY=made-up-value\n');
    const calls = () => t.page.evaluate(() => window.lookDeck.attention.length);
    const making = agent.env(['init', '--from', '.env', '--set', 'shop-api'], project);
    await t.reads(/shop-api/);
    t.expect((await calls()) === 1, 'the window was not asked to come forward');
    // It came under whatever the person was doing: nothing is pressed by accident.
    await type(t, 'Enter');
    await type(t, ' ');
    t.expect((await t.page.getByRole('button', { name: 'Deny' }).filter({ visible: true }).count()) === 1, 'a key pressed too early answered the request');
    await t.look('A request to make a set', { cut: [/…$/] });
    await type(t, 'Tab');
    const first = await focused(t);
    t.expect(first !== '' && first !== 'Create set', `the first Tab goes to "${first}"`);
    const name = t.page.getByRole('textbox', { name: /name/i }).filter({ visible: true });
    if ((await name.count()) > 0) await name.first().fill('Someone Made Up');
    await t.press('Create set');
    await t.reads('Enter the deck passcode');
    await t.look('The passcode over a request', { cut: [/…$/] });
    await passcode(t);
    const made = await making;
    t.expect(made.code === 0, `authdeck env init ended with ${made.code}: ${made.text.slice(-300)}`);
    await t.settle();

    const running = agent.env(['run', '--', process.execPath, '-e', "process.exit(process.env.API_URL === 'http://localhost:4000' ? 0 : 3)"], project);
    await t.reads(/^Allow once$/);
    t.expect((await calls()) === 2, 'the window was not asked to come forward a second time');
    // Every answer but Deny waits a second, so that a click meant for something else allows nothing.
    const came = Date.now();
    await t.page.locator('[role="button"][aria-label="Allow once"]:not([aria-disabled="true"])').waitFor({ timeout: PATIENCE });
    t.expect(Date.now() - came > 600, `Allow once was ready after ${Date.now() - came} ms`);
    await t.look('A command asks for a set', { cut: [/…$/, /./] });
    const order = await walk(t, 'A request', 8);
    t.expect(order.indexOf('Deny') >= 0 && order.indexOf('Deny') < order.indexOf('Allow once'), `Tab goes: ${order.join(', ')}`);
    await t.press('Allow once');
    await passcode(t);
    const ran = await running;
    t.expect(ran.code === 0, `the command ended with ${ran.code}: ${ran.text.slice(-300)}`);

    const denied = agent.env(['run', '--', process.execPath, '-e', 'process.exit(0)'], project);
    await t.reads(/^Allow once$/);
    await t.press('Deny');
    t.expect((await denied).code !== 0, 'a command ran although it was denied');
    await t.settle();

    // The set in the vault.
    await t.press('Settings');
    await t.press('Open vault');
    await t.page.getByRole('button', { name: /^shop-api/ }).filter({ visible: true }).first().click();
    await t.reads('MAIL_KEY');
    await t.look('An env set, in a window', { cut: [/…$/, /./] });
    await type(t, 'Escape');
    await t.settle();
    await type(t, 'Escape');
    await t.settle();

    // Unpaired here: the deck says so and pairs again only when asked to.
    await agent.unpairAll();
    await t.reads('This computer unpaired the deck.');
    await t.look('The deck was unpaired');
    await t.page.evaluate(() => {
      window.lookDeck.tickets.push('agent');
      window.lookDeck.pairAnswers.push(true);
    });
    await t.press('Pair again');
    await t.button('Edit').waitFor({ timeout: 60_000 });
  }

  return { parts, withAgent };
}
