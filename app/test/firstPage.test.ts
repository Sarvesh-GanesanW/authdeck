/// <reference types="node" />
// An iPhone keeps the start picture until the first page is drawn (ui/firstPage.ios.tsx).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const source = readFileSync(join(__dirname, '..', 'src', 'ui', 'firstPage.ios.tsx'), 'utf8');
const [atLoad = '', page = ''] = source.split('export function FirstPage()');

describe('the start picture of an iPhone', () => {
  it('stays from the beginning, and goes by itself when no page ever comes', () => {
    assert.match(atLoad, /^SplashScreen\.preventAutoHideAsync\(\)/m);
    assert.match(atLoad, /^setTimeout\(SplashScreen\.hide, LONGEST\);$/m);
  });

  it('goes in a turn after the one that made the page, and does not wait for the connection', () => {
    assert.match(page, /useEffect\(\(\) => startTransition\(\(\) => setHandedOver\(true\)\), \[\]\);/);
    assert.match(page, /useLayoutEffect\(\(\) => \{\s*if \(handedOver\) SplashScreen\.hide\(\);/);
    // Those come after everything that is waiting: the page would stand behind the picture for half a second.
    assert.doesNotMatch(page, /requestAnimationFrame|setTimeout|setImmediate/);
  });
});
