/**
 * `authdeck env connect <address> [<code>]`: this folder's sets are carried by a Groundwork project
 * from now on, in place of the git repo. `authdeck env disconnect` goes back.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

import { ENV_FILE_EXTENSION, ENV_FOLDER, ENV_SET_NAME_PATTERN } from '../../envcore/types';
import { waitForAgent, type EnvCliDeps } from '../context';
import { EnvCliFailure, usage } from '../failure';
import { gitTop, listSetNames, readIfExists, setFilePath } from '../git';
import { groundworkName } from '../place';
import { WAITING } from '../waiting';
import { printable } from '../words';

/** ".../acme/p/KIT/secrets": the page of a project, copied from the browser. */
export function readGroundworkAddress(text: string): { address: string; project: string } {
  const match = /^(https?:\/\/[^/\s?#]+(?:\/[A-Za-z0-9-]+)?)\/p\/([A-Za-z][A-Za-z0-9_]*)(?:[/?#].*)?$/.exec(text.trim());
  if (!match) throw usage(`"${text}" is not the address of a project in Groundwork. Copy the line from the page Secrets of the project.`);
  return { address: match[1]!, project: match[2]!.toUpperCase() };
}

export async function envConnect(deps: EnvCliDeps, options: { address: string; code: string | null }): Promise<number> {
  const say = deps.stdout;
  const target = readGroundworkAddress(options.address);
  const repo = await gitTop(deps.cwd);
  const folder = repo?.repoRoot ?? deps.cwd;
  const place = await waitForAgent(deps, 'connect', { folder, ...target, code: options.code }, { wording: WAITING.release, stream: say });
  say.write(`✔ This folder now uses the sets of ${groundworkName(place)}${place.person ? `, with the rights of ${printable(place.person)}` : ''}.\n`);
  const there = new Set(await listSetNames(place.repoRoot));
  for (const name of repo ? await listSetNames(repo.repoRoot) : []) {
    if (there.has(name)) continue;
    if (!(await deps.confirm(`${name} lies in this repo. Carry it in Groundwork from now on? [Y/n] `, true))) continue;
    const file = await fs.readFile(setFilePath(repo!.repoRoot, name), 'utf8');
    const { variables } = await waitForAgent(deps, 'carry', { project: { repoRoot: place.repoRoot, remote: place.remote, path: setFilePath(place.repoRoot, name), folder: place.folder }, file }, { wording: WAITING.release, stream: say });
    there.add(name);
    say.write(`✔ ${name} is in Groundwork: ${variables} variables, locked as they were. ${ENV_FOLDER}/${name}${ENV_FILE_EXTENSION} is not read any more.\n`);
  }
  if (there.size === 0) say.write('No set there yet. Make one with: authdeck env init --from .env\n');
  else say.write(`Sets: ${[...there].sort().join(', ')}. Try: authdeck env ls\n`);
  return 0;
}

function isAnotherSet(deps: EnvCliDeps, here: string, there: string): boolean {
  const [a, b] = [deps.core.checkSetFile(here), deps.core.checkSetFile(there)];
  return a.ok && b.ok && a.summary.setId !== b.summary.setId;
}

export async function envDisconnect(deps: EnvCliDeps): Promise<number> {
  const say = deps.stdout;
  const repo = await gitTop(deps.cwd);
  const { left } = await waitForAgent(deps, 'disconnect', { folder: repo?.repoRoot ?? deps.cwd }, { wording: WAITING.release, stream: say });
  if (!left) throw new EnvCliFailure({ code: 'usage', detail: 'This folder is not connected to Groundwork.' });
  say.write(`✔ This folder no longer uses ${groundworkName(left)}. The sets stay there.\n`);
  for (const name of left.refused) say.write(`${printable(name)} from Groundwork did not pass the check, so it is not put into this repo.\n`);
  if (!repo || left.files.length === 0) return 0;
  const files = left.files.filter(({ name }) => ENV_SET_NAME_PATTERN.test(name));
  if (!(await deps.confirm(`Put the locked files into ${ENV_FOLDER}/ of this repo? [Y/n] `, true))) return 0;
  const folder = path.join(repo.repoRoot, ENV_FOLDER);
  await fs.mkdir(folder, { recursive: true });
  // A folder that is a link could lead the files out of the repo.
  if (!(await fs.lstat(folder)).isDirectory()) throw new EnvCliFailure({ code: 'failed', detail: `${ENV_FOLDER} is a link, so nothing was written there.` });
  for (const { name, file } of files) {
    const at = setFilePath(repo.repoRoot, name);
    const here = await readIfExists(at);
    if (here === file) continue;
    if (here !== null && isAnotherSet(deps, here, file)) {
      say.write(`${name} in this repo is another set than the one in Groundwork, so it stays as it is.\n`);
      continue;
    }
    await fs.rm(at, { force: true });
    await fs.writeFile(at, file, { flag: 'wx' });
    say.write(`Wrote ${ENV_FOLDER}/${name}${ENV_FILE_EXTENSION}.\n`);
  }
  say.write(`Next: authdeck env init, then commit ${ENV_FOLDER}\n`);
  return 0;
}
