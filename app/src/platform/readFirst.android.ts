/**
 * What has to be read before the first view is made. On Android a package is only read where it is used first
 * (metro.config.js). For Gesture Handler that is too late: its native half gives the number by which its views
 * find it, and without that Android closes the app at its start.
 */
import 'react-native-gesture-handler/src/RNGestureHandlerModule';

/**
 * React Native makes a list of all kinds of views there are on Android. Each is to be looked at where it is used
 * first, but then the list is copied, and that looks at all of them: a slow phone needs more than half a second for
 * it before the first page. With no names in the list there is nothing to look at, and a view is still found by its
 * name.
 */
const world = globalThis as { RN$LegacyInterop_UIManager_getConstants?: () => object };
const listed = world.RN$LegacyInterop_UIManager_getConstants;
if (listed) world.RN$LegacyInterop_UIManager_getConstants = () => ({ ...listed(), ViewManagerNames: [] });
