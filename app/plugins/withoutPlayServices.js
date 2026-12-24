// Takes the request to Google Play services out of the Android app. expo-image-picker's manifest asks
// Play services to fetch Google's photo picker for phones that have none of their own. AuthDeck talks to
// no Google service, and without it those phones open the system's file chooser instead.
const { withAndroidManifest } = require('expo/config-plugins');

const SERVICE = 'com.google.android.gms.metadata.ModuleDependencies';

module.exports = function withoutPlayServices(config) {
  return withAndroidManifest(config, (mod) => {
    const { manifest } = mod.modResults;
    manifest.$['xmlns:tools'] = 'http://schemas.android.com/tools';
    const [application] = manifest.application;
    const others = (application.service ?? []).filter((service) => service.$['android:name'] !== SERVICE);
    application.service = [...others, { $: { 'android:name': SERVICE, 'tools:node': 'remove' } }];
    return mod;
  });
};
