/**
 * A refusal from the device's storage that already says, in plain words, what to do (the deck is
 * locked, this computer has no keyring). The engine's storage guards (secrets.ts, linkIdentity.ts,
 * env/storage.ts) pass it through as it is, instead of replacing it with their general "couldn't
 * read secure storage" message. A phone never raises one.
 */
export class StorageRefusal extends Error {
  override name = 'StorageRefusal';
}
