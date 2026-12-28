// Gives Android a list of the code that runs while the app starts and while something moves (a baseline
// profile). The phone turns that into machine code in the first night on the charger, instead of finding out
// for itself over days what is used. It is the platform of the app that is named here, by its packages: React
// Native, gestures and movement, the drawing of signs, and what is read at the start.
const { withDangerousMod } = require('expo/config-plugins');
const fs = require('node:fs');
const path = require('node:path');

const PACKAGES = [
  'com/facebook/react/bridge',
  'com/facebook/react/common',
  'com/facebook/react/defaults',
  'com/facebook/react/fabric',
  'com/facebook/react/interfaces',
  'com/facebook/react/internal',
  'com/facebook/react/modules',
  'com/facebook/react/runtime',
  'com/facebook/react/touch',
  'com/facebook/react/turbomodule',
  'com/facebook/react/uimanager',
  'com/facebook/react/views',
  'com/facebook/soloader',
  'com/facebook/yoga',
  'com/horcrux/svg',
  'com/reactnativecommunity/asyncstorage',
  'com/swmansion',
  'com/th3rdwave/safeareacontext',
  'dev/authdeck',
  'expo/modules/constants',
  'expo/modules/core',
  'expo/modules/device',
  'expo/modules/kotlin',
  'expo/modules/securestore',
  'expo/modules/splashscreen',
];

module.exports = function withHotCode(config) {
  return withDangerousMod(config, [
    'android',
    (mod) => {
      const rules = PACKAGES.flatMap((name) => [`HSPL${name}/**->**(**)**`, `L${name}/**;`]);
      fs.writeFileSync(path.join(mod.modRequest.platformProjectRoot, 'app/src/main/baseline-prof.txt'), `${rules.join('\n')}\n`);
      return mod;
    },
  ]);
};
