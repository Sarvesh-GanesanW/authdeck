/**
 * The look switch: a debug build (a dev web export too) started with
 * EXPO_PUBLIC_AUTHDECK_TRANSFER_SHOTS=1 runs file transfer on a stand-in native module with sample
 * transfers (./samples), so every transfer screen can be drawn, clicked and checked headless.
 * Release builds never read the switch, and the samples are not in them.
 */
function isDevBuild(): boolean {
  return typeof __DEV__ !== 'undefined' && __DEV__ === true;
}

// Expo inlines EXPO_PUBLIC_* only where they are written out in full like this.
export const TRANSFER_SHOTS = isDevBuild() && process.env.EXPO_PUBLIC_AUTHDECK_TRANSFER_SHOTS === '1';
