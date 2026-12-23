import path from 'node:path';

/**
 * Where a test's agent and command meet: the socket in the test's own temp folder. Windows has
 * named pipes for this, so there a test gets a pipe of its own, never the person's.
 */
export function testSocketPath(home: string): string {
  return process.platform === 'win32' ? `\\\\.\\pipe\\authdeck-test-${path.basename(home)}` : path.join(home, 'agent.sock');
}
