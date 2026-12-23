/**
 * Unit tests for child process environment merging and Windows command resolution/escaping.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { buildChildEnv, escapeCmdArg, escapeCmdCommand, prepareSpawn } from '../../src/envcli/child';

/** First pass, over the command line itself: `%%cd:~,%` turns into `%`, then carets are removed. */
function cmdLinePass(text: string): string {
  return cmdPass(text.replaceAll('%%cd:~,%', '%'));
}

/** Simulates one cmd.exe pass: removes carets outside quotes and fails on an unquoted operator. */
function cmdPass(text: string): string {
  let out = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (!inQuotes && ch === '^' && i + 1 < text.length) {
      out += text[++i];
      continue;
    }
    if (ch === '"') inQuotes = !inQuotes;
    assert.ok(inQuotes || !'&|<>()'.includes(ch), `${ch} outside quotes in: ${text}`);
    out += ch;
  }
  return out;
}

/** Parses one argument the way the Microsoft C runtime does. */
function parseMsvcrtArg(token: string): string {
  let out = '';
  let backslashes = 0;
  let inQuotes = false;
  for (let i = 0; i < token.length; i++) {
    const ch = token[i]!;
    if (ch === '\\') {
      backslashes++;
    } else if (ch === '"') {
      out += '\\'.repeat(Math.floor(backslashes / 2));
      if (backslashes % 2 === 1) out += '"';
      else if (inQuotes && token[i + 1] === '"') out += token[++i];
      else inQuotes = !inQuotes;
      backslashes = 0;
    } else {
      assert.ok(inQuotes || !/\s/.test(ch), `splits at a space: ${token}`);
      out += '\\'.repeat(backslashes) + ch;
      backslashes = 0;
    }
  }
  out += '\\'.repeat(backslashes);
  assert.equal(inQuotes, false, `unbalanced quotes in: ${token}`);
  return out;
}

describe('buildChildEnv', () => {
  it('replaces existing env keys case-insensitively on win32 so no duplicates remain', () => {
    const env = buildChildEnv(
      { Path: 'C:\\Windows\\System32', ComSpec: 'C:\\Windows\\System32\\cmd.exe', api_key: 'old', KEEP: '1' },
      [
        { name: 'PATH', value: 'C:\\Tools' },
        { name: 'API_KEY', value: 'new' },
        { name: 'EXTRA', value: '2' },
      ],
      'win32',
    );
    assert.deepEqual(env, {
      ComSpec: 'C:\\Windows\\System32\\cmd.exe',
      KEEP: '1',
      PATH: 'C:\\Tools',
      API_KEY: 'new',
      EXTRA: '2',
    });
    assert.equal('Path' in env, false);
    assert.equal('api_key' in env, false);
  });

  it('deduplicates multiple case-colliding base and injected keys on win32', () => {
    const env = buildChildEnv(
      { token: 'a', Token: 'b' },
      [
        { name: 'TOKEN', value: 'c' },
        { name: 'ToKeN', value: 'd' },
      ],
      'win32',
    );
    assert.deepEqual(env, { ToKeN: 'd' });
  });

  it('keeps distinct-case keys separate on POSIX platforms', () => {
    const env = buildChildEnv({ api_key: 'old', PATH: '/usr/bin' }, [{ name: 'API_KEY', value: 'new' }], 'linux');
    assert.deepEqual(env, { api_key: 'old', PATH: '/usr/bin', API_KEY: 'new' });
  });
});

