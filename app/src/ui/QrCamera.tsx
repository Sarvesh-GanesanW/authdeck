/** The camera picture with the square that shows where the QR code belongs. Both scanners use it. */
import { useCallback, useRef, useState } from 'react';
import { type DimensionValue, StyleSheet, View } from 'react-native';

import { ON_CAMERA } from '../theme/colorways';
import { CameraView } from './cameraView';
import { Outline, Plate } from './paper';
import { useColorway } from './theme';

export { useCameraPermission } from './cameraView';

export function QrCamera({
  onCode,
  label,
  square,
}: {
  /** The text of a code. The answer true means it was taken, and nothing more is read. */
  onCode: (text: string) => boolean;
  label: string;
  /** How large the square is, as a part of the picture. */
  square: { width: DimensionValue } | { height: DimensionValue };
}) {
  const cw = useColorway();
  const [reading, setReading] = useState(true);
  // Set at once, so a code that was on its way when the first one was taken is not handed on.
  const taken = useRef(false);

  const onText = useCallback(
    (text: string) => {
      if (taken.current || !onCode(text)) return;
      taken.current = true;
      setReading(false);
    },
    [onCode],
  );

  return (
    <>
      <Plate fill={cw.soft} line={cw.lineStrong} />
      <CameraView reading={reading} onText={onText} label={label} />
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center' }]}>
        <View style={[square, { aspectRatio: 1, opacity: 0.9 }]}>
          <Outline color={ON_CAMERA} width={2} />
        </View>
      </View>
    </>
  );
}
