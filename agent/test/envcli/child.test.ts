/**
 * Unit tests for child process environment merging and Windows command resolution/escaping.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { buildChildEnv, escapeCmdArg, escapeCmdCommand, prepareSpawn } from '../../src/envcli/child';

/** Simulates one cmd.exe caret-unescaping pass (outside quotes) over a string. */
function cmdUnescapePass(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '^' && i + 1 < text.length) {
      out += text[++i];
    } else {
      out += text[i];
    }
  }
  return out;
}

/** Simulates Windows MSVCRT CommandLineToArgvW unquoting of one quoted argument token. */
function parseMsvcrtArg(token: string): string {
  assert.ok(token.startsWith('"') && token.endsWith('"'), `expected quoted token: ${token}`);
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
      else inQuotes = !inQuotes;
      backslashes = 0;
    } else {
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
    assert.deepEqual(plan.args.slice(0, 4), ['/d', '/v:off', '/s', '/c']);
    const inner = plan.args[4]!;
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
    assert.equal(plan.args[4], `""C:\\work\\scripts\\run & build.bat" ${escapeCmdArg('a b')}"`);
  });

  it('reports ENOENT for a missing .cmd/.bat file instead of handing it to spawn without a shell', () => {
    const plan = prepareSpawn(['missing.cmd', 'arg'], 'C:\\work', { PATH: 'C:\\bin' }, { platform: 'win32', isFile: () => false });
    assert.deepEqual(plan, { kind: 'error', code: 'ENOENT', message: 'missing.cmd: command not found.' });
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
  ];

  it('round-trips every nasty argument through two cmd.exe passes and MSVCRT argv parsing', () => {
    for (const arg of nasty) {
      const escaped = escapeCmdArg(arg);
      // No unescaped quotes, spaces, tabs, or cmd.exe metacharacters in the first-pass token.
      assert.equal(escaped.includes('\n'), false);
      assert.equal(/(^|[^^])\t/.test(escaped), false, `unescaped tab in ${escaped}`);
      const afterPass1 = cmdUnescapePass(escaped);
      const afterPass2 = cmdUnescapePass(afterPass1);
      assert.equal(parseMsvcrtArg(afterPass2), arg, `failed round-trip for ${JSON.stringify(arg)}`);
    }
  });

  it('quotes batch command paths and neutralizes % expansion', () => {
    assert.equal(escapeCmdCommand('C:\\Program Files\\nodejs\\npm.cmd'), '"C:\\Program Files\\nodejs\\npm.cmd"');
    assert.equal(escapeCmdCommand('C:\\R&D (x86)\\100%PATH%\\tool.cmd'), '"C:\\R&D (x86)\\100"^%"PATH"^%"\\tool.cmd"');
  });
});