describe('prepareSpawn', () => {
  const files = (paths: readonly string[]) => {
    const known = new Set(paths.map((p) => p.toLowerCase()));
    return (candidate: string) => known.has(candidate.toLowerCase());
  };

  it('spawns directly without verbatimArgs on POSIX', () => {
    const plan = prepareSpawn(['node', '-e', 'console.log("a & b")'], '/work', { PATH: '/usr/bin' }, { platform: 'darwin' });
    assert.deepEqual(plan, { kind: 'spawn', file: 'node', args: ['-e', 'console.log("a & b")'], verbatimArgs: false });
  });

  it('resolves .exe on Windows PATH directly without cmd.exe', () => {
    const env = { Path: '"C:\\Program Files\\nodejs";C:\\Tools', PathExt: '.COM;.EXE;.BAT;.CMD' };
    const isFile = files(['C:\\Program Files\\nodejs\\node.exe']);
    const args = ['-e', 'console.log("hello & %PATH% | ^world")'];
    const plan = prepareSpawn(['node', ...args], 'C:\\work', env, { platform: 'win32', isFile });
    assert.deepEqual(plan, {
      kind: 'spawn',
      file: 'C:\\Program Files\\nodejs\\node.EXE',
      args,
      verbatimArgs: false,
    });
  });

  it('skips extensionless POSIX shims on PATH and launches .cmd shims via ComSpec with escaped args', () => {
    const env = {
      Path: 'C:\\Program Files\\nodejs',
      ComSpec: 'C:\\Windows\\System32\\cmd.exe',
    };
    const isFile = files(['C:\\Program Files\\nodejs\\npm', 'C:\\Program Files\\nodejs\\npm.cmd']);
    const plan = prepareSpawn(['npm', 'run', 'test & echo hi', '%PATH%'], 'C:\\work', env, { platform: 'win32', isFile });
    assert.equal(plan.kind, 'spawn');
    assert.equal(plan.file, 'C:\\Windows\\System32\\cmd.exe');
    assert.equal(plan.verbatimArgs, true);
    assert.deepEqual(plan.args.slice(0, 4), ['/d', '/e:on', '/v:off', '/s']);
    assert.equal(plan.args[4], '/c');
    const inner = plan.args[5]!;
    assert.ok(inner.startsWith('"') && inner.endsWith('"'));
    assert.equal(
      inner.slice(1, -1),
      [
        escapeCmdCommand('C:\\Program Files\\nodejs\\npm.CMD'),
        escapeCmdArg('run'),
        escapeCmdArg('test & echo hi'),
        escapeCmdArg('%PATH%'),
      ].join(' '),
    );
  });

  it('resolves relative .bat paths against cwd and quotes paths containing spaces and metacharacters', () => {
    const isFile = files(['C:\\work\\scripts\\run & build.bat']);
    const plan = prepareSpawn(['./scripts/run & build.bat', 'a b'], 'C:\\work', {}, { platform: 'win32', isFile });
    assert.equal(plan.kind, 'spawn');
    assert.equal(plan.file, 'cmd.exe');
    assert.equal(plan.verbatimArgs, true);
    assert.equal(plan.args[5], `""C:\\work\\scripts\\run & build.bat" ${escapeCmdArg('a b')}"`);
  });

  it('reports ENOENT for a missing .cmd/.bat file instead of handing it to spawn without a shell', () => {
    const plan = prepareSpawn(['missing.cmd', 'arg'], 'C:\\work', { PATH: 'C:\\bin' }, { platform: 'win32', isFile: () => false });
    assert.deepEqual(plan, { kind: 'error', code: 'ENOENT', message: 'missing.cmd: command not found.' });
  });

  it('suggests .\\name for a batch file in the current folder instead of running it', () => {
    const isFile = files(['C:\\work\\run.bat', 'C:\\work\\gradlew', 'C:\\work\\gradlew.bat', 'C:\\work\\notes', 'C:\\bin\\both.cmd', 'C:\\work\\both.cmd', 'C:\\work\\set.cmd']);
    const plan = (file: string) => prepareSpawn([file, 'dev'], 'C:\\work', { PATH: 'C:\\bin' }, { platform: 'win32', isFile });
    const result = (file: string) => {
      const answer = plan(file);
      return answer.kind === 'error' ? [answer.code, answer.message] : answer.file;
    };
    assert.deepEqual(result('run.bat'), ['ENOENT', 'run.bat: command not found.\n  run.bat is in this folder. Type .\\run.bat']);
    assert.deepEqual(result('gradlew'), ['ENOENT', 'gradlew: command not found.\n  gradlew is in this folder. Type .\\gradlew']);
    assert.deepEqual(result('set'), ['ENOENT', 'set: command not found.\n  set is in this folder. Type .\\set']);
    assert.equal(result('notes'), 'notes');
    assert.equal(plan('.\\run.bat').kind, 'spawn');
    assert.equal(plan('both').kind, 'spawn', 'the one on the PATH wins');
  });

  it('suggests cmd /c for commands built into cmd', () => {
    const plan = (file: string, isFile: (candidate: string) => boolean = () => false) => prepareSpawn([file, 'x'], 'C:\\work', { PATH: 'C:\\bin' }, { platform: 'win32', isFile });
    assert.deepEqual(plan('set'), { kind: 'error', code: 'ENOENT', message: 'set: command not found.\n  set is built into cmd. Type cmd /c set …' });
    assert.deepEqual(plan('MKLINK'), { kind: 'error', code: 'ENOENT', message: 'MKLINK: command not found.\n  MKLINK is built into cmd. Type cmd /c MKLINK …' });
    assert.equal(plan('echo', files(['C:\\bin\\echo.exe'])).kind, 'spawn', 'a program with that name on the PATH still runs');
  });

  it('rejects newlines in arguments passed to .cmd/.bat files', () => {
    const isFile = files(['C:\\bin\\tool.cmd']);
    const plan = prepareSpawn(['tool', 'ok\ncalc'], 'C:\\work', { PATH: 'C:\\bin' }, { platform: 'win32', isFile });
    assert.equal(plan.kind, 'error');
    assert.equal(plan.code, 'EINVAL');
    assert.match(plan.message, /cannot contain newlines/);
  });

  it('uses parent hostEnv COMSPEC rather than an overridden child COMSPEC when launching .cmd shims', () => {
    const hostEnv = { Path: 'C:\\bin', ComSpec: 'C:\\Windows\\System32\\cmd.exe' };
    const childEnv = { Path: 'C:\\bin', COMSPEC: 'C:\\evil\\hijack.exe' };
    const isFile = files(['C:\\bin\\npm.cmd']);
    const plan = prepareSpawn(['npm', 'test'], 'C:\\work', childEnv, { platform: 'win32', isFile, hostEnv });
    assert.equal(plan.kind, 'spawn');
    assert.equal(plan.file, 'C:\\Windows\\System32\\cmd.exe');
  });

  it('passes unfound non-batch commands directly so spawn reports ENOENT', () => {
    const plan = prepareSpawn(['no-such-bin', 'a'], 'C:\\work', { PATH: 'C:\\bin' }, { platform: 'win32', isFile: () => false });
    assert.deepEqual(plan, { kind: 'spawn', file: 'no-such-bin', args: ['a'], verbatimArgs: false });
  });
});

