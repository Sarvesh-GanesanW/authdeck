/** The authdeck binary as main.ts builds it, but with the fake core: what subprocess tests run. */
import { authdeckHome } from '../../../src/config';
import { runEnvCli } from '../../../src/envcli/cli';
import { testSocketPath } from '../../helpers/socket';
import { fakeCore } from './fakeCore';

void runEnvCli(
  {
    core: fakeCore,
    cwd: process.cwd(),
    env: process.env,
    socketPath: testSocketPath(authdeckHome()),
    stdout: process.stdout,
    stderr: process.stderr,
    confirm: async (_question, fallback) => fallback,
    now: Date.now,
  },
  { argv: process.argv.slice(2), hasTerminal: false },
).then((code) => {
  process.exitCode = code;
});
