// How the app is packed. On Android a part of it is only read where it is used for the first time, and not
// when the app starts: a slow phone was busy for seconds with screens nobody had opened yet. What the first
// picture needs from the native half of a package has to be read before it, see src/platform/readFirst.android.ts.
// An iPhone, a browser and the computer deck read everything at the start, as before.
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
const usual = config.transformer.getTransformOptions;

config.transformer.getTransformOptions = async (entryPoints, options, getDependenciesOf) => {
  const made = await usual(entryPoints, options, getDependenciesOf);
  return options.platform === 'android' ? { ...made, transform: { ...made.transform, inlineRequires: true } } : made;
};

module.exports = config;
