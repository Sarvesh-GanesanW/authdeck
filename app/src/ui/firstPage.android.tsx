/** The start picture stays until the first page is drawn, so nobody looks at an empty one on a slow phone. */
import * as Device from 'expo-device';
import { useState } from 'react';
import { StyleSheet } from 'react-native';

import { AuthdeckFirstPage } from '../../modules/authdeck-start';
import { SHORT } from '../theme/motion';

/** A phone with less memory than this (bytes) is a slow one, and so is one that needs longer than LONG (ms) to put its first page together. */
const LITTLE = 3_500_000_000;
const LONG = 300;

let slow = (Device.totalMemory ?? LITTLE) < LITTLE;
/** When the app began. Null once its first page is there: Android may close the window and make another one much later. */
let began: number | null = performance.now();

/** Whether this phone needs long to put a full page together. Known once the first one is. */
export function drawsSlowly(): boolean {
  return slow;
}

/** The last thing on the first page, so with it everything else is there too. Android hears of it without asking the app again, which has a lot to do in this moment. */
export function FirstPage() {
  const [fade] = useState(() => {
    if (began !== null) slow ||= performance.now() - began > LONG;
    began = null;
    // A slow phone has enough to do: there the picture goes without fading.
    return slow ? 0 : SHORT;
  });
  return <AuthdeckFirstPage fade={fade} style={styles.nothing} />;
}

const styles = StyleSheet.create({
  nothing: { position: 'absolute', width: 0, height: 0 },
});
