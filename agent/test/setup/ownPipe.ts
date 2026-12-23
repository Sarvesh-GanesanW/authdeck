// Up to version 0.6.0 the pipe on Windows was named after the user and ignored AUTHDECK_HOME, so a
// test could end up talking to the real AuthDeck Agent on this machine. The name is in the test's own
// home now; a random username stays, so no test ever meets an agent of an older version.
import crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';

if (process.platform === 'win32') {
  const userInfo = os.userInfo;
  const username = `test-${crypto.randomBytes(6).toString('hex')}`;
  os.userInfo = ((options?: os.UserInfoOptionsWithStringEncoding) => ({ ...userInfo(options), username })) as unknown as typeof userInfo;
  syncBuiltinESMExports();
}
