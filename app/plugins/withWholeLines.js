// From Android 15 on the system breaks a line where its drawn letters end, and no longer where the next
// letter would begin. React Native still measures the second way and gives a text exactly that much room, so
// now and then its last word didn't fit any more and was gone. With this both count alike again.
const { withAndroidStyles } = require('expo/config-plugins');

const STYLE = 'WholeLines';

module.exports = function withWholeLines(config) {
  return withAndroidStyles(config, (mod) => {
    const styles = (mod.modResults.resources.style ??= []);
    const app = styles.find((style) => style.$.name === 'AppTheme');
    if (!app) throw new Error("withWholeLines: the app's theme has another name now; update the plugin.");
    if (!styles.some((style) => style.$.name === STYLE)) {
      styles.push({
        $: { name: STYLE, parent: '@android:style/Widget.Material.TextView' },
        item: [{ $: { name: 'android:useBoundsForWidth' }, _: 'false' }],
      });
    }
    app.item ??= [];
    if (!app.item.some((item) => item.$.name === 'android:textViewStyle')) {
      app.item.push({ $: { name: 'android:textViewStyle' }, _: `@style/${STYLE}` });
    }
    return mod;
  });
};
