/** The camera picture with the square that shows where the QR code belongs. Both scanners use it. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { type DimensionValue, StyleSheet, View } from 'react-native';

import { ON_CAMERA } from '../theme/colorways';
import { onReturn } from '../lib/onReturn';
import { CameraView, useCameraPermission as usePermission } from './cameraView';
import { Outline, Plate } from './paper';
import { Text } from './Text';
import { useColorway } from './theme';

/** The permission for the camera. Read again when the person comes back, as they may have allowed it in Settings. */
export const useCameraPermission: typeof usePermission = (options) => {
  const permission = usePermission(options);
  const [, , readAgain] = permission;
  useEffect(() => onReturn(() => void readAgain()), [readAgain]);
  return permission;
};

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
  const [available, setAvailable] = useState(true);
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
      <CameraView reading={reading} onText={onText} onAvailable={setAvailable} label={label} />
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center' }]}>
        {available ? (
          <View style={[square, { aspectRatio: 1, opacity: 0.9 }]}>
            <Outline color={ON_CAMERA} width={2} />
          </View>
        ) : (
          <Text center color={ON_CAMERA} accessibilityLiveRegion="polite" style={{ paddingHorizontal: 24 }}>
            The camera can't be opened. It may be turned off, or another app is using it.
          </Text>
        )}
      </View>
    </>
  );
}
