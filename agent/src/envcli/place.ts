/**
 * Where a folder's env sets live: in its git repo, or in the Groundwork project the folder is
 * connected to. The agent knows the second; without it, or with one from before Groundwork, it is
 * the repo as always. Everything that reads set files works on `repoRoot` either way.
 */
import type { EnvGroundworkPlace, EnvProject } from '../envSocketContract';
import type { EnvCliDeps } from './context';
import { waitForAgent } from './context';
import { EnvCliFailure } from './failure';
import { gitTop } from './git';
import { WAITING } from './waiting';
import { printable } from './words';

export interface Place {
  /** Holds `.authdeck/`: the repo's top folder, or the agent's copy of the Groundwork project. */
  repoRoot: string;
  remote: string | null;
  /** The person's own project folder. */
  folder: string;
  /** Whether that folder is inside a git repo. */
  inGit: boolean;
  groundwork: EnvGroundworkPlace | null;
}

export async function findPlace(deps: EnvCliDeps): Promise<Place> {
  const repo = await gitTop(deps.cwd);
  const own = (): Place => {
    if (!repo) throw new EnvCliFailure({ code: 'no-repo', folder: deps.cwd });
    return { ...repo, folder: repo.repoRoot, inGit: true, groundwork: null };
  };
  let answer;
  try {
    answer = await waitForAgent(deps, 'where', { folder: repo?.repoRoot ?? deps.cwd }, { wording: WAITING.release, stream: deps.stderr });
  } catch (err) {
    // An older agent carries nothing but repos. One that isn't running is said by the step that needs it.
    if (err instanceof EnvCliFailure && (err.error.code === 'agent-version' || (err.error.code === 'agent-unavailable' && repo))) return own();
    throw err;
  }
  const { groundwork, stale } = answer;
  if (!groundwork) return own();
  if (stale) deps.stderr.write(`! ${printable(stale)} Using the sets of the last time.\n`);
  return { repoRoot: groundwork.repoRoot, remote: groundwork.remote, folder: groundwork.folder, inGit: repo !== null, groundwork };
}

/** A set of this place, as the agent takes it. */
export function projectAt(place: Place, path: string): EnvProject {
  return { repoRoot: place.repoRoot, remote: place.remote, path, ...(place.groundwork ? { folder: place.folder } : {}) };
}

/** "Kitchen (KIT) in Groundwork". */
export function groundworkName(place: { project: string; projectName: string }): string {
  return `${printable(place.projectName)} (${printable(place.project)}) in Groundwork`;
}
