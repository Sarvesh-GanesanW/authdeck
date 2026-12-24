import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { NO_OTHER_HOST, reachNoOutsideServer } from '../src/main/outsideServers.ts';

it('no session has a language to fetch a dictionary for, and Chromium finds no host but this computer', () => {
  const switches: [string, string][] = [];
  const created: ((session: { setSpellCheckerLanguages(languages: string[]): void }) => void)[] = [];
  reachNoOutsideServer({
    commandLine: { appendSwitch: (name: string, value: string) => void switches.push([name, value]) },
    on: (event: string, listener: never) => {
      assert.equal(event, 'session-created');
      created.push(listener);
    },
  } as never);
  assert.deepEqual(switches, [['host-resolver-rules', NO_OTHER_HOST]]);
  assert.match(NO_OTHER_HOST, /^MAP \* ~NOTFOUND , EXCLUDE 127\.0\.0\.1$/);
  let languages: string[] | null = null;
  created[0]!({ setSpellCheckerLanguages: (list) => (languages = list) });
  assert.deepEqual(languages, []);
});

it('is in force before the app is ready and before the deck asks for its session', () => {
  const main = readFileSync(new URL('../src/main/main.ts', import.meta.url), 'utf8');
  const at = main.indexOf('\nreachNoOutsideServer(app);');
  assert.ok(at > 0);
  assert.ok(at < main.indexOf('new ComputerDeck('));
  assert.ok(at < main.indexOf('app.whenReady()'));
});
