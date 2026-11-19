/**
 * How the main process hands the computer's name to the deck's preload, which runs sandboxed and
 * can't ask the OS: one launch argument of the deck's renderer, URL-encoded. Not secret.
 */
export const DECK_COMPUTER_NAME_ARG = '--authdeck-deck-computer=';

export function computerNameArgument(name: string): string {
  return `${DECK_COMPUTER_NAME_ARG}${encodeURIComponent(name)}`;
}

export function computerNameFromArgv(argv: readonly string[], fallback: string): string {
  const argument = argv.find((arg) => arg.startsWith(DECK_COMPUTER_NAME_ARG));
  if (!argument) return fallback;
  try {
    return decodeURIComponent(argument.slice(DECK_COMPUTER_NAME_ARG.length));
  } catch {
    return fallback;
  }
}
