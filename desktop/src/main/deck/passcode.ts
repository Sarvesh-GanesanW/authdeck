import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';

/** scrypt's cost; the app uses SCRYPT_COST, tests pass a cheap one. */
export interface ScryptCost {
  N: number;
  r: number;
  p: number;
}

/** N=2^17, r=8, p=1: about half a second and 128 MB per check on a laptop. */
export const SCRYPT_COST: ScryptCost = { N: 2 ** 17, r: 8, p: 1 };
const SALT_BYTES = 16;
const HASH_BYTES = 32;

/** A passcode as kept in the lock record: never the passcode, only its salted scrypt hash and cost. */
export interface PasscodeHash extends ScryptCost {
  salt: string;
  hash: string;
}

function derive(passcode: string, salt: Buffer, cost: ScryptCost): Promise<Buffer> {
  // scrypt needs 128·N·r bytes; Node's default cap (32 MB) is below what N=2^17 needs.
  const options: ScryptOptions = { ...cost, maxmem: 2 * 128 * cost.N * cost.r * cost.p };
  return new Promise((resolve, reject) => scrypt(passcode.normalize('NFC'), salt, HASH_BYTES, options, (err, key) => (err ? reject(err) : resolve(key))));
}

export async function hashPasscode(passcode: string, cost: ScryptCost): Promise<PasscodeHash> {
  const salt = randomBytes(SALT_BYTES);
  const hash = await derive(passcode, salt, cost);
  return { ...cost, salt: salt.toString('base64'), hash: hash.toString('base64') };
}

/** Checks with the cost the hash was made with, so a later change of SCRYPT_COST keeps old passcodes working. */
export async function passcodeMatches(passcode: string, stored: PasscodeHash): Promise<boolean> {
  const expected = Buffer.from(stored.hash, 'base64');
  const actual = await derive(passcode, Buffer.from(stored.salt, 'base64'), stored);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Wrong passcodes allowed before the first pause. */
export const FREE_PASSCODE_TRIES = 5;
const FIRST_PAUSE_MS = 30_000;
const LONGEST_PAUSE_MS = 60 * 60_000;

/** The pause after `failures` wrong passcodes in a row: none for the first five, then 30 s doubling to an hour. */
export function passcodePauseMs(failures: number): number {
  if (failures < FREE_PASSCODE_TRIES) return 0;
  const doublings = failures - FREE_PASSCODE_TRIES;
  // 2^7 · 30 s already passes an hour; stop doubling before the number grows without need.
  return Math.min(FIRST_PAUSE_MS * 2 ** Math.min(doublings, 8), LONGEST_PAUSE_MS);
}
