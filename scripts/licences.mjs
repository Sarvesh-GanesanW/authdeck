// Writes the texts of the licences that go along with what AuthDeck gives away, one plain text for each
// product, and checks that they still name everything that is shipped.
//
//   node scripts/licences.mjs                    writes all three texts
//   node scripts/licences.mjs agent|desktop|app  writes one
//   node scripts/licences.mjs --check [product]  says what is shipped and not in the text (exit 1)
//   node scripts/licences.mjs --gradle <file>    checks the output of `gradlew :app:dependencies`
//   node scripts/licences.mjs --pods <file>      checks ios/Podfile.lock
//
// What is shipped is found out, not listed by hand: esbuild says what it puts into the agent and the
// desktop program, Metro (`expo export`) what it puts into the app and into the deck window, and
// autolinking which native modules the phone builds add. Only what those tools can't see is named
// below: the native libraries, code and typefaces that were copied in, and what the installers add.
// It needs the packages of the three folders (npm ci), but no network and no Android or Apple tools.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const textsDir = path.join(root, 'scripts', 'licence-texts');
const appDir = path.join(root, 'app');
const desktopDir = path.join(root, 'desktop');
const agentDir = path.join(root, 'agent');

export const PRODUCTS = {
  agent: {
    name: 'the AuthDeck agent',
    file: 'agent/THIRD-PARTY-LICENCES.txt',
    intro: 'The AuthDeck agent includes software made by others. Each part is listed below with its licence, and the licence texts follow.',
  },
  desktop: {
    name: 'AuthDeck Agent',
    file: 'desktop/THIRD-PARTY-LICENCES.txt',
    intro:
      'AuthDeck Agent includes software, typefaces and signs made by others. Each part is listed below with its licence, and the licence texts follow.\n\nThe program is built on Electron, which brings Chromium, Node.js and the libraries inside them. Their licences are in the files LICENSE.electron.txt and LICENSES.chromium.html that come with the program.',
  },
  app: {
    name: 'AuthDeck',
    file: 'app/assets/THIRD-PARTY-LICENCES.txt',
    /** The same text as the app reads it (app/src/legal). */
    json: 'app/src/legal/licences.json',
    intro:
      'AuthDeck includes software, typefaces and signs made by others. Each part is listed below with its licence, and the licence texts follow. One list serves Android, iPhone and iPad, so some parts are in one of these builds only.',
  },
};

/** The line between two parts of a text; app/src/legal/paragraphs.ts splits at it. */
export const SEPARATOR = '~'.repeat(70);
const LIST_TITLE = 'What is included';

const read = (file) => fs.readFileSync(file, 'utf8');
const readJson = (file) => JSON.parse(read(file));
/** The same words are the same text, whatever the line ends and the spaces at them. */
const tidy = (text) =>
  text
    .replace(/^﻿/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\f/g, '')
    .replace(/[ \t]+$/gm, '')
    .replace(/^\n+|\n+$/g, '');
const licenceText = (name) => tidy(read(path.join(textsDir, name)));

// Packages from npm

const NODE_MODULES = 'node_modules';

/** The folder of the package a file belongs to, or null for a file of this repository. */
export function packageDirOf(file) {
  const parts = path.resolve(file).split(path.sep);
  const at = parts.lastIndexOf(NODE_MODULES);
  if (at < 0 || at + 1 >= parts.length) return null;
  const length = parts[at + 1].startsWith('@') ? 3 : 2;
  return parts.slice(0, at + length).join(path.sep);
}

const LICENCE_FILE = /^(licen[cs]e|copying|notice|unlicense)([-._][\w.-]*)?$/i;
const NOT_TEXT = /\.(js|cjs|mjs|ts|json|map)$/i;

