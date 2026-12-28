/**
 * The start picture on Android.
 *
 * Why: the app starts with the picture of the system and then needs a while, on a slow phone some seconds,
 * until its first page is there. In between it showed an empty page. Now the picture stays until the page is
 * drawn under it (StartPicture.kt says how).
 *
 * Contract: AuthdeckFirstPage is a view without anything in it. It is the last thing on the first page, and as
 * soon as Android puts that page into the window the picture goes: it waits until the page is drawn, and then
 * fades within `fade` ms. Before Android 12 the system draws and fades the picture, only the moment is the same.
 *
 * Android only: import it from files that end in .android.tsx.
 */
import { requireNativeView } from 'expo';
import type { ViewProps } from 'react-native';

export const AuthdeckFirstPage = requireNativeView<ViewProps & { fade: number }>('AuthdeckStart');
