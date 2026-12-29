/** As much of the phone's keyboard as is needed here (react-native's Keyboard). */
export interface PhoneKeyboard {
  isVisible(): boolean;
  dismiss(): void;
  addListener(event: 'keyboardDidHide', listener: () => void): { remove(): void };
}

/** A phone that does not say it is not waited for any longer than this. */
const LONGEST = 600;

/**
 * Sends the keyboard away and waits until it is. For work that keeps the app busy: begun at once, it would hold
 * everything up that goes along with the keyboard.
 */
export function keyboardGone(keyboard: PhoneKeyboard): Promise<void> {
  if (!keyboard.isVisible()) return Promise.resolve();
  return new Promise((resolve) => {
    const gone = () => {
      clearTimeout(timer);
      hidden.remove();
      resolve();
    };
    const timer = setTimeout(gone, LONGEST);
    const hidden = keyboard.addListener('keyboardDidHide', gone);
    keyboard.dismiss();
  });
}
