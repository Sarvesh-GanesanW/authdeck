/**
 * The few DER encoders a self-signed X.509 certificate needs (ITU-T X.690). Node can make keys and
 * signatures and can parse certificates, but it cannot build one, so this fills that gap without
 * a dependency. Only definite-length, primitive or constructed TLVs: nothing else is ever emitted.
 */

const TAG_INTEGER = 0x02;
const TAG_BIT_STRING = 0x03;
const TAG_OID = 0x06;
const TAG_UTF8_STRING = 0x0c;
const TAG_UTC_TIME = 0x17;
const TAG_GENERALIZED_TIME = 0x18;
const TAG_SEQUENCE = 0x30;
const TAG_SET = 0x31;
const TAG_OCTET_STRING = 0x04;
const TAG_BOOLEAN = 0x01;
/** RFC 5280 §4.1.2.5: dates through 2049 are UTCTime, later ones GeneralizedTime. */
const FIRST_GENERALIZED_TIME_YEAR = 2050;

function encodeLength(length: number): Buffer {
  if (length < 0x80) return Buffer.from([length]);
  const bytes: number[] = [];
  for (let rest = length; rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

export function tlv(tag: number, content: Uint8Array): Buffer {
  return Buffer.concat([Buffer.from([tag]), encodeLength(content.length), content]);
}

export const sequence = (...parts: Uint8Array[]): Buffer => tlv(TAG_SEQUENCE, Buffer.concat(parts));
export const set = (...parts: Uint8Array[]): Buffer => tlv(TAG_SET, Buffer.concat(parts));
export const utf8String = (text: string): Buffer => tlv(TAG_UTF8_STRING, Buffer.from(text, 'utf8'));
export const octetString = (bytes: Uint8Array): Buffer => tlv(TAG_OCTET_STRING, bytes);
export const boolean = (value: boolean): Buffer => tlv(TAG_BOOLEAN, Buffer.from([value ? 0xff : 0x00]));
/** Context-specific, constructed: `[n] EXPLICIT`. */
export const explicit = (n: number, inner: Uint8Array): Buffer => tlv(0xa0 | n, inner);

/** A non-negative integer from big-endian bytes, with the sign byte DER requires. */
export function unsignedInteger(bytes: Uint8Array): Buffer {
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0) start++;
  const trimmed = Buffer.from(bytes.subarray(start));
  const needsSignByte = (trimmed[0] ?? 0) & 0x80;
  return tlv(TAG_INTEGER, needsSignByte ? Buffer.concat([Buffer.from([0]), trimmed]) : trimmed);
}

export const smallInteger = (value: number): Buffer => unsignedInteger(Buffer.from([value]));

/** A BIT STRING whose bit count is a multiple of 8 (keys and signatures). */
export const bitString = (bytes: Uint8Array): Buffer => tlv(TAG_BIT_STRING, Buffer.concat([Buffer.from([0]), bytes]));

export function objectIdentifier(dotted: string): Buffer {
  const arcs = dotted.split('.').map(Number);
  const [first = 0, second = 0, ...rest] = arcs;
  const bytes: number[] = [first * 40 + second];
  for (const arc of rest) {
    const base128: number[] = [arc & 0x7f];
    for (let value = Math.floor(arc / 128); value > 0; value = Math.floor(value / 128)) {
      base128.unshift((value & 0x7f) | 0x80);
    }
    bytes.push(...base128);
  }
  return tlv(TAG_OID, Buffer.from(bytes));
}

export function time(date: Date): Buffer {
  const iso = date.toISOString(); // YYYY-MM-DDTHH:MM:SS.sssZ
  const digits = iso.slice(0, 19).replace(/[-T:]/g, '');
  if (date.getUTCFullYear() < FIRST_GENERALIZED_TIME_YEAR) {
    return tlv(TAG_UTC_TIME, Buffer.from(`${digits.slice(2)}Z`, 'ascii'));
  }
  return tlv(TAG_GENERALIZED_TIME, Buffer.from(`${digits}Z`, 'ascii'));
}
