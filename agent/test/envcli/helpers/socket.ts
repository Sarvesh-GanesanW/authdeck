import path from 'node:path';

import { envSocketPath } from '../../../src/envSocketContract';

/** Socket path for a fake agent. On Windows the pipe is named after its temp folder, so it never clashes with the real one. */
export function testSocketPath(home: string): string {
  return envSocketPath(home, process.platform, `test-${path.basename(home)}`);
}
