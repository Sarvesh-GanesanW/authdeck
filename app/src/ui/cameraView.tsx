/** The camera of iPhone and iPad for reading QR codes (Android has its own in cameraView.android.tsx). */
import { type BarcodeScanningResult, CameraView as ExpoCameraView, useCameraPermissions } from 'expo-camera';
import { useCallback } from 'react';

export interface CameraViewProps {
  /** False once a code was taken: nothing more is read. */
  reading: boolean;
  /** The text of a QR code in view; it comes again and again while the code stays there. */
  onText: (text: string) => void;
  /** False when the camera can't be opened, true when it works again. */
  onAvailable: (available: boolean) => void;
  label: string;
}

export const useCameraPermission = useCameraPermissions;

export function CameraView({ reading, onText, onAvailable, label }: CameraViewProps) {
  const onScanned = useCallback(
    ({ data }: BarcodeScanningResult) => {
      if (reading) onText(data);
    },
    [reading, onText],
  );
  return (
    <ExpoCameraView
      style={{ flex: 1 }}
      facing="back"
      barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
      onBarcodeScanned={onScanned}
      onCameraReady={() => onAvailable(true)}
      onMountError={() => onAvailable(false)}
      accessibilityLabel={label}
    />
  );
}
