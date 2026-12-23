/** Windows' own programs with the names people really have: other languages, spaces, brackets and &. Nothing here opens a window. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { runBackgroundCommand } from '../src/actions/background';
import { terminalScript, windowsActions } from '../src/actions/windows';
import { enableAutostart } from '../src/autostart';
import type { ShellPreference } from '../src/config';
import { buildContext } from './helpers/context';

const USERS = ['Ada Smith', 'José', 'Łukasz 工', "O'Neil & Co (Work)", '100% me'];

describe('with the names Windows users have', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'authdeck names '));
  after(() => fs.rmSync(root, { recursive: true, force: true }));

  function homeOf(user: string): string {
    const home = path.join(root, user);
    fs.mkdirSync(home, { recursive: true });
    return home;
  }

  for (const user of USERS) {
    it(`the script for starting at sign-in starts the agent of ${user}`, async () => {
      const home = homeOf(user);
      const done = path.join(home, 'started.txt');
      const script = path.join(home, 'agent.cjs');
      fs.writeFileSync(script, `require('fs').writeFileSync(${JSON.stringify(done)}, 'yes')`);
      const appData = process.env.APPDATA;
      process.env.APPDATA = path.join(home, 'AppData');
      let file: string;
      try {
        file = await enableAutostart('windows', path.join(home, '.authdeck'), { node: process.execPath, script });
      } finally {
        process.env.APPDATA = appData;
      }
      assert.ok(file.startsWith(home), 'never the real Startup folder');
      const run = spawnSync('cscript.exe', ['//nologo', '//B', file], { windowsHide: true });
      assert.equal(run.status, 0);
      for (let waited = 0; waited < 20_000 && !fs.existsSync(done); waited += 50) await new Promise((resolve) => setTimeout(resolve, 50));
      assert.ok(fs.existsSync(done));
    });

    it(`a terminal finds its script in the home folder of ${user}`, () => {
      const home = homeOf(user);
      const file = path.join(home, 'run.cmd');
      fs.writeFileSync(file, terminalScript('echo here> terminal.txt', home, false).content, 'utf8');
      // As the terminal gets it, with /c for /k so that it ends.
      spawnSync('cmd.exe', ['/c', 'call', file], { windowsHide: true, cwd: root });
      assert.ok(fs.existsSync(path.join(home, 'terminal.txt')));
    });
  }

  for (const shell of [undefined, 'powershell'] as (ShellPreference | undefined)[]) {
    it(`the output of a hidden command keeps its letters and its exit code (${shell ?? 'cmd'})`, async () => {
      const context = buildContext('windows', shell ? { shell } : {});
      const command = shell ? "Write-Output 'Łódź 工 é'; exit 3" : 'echo Łódź 工 é& exit 3';
      assert.deepEqual(await runBackgroundCommand(windowsActions.background(command, context), root, 60), { exitCode: 3, output: 'Łódź 工 é\r\n' });
    });
  }

  it('a hidden command means what it means when typed', async () => {
    const run = (command: string, shell?: ShellPreference) => runBackgroundCommand(windowsActions.background(command, buildContext('windows', shell ? { shell } : {})), root, 60);
    assert.equal((await run('echo "a & b" ^& %OS% !OS! ^^ && echo two')).output, '"a & b" & Windows_NT !OS! ^ \r\ntwo\r\n');
    assert.equal((await run(`"${process.execPath}" -p "'Ł & x'"`)).output, 'Ł & x\n');
    assert.equal((await run('for %i in (1 2) do @echo %i "x"')).output, '1 "x"\r\n2 "x"\r\n');
    assert.equal((await run('Write-Output "a  b" \'c"d\'', 'powershell')).output, 'a  b\r\nc"d\r\n');
    assert.equal((await run(`echo ${'x'.repeat(8095)}`)).output.length, 8000, 'the end of it');
    await assert.rejects(async () => run(`echo ${'x'.repeat(8096)}`), /up to 8100 characters/);
    const failed = await run("Get-Item 'C:\\none Ł'", 'powershell');
    assert.equal(failed.exitCode, 1);
    assert.match(failed.output, /none Ł/);
    assert.doesNotMatch(failed.output, /CLIXML/);
  });
});
