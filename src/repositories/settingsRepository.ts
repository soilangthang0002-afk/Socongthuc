import { openDatabase, reqToPromise, runReadTransaction, runWriteTransaction, STORES } from '../db/indexedDb';
import { AppSettings, SCHEMA_VERSION } from '../types/recipe';

const DEFAULT_SETTINGS: AppSettings = {
  id: 'app_settings',
  schemaVersion: SCHEMA_VERSION,
  theme: 'system',
  defaultYieldUnit: 'servings',
  defaultYieldValue: 4,
  kitchenUnitSystem: 'metric',
  sampleDataInitialized: false,
};

export const settingsRepository = {
  async get(): Promise<AppSettings> {
    const existing = await runReadTransaction(STORES.SETTINGS, (tx) =>
      reqToPromise<AppSettings | undefined>(tx.objectStore(STORES.SETTINGS).get('app_settings'))
    );
    if (existing) return existing;
    await this.save(DEFAULT_SETTINGS);
    return DEFAULT_SETTINGS;
  },

  async save(settings: AppSettings): Promise<AppSettings> {
    await runWriteTransaction(STORES.SETTINGS, (tx) => {
      tx.objectStore(STORES.SETTINGS).put(settings);
    });
    return settings;
  },

  async getStorageStats(): Promise<{
    usageBytes: number | null;
    quotaBytes: number | null;
    persisted: boolean | null;
    recipeCount: number;
    imageCount: number;
    draftCount: number;
  }> {
    let usageBytes: number | null = null;
    let quotaBytes: number | null = null;
    let persisted: boolean | null = null;

    if (typeof navigator !== 'undefined' && navigator.storage) {
      try {
        if (navigator.storage.estimate) {
          const est = await navigator.storage.estimate();
          usageBytes = est.usage ?? null;
          quotaBytes = est.quota ?? null;
        }
        if (navigator.storage.persisted) {
          persisted = await navigator.storage.persisted();
        }
      } catch {
        // Ignore storage API errors on restricted browsers
      }
    }

    const db = await openDatabase();
    const tx = db.transaction([STORES.RECIPES, STORES.RECIPE_IMAGES, STORES.DRAFTS], 'readonly');
    const [recipeCount, imageCount, draftCount] = await Promise.all([
      reqToPromise<number>(tx.objectStore(STORES.RECIPES).count()),
      reqToPromise<number>(tx.objectStore(STORES.RECIPE_IMAGES).count()),
      reqToPromise<number>(tx.objectStore(STORES.DRAFTS).count()),
    ]);

    return {
      usageBytes,
      quotaBytes,
      persisted,
      recipeCount,
      imageCount,
      draftCount,
    };
  },

  async clearAllLocalData(): Promise<void> {
    await runWriteTransaction(
      [
        STORES.RECIPES,
        STORES.RECIPE_IMAGES,
        STORES.DRAFTS,
        STORES.SHOPPING_LISTS,
        STORES.SHOPPING_LIST_ITEMS,
        STORES.AI_METADATA,
        STORES.BACKUP_METADATA,
      ],
      (tx) => {
        tx.objectStore(STORES.RECIPES).clear();
        tx.objectStore(STORES.RECIPE_IMAGES).clear();
        tx.objectStore(STORES.DRAFTS).clear();
        tx.objectStore(STORES.SHOPPING_LISTS).clear();
        tx.objectStore(STORES.SHOPPING_LIST_ITEMS).clear();
        tx.objectStore(STORES.AI_METADATA).clear();
        tx.objectStore(STORES.BACKUP_METADATA).clear();
      }
    );
  },
};
