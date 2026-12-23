// Fails when the agent ships something that THIRD-PARTY-LICENCES.txt doesn't name, as after an update of
// a package. `node ../scripts/licences.mjs agent` writes the text again.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { check } from '../scripts/licences.mjs';

test('the licence text of the agent names everything that is shipped', async () => {
  const problems = await check('agent');
  assert.equal(problems.join('\n'), '', 'run: node scripts/licences.mjs agent');
});
