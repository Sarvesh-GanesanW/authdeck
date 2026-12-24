// Keeps the folders of the computer that builds the app out of it. The compiler writes the full path of a
// source file wherever React Native's C++ names it in a message, and Gradle's folder lies in the home folder
// of whoever builds, so their name would be in every copy. The paths start at "gradle" and "app" instead.
const { withAppBuildGradle } = require('expo/config-plugins');

const FLAGS = `
        externalNativeBuild {
            cmake {
                def neutral = ["-ffile-prefix-map=\${gradle.gradleUserHomeDir}=gradle", "-ffile-prefix-map=\${projectRoot}=app"]
                cFlags(*neutral)
                cppFlags(*neutral)
            }
        }`;

module.exports = function withoutPrivatePaths(config) {
  return withAppBuildGradle(config, (mod) => {
    if (mod.modResults.contents.includes('-ffile-prefix-map')) return mod;
    const gradle = mod.modResults.contents.replace(/(\n\s+defaultConfig \{)/, (start) => start + FLAGS);
    if (!gradle.includes('-ffile-prefix-map') || !gradle.includes('def projectRoot =')) {
      throw new Error('withoutPrivatePaths: build.gradle layout changed; update the plugin.');
    }
    mod.modResults.contents = gradle;
    return mod;
  });
};
