/**
 * Nothing of Google's services goes into the Android app: no ML Kit, Play services, Firebase or
 * DataTransport. They send Google data about the phone. What the Android build takes in is read here
 * from the build files of every package that autolinking adds, so a new package can't bring one in unseen.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const appDir = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);

const GOOGLE_PART = /com\.google\.(mlkit|android\.gms|android\.datatransport|firebase|android\.play|android\.libraries)|camera-mlkit|play-services|mlkit|firebase|datatransport/i;
/** Names of packages that exist to bring such a part. */
const GOOGLE_PACKAGE = /firebase|ml-?kit|play-services|(^|[-/])gms($|[-/])|google-(mobile-ads|signin|analytics|maps)|code-scanner|barcode-scanner|expo-(notifications|maps|store-review|dev-client)$/i;
const BUILD_FILE = /(\.gradle(\.kts)?|\.versions\.toml|\.pom|\.module|^AndroidManifest\.xml)$/;
const NOT_BUILT = new Set(['node_modules', 'ios', 'apple', 'build', 'test', 'androidTest', '.git', '.cxx']);

const read = (file: string) => fs.readFileSync(file, 'utf8');
const withoutComments = (text: string) => text.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)(\/\/|#).*$/gm, '$1');

function autolinked(command: string[]) {
  const cli = require.resolve('expo-modules-autolinking/bin/expo-modules-autolinking');
  const run = spawnSync(process.execPath, [cli, ...command, '--json'], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 26 });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

/** The folder that belongs to a package, from a folder somewhere inside it. */
function packageDir(from: string): string {
  let dir = from;
  while (!fs.existsSync(path.join(dir, 'package.json'))) {
    assert.notEqual(path.dirname(dir), dir, `no package around ${from}`);
    dir = path.dirname(dir);
  }
  return dir;
}

const expoModules = autolinked(['resolve', '-p', 'android']).modules as { packageName: string; projects?: { sourceDir: string }[] }[];
const reactModules = Object.values(autolinked(['react-native-config', '-p', 'android']).dependencies ?? {}) as { root: string }[];
const dirs = [
  ...new Set([
    ...expoModules.flatMap((module) => (module.projects ?? []).map((project) => packageDir(project.sourceDir))),
    ...reactModules.map((module) => packageDir(module.root)),
    path.join(appDir, 'node_modules', 'react-native'),
    path.join(appDir, 'node_modules', 'expo-modules-core'),
  ]),
];

function* buildFiles(dir: string): Generator<string> {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!NOT_BUILT.has(entry.name)) yield* buildFiles(file);
    } else if (BUILD_FILE.test(entry.name)) yield file;
  }
}

/** The files that name a part of Google's, as "package: file". */
function findings(folders: string[]): string[] {
  const found: string[] = [];
  for (const dir of folders) {
    for (const file of buildFiles(dir)) if (GOOGLE_PART.test(withoutComments(read(file)))) found.push(`${path.basename(dir)}: ${path.relative(dir, file).replace(/\\/g, '/')}`);
  }
  return found.sort();
}

describe('no part of Google in the Android app', () => {
  test('the search finds one where there is one', () => {
    assert.ok(dirs.length > 20, `only ${dirs.length} packages were looked through`);
    assert.ok(findings([path.join(appDir, 'node_modules', 'expo-camera')]).includes('expo-camera: android/build.gradle'));
  });

  test('no package in the Android build asks for one', () => {
    // The picker's manifest asks Play services to fetch Google's photo picker; the plugin below takes that out.
    assert.deepEqual(findings(dirs), ['expo-image-picker: android/src/main/AndroidManifest.xml']);
  });

  test('the requests to Play services, for a photo picker and an emoji font, are taken out of the app', async () => {
    const appJson = JSON.parse(read(path.join(appDir, 'app.json'))).expo;
    assert.ok(appJson.plugins.includes('./plugins/withoutPlayServices'));
    const picker = withoutComments(read(path.join(appDir, 'node_modules/expo-image-picker/android/src/main/AndroidManifest.xml')));
    const asked = [...picker.matchAll(/android:name="(com\.google\.android\.gms[^"]*)"/g)].map((match) => match[1]);
    assert.deepEqual(asked, ['com.google.android.gms.metadata.ModuleDependencies', 'com.google.android.gms.metadata.MODULE_DEPENDENCIES']);
    const withoutPlayServices = require('../plugins/withoutPlayServices');
    const config = withoutPlayServices({ name: 'AuthDeck', slug: 'authdeck' });
    const before = { manifest: { $: {}, application: [{ $: { 'android:name': '.MainApplication' } }] } };
    const { modResults } = await config.mods.android.manifest({ modRequest: {}, modResults: before, name: '', slug: '' });
    const [application] = modResults.manifest.application;
    assert.deepEqual(application.service, [{ $: { 'android:name': asked[0], 'tools:node': 'remove' } }]);
    // AndroidX's emoji library asks Play services for a font at every start of an app that keeps this part.
    assert.equal(application.provider.length, 1);
    assert.equal(application.provider[0].$['android:name'], 'androidx.startup.InitializationProvider');
    assert.deepEqual(application.provider[0]['meta-data'], [{ $: { 'android:name': 'androidx.emoji2.text.EmojiCompatInitializer', 'tools:node': 'remove' } }]);
  });

  test('expo-camera, which reads codes with ML Kit, stays out of Android', () => {
    assert.ok(!expoModules.some((module) => module.packageName === 'expo-camera'));
    assert.ok(expoModules.some((module) => module.packageName === 'authdeck-qr'));
    const users: string[] = [];
    const src = path.join(appDir, 'src');
    for (const file of fs.readdirSync(src, { recursive: true }) as string[]) {
      if (/\.tsx?$/.test(file) && /from 'expo-camera'|\('expo-camera'\)/.test(read(path.join(src, file)))) users.push(file.replace(/\\/g, '/'));
    }
    // On Android Metro takes cameraView.android.tsx in its place.
    assert.deepEqual(users, ['ui/cameraView.tsx']);
    assert.ok(fs.existsSync(path.join(src, 'ui/cameraView.android.tsx')));
  });

  test('the lock file has no package that brings one', () => {
    const lock = JSON.parse(read(path.join(appDir, 'package-lock.json')));
    const names = Object.keys(lock.packages).map((key) => key.split('node_modules/').at(-1)!);
    assert.ok(names.length > 300);
    assert.deepEqual(names.filter((name) => GOOGLE_PACKAGE.test(name)), []);
  });
});

test('every permission a package brings is taken out or explained on the data page', () => {
  const blocked: string[] = JSON.parse(read(path.join(appDir, 'app.json'))).expo.android.blockedPermissions;
  const explained = read(path.join(appDir, 'store', 'data-safety.md')).split('The release manifest keeps only:')[1]!.split('Removed with')[0]!;
  const unexplained = new Set<string>();
  for (const dir of dirs) {
    for (const file of buildFiles(dir)) {
      if (path.basename(file) !== 'AndroidManifest.xml' || /[\\/]src[\\/]debug/.test(file)) continue;
      for (const [, name] of withoutComments(read(file)).matchAll(/<uses-permission[^>]*android:name="([^"]+)"/g)) {
        if (!blocked.includes(name!) && !explained.includes(`\`${name!.replace('android.permission.', '')}\``)) unexplained.add(`${name} (${path.relative(appDir, file)})`);
      }
    }
  }
  assert.deepEqual([...unexplained], []);
});
