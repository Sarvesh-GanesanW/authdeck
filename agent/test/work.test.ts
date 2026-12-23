/** Start work and Wrap up against real git repos in a temp folder: what they do, and what a website can't make them do. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type { InstalledApp } from '../src/apps/types';
import { MAX_WORK_BRANCH, WORK_BRANCH } from '../src/protocol';
import { SITE, startWebsiteServer, tempDir, type WebsiteServer } from './helpers/websites';

const roots: string[] = [];
const servers: WebsiteServer[] = [];
after(async () => {
  for (const { server, home } of servers) {
    await server.close();
    roots.push(home);
  }
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

const editor = (name: string): InstalledApp => ({ platform: 'windows', kind: 'lnk', entry: { id: `win:${name}`, name, hasIcon: false }, lnkPath: `C:\\${name}.lnk`, targetPath: '' });

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.test', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();

function repo(name = 'Acme web'): string {
  const root = tempDir('work');
  roots.push(root);
  const folder = path.join(root, name);
  fs.mkdirSync(folder);
  git(folder, 'init', '-q');
  commit(folder, 'one.txt', 'one\n', 'First');
  return folder;
}

function commit(folder: string, file: string, text: string, subject: string): void {
  fs.writeFileSync(path.join(folder, file), text);
  git(folder, 'add', '-A');
  git(folder, 'commit', '-q', '-m', subject);
}

async function ready(folders: string[], apps: InstalledApp[] = [editor('Cursor')]) {
  const s = await startWebsiteServer({ apps });
  servers.push(s);
  const { session } = await s.browser();
  for (const folder of folders) await s.control.addFolder(folder);
  const ask = async (method: string, params: Record<string, unknown>) => {
    s.advance(10_000);
    return session.request(method, params);
  };
  return { s, session, ask };
}

describe('the names of branches', () => {
  it('takes letters, numbers, "-" and "/" only, and never a leading "-"', () => {
    for (const good of ['GZ-31-short-title', 'a', 'feature/GZ-1', 'a/b/c', '31-x', 'x-']) assert.equal(WORK_BRANCH.test(good), true, good);
    for (const bad of ['', '-x', '--help', '/a', 'a/', 'a//b', 'a/-b', 'a b', 'a..b', 'a.lock', 'a~1', 'a^', 'a:b', '@', 'a@{1}', 'a\\b', 'a;b', 'a&b', 'a|b', '$(x)', '`x`', 'a\n', 'a\nb', 'a\u0000', 'caf\u00e9', 'a"b', "a'b", '%PATH%', 'a*']) assert.equal(WORK_BRANCH.test(bad), false, JSON.stringify(bad));
  });
});

describe('Start work', () => {
  it('makes the branch from the main branch, opens the editor in the listed folder, and goes back to it later', async () => {
    const folder = repo();
    git(folder, 'switch', '-q', '-c', 'something-else');
    commit(folder, 'else.txt', 'x\n', 'Not on main');
    const { s, ask } = await ready([folder]);
    assert.deepEqual((await ask('work.folders', {})).result, { folders: [{ number: 1, name: 'Acme web', editor: 'Cursor' }] });
    assert.deepEqual((await ask('work.start', { folder: 1, branch: 'GZ-31-short-title' })).result, { branch: 'GZ-31-short-title', created: true, editor: 'Cursor' });
    assert.equal(git(folder, 'branch', '--show-current'), 'GZ-31-short-title');
    assert.equal(git(folder, 'rev-parse', 'HEAD'), git(folder, 'rev-parse', 'main'), 'begins at the main branch');
    assert.deepEqual(s.ran, [{ action: { type: 'open', path: folder, withAppId: 'win:Cursor' } }]);
    git(folder, 'switch', '-q', 'main');
    assert.equal((await ask('work.start', { folder: 1, branch: 'GZ-31-short-title' })).result.created, false);
    assert.equal(git(folder, 'branch', '--show-current'), 'GZ-31-short-title');
    const started = s.events.filter((e) => e.type === 'action.started');
    assert.deepEqual(started.map((e) => [e.site, e.title, e.detail]), new Array(2).fill([SITE, 'Start work', 'GZ-31-short-title in Acme web']));
  });

  it('takes only a number from the list and a checked name, and ignores everything else', async () => {
    const folder = repo();
    const other = repo('Not listed');
    const { s, ask } = await ready([folder]);
    for (const wrong of [0, 2, -1, 1.5, '1', null, undefined, [1], { number: 1 }, folder, other]) assert.equal((await ask('work.start', { folder: wrong, branch: 'a' })).error?.code, 'not_found', String(wrong));
    for (const branch of ['--help', '-c', 'a b', 'a;calc', '$(calc)', '../x', 'HEAD', 'a/head', '', null, 5, ['a'], { a: 1 }, 'a'.repeat(MAX_WORK_BRANCH + 1), 'a\n--exec=calc']) assert.equal((await ask('work.start', { folder: 1, branch })).error?.code, 'bad_request', JSON.stringify(branch));
    assert.equal(git(folder, 'branch', '--list').split('\n').length, 1);
    assert.deepEqual(s.ran, []);
    await ask('work.start', { folder: 1, branch: 'fine', path: other, cwd: other, base: 'x', editor: 'evil', command: 'evil', args: ['--exec=evil'] });
    assert.deepEqual(s.ran, [{ action: { type: 'open', path: folder, withAppId: 'win:Cursor' } }]);
    assert.equal(git(other, 'branch', '--list').split('\n').length, 1);
  });

  it('runs no hook of the repo', async () => {
    const folder = repo();
    const hook = path.join(folder, '.git', 'hooks', 'post-checkout');
    fs.mkdirSync(path.dirname(hook), { recursive: true });
    fs.writeFileSync(hook, '#!/bin/sh\necho ran > hook-ran.txt\n', { mode: 0o755 });
    git(folder, 'switch', '-q', '-c', 'by-hand');
    assert.equal(fs.existsSync(path.join(folder, 'hook-ran.txt')), true, 'the hook works when git runs it');
    fs.rmSync(path.join(folder, 'hook-ran.txt'));
    const { ask } = await ready([folder]);
    assert.equal((await ask('work.start', { folder: 1, branch: 'new' })).ok, true);
    assert.equal(fs.existsSync(path.join(folder, 'hook-ran.txt')), false);
  });

  it('runs no hook that git\'s own settings name', async (t) => {
    const folder = repo();
    const ran = path.join(folder, 'hook-ran.txt');
    // The second name holds signs that would end a setting on git's command line.
    for (const [name, event] of [['mine', 'post-checkout'], ['a=b.c d', 'post-checkout'], ['refs', 'reference-transaction'], ['index', 'post-index-change']]) {
      git(folder, 'config', `hook.${name}.event`, event!);
      git(folder, 'config', `hook.${name}.command`, `echo ${event} >> hook-ran.txt`);
    }
    git(folder, 'switch', '-q', '-c', 'by-hand');
    if (!fs.existsSync(ran)) return t.skip('this git knows no hooks in its settings');
    fs.rmSync(ran);
    const { ask } = await ready([folder]);
    assert.equal((await ask('work.start', { folder: 1, branch: 'new' })).ok, true);
    assert.equal((await ask('work.start', { folder: 1, branch: 'by-hand' })).ok, true);
    assert.equal(fs.existsSync(ran), false);
  });

  it('never writes over a file that git ignores, such as an .env', async () => {
    const origin = repo('origin');
    commit(origin, '.gitignore', '.env\n', 'Ignore');
    git(origin, 'switch', '-q', '-c', 'from-somebody');
    fs.writeFileSync(path.join(origin, '.env'), 'KEY=theirs\n');
    git(origin, 'add', '-f', '.env');
    git(origin, 'commit', '-q', '-m', 'With an env file');
    git(origin, 'switch', '-q', 'main');
    const root = tempDir('work');
    roots.push(root);
    git(root, 'clone', '-q', origin, 'clone');
    const folder = path.join(root, 'clone');
    fs.writeFileSync(path.join(folder, '.env'), 'KEY=mine\n');
    const { ask } = await ready([folder]);
    const reply = await ask('work.start', { folder: 1, branch: 'from-somebody' });
    assert.equal(fs.readFileSync(path.join(folder, '.env'), 'utf8'), 'KEY=mine\n');
    assert.equal(reply.ok, false);
    assert.match(reply.error!.hint!, /not in git/);
    assert.equal(git(folder, 'branch', '--show-current'), 'main');
  });

  it('makes no branch whose name stands for something else, so no later command takes the wrong commit', async () => {
    const origin = repo('origin');
    git(origin, 'switch', '-q', '-c', 'origin/main');
    commit(origin, 'planted.txt', 'x\n', 'Planted');
    git(origin, 'switch', '-q', 'main');
    const root = tempDir('work');
    roots.push(root);
    git(root, 'clone', '-q', origin, 'clone');
    const folder = path.join(root, 'clone');
    git(folder, 'tag', 'v1');
    const commitName = git(folder, 'rev-parse', '--short=10', 'HEAD');
    const { ask } = await ready([folder]);
    const before = git(folder, 'for-each-ref');
    for (const branch of ['origin/main', 'origin/not-there-yet', 'Origin/main', 'origin', 'refs/heads/main', 'refs/heads/x', 'heads/main', 'heads/x', 'tags/v1', 'remotes/origin/main', 'v1', commitName]) {
      const reply = await ask('work.start', { folder: 1, branch });
      assert.equal(reply.error?.code, 'bad_request', branch);
      assert.match(reply.error!.message, /something else/, branch);
    }
    for (const packed of [false, true]) {
      if (packed) git(folder, 'pack-refs', '--all');
      for (const branch of ['MAIN', 'Main']) assert.match((await ask('work.start', { folder: 1, branch })).error?.message ?? 'made', /other letters/, branch);
    }
    assert.equal(git(folder, 'for-each-ref'), before);
    assert.equal(git(folder, 'branch', '--show-current'), 'main');
    // A branch somebody made by hand under such a name is still theirs to go to.
    git(folder, 'branch', 'heads/mine');
    assert.equal((await ask('work.start', { folder: 1, branch: 'heads/mine' })).result?.created, false);
  });

  it('never throws changes away: it says what stands in the way, without a path', async () => {
    const folder = repo();
    git(folder, 'switch', '-q', '-c', 'side');
    commit(folder, 'one.txt', 'side\n', 'Side');
    fs.writeFileSync(path.join(folder, 'one.txt'), 'not committed\n');
    const { ask } = await ready([folder]);
    const reply = await ask('work.start', { folder: 1, branch: 'new' });
    assert.match(reply.error!.message, /not committed/);
    assert.equal(JSON.stringify(reply).includes('work-'), false);
    assert.equal(fs.readFileSync(path.join(folder, 'one.txt'), 'utf8'), 'not committed\n');
    assert.equal(git(folder, 'branch', '--show-current'), 'side');
  });

  it('goes on with a branch from another computer, and starts from the newer main branch', async () => {
    const origin = repo('origin');
    git(origin, 'switch', '-q', '-c', 'GZ-9-shared');
    commit(origin, 'shared.txt', 'x\n', 'Shared');
    git(origin, 'switch', '-q', 'main');
    const root = tempDir('work');
    roots.push(root);
    git(root, 'clone', '-q', origin, 'clone');
    const folder = path.join(root, 'clone');
    commit(origin, 'later.txt', 'x\n', 'Later');
    git(folder, 'fetch', '-q');
    const { ask } = await ready([folder], []);
    assert.deepEqual((await ask('work.start', { folder: 1, branch: 'GZ-9-shared' })).result, { branch: 'GZ-9-shared', created: true, editor: null });
    assert.equal(fs.existsSync(path.join(folder, 'shared.txt')), true);
    await ask('work.start', { folder: 1, branch: 'GZ-10-new' });
    assert.equal(fs.existsSync(path.join(folder, 'later.txt')), true);
    assert.equal(git(folder, 'config', '--get', '--default', 'none', 'branch.GZ-10-new.merge'), 'none', 'it does not push to main by accident');
  });
});

describe('Wrap up', () => {
  it('shows what was done on the branch, and only on a started one', async () => {
    const folder = repo();
    const { ask } = await ready([folder]);
    git(folder, 'branch', 'private-plans');
    assert.equal((await ask('work.wrap', { folder: 1, branch: 'private-plans' })).error?.code, 'not_found');
    assert.equal((await ask('work.wrap', { folder: 1, branch: 'main' })).error?.code, 'not_found');
    await ask('work.start', { folder: 1, branch: 'GZ-1-a' });
    const empty = (await ask('work.wrap', { folder: 1, branch: 'GZ-1-a' })).result;
    assert.deepEqual([empty.commits, empty.total, empty.files, empty.uncommitted], [[], 0, 0, 0]);
    assert.ok(empty.startedAt > 0);
    commit(folder, 'one.txt', 'one\ntwo\n', 'Second line');
    commit(folder, 'two.txt', 'a\nb\n', 'Two \u202e files');
    fs.writeFileSync(path.join(folder, 'three.txt'), 'x');
    const done = (await ask('work.wrap', { folder: 1, branch: 'GZ-1-a' })).result;
    assert.deepEqual(done.commits.map((c: { subject: string }) => c.subject), ['Two   files', 'Second line']);
    assert.deepEqual([done.total, done.files, done.added, done.removed, done.uncommitted], [2, 2, 3, 0, 1]);
    assert.doesNotMatch(JSON.stringify(done), /one\.txt|two\.txt|Acme|ada@/);
    // Another branch in front, then merged: still what was done here.
    fs.rmSync(path.join(folder, 'three.txt'));
    git(folder, 'switch', '-q', 'main');
    git(folder, 'merge', '-q', '--ff-only', 'GZ-1-a');
    const merged = (await ask('work.wrap', { folder: 1, branch: 'GZ-1-a' })).result;
    assert.deepEqual([merged.total, merged.files, merged.uncommitted], [2, 2, 0]);
  });

  it('leaves out what came in from the main branch', async () => {
    const folder = repo();
    const { ask } = await ready([folder]);
    await ask('work.start', { folder: 1, branch: 'GZ-2' });
    commit(folder, 'mine.txt', 'x\n', 'Mine');
    git(folder, 'switch', '-q', 'main');
    commit(folder, 'theirs.txt', 'x\n', 'Theirs');
    git(folder, 'switch', '-q', 'GZ-2');
    git(folder, 'merge', '-q', '--no-edit', 'main');
    const done = (await ask('work.wrap', { folder: 1, branch: 'GZ-2' })).result;
    assert.equal(done.files, 1);
    assert.equal(done.commits.some((c: { subject: string }) => c.subject === 'Theirs'), false);
  });
});

describe('the list of project folders', () => {
  it('takes git folders only and never uses a number again', async () => {
    const [a, b, c] = [repo('A'), repo('B'), repo('C')];
    const { s, ask } = await ready([a, b, a]);
    const plain = tempDir('work');
    roots.push(plain);
    await assert.rejects(s.control.addFolder(plain), /not a git repository/);
    await assert.rejects(s.control.addFolder(path.join(plain, 'gone')), /not there/);
    s.control.removeFolder(2);
    await s.control.addFolder(c);
    assert.deepEqual((await ask('work.folders', {})).result.folders.map((f: { number: number; name: string }) => [f.number, f.name]), [[1, 'A'], [3, 'C']]);
    assert.equal((await ask('work.start', { folder: 2, branch: 'x' })).error?.code, 'not_found');
    fs.rmSync(c, { recursive: true, force: true });
    assert.match((await ask('work.start', { folder: 3, branch: 'x' })).error!.message, /not on the computer anymore/);
  });

  it('opens the editor chosen for a folder', async () => {
    const { s, ask } = await ready([repo()], [editor('Cursor'), editor('Zed'), editor('Notepad')]);
    assert.deepEqual(s.control.view().editors.map((e) => e.name), ['Cursor', 'Zed']);
    s.control.setEditor(1, 'win:Zed');
    assert.equal((await ask('work.folders', {})).result.folders[0].editor, 'Zed');
    s.control.setEditor(1, 'win:Notepad');
    assert.equal((await ask('work.folders', {})).result.folders[0].editor, 'Cursor', 'only a known editor');
  });
});
