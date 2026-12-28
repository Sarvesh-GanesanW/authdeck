/**
 * What has to be read before the first view is made. On Android a package is only read where it is used first
 * (metro.config.js). For Gesture Handler that is too late: its native half gives the number by which its views
 * find it, and without that Android closes the app at its start.
 */
import 'react-native-gesture-handler/src/RNGestureHandlerModule';