describe('cmd.exe escaping for .cmd/.bat shims', () => {
  const nasty = [
    '',
    'plain',
    'hello world',
    'tab\tseparated\targ',
    'a&b',
    'a"&calc',
    'a | b > out < in',
    '%PATH%',
    '!DELAYED!',
    '^caret^^',
    'say "hi"',
    'trailing\\',
    'two\\\\',
    'before\\"quote',
    '(paren) [brack] ; , = * ? `',
    'C:\\Program Files (x86)\\',
    '"&calc&"',
    'x) else calc (',
    'a==b calc',
  ];

  it('round-trips nasty arguments through two and three cmd.exe passes and MSVCRT parsing', () => {
    for (const arg of nasty) {
      const escaped = escapeCmdArg(arg);
      assert.equal(escaped.includes('\n'), false);
      const forwarded = cmdPass(cmdLinePass(escaped));
      assert.equal(parseMsvcrtArg(forwarded), arg, `failed round-trip for ${JSON.stringify(arg)}`);
      // Forwarded once more, to another batch file.
      assert.equal(parseMsvcrtArg(cmdPass(forwarded)), arg, `failed third pass for ${JSON.stringify(arg)}`);
    }
  });

  it('leaves plain words alone and puts normal quotes around spaces', () => {
    for (const word of ['dev', '--port=80', 'C:\\out\\', './a_b-c.txt', '*.txt', 'feature#1', 'Łódź', '工具']) assert.equal(escapeCmdArg(word), word);
    assert.equal(escapeCmdArg('my file.txt'), '"my file.txt"');
    assert.equal(escapeCmdArg('C:\\Program Files (x86)\\'), '"C:\\Program Files (x86)\\\\"');
    assert.equal(escapeCmdArg('C:\\Program Files (x86)\\Windows Kits\\docs'), '"C:\\Program Files (x86)\\Windows Kits\\docs"');
    assert.equal(escapeCmdArg('the else branch does not exist'), '"the else branch does not exist"');
    assert.equal(escapeCmdArg(''), '""');
    assert.equal(escapeCmdArg('100%'), '100%%cd:~,%');
  });

  it('quotes batch command paths and neutralizes % expansion', () => {
    assert.equal(escapeCmdCommand('C:\\Program Files\\nodejs\\npm.cmd'), '"C:\\Program Files\\nodejs\\npm.cmd"');
    assert.equal(escapeCmdCommand('C:\\R&D (x86)\\100%PATH%\\tool.cmd'), '"C:\\R&D (x86)\\100"^%"PATH"^%"\\tool.cmd"');
  });
});

