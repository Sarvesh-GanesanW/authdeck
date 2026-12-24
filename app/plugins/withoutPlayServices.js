// Takes two requests to Google Play services out of the Android app, because AuthDeck talks to no Google
// service. expo-image-picker's manifest asks Play services to fetch Google's photo picker for phones that
// have none of their own; without it those phones open the system's file chooser instead. And at every
// start AndroidX's EmojiCompat asks Play services for Google's newest emoji font, which they download;
// without it emoji are drawn with the phone's own font.
const { withAndroidManifest } = require('expo/config-plugins');

const SERVICE = 'com.google.android.gms.metadata.ModuleDependencies';
const STARTUP = 'androidx.startup.InitializationProvider';
const EMOJI_FONT = 'androidx.emoji2.text.EmojiCompatInitializer';

module.exports = function withoutPlayServices(config) {
  return withAndroidManifest(config, (mod) => {
    const { manifest } = mod.modResults;
    manifest.$['xmlns:tools'] = 'http://schemas.android.com/tools';
    const [application] = manifest.application;
    const others = (application.service ?? []).filter((service) => service.$['android:name'] !== SERVICE);
    application.service = [...others, { $: { 'android:name': SERVICE, 'tools:node': 'remove' } }];
    application.provider = [
      ...(application.provider ?? []).filter((provider) => provider.$['android:name'] !== STARTUP),
      {
        $: { 'android:name': STARTUP, 'android:authorities': '${applicationId}.androidx-startup', 'android:exported': 'false', 'tools:node': 'merge' },
        'meta-data': [{ $: { 'android:name': EMOJI_FONT, 'tools:node': 'remove' } }],
      },
    ];
    return mod;
  });
};
