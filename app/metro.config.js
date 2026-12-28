// How the app is packed. On Android a part of it is only read where it is used for the first time, and not
// when the app starts: a slow phone was busy for seconds with screens nobody had opened yet. What the first
// picture needs from the native half of a package has to be read before it, see src/platform/readFirst.android.ts.
// An iPhone, a browser and the computer deck read everything at the start, as before.
const { readdirSync } = require('node:fs');
const { join } = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

// The files that calculate for the vault and the link. As a whole they are read late too, but each of them then keeps
// what it uses of the others: looked up again at every step of a sum, it made all crypto a third slower.
const SUMS = ['node_modules/@noble/hashes', 'node_modules/@noble/ciphers', 'node_modules/@noble/curves', 'src/vault', 'src/link'];
const blockList = Object.fromEntries(SUMS.flatMap((folder) => readdirSync(join(__dirname, folder), { recursive: true }).map((file) => [join(__dirname, folder, file), true])));

const config = getDefaultConfig(__dirname);
const usual = config.transformer.getTransformOptions;

config.transformer.getTransformOptions = async (entryPoints, options, getDependenciesOf) => {
  const made = await usual(entryPoints, options, getDependenciesOf);
  return options.platform === 'android' ? { ...made, transform: { ...made.transform, inlineRequires: { blockList } } } : made;
};

module.exports = config;
