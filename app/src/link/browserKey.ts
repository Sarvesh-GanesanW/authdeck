/**
 * The static link key of a browser. WebCrypto makes it and never gives it out (not extractable), so
 * a script on an attacked page can use it while the page is open, but can't take it away.
 *
 * Noise needs that key for two Diffie-Hellman steps in each handshake, and WebCrypto does them only
 * asynchronously. Both of the other side's keys are known before the step that uses them, so they are
 * done ahead: `prepare` with the computer's static key before the hello, and `prepareFor` with the
 * answer frame, which begins with the computer's one-time key, before it is read.
 *
 * There is no way back to a readable key: a browser without X25519 in WebCrypto is told so.
 */
import { LinkError } from './errors';
import { decodeFrame } from './frames';
import { LINK_KEY_BYTES, type SealedStaticKey } from './keys';

/** What this needs of WebCrypto's SubtleCrypto; `crypto.subtle` fits in browsers and in Node. */
export interface SubtleX25519<Key> {
  generateKey(algorithm: { name: 'X25519' }, extractable: boolean, usages: 'deriveBits'[]): Promise<unknown>;
  exportKey(format: 'raw', key: Key): Promise<ArrayBuffer>;
  importKey(format: 'raw', data: Uint8Array<ArrayBuffer>, algorithm: { name: 'X25519' }, extractable: boolean, usages: never[]): Promise<Key>;
  deriveBits(algorithm: { name: 'X25519'; public: Key }, key: Key, length: number): Promise<ArrayBuffer>;
}

/** Kept as it is in IndexedDB, which stores such a key without ever showing it to a script. */
export interface BrowserKeyPair<Key> {
  privateKey: Key;
  publicKey: Key;
}

export class NoBrowserKey extends Error {
  constructor() {
    super('This browser cannot keep a key safely. Use a current Chrome, Edge or Firefox.');
    this.name = 'NoBrowserKey';
  }
}

/** Makes a key pair whose private half can't be read. Throws NoBrowserKey where that isn't possible. */
export async function makeBrowserKeyPair<Key>(subtle: SubtleX25519<Key>): Promise<BrowserKeyPair<Key>> {
  let pair: BrowserKeyPair<Key>;
  try {
    pair = (await subtle.generateKey({ name: 'X25519' }, false, ['deriveBits'])) as BrowserKeyPair<Key>;
  } catch {
    throw new NoBrowserKey();
  }
  if ((pair.privateKey as { extractable?: unknown }).extractable !== false) throw new NoBrowserKey();
  return pair;
}

/** One handshake's use of a browser key. */
export class BrowserKey<Key> implements SealedStaticKey {
  readonly public: Uint8Array;
  private readonly shared = new Map<string, Uint8Array>();

  private constructor(
    private readonly subtle: SubtleX25519<Key>,
    private readonly privateKey: Key,
    publicKey: Uint8Array,
  ) {
    this.public = publicKey;
  }

  static async open<Key>(subtle: SubtleX25519<Key>, pair: BrowserKeyPair<Key>): Promise<BrowserKey<Key>> {
    return new BrowserKey(subtle, pair.privateKey, new Uint8Array(await subtle.exportKey('raw', pair.publicKey)));
  }

  /** Does the step with this key of the other side, for `sharedWith` to give back later. */
  async prepare(publicKey: Uint8Array): Promise<void> {
    try {
      const theirs = await this.subtle.importKey('raw', Uint8Array.from(publicKey), { name: 'X25519' }, false, []);
      const bits = new Uint8Array(await this.subtle.deriveBits({ name: 'X25519', public: theirs }, this.privateKey, LINK_KEY_BYTES * 8));
      // The standard has browsers refuse a key that gives zeros; not every one always did.
      if (bits.every((byte) => byte === 0)) throw new Error('all zeros');
      this.shared.set(publicKey.join(), bits);
    } catch (err) {
      throw new LinkError('malformed', 'The other side sent a key that is not usable.', { cause: err });
    }
  }

  /** `frame` is the computer's sessionAccept or pinAccept: both begin with its one-time key. */
  async prepareFor(frame: Uint8Array): Promise<void> {
    const { body } = decodeFrame(frame);
    if (body.length < LINK_KEY_BYTES) throw new LinkError('malformed', 'A handshake message is cut short.');
    await this.prepare(body.subarray(0, LINK_KEY_BYTES));
  }

  sharedWith(publicKey: Uint8Array): Uint8Array {
    const name = publicKey.join();
    const bits = this.shared.get(name);
    if (!bits) throw new Error('This key was not prepared before the handshake used it.');
    this.shared.delete(name);
    return bits;
  }
}
