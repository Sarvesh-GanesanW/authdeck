/**
 * Start work and Wrap up: two fixed recipes for a project folder from this computer's own list. A
 * caller chooses a folder by its number and a branch by a name of letters, numbers, "-" and "/".
 * Git gets them as separate arguments, never through a shell, and with the repo's hooks off.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { ActionRunner } from '../actions/runner';
import type { AppCatalog } from '../apps/catalog';
import type { InstalledApp } from '../apps/types';
import type { AgentConfig, ProjectFolder } from '../config';
import { COMMIT_HASH_PATTERN, GitUnavailable, displayText, gitTopLevel, noHooks, runGit } from '../env/git';
import { AgentError, PlainError } from '../errors';
import { readOwnFile, writeOwnFile } from '../ownFile';
import { printableName } from '../pairing';
import { MAX_WORK_BRANCH, WORK_BRANCH, type DeckMethods, type WorkFolder, type WorkSummary } from '../protocol';
import { clip } from '../resultLimits';

const STARTED_FILE = 'started-work.json';
const MAX_STARTED = 500;
export const MAX_PROJECT_FOLDERS = 60;
const MAX_FOLDER_NAME_CHARS = 60;
const MAX_COMMITS = 50;
const MAX_SUBJECT_CHARS = 200;
/** Changing to a branch may write a whole working tree. */
const SWITCH_TIMEOUT_MS = 120_000;
/** Begins of names that git reads as another place: a branch "heads/x" would stand before the branch x. */
const GIT_PLACES = ['refs', 'heads', 'tags', 'remotes'];

/** Editors Start work can open a folder in, first found first. A project may name another one of these. */
const EDITORS = [
  'Visual Studio Code', 'Cursor', 'Windsurf', 'Zed', 'VSCodium', 'Code', 'Visual Studio Code - Insiders', 'Sublime Text',
  'IntelliJ IDEA', 'IntelliJ IDEA Ultimate', 'IntelliJ IDEA Community Edition', 'WebStorm', 'PyCharm', 'PyCharm Professional Edition',
  'PyCharm Community Edition', 'PhpStorm', 'GoLand', 'Rider', 'RustRover', 'CLion', 'RubyMine', 'Android Studio', 'Nova',
];

interface Started {
  folder: number;
  branch: string;
  /** Where the branch began, when it was made here. */
  base: string | null;
  at: number;
}

export interface WorkDeps {
  home: string;
  config: () => AgentConfig;
  catalog: AppCatalog;
  runner: ActionRunner;
  dryRun: boolean;
  log: (line: string) => void;
  now?: () => number;
}

/** The editors installed here, for the choice in the agent's window. */
export function installedEditors(apps: readonly InstalledApp[]): { id: string; name: string }[] {
  const found: { id: string; name: string }[] = [];
  for (const name of EDITORS) {
    const app = apps.find((a) => a.entry.name.toLowerCase() === name.toLowerCase());
    if (app) found.push({ id: app.entry.id, name: app.entry.name });
  }
  return found;
}

/** A folder someone chose in the agent's window: it must be inside a git repo. Throws a sentence for that window. */
export async function checkedProjectFolder(folder: string): Promise<string> {
  const chosen = path.resolve(folder);
  if (!fs.statSync(chosen, { throwIfNoEntry: false })?.isDirectory()) throw new Error('That folder is not there anymore.');
  if ((await gitTopLevel(chosen)) === null) throw new Error('That folder is not a git repository, so no branch can be made in it.');
  return chosen;
}

/** Adds a chosen folder to the list, unless it is there. Its number was never used before. */
export function addProjectFolder(config: AgentConfig, folder: string): void {
  const folders = config.projectFolders ?? [];
  if (folders.some((f) => f.path === folder)) return;
  if (folders.length >= MAX_PROJECT_FOLDERS) throw new Error(`The list is full (${MAX_PROJECT_FOLDERS} folders). Take one away first.`);
  const number = Math.max(config.nextFolderNumber ?? 1, ...folders.map((f) => f.number + 1));
  config.projectFolders = [...folders, { number, name: clip(printableName(path.basename(folder)), MAX_FOLDER_NAME_CHARS) || `Project ${number}`, path: folder }];
  config.nextFolderNumber = number + 1;
}

