// Looks into a finished app (.apk, .aab, .ipa) and fails when it holds
//   - a part of Google's services: ML Kit, Play services, Firebase or DataTransport. The privacy text promises
//     that there is none; what the build takes in is tested in test/noGoogleParts.test.ts, this is the proof;
//   - the home folder of whoever built it.
// A file ending in .txt is read as R8's mapping of an Android build: it names every class by its real name.
//   node scripts/look-into-app.mjs FILE...
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';

const GOOGLE_PART = /com[./]google[./](?:mlkit|firebase|android[./](?:gms|datatransport|play|libraries))[\w./$-]*|\b(?:lib)?barhopper\w*|\b(?:GoogleMLKit|MLKit[A-Z]\w+|GoogleDataTransport|GoogleUtilities|FirebaseCore)\b/gi;
/** OkHttp compares the name of a class with this text to recognise Android's own TLS. No code of Google's belongs to it. */
const ONLY_A_NAME = new Set(['com.google.android.gms.org.conscrypt.']);
const GOOGLE_CLASS = /^com\.google\.(?:mlkit|firebase|android\.(?:gms|datatransport|play|libraries))\.\S+(?= -> )/gm;
const SOMEBODYS_HOME = /(?:\/Users\/|\/home\/|[A-Z]:\\Users\\)(?!Shared\b)[\w.-]+/g;

/** Every file in a zip, as [name, contents]. */
export function* filesIn(zip) {
  let end = zip.length - 22;
  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error('not a zip file');
  let at = zip.readUInt32LE(end + 16);
  for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
    const method = zip.readUInt16LE(at + 10);
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const packed = zip.subarray(start, start + size);
    yield [zip.toString('utf8', at + 46, at + 46 + nameLength), method === 0 ? packed : inflateRawSync(packed)];
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
}

/** What must not be in the app, and paths of other people's computers that came with ready-made libraries. */
export function lookInto(zip, home = homedir()) {
  const google = new Map();
  const own = new Set();
  const others = new Set();
  let files = 0;
  for (const [name, contents] of filesIn(zip)) {
    files++;
    // Android's and Apple's own tables hold some of their words with two bytes for each letter.
    const texts = [name, contents.toString('latin1')];
    if (/\.(xml|arsc|plist|strings)$/.test(name)) texts.push(texts[1].replaceAll('\0', ''));
    for (const text of texts) {
      for (const [found] of text.matchAll(GOOGLE_PART)) if (!ONLY_A_NAME.has(found) && !google.has(found)) google.set(found, name);
      if (text.includes(home)) own.add(name);
      for (const [found] of text.matchAll(SOMEBODYS_HOME)) if (!home.startsWith(found)) others.add(found);
    }
  }
  const problems = [...google].map(([part, file]) => `${part} in ${file}`);
  for (const file of own) problems.push(`the home folder of this computer in ${file}`);
  return { files, problems, others: [...others] };
}

/** The classes of Google's services in R8's mapping. */
export const googleClasses = (mapping) => mapping.match(GOOGLE_CLASS) ?? [];

function main(paths) {
  if (!paths.length) throw new Error('Name the files to look into.');
  let failed = false;
  for (const file of paths) {
    const name = basename(file);
    let problems, what, others = [];
    if (name.endsWith('.txt')) {
      const mapping = readFileSync(file, 'utf8');
      const classes = mapping.match(/^\S+ -> \S+:$/gm)?.length ?? 0;
      problems = classes ? googleClasses(mapping) : ['no class at all, so this is not a mapping of R8'];
      what = `${classes} classes`;
    } else {
      const seen = lookInto(readFileSync(file));
      ({ problems, others } = seen);
      what = `${seen.files} files`;
    }
    if (problems.length) {
      failed = true;
      console.error(`${name}: ${problems.length} found that must not be there`);
      for (const problem of problems.slice(0, 20)) console.error(`  ${problem}`);
    } else console.log(`${name}: ${what}, no part of Google's services and nothing of this computer's home folder`);
    if (others.length) console.log(`  paths of other computers, from ready-made libraries: ${others.join(', ')}`);
  }
  process.exitCode = failed ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
