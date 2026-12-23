// Fails when AuthDeck Agent ships something that THIRD-PARTY-LICENCES.txt doesn't name, as after an update of
// a package. `node ../scripts/licences.mjs desktop` writes the text again.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { check } from '../scripts/licences.mjs';

test('the licence text of AuthDeck Agent names everything that is shipped', async () => {
  const problems = await check('desktop');
  assert.equal(problems.join('\n'), '', 'run: node scripts/licences.mjs desktop');
});

test('the installers put the text beside the program, and the deb among its documents too', () => {
  const { name, build } = JSON.parse(readFileSync(new URL('package.json', import.meta.url), 'utf8'));
  assert.ok(build.extraResources.some((r) => r.to === 'THIRD-PARTY-LICENCES.txt'));
  assert.ok(build.deb.fpm.some((f) => f.endsWith(`=/usr/share/doc/${name}/THIRD-PARTY-LICENCES.txt`)));
  // The text names no library of the AppImage's own usr/lib: the build fails if one is there again.
  assert.equal(build.afterAllArtifactBuild, './scripts/appImage.mjs');
});