export class WorkRecipes {
  private readonly busy = new Set<number>();
  private started: Started[];
  private readonly now: () => number;

  constructor(private readonly deps: WorkDeps) {
    this.now = deps.now ?? Date.now;
    this.started = loadStarted(deps.home);
  }

  async folders(): Promise<WorkFolder[]> {
    await this.deps.catalog.list();
    return this.list().map((folder) => ({ number: folder.number, name: folder.name, editor: this.editorOf(folder)?.name ?? null }));
  }

  /** The folder and branch of a request, or a refusal in plain words. Nothing else in it is used. */
  checked(params: Record<string, unknown>): { folder: ProjectFolder; branch: string } {
    const folder = this.list().find((f) => f.number === params.folder);
    if (!folder) throw new PlainError('not_found', 'This project folder is not on the list of the computer.', 'Choose it in AuthDeck Agent under Websites.');
    const { branch } = params;
    if (typeof branch !== 'string' || branch.length > MAX_WORK_BRANCH || !WORK_BRANCH.test(branch) || /(?:^|\/)head$/i.test(branch)) {
      throw new PlainError('bad_request', 'A branch may have letters, numbers, "-" and "/" in its name, and starts with a letter or a number.');
    }
    return { folder, branch };
  }

  async start(folder: ProjectFolder, branch: string): Promise<DeckMethods['work.start']['result']> {
    return this.alone(folder, async () => {
      const editor = this.editorOf(folder);
      if (this.deps.dryRun) {
        this.deps.log(`  [dry-run] git switch ${branch}  (in ${folder.path}), then open it in ${editor?.name ?? 'no editor'}`);
        return { branch, created: true, editor: editor?.name ?? null };
      }
      const created = await this.toBranch(folder, branch);
      if (editor) {
        try {
          await this.deps.runner.run({ action: { type: 'open', path: folder.path, withAppId: editor.id } });
        } catch (err) {
          // The branch is there, so the work can begin; the list on the computer says what went wrong.
          this.deps.log(`Start work: could not open ${editor.name}: ${(err as Error).message}`);
          return { branch, created, editor: null };
        }
      }
      return { branch, created, editor: editor?.name ?? null };
    });
  }

  /** `onlyStarted`: refuse a branch Start work was never pressed for, so a website can't read others. */
  async wrap(folder: ProjectFolder, branch: string, onlyStarted: boolean): Promise<WorkSummary> {
    const started = this.started.find((s) => s.folder === folder.number && s.branch === branch) ?? null;
    if (!started && onlyStarted) throw new PlainError('not_found', 'Work on this branch was not started from here.', 'Press Start work first.');
    return this.alone(folder, async () => {
      const tip = await this.commit(folder, `refs/heads/${branch}`);
      if (tip === null) throw new PlainError('not_found', 'This branch is not in the project folder anymore.');
      const from = await this.beginning(folder, tip, started?.base ?? null);
      const range = from === null ? [tip] : [`${from}..${tip}`];
      const total = Number((await this.read(folder, ['rev-list', '--count', ...range, '--'])).trim()) || 0;
      const log = await this.read(folder, ['log', `--max-count=${MAX_COMMITS}`, '--no-color', '-z', '--format=%h%x1f%ct%x1f%s', ...range, '--']);
      const commits = log.split('\0').filter(Boolean).map((line) => {
        const [hash = '', at = '', subject = ''] = line.split('\x1f');
        return { hash, at: Number(at) * 1000, subject: clip(displayText(subject), MAX_SUBJECT_CHARS) };
      });
      const changed = from === null ? { files: 0, added: 0, removed: 0 } : countLines(await this.read(folder, ['diff', '--numstat', '--no-ext-diff', '--no-textconv', '--ignore-submodules', from, tip, '--']));
      const onIt = (await this.read(folder, ['branch', '--show-current'])).trim() === branch;
      const status = onIt ? await this.read(folder, ['status', '--porcelain=v1', '--no-renames', '--untracked-files=normal', '--ignore-submodules']) : '';
      return { branch, commits, total, ...changed, uncommitted: status.split('\n').filter(Boolean).length, startedAt: started?.at ?? null };
    });
  }

