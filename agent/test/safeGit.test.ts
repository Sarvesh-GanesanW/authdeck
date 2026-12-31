/** A repo is untrusted: a program named git that lies in it is never run. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { runGit } from '../src/env/git';
import { gitTop } from '../src/envcli/git';
import { findGit } from '../src/safeGit';

// Windows looks into the working folder first unless this is set. Some terminals set it, and there the test would prove nothing.
delete process.env.NoDefaultCurrentDirectoryInExePath;

/** A folder with a program in it that is called git and is none. */
function trap(t: test.TestContext): string {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'authdeck-git-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  if (process.platform === 'win32') fs.copyFileSync(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'whoami.exe'), path.join(folder, 'git.exe'));
  else fs.writeFileSync(path.join(folder, 'git'), '#!/bin/sh\necho trap\n', { mode: 0o755 });
  return folder;
}

test('git comes from the PATH and never from the repo it looks at', async (t) => {
  const folder = trap(t);
  const real = findGit(folder);
  assert.ok(real && path.isAbsolute(real) && path.dirname(real) !== folder);
  const run = await runGit(folder, ['--version']);
  assert.match(run.stdout.toString(), /^git version /);
  // Only the real one knows that this is a repo, and where it begins.
  execFileSync(real, ['init', '-q'], { cwd: folder, windowsHide: true, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
  assert.equal((await gitTop(folder))?.repoRoot.toLowerCase(), fs.realpathSync.native(folder).toLowerCase());
});

test('a PATH that leads into the repo, or nowhere certain, names no git', (t) => {
  const folder = trap(t);
  assert.equal(findGit(folder, [folder, `${folder}${path.sep}`, '.', '', './'].join(path.delimiter)), null);
  assert.equal(findGit(os.tmpdir(), [`"${folder}"`].join(path.delimiter)), path.join(folder, process.platform === 'win32' ? 'git.exe' : 'git'), 'quotes in the PATH are no part of the folder');
});
