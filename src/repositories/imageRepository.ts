import {
  reqToPromise,
  runReadTransaction,
  runWriteTransaction,
  sanitizeForIndexedDb,
  STORES,
} from '../db/indexedDb';
import { RecipeImage } from '../types/recipe';

export const imageRepository = {
  async getById(id: string): Promise<RecipeImage | undefined> {
    return runReadTransaction(STORES.RECIPE_IMAGES, (tx) =>
      reqToPromise<RecipeImage | undefined>(tx.objectStore(STORES.RECIPE_IMAGES).get(id))
    );
  },

  async getAll(): Promise<RecipeImage[]> {
    return runReadTransaction(STORES.RECIPE_IMAGES, (tx) =>
      reqToPromise<RecipeImage[]>(tx.objectStore(STORES.RECIPE_IMAGES).getAll())
    );
  },

  async getByRecipeId(recipeId: string): Promise<RecipeImage[]> {
    return runReadTransaction(STORES.RECIPE_IMAGES, async (tx) => {
      const index = tx.objectStore(STORES.RECIPE_IMAGES).index('recipeId');
      const list = await reqToPromise<RecipeImage[]>(index.getAll(recipeId));
      return list.sort((a, b) => a.order - b.order);
    });
  },

  async save(image: RecipeImage): Promise<RecipeImage> {
    const clean = sanitizeForIndexedDb(image);
    await runWriteTransaction(STORES.RECIPE_IMAGES, (tx) =>
      reqToPromise(tx.objectStore(STORES.RECIPE_IMAGES).put(clean))
    );
    return clean;
  },

  async saveMany(images: RecipeImage[]): Promise<void> {
    if (images.length === 0) return;
    await runWriteTransaction(STORES.RECIPE_IMAGES, async (tx) => {
      const store = tx.objectStore(STORES.RECIPE_IMAGES);
      await Promise.all(
        images.map((img) => reqToPromise(store.put(sanitizeForIndexedDb(img))))
      );
    });
  },

  async delete(id: string): Promise<void> {
    await runWriteTransaction(STORES.RECIPE_IMAGES, (tx) =>
      reqToPromise(tx.objectStore(STORES.RECIPE_IMAGES).delete(id))
    );
  },

  /**
   * Re-associates images uploaded during draft creation to the saved recipeId.
   */
  async reassignRecipeId(imageIds: string[], targetRecipeId: string): Promise<void> {
    if (imageIds.length === 0) return;
    await runWriteTransaction(STORES.RECIPE_IMAGES, async (tx) => {
      const store = tx.objectStore(STORES.RECIPE_IMAGES);
      const puts: Promise<unknown>[] = [];
      for (let i = 0; i < imageIds.length; i++) {
        const img = await reqToPromise<RecipeImage | undefined>(store.get(imageIds[i]));
        if (img && (img.recipeId !== targetRecipeId || img.order !== i)) {
          puts.push(
            reqToPromise(
              store.put(
                sanitizeForIndexedDb({
                  ...img,
                  recipeId: targetRecipeId,
                  order: i,
                })
              )
            )
          );
        }
      }
      await Promise.all(puts);
    });
  },
};