function personName(person) {
  if (!person) return null;
  if (typeof person === 'string') return person.replace(/\s*[<(].*$/, '').trim() || null;
  return person.name ?? null;
}

/** What the standard text of a licence says when a package brings none, with the names from package.json. */
function standardText(licence, meta) {
  const holders = [personName(meta.author), ...(meta.contributors ?? []).map(personName), ...(meta.maintainers ?? []).map(personName)].filter(Boolean);
  const holder = holders.length ? [...new Set(holders)].join(', ') : `the authors of ${meta.name}`;
  const file = { MIT: 'standard-mit.txt', ISC: 'standard-isc.txt', 'BSD-2-Clause': 'standard-bsd-2.txt', 'BSD-3-Clause': 'standard-bsd-3.txt' }[licence];
  if (file) return licenceText(file).replace('{holder}', holder);
  if (licence === 'Apache-2.0') return `Copyright ${holder}\n\n${licenceText('apache-2.0.txt')}`;
  return null;
}

/** name, version, licence and text of the package in `dir`, and whether it brought the text itself. */
function readPackage(dir) {
  const meta = readJson(path.join(dir, 'package.json'));
  const declared = meta.license ?? meta.licenses;
  const stated = (Array.isArray(declared) ? declared.map((l) => l.type ?? l).join(' OR ') : (declared?.type ?? declared)) || 'unknown';
  const licence = stated === 'Apache 2.0' ? 'Apache-2.0' : stated;
  const files = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && LICENCE_FILE.test(entry.name) && !NOT_TEXT.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  const own = files.map((file) => tidy(read(path.join(dir, file)))).filter(Boolean);
  const onlyNotice = files.every((file) => /^notice/i.test(file));
  if (own.length && !onlyNotice) return { name: meta.name, version: meta.version, licence, text: own.join('\n\n') };
  const standard = standardText(licence, meta);
  return {
    name: meta.name,
    version: meta.version,
    licence,
    text: [...own, standard ?? `The package states this licence: ${licence}. It brings no text of it.`].join('\n\n'),
    noFile: true,
  };
}

// What the tools put together

async function esbuildInputs(folder, builds) {
  const esbuild = createRequire(path.join(folder, 'package.json'))('esbuild');
  const inputs = new Set();
  for (const options of builds) {
    const result = await esbuild.build({ ...options, absWorkingDir: folder, write: false, metafile: true, logLevel: 'error' });
    for (const output of Object.values(result.metafile.outputs)) {
      for (const input of Object.keys(output.inputs)) if (!input.startsWith('(disabled)')) inputs.add(path.resolve(folder, input));
    }
  }
  return [...inputs];
}

async function agentInputs() {
  const { builds } = await import(pathToFileURL(path.join(agentDir, 'scripts', 'binaries.mjs')).href);
  return esbuildInputs(agentDir, builds);
}

async function desktopInputs() {
  const { builds } = await import(pathToFileURL(path.join(desktopDir, 'scripts', 'bundles.mjs')).href);
  return esbuildInputs(desktopDir, builds('out'));
}

/** Runs a tool of one of the app's packages with this Node, without a shell. */
function appTool(script, args, env = {}) {
  const tool = createRequire(path.join(appDir, 'package.json')).resolve(script);
  const run = spawnSync(process.execPath, [tool, ...args], {
    cwd: appDir,
    encoding: 'utf8',
    maxBuffer: 1 << 26,
    env: { ...process.env, CI: '1', EXPO_NO_DOTENV: '1', EXPO_NO_TELEMETRY: '1', ...env },
  });
  if (run.status !== 0) throw new Error(`${script} ${args.join(' ')} failed:\n${run.stderr || run.stdout}`);
  return run.stdout;
}

/** Every file Metro puts into the app for this platform, from the source maps of a real export. */
function metroInputs(platform, label) {
  // One folder for each caller, written over by the next run.
  const out = path.join(os.tmpdir(), 'authdeck-licences', `${label}-${platform}`);
  appTool('expo/bin/cli', ['export', '-p', platform, '--source-maps', ...(platform === 'web' ? [] : ['--no-bytecode']), '--output-dir', out]);
  const maps = fs.readdirSync(out, { recursive: true }).filter((file) => file.endsWith('.map'));
  if (!maps.length) throw new Error(`The ${platform} export left no source map in ${out}.`);
  const inputs = new Set();
  for (const file of maps) {
    const map = readJson(path.join(out, file));
    for (const part of map.sections ? map.sections.map((s) => s.map) : [map]) {
      for (const source of part.sources) {
        // Metro's own additions (polyfills and stand-ins) have no file of their own.
        if (typeof source !== 'string' || !source.startsWith('/')) continue;
        inputs.add(path.join(appDir, source));
      }
    }
  }
  return [...inputs];
}

/** The folders of the packages whose native code autolinking adds to the Android and iOS builds, and those in the Android build. */
function autolinkedPackages() {
  const dirs = new Set();
  const android = new Set();
  const add = (dir, platform) => {
    const found = dir && packageDirOf(path.join(dir, 'package.json'));
    if (!found) return;
    dirs.add(found);
    if (platform === 'android') android.add(found);
  };
  const cli = 'expo-modules-autolinking/bin/expo-modules-autolinking';
  for (const [expo, community] of [['android', 'android'], ['apple', 'ios']]) {
    for (const module of JSON.parse(appTool(cli, ['resolve', '-p', expo, '--json'])).modules) {
      for (const project of module.projects ?? []) add(project.sourceDir, expo);
      for (const pod of module.pods ?? []) add(pod.podspecDir, expo);
    }
    for (const dependency of Object.values(JSON.parse(appTool(cli, ['react-native-config', '-p', community, '--json'])).dependencies ?? {})) add(dependency.root, community);
  }
  return { dirs: [...dirs], android };
}

// Native libraries, which no package.json names

/**
 * Which licence a library from Maven has, by its name. Google's ML Kit, Play services, Firebase and DataTransport
 * are left out on purpose: they do not belong in the app, so `--gradle` complains when one comes back.
 */
const MAVEN = [
  [/^androidx\./, 'Apache-2.0', ['apache-2.0.txt']],
  [/^org\.jetbrains(\.kotlinx?)?:/, 'Apache-2.0', ['apache-2.0.txt']],
  [/^com\.squareup\.(okhttp3|okio|zstd):/, 'Apache-2.0', ['apache-2.0.txt']],
  [/^com\.google\.code\.(gson|findbugs):/, 'Apache-2.0', ['apache-2.0.txt']],
  [/^com\.google\.(auto\.value|dagger|guava|errorprone|j2objc|zxing):/, 'Apache-2.0', ['apache-2.0.txt']],
  [/^(javax\.inject|org\.jspecify|com\.vanniktech):/, 'Apache-2.0', ['apache-2.0.txt']],
  [/^jakarta\.inject:/, 'Apache-2.0', ['jakarta-inject-notice.txt', 'apache-2.0.txt']],
  [/^com\.facebook\.(fbjni|soloader):/, 'Apache-2.0', ['apache-2.0.txt']],
  [/^commons-io:/, 'Apache-2.0', ['commons-io-notice.txt', 'apache-2.0.txt']],
  [/^commons-codec:/, 'Apache-2.0', ['commons-codec-notice.txt', 'apache-2.0.txt']],
  [/^org\.brotli:/, 'MIT', ['brotli.txt']],
  [/^com\.facebook\.fresco:/, 'MIT', ['fresco.txt']],
  [/^com\.facebook\.(infer\.annotation|yoga|hermes):/, 'MIT', ['hermes.txt']],
  [/^com\.parse\.bolts:/, 'BSD-3-Clause', ['bolts.txt']],
  [/^com\.facebook\.device\.yearclass:/, 'BSD-3-Clause', ['device-year-class.txt']],
  [/^com\.github\.bumptech\.glide:/, 'BSD-2-Clause AND MIT AND Apache-2.0', ['glide.txt']],
  [/^io\.github\.expo(\.[\w]+)?:/, 'MIT', ['expo.txt']],
  [/^org\.checkerframework:/, 'MIT', ['expo.txt']],
];

/** And a pod of CocoaPods, under the name the list gives it. The C++ ones are built into React Native on Android too. */
const PODS = {
  boost: ['boost (Android, iOS)', 'BSL-1.0', 'boost.txt'],
  DoubleConversion: ['double-conversion (Android, iOS)', 'BSD-3-Clause', 'double-conversion.txt'],
  fast_float: ['fast_float (Android, iOS)', 'MIT', 'fast-float.txt'],
  fmt: ['fmt (Android, iOS)', 'MIT', 'fmt.txt'],
  glog: ['glog (Android, iOS)', 'BSD-3-Clause', 'glog.txt'],
  'hermes-engine': ['Hermes engine (Android, iOS)', 'MIT', 'hermes.txt'],
  'RCT-Folly': ['folly (Android, iOS)', 'Apache-2.0', 'apache-2.0.txt'],
  ZXingObjC: ['ZXingObjC (iOS)', 'Apache-2.0', 'zxingobjc.txt'],
};

/** What the builds bring along with the libraries above, and no build file of a module names. */
const BROUGHT_ALONG = [
  ['Guava ListenableFuture, Error Prone and J2ObjC annotations (Android)', 'Apache-2.0', ['apache-2.0.txt']],
  ['Dagger and AutoValue annotations (Android, in CameraX)', 'Apache-2.0', ['apache-2.0.txt']],
  ['Jakarta Dependency Injection (Android, in CameraX)', 'Apache-2.0', ['jakarta-inject-notice.txt', 'apache-2.0.txt']],
  ['Bolts (Android, in Fresco)', 'BSD-3-Clause', ['bolts.txt']],
  ['libc++ from the Android NDK', 'Apache-2.0 WITH LLVM-exception', ['libcxx.txt']],
  ['SocketRocket (iOS)', 'BSD-3-Clause', ['socketrocket.txt']],
  ['libjpeg-turbo (Android, in Fresco)', 'IJG AND BSD-3-Clause AND Zlib', ['libjpeg-turbo.txt']],
  ['libwebp (Android, in Fresco)', 'BSD-3-Clause', ['libwebp.txt']],
  ['giflib (Android, in Fresco)', 'MIT', ['giflib.txt']],
  ['Zstandard (Android, in zstd-kmp)', 'BSD-3-Clause', ['zstd.txt']],
];

const mavenRule = (coordinate) => MAVEN.find(([match]) => match.test(coordinate));
const podName = (pod) => pod.split('/')[0];
/** Pods that are a part of React Native, of Expo or of a package from npm, which are listed as packages. */
const POD_OF_A_PACKAGE = /^(React|Expo|RCT(?!-Folly)|RN|react-native|Yoga|Fabric)/;

/**
 * The libraries from Maven and the pods that the native modules and React Native ask for, read from their
 * build files, so a new one can't slip in unseen.
 */
function declaredNative(packageDirs, android) {
  const maven = new Map();
  const pods = new Map();
  const addMaven = (group, artifact, version) => {
    // React Native's own libraries are the npm package react-native.
    if (group === 'com.facebook.react') return;
    const coordinate = `${group}:${artifact}`;
    const versions = maven.get(coordinate) ?? new Set();
    if (version && !/[$+]/.test(version)) versions.add(version);
    maven.set(coordinate, versions);
  };
  const addPod = (pod, version) => {
    const name = podName(pod);
    if (!POD_OF_A_PACKAGE.test(name)) pods.set(name, version ?? pods.get(name) ?? '');
  };

  const ownModules = path.join(appDir, 'modules');
  const moduleDirs = fs.readdirSync(ownModules).map((name) => path.join(ownModules, name));
  for (const dir of [...packageDirs.filter((d) => path.basename(d) !== 'react-native'), ...moduleDirs]) {
    for (const file of ['android/build.gradle', 'android/build.gradle.kts']) {
      if (!fs.existsSync(path.join(dir, file))) continue;
      // A package that only the iOS build takes in brings no Android library.
      if (packageDirs.includes(dir) && !android.has(dir)) continue;
      const gradle = read(path.join(dir, file));
      const defined = Object.fromEntries([...gradle.matchAll(/^\s*(?:def|val)\s+(\w+)\s*=\s*["']([\w.+-]+)["']/gm)].map((m) => [m[1], m[2]]));
      const asked = /^\s*(?:implementation|api|runtimeOnly|releaseImplementation|add\s*\()[^\n"']*(?:\w+\s*,\s*)?["']([\w.-]+):([\w.-]+)(?::([^"'\n]+))?["']/gm;
      for (const [, group, artifact, version] of gradle.matchAll(asked)) {
        addMaven(group, artifact, version?.replace(/\$\{?(\w+)\}?/g, (whole, name) => defined[name] ?? whole));
      }
    }
    for (const folder of [dir, path.join(dir, 'ios'), path.join(dir, 'apple')]) {
      if (!fs.existsSync(folder)) continue;
      for (const file of fs.readdirSync(folder).filter((name) => name.endsWith('.podspec'))) {
        for (const [, spec, pod] of read(path.join(folder, file)).matchAll(/^\s*(\w+)\.dependency\s*\(?\s*["']([^"']+)["']/gm)) {
          if (spec !== 'test_spec') addPod(pod);
        }
      }
    }
  }

  const reactNative = path.join(appDir, 'node_modules', 'react-native');
  const toml = read(path.join(reactNative, 'gradle', 'libs.versions.toml'));
  const versions = Object.fromEntries([...toml.matchAll(/^([\w-]+)\s*=\s*"([^"]+)"/gm)].map((m) => [m[1], m[2]]));
  const libraries = new Map();
  for (const [, key, body] of toml.matchAll(/^([\w-]+)\s*=\s*\{([^}]*)\}/gm)) {
    const field = (name) => body.match(new RegExp(`(?:^|[\\s,])${name.replace('.', '\\.')}\\s*=\\s*"([^"]+)"`))?.[1];
    const coordinate = field('module') ?? (field('group') && `${field('group')}:${field('name')}`);
    if (coordinate) libraries.set(key.replace(/-/g, '.'), [...coordinate.split(':'), versions[field('version.ref')]]);
  }
  for (const file of ['ReactAndroid/build.gradle.kts', 'ReactAndroid/hermes-engine/build.gradle.kts']) {
    if (!fs.existsSync(path.join(reactNative, file))) continue;
    for (const [, name] of read(path.join(reactNative, file)).matchAll(/^\s*(?:api|implementation)\(libs\.([\w.]+)\)/gm)) {
      const library = libraries.get(name);
      if (library) addMaven(...library);
    }
  }
  const podVersions = { boost: versions.boost?.replace(/_/g, '.'), DoubleConversion: versions.doubleconversion, fast_float: versions.fastFloat, fmt: versions.fmt, 'RCT-Folly': versions.folly, glog: versions.glog };
  for (const file of fs.readdirSync(path.join(reactNative, 'third-party-podspecs')).filter((name) => name.endsWith('.podspec'))) {
    const name = file.replace(/\.podspec$/, '');
    // This one is the others of the folder, built ahead of time.
    if (name !== 'ReactNativeDependencies') addPod(name, podVersions[name]);
  }
  return { maven, pods };
}

function nativeEntries(packageDirs, android, unknown) {
  const entries = [];
  const texts = (files) => files.map(licenceText).join('\n\n');
  const { maven, pods } = declaredNative(packageDirs, android);
  // Where modules ask for different versions of one library, Gradle takes the newest.
  const newest = (versions) => [...versions].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1) ?? '';
  for (const [coordinate, versions] of maven) {
    const rule = mavenRule(coordinate);
    if (!rule) unknown.push(`no licence is named for the Android library ${coordinate}`);
    else entries.push({ name: coordinate, version: newest(versions), licence: rule[1], text: texts(rule[2]) });
  }
  for (const [name, version] of pods) {
    const known = PODS[name];
    if (!known) unknown.push(`no licence is named for the pod ${name}`);
    else entries.push({ name: known[0], version, licence: known[1], text: texts([known[2]]) });
  }
  for (const [name, licence, files] of BROUGHT_ALONG) entries.push({ name, version: '', licence, text: texts(files) });
  return entries;
}

// Copied in: typefaces, signs, tables

/** The "Version 1.800" a typeface carries in its name table. */
function fontVersion(file) {
  const font = fs.readFileSync(file);
  for (let i = 0; i < font.readUInt16BE(4); i++) {
    const record = 12 + 16 * i;
    if (font.toString('latin1', record, record + 4) !== 'name') continue;
    const table = font.readUInt32BE(record + 8);
    const strings = table + font.readUInt16BE(table + 4);
    for (let r = 0; r < font.readUInt16BE(table + 2); r++) {
      const at = table + 6 + 12 * r;
      if (font.readUInt16BE(at) !== 3 || font.readUInt16BE(at + 6) !== 5) continue;
      const start = strings + font.readUInt16BE(at + 10);
      const words = Buffer.from(font.subarray(start, start + font.readUInt16BE(at + 8))).swap16().toString('utf16le');
      return words.replace(/^Version\s*/i, '').split(';')[0];
    }
  }
  return '';
}

function copiedIn(files, packageDirs) {
  const has = (end) => files.some((file) => file.replace(/\\/g, '/').endsWith(end));
  const entries = [];
  const fonts = path.join(appDir, 'assets', 'fonts');
  const ofl = tidy(read(path.join(fonts, 'OFL-Geist.txt')));
  entries.push({ name: 'Geist (typeface)', version: fontVersion(path.join(fonts, 'Geist_400Regular.ttf')), licence: 'OFL-1.1', text: ofl });
  entries.push({ name: 'Geist Mono (typeface)', version: fontVersion(path.join(fonts, 'GeistMono_400Regular.ttf')), licence: 'OFL-1.1', text: ofl });
  const lucide = read(path.join(appDir, 'src', 'ui', 'signs.ts')).match(/from lucide (\d+(?:\.\d+)*)/)?.[1] ?? '';
  entries.push({
    name: 'Lucide (signs, some of them from Feather)',
    version: lucide,
    licence: 'ISC AND MIT',
    text: tidy(read(path.join(desktopDir, 'src', 'renderer', 'lucide-LICENSE.txt'))),
  });
  if (has('/src/net/unicodeTables.ts')) {
    const version = read(path.join(appDir, 'src', 'net', 'unicodeTables.ts')).match(/Unicode ([\d.]+) data/)?.[1] ?? '';
    entries.push({ name: 'Unicode Character Database (tables)', version, licence: 'Unicode-3.0', text: licenceText('unicode-3.0.txt') });
  }
  // The barcode package has zxing-wasm's code inside its own files.
  const barcode = packageDirs.find((dir) => path.basename(dir) === 'barcode-detector');
  if (barcode) {
    const wasm = readPackage(path.join(appDir, 'node_modules', 'zxing-wasm'));
    entries.push({ name: `${wasm.name} (inside barcode-detector)`, version: wasm.version, licence: wasm.licence, text: wasm.text });
  }
  const qr = files.find((file) => file.replace(/\\/g, '/').endsWith('/qrcode-terminal/vendor/QRCode/index.js'));
  if (qr) {
    entries.push({
      name: 'QRCode for JavaScript (inside qrcode-terminal)',
      version: '',
      licence: 'MIT',
      text: licenceText('standard-mit.txt').replace('{holder}', 'Kazuhiko Arase, 2009'),
    });
  }
  return entries;
}

/** The long texts several parts point to; each is printed once, at the end. */
const GNU = {
  'gpl-3.0.txt': 'GNU General Public License, version 3',
  'lgpl-2.0.txt': 'GNU Library General Public License, version 2',
  'lgpl-2.1.txt': 'GNU Lesser General Public License, version 2.1',
  'lgpl-3.0.txt': 'GNU Lesser General Public License, version 3',
};

/** Electron and what the installers add to AuthDeck Agent. */
function desktopExtras() {
  const electron = path.join(desktopDir, 'node_modules', 'electron');
  const builder = path.join(desktopDir, 'node_modules', 'electron-builder');
  const source = (name) => `Source code: https://packages.ubuntu.com/source/focal/${name} and https://launchpad.net/ubuntu/+source/${name}`;
  const entry = (name, version, licence, text, full = []) => ({
    name,
    version,
    licence,
    text: full.length ? `${text}\n\nThe full text is further down: ${full.map((file) => GNU[file]).join('; ')}.` : text,
    full,
  });
  const notes = (...parts) => parts.join('\n\n');
  return [
    entry('Electron', readJson(path.join(electron, 'package.json')).version, 'MIT', tidy(read(path.join(electron, 'LICENSE')))),
    entry('electron-builder (the installer scripts and the start script of the AppImage)', readJson(path.join(builder, 'package.json')).version, 'MIT', tidy(read(path.join(builder, 'LICENSE')))),
    entry('Windows installer: NSIS and its plug-ins', '3.0.4.1', 'Zlib AND bzip2 AND CPL-1.0 WITH LZMA-exception', licenceText('nsis.txt')),
    entry('Windows installer: 7-Zip plug-in (nsis7z)', '', 'LGPL-2.1-or-later', '7-Zip, Copyright (C) Igor Pavlov.\nSource code: https://www.7-zip.org/download.html', ['lgpl-2.1.txt']),
    entry('Windows installer: StdUtils plug-in', '', 'LGPL-2.1-or-later', 'StdUtils, Copyright (C) LoRd_MuldeR.\nSource code: https://github.com/lordmulder/stdutils', ['lgpl-2.1.txt']),
    entry('Windows installer: UAC plug-in', '', 'Zlib', licenceText('uac-plugin.txt')),
    entry('Windows installer: WinShell plug-in', '', 'Freeware', 'WinShell plug-in for NSIS, written by Anders, who gives it away as freeware.\nhttps://nsis.sourceforge.io/WinShell_plug-in'),
    entry('Linux AppImage: AppImage runtime', '12', 'MIT', licenceText('appimage-runtime.txt')),
    entry('Linux AppImage: squashfuse', '', 'BSD-2-Clause', licenceText('squashfuse.txt')),
    entry('Linux AppImage: libXss', '', 'MIT', licenceText('libxss.txt')),
    entry('Linux AppImage: libXtst', '', 'MIT', licenceText('libxtst.txt')),
    entry('Linux AppImage: libnotify', '', 'LGPL-2.1-or-later', notes(licenceText('libnotify.txt'), source('libnotify')), ['lgpl-2.1.txt']),
    entry('Linux AppImage: GConf', '', 'LGPL-2.0-or-later', notes(licenceText('gconf.txt'), source('gconf')), ['lgpl-2.0.txt']),
    entry('Linux AppImage: libappindicator', '', 'GPL-3.0 AND LGPL-2.1', notes(licenceText('libappindicator.txt'), source('libappindicator')), ['gpl-3.0.txt', 'lgpl-2.1.txt', 'lgpl-3.0.txt']),
    entry('Linux AppImage: libindicator', '', 'GPL-3.0', notes(licenceText('libindicator.txt'), source('libindicator')), ['gpl-3.0.txt']),
  ];
}

// The three products

const byName = (a, b) => a.name.localeCompare(b.name, 'en') || String(a.version).localeCompare(String(b.version), 'en');

/** Everything `product` ships that somebody else made. `unknown` holds what has no licence named here. */
export async function collect(product) {
  const unknown = [];
  let files;
  let linked = { dirs: [], android: new Set() };
  if (product === 'agent') files = await agentInputs();
  else if (product === 'desktop') files = [...(await desktopInputs()), ...metroInputs('web', 'desktop')];
  else if (product === 'app') {
    files = [...metroInputs('android', 'app'), ...metroInputs('ios', 'app')];
    linked = autolinkedPackages();
  } else throw new Error(`No product is called ${product}. Say agent, desktop or app.`);

  // The app's own native modules are folders of this repository, not packages.
  const dirs = [...new Set([...files.map(packageDirOf).filter(Boolean), ...linked.dirs])];
  const packages = new Map();
  for (const dir of dirs) {
    const found = readPackage(dir);
    packages.set(`${found.name}@${found.version}`, found);
  }
  const entries = [...packages.values()];
  if (product !== 'agent') entries.push(...copiedIn(files, dirs));
  else entries.push(...copiedIn(files, dirs).filter((entry) => entry.name.startsWith('QRCode')));
  if (product === 'desktop') entries.push(...desktopExtras());
  if (product === 'app') entries.push(...nativeEntries(linked.dirs, linked.android, unknown));
  return { entries: entries.sort(byName), unknown };
}

/** A line of the list: what a check looks for. */
const listed = (entry) => `${entry.name}${entry.version ? ` ${entry.version}` : ''} (${entry.licence})`;

export function render(product, entries) {
  const { name, intro } = PRODUCTS[product];
  const groups = new Map();
  for (const entry of entries) {
    if (entry.text.includes(SEPARATOR)) throw new Error(`The licence text of ${entry.name} holds the separator line.`);
    groups.set(entry.text, [...(groups.get(entry.text) ?? []), listed(entry)]);
  }
  const parts = [
    `Third-party licences for ${name}\n\n${intro}`,
    `${LIST_TITLE}\n\n${entries.map(listed).join('\n')}`,
    ...[...groups].map(([text, names]) => `${names.join('\n')}\n\n${text}`),
    ...[...new Set(entries.flatMap((entry) => entry.full ?? []))].sort().map((file) => `${GNU[file]}\n\n${licenceText(file)}`),
  ];
  return `${parts.join(`\n\n${SEPARATOR}\n`)}\n`;
}

/** What `product` ships and its committed text doesn't name. Empty when all is well. */
export async function check(product) {
  const { file, json } = PRODUCTS[product];
  const { entries, unknown } = await collect(product);
  const text = tidy(read(path.join(root, file)));
  const list = text.split(`\n${SEPARATOR}\n`).find((part) => part.startsWith(LIST_TITLE)) ?? '';
  const lines = new Set(list.split('\n'));
  const problems = [...unknown, ...entries.filter((entry) => !lines.has(listed(entry))).map((entry) => `${listed(entry)} is shipped and not in ${file}`)];
  if (json && tidy(readJson(path.join(root, json)).text) !== text) problems.push(`${json} and ${file} don't say the same`);
  return problems;
}

const notPermissive = (licence) => /(^|[^L])GPL|LGPL|AGPL|SSPL|Proprietary|UNLICENSED|unknown|SEE LICEN/i.test(licence);

async function write(product) {
  const { file, json } = PRODUCTS[product];
  const { entries, unknown } = await collect(product);
  if (unknown.length) throw new Error(unknown.join('\n'));
  const text = render(product, entries);
  fs.writeFileSync(path.join(root, file), text);
  if (json) fs.writeFileSync(path.join(root, json), `${JSON.stringify({ text })}\n`);

  const counts = new Map();
  for (const entry of entries) counts.set(entry.licence, (counts.get(entry.licence) ?? 0) + 1);
  console.log(`\n${file}: ${entries.length} parts, ${text.length} characters`);
  console.log(`  licences: ${[...counts].sort((a, b) => b[1] - a[1]).map(([licence, n]) => `${licence} ${n}`).join(', ')}`);
  for (const entry of entries.filter((e) => e.noFile)) console.log(`  brings no licence file: ${listed(entry)}`);
  for (const entry of entries.filter((e) => notPermissive(e.licence))) console.log(`  NOT PERMISSIVE: ${listed(entry)}`);
}

/** The coordinates a `gradlew :app:dependencies` report names, less the app's own projects. */
function checkGradle(file) {
  const found = new Set();
  for (const [, coordinate] of read(file).matchAll(/---\s+([\w.-]+:[\w.-]+)(?=[:\s]|$)/gm)) found.add(coordinate);
  const ours = /^(com\.facebook\.react|host\.exp\.exponent|expo\.modules\.\w+|dev\.authdeck(\.\w+)?):/;
  return [...found].filter((c) => !ours.test(c) && !mavenRule(c)).map((c) => `no licence is named for the Android library ${c}`);
}

function checkPods(file) {
  const pods = read(file).split(/^DEPENDENCIES:/m)[0];
  const names = new Set([...pods.matchAll(/^ {2}- "?([\w+.-]+)/gm)].map((m) => m[1]));
  const ownPods = /^(Authdeck|EX|EXConstants|FBLazyVector|AppAuth)/;
  return [...names].filter((name) => !POD_OF_A_PACKAGE.test(name) && !ownPods.test(name) && !PODS[name]).map((name) => `no licence is named for the pod ${name}`);
}

async function main(args) {
  const report = (problems, fine) => {
    for (const problem of problems) console.error(problem);
    console.log(problems.length ? `${problems.length} problems` : fine);
    if (problems.length) process.exitCode = 1;
  };
  if (args[0] === '--gradle') return report(checkGradle(args[1]), 'every Android library has a licence named');
  if (args[0] === '--pods') return report(checkPods(args[1]), 'every pod has a licence named');
  const checking = args[0] === '--check';
  const products = args.slice(checking ? 1 : 0);
  for (const product of products.length ? products : Object.keys(PRODUCTS)) {
    if (checking) report(await check(product), `${PRODUCTS[product].file} names everything that is shipped`);
    else await write(product);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
