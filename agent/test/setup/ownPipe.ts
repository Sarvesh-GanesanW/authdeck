// On Windows the pipe name comes from the username and ignores AUTHDECK_HOME, so a test could end up
// talking to the real AuthDeck Agent on this machine. Run the tests under a random username instead.
import crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';

if (process.platform === 'win32') {
  const userInfo = os.userInfo;
  const username = `test-${crypto.randomBytes(6).toString('hex')}`;
  os.userInfo = ((options?: os.UserInfoOptionsWithStringEncoding) => ({ ...userInfo(options), username })) as unknown as typeof userInfo;
  syncBuiltinESMExports();
}
