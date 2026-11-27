import { DEFAULT_SUBCATEGORIES } from '../data/defaultCategories';
import { reqToPromise, runReadTransaction, runWriteTransaction, STORES } from '../db/indexedDb';
import { MainCategory, SubCategory } from '../types/recipe';

export const categoryRepository = {
  async getAll(): Promise<SubCategory[]> {
    const list = await runReadTransaction(STORES.CATEGORIES, (tx) =>
      reqToPromise<SubCategory[]>(tx.objectStore(STORES.CATEGORIES).getAll())
    );
    return list.sort((a, b) => a.order - b.order);
  },

  async ensureInitialized(): Promise<SubCategory[]> {
    const existing = await this.getAll();
    if (existing.length > 0) return existing;

    await runWriteTransaction(STORES.CATEGORIES, (tx) => {
      const store = tx.objectStore(STORES.CATEGORIES);
      for (const cat of DEFAULT_SUBCATEGORIES) {
        store.put(cat);
      }
    });
    return DEFAULT_SUBCATEGORIES;
  },

  async getByMainCategory(mainCategory: MainCategory): Promise<SubCategory[]> {
    const all = await this.ensureInitialized();
    return all.filter((c) => c.mainCategory === mainCategory);
  },

  async save(subCategory: SubCategory): Promise<SubCategory> {
    await runWriteTransaction(STORES.CATEGORIES, (tx) => {
      tx.objectStore(STORES.CATEGORIES).put(subCategory);
    });
    return subCategory;
  },

  async delete(id: string): Promise<void> {
    await runWriteTransaction(STORES.CATEGORIES, (tx) => {
      tx.objectStore(STORES.CATEGORIES).delete(id);
    });
  },
};
