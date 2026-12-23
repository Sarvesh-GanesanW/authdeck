/**
 * Android 13+ shows a transfer's progress notification only with POST_NOTIFICATIONS, a runtime
 * permission. AuthDeck asks once, before the first transfer, after saying why in one line. A "no"
 * changes nothing else: the transfer runs, without its notification.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { PermissionsAndroid, Platform } from 'react-native';

import { useLive } from '../state/live';

const ASKED_KEY = 'authdeck.transfers.notificationsAsked';
/** Android 13 (API 33) made notifications a runtime permission. */
const FIRST_API_WITH_PERMISSION = 33;
/** Long enough to read the line before the system dialog covers it. */
const READ_FIRST_MS = 1200;

function needsAsking(): boolean {
  return Platform.OS === 'android' && typeof Platform.Version === 'number' && Platform.Version >= FIRST_API_WITH_PERMISSION;
}

export async function askForNotificationsOnce(): Promise<void> {
  if (!needsAsking()) return;
  if ((await AsyncStorage.getItem(ASKED_KEY)) !== null) return;
  await AsyncStorage.setItem(ASKED_KEY, '1');
  const permission = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
  if (await PermissionsAndroid.check(permission)) return;
  useLive.getState().showToast({ tone: 'info', title: 'Allow notifications to follow transfers while AuthDeck is in the background.' });
  await new Promise((resolve) => setTimeout(resolve, READ_FIRST_MS));
  try {
    await PermissionsAndroid.request(permission);
  } catch (err) {
    // The transfer runs either way; only its notification is missing.
    console.warn('Notifications permission:', err instanceof Error ? err.message : String(err));
  }
}
