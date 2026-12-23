/**
 * A variable typed or pasted on the phone: the checks the variable sheet shows, and "Paste lines
 * from a .env". Pure. The env core checks the same caps again when it seals.
 */
import { ENV_LIMITS, ENV_NAME_PATTERN, envFileProblemWords } from '../../envcore/types';
import { utf8Encode } from '../../vault/bytes';

const NAME_HINT = envFileProblemWords({ kind: 'bad-name', line: 1, name: '' }, { file: '', set: '', where: 'phone' }).hint;
const EXPORT_PREFIX = /^export\s+/;
const QUOTES = new Set(['"', "'", '`']);
const DOUBLE_QUOTE_ESCAPES: Record<string, string> = { n: '\n', r: '\r', t: '\t', '\\': '\\', '"': '"', "'": "'", $: '$', '`': '`' };

/** Plain-sentence problems with a name and value; empty when both are fine. */
export function checkVariable(name: string, value: string): string[] {
  const problems: string[] = [];
  if (!name) problems.push('Give the variable a name.');
  else if (!ENV_NAME_PATTERN.test(name)) problems.push(`${name} can't be a variable name. ${NAME_HINT}`);
  if (utf8Encode(value).length > ENV_LIMITS.valueBytes) problems.push(`The value is larger than ${ENV_LIMITS.valueBytes / 1024} KB.`);
  return problems;
}

/** `A=#x` keeps "#x"; `A= # note` and `A=x # note` drop the comment. */
function bareValue(afterEquals: string): string {
  const comment = afterEquals.search(/\s#/);
  return (comment < 0 ? afterEquals : afterEquals.slice(0, comment)).trim();
}

function isOnlyComment(text: string): boolean {
  const trimmed = text.trim();
  return trimmed === '' || trimmed.startsWith('#');
}

/**
 * Reads a quoted value starting at `start` (just past the opening quote) on `startLine`,
 * continuing onto later lines until the closing quote. Null when it never closes.
 */
function readQuoted(quote: string, start: string, lines: string[], startLine: number): { value: string; after: string; endLine: number } | null {
  let value = '';
  let text = start;
  for (let line = startLine; line < lines.length; line++) {
    if (line > startLine) {
      value += '\n';
      text = lines[line]!;
    }
    for (let i = 0; i < text.length; i++) {
      const char = text[i]!;
      if (char === quote) return { value, after: text.slice(i + 1), endLine: line };
      if (quote === '"' && char === '\\' && i + 1 < text.length) {
        const next = text[++i]!;
        value += DOUBLE_QUOTE_ESCAPES[next] ?? `\\${next}`;
        continue;
      }
      value += char;
    }
  }
  return null;
}

/**
 * Reads NAME=value lines, skipping blanks and comments. A line without `=`, a bad name, a broken
 * quote or a value over the cap is left out with a sentence; a name given twice keeps the later
 * line. Never throws.
 */
export function parseDotenv(text: string): { values: { name: string; value: string }[]; problems: string[] } {
  const values: { name: string; value: string }[] = [];
  const problems: string[] = [];
  const lines = text.replace(/^\uFEFF/, '').split('\n').map((line) => line.replace(/\r$/, ''));
  for (let index = 0; index < lines.length; index++) {
    const lineNumber = index + 1;
    const trimmed = lines[index]!.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    // Only trim the start: a quoted value may end its first line in spaces that belong to it.
    const assignment = lines[index]!.trimStart().replace(EXPORT_PREFIX, '');
    const eq = assignment.indexOf('=');
    if (eq <= 0) {
      problems.push(`Line ${lineNumber} has no NAME=value, so it was left out.`);
      continue;
    }
    const name = assignment.slice(0, eq).trim();
    if (!ENV_NAME_PATTERN.test(name)) {
      problems.push(`Line ${lineNumber}: ${name} can't be a variable name, so it was left out.`);
      continue;
    }
    const afterEquals = assignment.slice(eq + 1);
    const rest = afterEquals.trimStart();
    const quote = rest[0];
    let value: string;
    if (quote !== undefined && QUOTES.has(quote)) {
      const quoted = readQuoted(quote, rest.slice(1), lines, index);
      if (!quoted) {
        problems.push(`Line ${lineNumber}: ${name} has an unclosed ${quote} quote, so it was left out.`);
        continue;
      }
      index = quoted.endLine;
      if (!isOnlyComment(quoted.after)) {
        problems.push(`Line ${quoted.endLine + 1}: ${name} has text after its closing ${quote}, so it was left out.`);
        continue;
      }
      value = quoted.value;
    } else {
      value = bareValue(afterEquals);
    }
    if (utf8Encode(value).length > ENV_LIMITS.valueBytes) {
      problems.push(`Line ${lineNumber}: ${name} is larger than ${ENV_LIMITS.valueBytes / 1024} KB, so it was left out.`);
      continue;
    }
    const earlier = values.findIndex((v) => v.name === name);
    if (earlier >= 0) {
      problems.push(`${name} appears twice; the later line (${lineNumber}) is used.`);
      values.splice(earlier, 1);
    }
    values.push({ name, value });
  }
  if (values.length > ENV_LIMITS.names) problems.push(`A set holds at most ${ENV_LIMITS.names} variables; only the first ${ENV_LIMITS.names} were kept.`);
  return { values: values.slice(0, ENV_LIMITS.names), problems };
}
