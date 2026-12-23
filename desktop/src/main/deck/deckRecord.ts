import fs from 'node:fs/promises';
import { emptyLockRecord, parseLockRecord, type LockRecord } from './deckLock.ts';
import { SealedJsonFile, type Sealer } from './sealedFile.ts';
import { parseSecrets, type SecretMap } from './secretStore.ts';

/** One sealed document read and changed as a whole; SealedJsonFile is one. */
export interface JsonDocument<T> {
  read(): Promise<T>;
  update<R>(change: (document: T) => R): Promise<R>;
}

/** Marks secrets.bin as holding the lock too; files without it are the older names-to-values map. */
const RECORD_FORMAT = 2;

/**
 * secrets.bin as it is kept: the deck's secrets and app lock's state in one sealed document, so
 * the lock can't be deleted or put back apart from the secrets it guards. `lock` is null only
 * while an older file (secrets alone, the lock in lock.bin) waits for its migration.
 */
interface StoredRecord {
  format: typeof RECORD_FORMAT;
  secrets: SecretMap;
  lock: LockRecord | null;
}

function emptyStoredRecord(): StoredRecord {
  return { format: RECORD_FORMAT, secrets: {}, lock: null };
}

/** Throws on anything this version didn't write, so a damaged file refuses everything. */
export function parseStoredRecord(value: unknown): StoredRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('The deck secrets file is not one this version of AuthDeck Agent wrote');
  const fields = value as Record<string, unknown>;
  if (!('format' in fields)) return { format: RECORD_FORMAT, secrets: parseSecrets(value), lock: null };
  const keys = Object.keys(fields).sort().join(',');
  if (fields.format !== RECORD_FORMAT || keys !== 'format,lock,secrets' || fields.lock === null) {
    throw new Error('The deck secrets file is not one this version of AuthDeck Agent wrote');
  }
  return { format: RECORD_FORMAT, secrets: parseSecrets(fields.secrets), lock: parseLockRecord(fields.lock) };
}

export interface DeckRecordPaths {
  /** secrets.bin: the secrets and, since format 2, the lock. */
  record: string;
  /** lock.bin from before format 2; migrated into the record on first read, then deleted. */
  legacyLock: string;
}

/**
 * The deck's sealed record, with two views: `secrets` for DeckSecretStore and `lock` for DeckLock.
 * The first access migrates an older lock.bin into the record (only when the record has no lock
 * yet) and deletes it; a lock.bin found next to a record that has one is stale and is deleted
 * unread. Any failure on the way, a malformed lock.bin included, fails every access.
 */
export class DeckRecordFile {
  readonly secrets: JsonDocument<SecretMap>;
  readonly lock: JsonDocument<LockRecord>;
  private readonly file: SealedJsonFile<StoredRecord>;
  private readonly legacyLock: SealedJsonFile<LockRecord>;
  private readonly legacyLockPath: string;
  private migration: Promise<void> | null = null;

  constructor(paths: DeckRecordPaths, sealer: Sealer) {
    this.file = new SealedJsonFile(paths.record, sealer, emptyStoredRecord, parseStoredRecord);
    this.legacyLock = new SealedJsonFile(paths.legacyLock, sealer, emptyLockRecord, parseLockRecord);
    this.legacyLockPath = paths.legacyLock;
    this.secrets = this.view((record) => record.secrets);
    this.lock = this.view((record) => record.lock!);
  }

  private view<T>(pick: (record: StoredRecord) => T): JsonDocument<T> {
    return {
      read: async () => {
        await this.migrated();
        return pick(await this.file.read());
      },
      update: async (change) => {
        await this.migrated();
        return this.file.update((record) => change(pick(record)));
      },
    };
  }

  /** A reset is about to delete the record: refuses every later access and waits out a write in progress. */
  async retire(): Promise<void> {
    await Promise.all([this.file.retire(), this.legacyLock.retire()]);
  }

  /** Runs the migration once; a failed one is retried on the next access, and fails it too. */
  private migrated(): Promise<void> {
    this.migration ??= this.migrate().catch((err: unknown) => {
      this.migration = null;
      throw err;
    });
    return this.migration;
  }

  private async migrate(): Promise<void> {
    if ((await this.file.read()).lock === null) {
      const lock = await this.legacyLock.read();
      await this.file.update((record) => {
        record.lock = lock;
      });
    }
    await fs.rm(this.legacyLockPath, { force: true });
  }
}
