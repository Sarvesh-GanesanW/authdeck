// Fails when the app ships something that THIRD-PARTY-LICENCES.txt doesn't name, as after an update of
// a package. `node ../scripts/licences.mjs app` writes the text again.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { check } from '../scripts/licences.mjs';

test('the licence text of the app names everything that is shipped', async () => {
  const problems = await check('app');
  assert.equal(problems.join('\n'), '', 'run: node scripts/licences.mjs app');
});
