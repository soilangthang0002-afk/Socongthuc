import {
  reqToPromise,
  runReadTransaction,
  runWriteTransaction,
  sanitizeForIndexedDb,
  STORES,
} from '../db/indexedDb';
import { Draft } from '../types/recipe';

export const draftRepository = {
  async getAll(): Promise<Draft[]> {
    const list = await runReadTransaction(STORES.DRAFTS, (tx) =>
      reqToPromise<Draft[]>(tx.objectStore(STORES.DRAFTS).getAll())
    );
    return list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  },

  async getById(id: string): Promise<Draft | undefined> {
    return runReadTransaction(STORES.DRAFTS, (tx) =>
      reqToPromise<Draft | undefined>(tx.objectStore(STORES.DRAFTS).get(id))
    );
  },

  async getByRecipeId(recipeId: string): Promise<Draft | undefined> {
    return runReadTransaction(STORES.DRAFTS, async (tx) => {
      const index = tx.objectStore(STORES.DRAFTS).index('recipeId');
      const list = await reqToPromise<Draft[]>(index.getAll(recipeId));
      return list[0];
    });
  },

  async save(draft: Draft): Promise<Draft> {
    const persisted: Draft = sanitizeForIndexedDb({
      ...draft,
      lastSavedAt: new Date().toISOString(),
      status: 'saved',
    });
    await runWriteTransaction(STORES.DRAFTS, (tx) =>
      reqToPromise(tx.objectStore(STORES.DRAFTS).put(persisted))
    );
    return persisted;
  },

  async delete(id: string): Promise<void> {
    await runWriteTransaction(STORES.DRAFTS, (tx) =>
      reqToPromise(tx.objectStore(STORES.DRAFTS).delete(id))
    );
  },
};
