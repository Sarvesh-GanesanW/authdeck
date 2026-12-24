/** The camera of Android for reading QR codes: our own module, so that no part of Google's is in the app. */
import { AuthdeckQrView, useQrPermission } from '../../modules/authdeck-qr';
import type { CameraViewProps } from './cameraView';

export const useCameraPermission = useQrPermission;

export function CameraView({ reading, onText, label }: CameraViewProps) {
  return <AuthdeckQrView style={{ flex: 1 }} reading={reading} onCode={(event) => onText(event.nativeEvent.text)} accessibilityLabel={label} />;
}
