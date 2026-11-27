import { reqToPromise, runReadTransaction, runWriteTransaction, STORES } from '../db/indexedDb';
import { BackupMetadata } from '../types/recipe';

export const backupMetadataRepository = {
  async getLastBackup(): Promise<BackupMetadata | null> {
    const record = await runReadTransaction(STORES.BACKUP_METADATA, (tx) =>
      reqToPromise<BackupMetadata | undefined>(tx.objectStore(STORES.BACKUP_METADATA).get('last_backup'))
    );
    return record || null;
  },

  async saveLastBackup(metadata: BackupMetadata): Promise<BackupMetadata> {
    await runWriteTransaction(STORES.BACKUP_METADATA, (tx) => {
      tx.objectStore(STORES.BACKUP_METADATA).put(metadata);
    });
    return metadata;
  },
};
