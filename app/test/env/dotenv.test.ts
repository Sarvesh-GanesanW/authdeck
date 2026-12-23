// Pasting .env lines on the phone (auth/env/dotenv.ts): quotes, escapes, inline comments,
// multi-line values, and per-line problem reporting.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { parseDotenv } from '../../src/auth/env/dotenv';

function parsedMap(text: string): Record<string, string> {
  const result = parseDotenv(text);
  assert.deepEqual(result.problems, [], JSON.stringify(result.problems));
  return Object.fromEntries(result.values.map(({ name, value }) => [name, value]));
}

describe('phone parseDotenv', () => {
  it('strips trailing inline comments after quoted values without leaving quotes behind', () => {
    assert.deepEqual(
      parsedMap(
        [
          'DOUBLE="bar" # inline comment',
          "SINGLE='baz' # another comment",
          'BACKTICK=`qux` # backtick comment',
          'TIGHT="tight"#no space comment',
          'HASH_IN="a # b" # comment outside',
          'export EXPORTED="ok" # exported with comment',
        ].join('\n'),
      ),
      {
        DOUBLE: 'bar',
        SINGLE: 'baz',
        BACKTICK: 'qux',
        TIGHT: 'tight',
        HASH_IN: 'a # b',
        EXPORTED: 'ok',
      },
    );
  });

  it('decodes double-quote escapes in a single pass so \\\\n stays literal backslash + n', () => {
    assert.deepEqual(
      parsedMap(
        [
          'ESCAPED_BS_N="a\\\\nb"',
          'NEWLINE="line1\\nline2"',
          'QUOTES="say \\"hi\\"" # comment',
          'TRAILING_BS="ends\\\\" # comment',
          'ALL="\\n\\r\\t\\\\\\"\\\'\\$\\`\\d"',
        ].join('\n'),
      ),
      {
        ESCAPED_BS_N: 'a\\nb',
        NEWLINE: 'line1\nline2',
        QUOTES: 'say "hi"',
        TRAILING_BS: 'ends\\',
        ALL: '\n\r\t\\"\'$`\\d',
      },
    );
  });

  it('keeps single and backtick quotes literal and supports multi-line quoted values', () => {
    assert.deepEqual(
      parsedMap(
        [
          "SINGLE='a \\n \\\\ \"q\"'",
          'BACKTICK=`x \'y\' \\n`',
          'PEM="-----BEGIN KEY-----',
          'MIIB',
          '-----END KEY-----" # the key',
          'NEXT=1',
        ].join('\n'),
      ),
      {
        SINGLE: 'a \\n \\\\ "q"',
        BACKTICK: "x 'y' \\n",
        PEM: '-----BEGIN KEY-----\nMIIB\n-----END KEY-----',
        NEXT: '1',
      },
    );
  });

  it('handles bare values, comments, BOM and CRLF consistently with the CLI reader', () => {
    assert.deepEqual(
      parsedMap('\uFEFFURL=https://x.dev/a#frag # url\r\nEMPTY=\r\nNOTE= # only comment\r\nHASH=#start\r\n'),
      {
        URL: 'https://x.dev/a#frag',
        EMPTY: '',
        NOTE: '',
        HASH: '#start',
      },
    );
  });

  it('reports unclosed quotes and non-comment text after a closing quote without throwing', () => {
    const unclosed = parseDotenv('A="never closes\nB=2');
    assert.deepEqual(unclosed.values, [{ name: 'B', value: '2' }]);
    assert.equal(unclosed.problems.length, 1);
    assert.match(unclosed.problems[0]!, /Line 1: A.*unclosed/);

    const trailing = parseDotenv('A="ok" extra\nB=2');
    assert.deepEqual(trailing.values, [{ name: 'B', value: '2' }]);
    assert.equal(trailing.problems.length, 1);
    assert.match(trailing.problems[0]!, /Line 1: A.*after its closing/);
  });
});
