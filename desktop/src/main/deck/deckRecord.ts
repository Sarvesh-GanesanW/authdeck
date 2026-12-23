import fs from 'node:fs/promises';
import { emptyLockRecord, parseLockRecord, type LockRecord } from './deckLock.ts';
import { storageRetired } from './errors.ts';
import { SealedJsonFile, type Sealer } from './sealedFile.ts';
import { cloneSecretMap, emptySecretMap, parseSecrets, type SecretMap } from './secretStore.ts';

/** One sealed document read and changed as a whole; SealedJsonFile is one. */
export interface JsonDocument<T> {
  read(): Promise<T>;
  update<R>(change: (document: T) => R, beforeCommit?: () => void): Promise<R>;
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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function emptyStoredRecord(): StoredRecord {
  return { format: RECORD_FORMAT, secrets: emptySecretMap(), lock: emptyLockRecord() };
}

function cloneStoredRecord(record: StoredRecord): StoredRecord {
  return {
    format: record.format,
    secrets: cloneSecretMap(record.secrets),
    lock: structuredClone(record.lock),
  };
}

/** Throws on anything this version didn't write, so a damaged file refuses everything. */
export function parseStoredRecord(value: unknown): StoredRecord {
  if (!isPlainObject(value)) throw new Error('The deck secrets file is not one this version of AuthDeck Agent wrote');
  // A legacy v1 file is a flat map of secret names to string values, which may even hold a secret
  // named "format". Treat as v2 only when `format` is 2 and `secrets` is a plain object.
  if (!(Object.hasOwn(value, 'format') && value.format === RECORD_FORMAT && isPlainObject(value.secrets))) {
    return { format: RECORD_FORMAT, secrets: parseSecrets(value), lock: null };
  }
  const keys = Object.keys(value).sort().join(',');
  if (keys !== 'format,lock,secrets' || value.lock === null) {
    throw new Error('The deck secrets file is not one this version of AuthDeck Agent wrote');
  }
  return { format: RECORD_FORMAT, secrets: parseSecrets(value.secrets), lock: parseLockRecord(value.lock) };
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
  private retired = false;

  constructor(paths: DeckRecordPaths, sealer: Sealer) {
    this.file = new SealedJsonFile(paths.record, sealer, emptyStoredRecord, parseStoredRecord, cloneStoredRecord);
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
      update: async (change, beforeCommit) => {
        await this.migrated();
        return this.file.update((record) => change(pick(record)), beforeCommit);
      },
    };
  }

  /** A reset is about to delete the record: refuses every later access and waits out work in progress. */
  async retire(): Promise<void> {
    this.retired = true;
    await Promise.all([this.file.retire(), this.legacyLock.retire(), this.migration?.catch(() => undefined)]);
  }

  /** Runs the migration once; a failed one is retried on the next access, and fails it too. */
  private migrated(): Promise<void> {
    if (this.retired) return Promise.reject(storageRetired());
    this.migration ??= this.migrate().catch((err: unknown) => {
      this.migration = null;
      throw err;
    });
    return this.migration;
  }

  private async migrate(): Promise<void> {
    const existing = await this.file.readIfExists();
    if (existing === null) {
      // Brand-new or reset empty deck: stay in memory unless a legacy lock.bin exists on disk.
      const legacy = await this.legacyLock.readIfExists();
      if (legacy !== null) {
        await this.file.update((record) => {
          record.lock = legacy;
        });
        if (this.retired) throw storageRetired();
        await fs.rm(this.legacyLockPath, { force: true });
      }
      return;
    }
    if (existing.lock === null) {
      const lock = await this.legacyLock.read();
      await this.file.update((record) => {
        record.lock = lock;
      });
    }
    if (this.retired) throw storageRetired();
    await fs.rm(this.legacyLockPath, { force: true });
  }
}