  private list(): ProjectFolder[] {
    return this.deps.config().projectFolders ?? [];
  }

  private editorOf(folder: ProjectFolder): { id: string; name: string } | null {
    const editors = installedEditors(this.deps.catalog.snapshot());
    return editors.find((e) => e.id === folder.editorId) ?? editors[0] ?? null;
  }

  /** One recipe at a time in a folder. */
  private async alone<T>(folder: ProjectFolder, work: () => Promise<T>): Promise<T> {
    if (this.busy.has(folder.number)) throw new PlainError('rate_limited', 'The computer is still busy in this folder.');
    this.busy.add(folder.number);
    try {
      if (!fs.statSync(folder.path, { throwIfNoEntry: false })?.isDirectory()) throw new PlainError('not_found', 'The folder of this project is not on the computer anymore.', 'Choose it again in AuthDeck Agent under Websites.');
      if ((await gitTopLevel(folder.path)) === null) throw new PlainError('failed', 'The folder of this project is not a git repository.');
      return await work();
    } catch (err) {
      if (err instanceof GitUnavailable) throw new PlainError('missing_tool', 'Git is not installed on the computer.');
      throw err;
    } finally {
      this.busy.delete(folder.number);
    }
  }

  /** Changes to the branch, making it when it isn't there. Returns whether it was made. */
  private async toBranch(folder: ProjectFolder, branch: string): Promise<boolean> {
    // On Windows and a Mac "Fix" and "fix" are one file to git, which then mixes the two branches up.
    const same = (await this.read(folder, ['for-each-ref', '--ignore-case', '--format=%(refname)', `refs/heads/${branch}`])).split('\n').filter((ref) => ref.toLowerCase() === `refs/heads/${branch}`.toLowerCase());
    if (same.includes(`refs/heads/${branch}`)) {
      await this.switchTo(folder, ['--no-guess', branch]);
      this.remember(folder, branch, null);
      return false;
    }
    if (same.length > 0) throw new PlainError('failed', 'There is a branch with this name already, written in other letters.', 'Rename one of the two.');
    if (await this.meansSomethingElse(folder, branch)) throw new PlainError('bad_request', 'This name already stands for something else in the project, so no branch can have it.', 'Give the branch another name.');
    // Begun on another computer: go on with it.
    if ((await this.commit(folder, `refs/remotes/origin/${branch}`)) !== null) {
      await this.switchTo(folder, ['-c', branch, '--track', `refs/remotes/origin/${branch}`]);
      this.remember(folder, branch, null);
      return true;
    }
    const base = (await this.mainCommit(folder)) ?? (await this.commit(folder, 'HEAD'));
    await this.switchTo(folder, ['-c', branch, '--no-track', ...(base === null ? [] : [base])]);
    this.remember(folder, branch, base);
    return true;
  }

  /**
   * A tag, a commit or a branch of origin answers to this name now, or will after the next fetch. Git
   * looks at the branches here first, so `git reset --hard origin/main` would then take the new one.
   */
  private async meansSomethingElse(folder: ProjectFolder, branch: string): Promise<boolean> {
    const first = branch.split('/', 1)[0]!.toLowerCase();
    const remotes = (await this.read(folder, ['remote'])).split('\n').map((name) => name.trim().toLowerCase());
    if (GIT_PLACES.includes(first) || remotes.includes(first)) return true;
    return (await runGit(folder.path, ['rev-parse', '--verify', '--quiet', '--end-of-options', branch])).code === 0;
  }

  private async switchTo(folder: ProjectFolder, args: string[]): Promise<void> {
    // Hooks would run programs of the repo. A file git ignores (an .env) would be lost for good.
    const settings = await noHooks(folder.path, path.join(this.deps.home, 'no-hooks'));
    const run = await runGit(folder.path, ['switch', '--quiet', '--no-overwrite-ignore', ...args], undefined, SWITCH_TIMEOUT_MS, settings);
    if (run.code === 0) return;
    const dirty = (await this.read(folder, ['status', '--porcelain=v1', '--untracked-files=no', '--ignore-submodules'])).trim() !== '';
    if (dirty) throw new PlainError('failed', 'There are changes in the folder that are not committed and stand in the way.', 'Commit them or put them aside on the computer, then press again.');
    throw new PlainError('failed', 'Git did not change to this branch.', 'Look at the project folder on the computer: the branch may be open in another folder, or bring a file that you have there and that is not in git.');
  }

