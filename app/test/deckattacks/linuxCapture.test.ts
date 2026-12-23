// Security review of the computer deck (branch computer-deck): on Linux the deck window can't be
// kept out of screenshots (the bridge's protectContent answers false there), yet the deck still
// treats the secret sheet as protected. windowCaptureApi ignores the false, so SecureCapture's
// block is "ready" and SecureSheet draws the secret as if capture were blocked, and the recovery
// phrase screen says "Screenshots are blocked on this screen." (RecoverySetup.tsx, since
// CAN_BLOCK_SCREEN_CAPTURE is true for every deck). docs/computer-deck.md promises the deck
// "doesn't claim it" on Linux.
//
// Who is misled: the person on a Linux desktop who shares their screen or runs a screenshot
// tool, told the 12 words are hidden from it. Expected: a block the window couldn't apply isn't
// reported as one, so the sheet asks first (or says nothing) as in a browser. Fails while it is.
import '../native';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SecureCapture, windowCaptureApi } from '../../src/ui/secureCapture';

describe('computer deck review: content protection on Linux', () => {
  it('does not report capture as blocked when the window could not be protected', async () => {
    // What the main process answers on Linux (deckWindow.ts protectContent: platform linux -> false).
    const linuxWindow = windowCaptureApi(async () => false);
    const block = new SecureCapture(linuxWindow, () => undefined).block();
    assert.equal(await block.ready, false, 'The deck reports the recovery phrase screen as hidden from screenshots on Linux, where it is not.');
  });
});
