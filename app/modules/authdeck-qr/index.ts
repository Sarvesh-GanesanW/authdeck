/**
 * The camera view that reads QR codes on Android.
 *
 * Why: expo-camera reads codes with Google's ML Kit, which sends Google technical data about the phone
 * and an identifier of the installation. This module shows the back camera with CameraX and reads the
 * codes on the phone (ZXing knows the rules of the code; finding it is in the module's own Kotlin). It
 * uses no network, and no picture is stored, logged or handed to JavaScript: only the text of a code is.
 *
 * Contract:
 * - The camera runs while the view is on the screen, `reading` is true and the app is in front. In every
 *   other case it is closed and nothing more is reported.
 * - Only the newest picture is read; pictures that arrive meanwhile are dropped.
 * - `onCode` gets the text of a QR code. It comes again while the code stays in view, at most about
 *   three times a second. Set `reading` to false once a code has been taken.
 * - `onCamera` says when the camera can't be opened (there is none, or another app has it) and when it
 *   works again. Until it comes, the camera works or is being opened.
 * - A sheet with this view in it can't be photographed by Android (screenshots, recent apps).
 *
 * Android only: import it from files that end in .android.tsx.
 */
import { createPermissionHook, type PermissionResponse, requireNativeModule, requireNativeView } from 'expo';
import type { ViewProps } from 'react-native';

export interface AuthdeckQrViewProps extends ViewProps {
  reading: boolean;
  onCode: (event: { nativeEvent: { text: string } }) => void;
  onCamera?: (event: { nativeEvent: { available: boolean } }) => void;
}

interface AuthdeckQrNative {
  getPermission(): Promise<PermissionResponse>;
  requestPermission(): Promise<PermissionResponse>;
}

const AuthdeckQr = requireNativeModule<AuthdeckQrNative>('AuthdeckQr');

export const AuthdeckQrView = requireNativeView<AuthdeckQrViewProps>('AuthdeckQr');

/** The permission for the camera, and the question for it. */
export const useQrPermission = createPermissionHook({
  getMethod: () => AuthdeckQr.getPermission(),
  requestMethod: () => AuthdeckQr.requestPermission(),
});
