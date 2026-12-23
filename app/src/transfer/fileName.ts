/** Control, format (bidi overrides, zero-width marks) and line or paragraph separator characters. */
const UNSAFE_NAME_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/**
 * A file name as the phone shows and uses it: control, bidi and other format characters and
 * line breaks removed, so "invoice\u202Egpj.exe" can't pass for a picture on screen. Every name
 * from a computer, another app or native goes through this before it is shown or compared.
 */
export function cleanFileName(name: string): string {
  return name.replace(UNSAFE_NAME_CHARS, '');
}