  /** Where new work begins: the main branch, as far as this computer knows it. Nothing is fetched. */
  private async mainCommit(folder: ProjectFolder): Promise<string | null> {
    const run = await runGit(folder.path, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']);
    const remoteRef = run.code === 0 ? run.stdout.toString('utf8').trim() : '';
    const names = remoteRef.startsWith('refs/remotes/origin/') ? [remoteRef.slice('refs/remotes/origin/'.length)] : ['main', 'master'];
    for (const name of names) {
      const local = await this.commit(folder, `refs/heads/${name}`);
      const remote = await this.commit(folder, `refs/remotes/origin/${name}`);
      if (local === null || remote === null) {
        if (local ?? remote) return local ?? remote;
        continue;
      }
      // Both: the local one when it has everything from there, else the newer one from origin.
      return (await runGit(folder.path, ['merge-base', '--is-ancestor', remote, local])).code === 0 ? local : remote;
    }
    return null;
  }

  /** The commit the branch's own work begins after. */
  private async beginning(folder: ProjectFolder, tip: string, recorded: string | null): Promise<string | null> {
    const main = await this.mainCommit(folder);
    const shared = main === null ? null : await this.mergeBase(folder, main, tip);
    // Not merged yet: what isn't in the main branch. Merged, or nothing to compare with: since Start work.
    if (shared !== null && shared !== tip) return shared;
    const since = recorded === null ? null : await this.mergeBase(folder, recorded, tip);
    return since ?? shared;
  }

  private async mergeBase(folder: ProjectFolder, a: string, b: string): Promise<string | null> {
    const run = await runGit(folder.path, ['merge-base', a, b]);
    const hash = run.stdout.toString('utf8').trim();
    return run.code === 0 && COMMIT_HASH_PATTERN.test(hash) ? hash : null;
  }

  private async commit(folder: ProjectFolder, ref: string): Promise<string | null> {
    const run = await runGit(folder.path, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]);
    const hash = run.stdout.toString('utf8').trim();
    return run.code === 0 && COMMIT_HASH_PATTERN.test(hash) ? hash : null;
  }

  private async read(folder: ProjectFolder, args: string[]): Promise<string> {
    const run = await runGit(folder.path, args);
    if (run.code !== 0) throw new AgentError('failed', `git ${args[0]} did not work in ${folder.path}.`);
    return run.stdout.toString('utf8');
  }

  private remember(folder: ProjectFolder, branch: string, base: string | null): void {
    const before = this.started.find((s) => s.folder === folder.number && s.branch === branch);
    const entry: Started = before ? { ...before, base: base ?? before.base } : { folder: folder.number, branch, base, at: this.now() };
    this.started = [...this.started.filter((s) => s !== before), entry].slice(-MAX_STARTED);
    try {
      writeOwnFile(this.deps.home, STARTED_FILE, this.started);
    } catch (err) {
      this.deps.log(`Could not note the started branch: ${(err as Error).message}`);
    }
  }
}

/** Adds up `git diff --numstat`; a binary file ("-") counts as a file without lines. */
function countLines(numstat: string): { files: number; added: number; removed: number } {
  const sum = { files: 0, added: 0, removed: 0 };
  for (const line of numstat.split('\n')) {
    const match = /^(\d+|-)\t(\d+|-)\t/.exec(line);
    if (!match) continue;
    sum.files += 1;
    sum.added += Number(match[1]) || 0;
    sum.removed += Number(match[2]) || 0;
  }
  return sum;
}

function loadStarted(home: string): Started[] {
  const stored = readOwnFile(home, STARTED_FILE);
  if (!Array.isArray(stored)) return [];
  return stored.filter((s): s is Started => typeof s === 'object' && s !== null && Number.isInteger(s.folder) && typeof s.branch === 'string' && WORK_BRANCH.test(s.branch) && typeof s.at === 'number' && (s.base === null || (typeof s.base === 'string' && COMMIT_HASH_PATTERN.test(s.base))));
}