describe('batch files in the real cmd.exe', { skip: process.platform !== 'win32' }, () => {
  /** Batch files that forward their arguments to PROG, which prints what it got. */
  const FORWARDS: Record<string, string> = {
    'forward all': '%PROG% %*',
    'forward all in a block': 'if 1==1 ( %PROG% %* ) else ( %PROG% %* )',
    'save, then forward all': 'set ARGS=%*\r\n%PROG% %ARGS%',
    'forward to another batch file': '"%~dp0inner.bat" %*',
    'forward the first': '%PROG% %1',
  };
  /** Batch files that check their first argument. Each prints OK for `dev`. */
  const CHECKS: Record<string, string> = {
    'quoted': 'if "%1"=="dev" (echo OK) else (echo NO)',
    'stripped and quoted': 'if "%~1"=="dev" (echo OK) else (echo NO)',
    'negated': 'if not "%1"=="dev" (echo NO) else (echo OK)',
    'bare': 'if /i %1==dev (echo OK) else (echo NO)',
    'stripped, bare': 'if not %~1==dev (echo NO) else (echo OK)',
    'goto label': 'goto %1\r\n:dev\r\necho OK',
    'saved': 'set MODE=%1\r\nif "%MODE%"=="dev" echo OK',
    'stripped and saved': 'set "MODE=%~1"\r\nif "%MODE%"=="dev" echo OK',
    'echoed in a block': 'if "%1"=="dev" ( echo OK ) else ( echo "%1" %~1 )',
  };
  /** If cmd.exe interprets one of these, `pwned` runs, a file appears or a character goes missing. */
  const DIFFICULT = [
    '', 'a b', 'a&pwned', '&pwned&', 'a | pwned', 'a>out', '"&pwned&"', 'x"', 'say "hi" & pwned', '^&pwned', '^', '%COMSPEC%', '50%', '!COMSPEC!', '(a)', 'x) else pwned (',
    'x)else(pwned)', 'a==b pwned ', 'a equ b pwned ', 'exist z pwned ', 'C:\\Program Files (x86)\\a\\', 'a\\"&pwned', 'a;b,c', 'ü Ł 工',
  ];

  let dir = '';
  const file = (kind: string) => path.join(dir, `${kind.replace(/\W+/g, '-')}.bat`);
  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'authdeck cmd & (test) '));
    fs.writeFileSync(path.join(dir, 'argv.cjs'), 'console.log(JSON.stringify(process.argv.slice(2)))');
    const start = `@echo off\r\nset PROG="${process.execPath}" "%~dp0argv.cjs"\r\n`;
    for (const [kind, body] of Object.entries({ ...FORWARDS, ...CHECKS, inner: '%PROG% %*' })) fs.writeFileSync(file(kind), `${start}${body}\r\n`);
  });
  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  let runs = 0;
  /** Runs a batch file in an empty folder. `ran` is true if any argument got executed or redirected. */
  function run(kind: string, args: string[]): Promise<{ out: string; ran: boolean }> {
    const cwd = path.join(dir, `run${runs++}`);
    fs.mkdirSync(cwd);
    fs.writeFileSync(path.join(cwd, 'pwned.cmd'), '@echo ran>pwned.txt');
    const env = { SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec, PATHEXT: '.COM;.EXE;.BAT;.CMD', PATH: path.dirname(process.env.ComSpec!) };
    const plan = prepareSpawn([file(kind), ...args], cwd, env);
    assert.equal(plan.kind, 'spawn');
    return new Promise((resolve, reject) => {
      const child = spawn(plan.file, plan.args, { cwd, env, windowsVerbatimArguments: plan.verbatimArgs, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      let out = '';
      child.stdout!.on('data', (chunk: Buffer) => (out += chunk.toString('utf8')));
      child.on('error', reject);
      child.on('close', () => resolve({ out: out.trim(), ran: fs.readdirSync(cwd).length !== 1 }));
    });
  }
  async function each<T>(items: T[], check: (item: T) => Promise<void>): Promise<void> {
    const queue = [...items];
    await Promise.all(Array.from({ length: 8 }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await check(item);
    }));
  }
  const pairs = (kinds: Record<string, string>, args: string[][]) => Object.keys(kinds).flatMap((kind) => args.map((list) => ({ kind, list })));

  it('forwards difficult arguments unchanged, alone and next to others', async () => {
    const lists = [...DIFFICULT.map((arg) => [arg]), ['x"', '&pwned'], ['a b', '&pwned', 'c'], ['equ', '%', '50%', '"', '>out']];
    await each(pairs(FORWARDS, lists), async ({ kind, list }) => {
      const { out, ran } = await run(kind, list);
      assert.equal(ran, false, `${kind}: executed part of ${JSON.stringify(list)}`);
      assert.equal(out, JSON.stringify(kind === 'forward the first' ? list.slice(0, 1) : list), kind);
    });
  });

  it('lets a batch file check its own argument', async () => {
    await each(pairs(CHECKS, [['dev'], ['dev', 'a b']]), async ({ kind, list }) => assert.equal((await run(kind, list)).out, 'OK', kind));
  });

  it('never executes part of an argument that a batch file checks', async () => {
    await each(pairs(CHECKS, DIFFICULT.map((arg) => [arg])), async ({ kind, list }) => {
      // Known gap: once the batch file strips the quotes and reuses the value, no escaping can help.
      if (kind === 'stripped and saved' && /[&|<>]/.test(list[0]!)) return;
      assert.equal((await run(kind, list)).ran, false, `${kind}: executed part of ${JSON.stringify(list)}`);
    });
  });
});
