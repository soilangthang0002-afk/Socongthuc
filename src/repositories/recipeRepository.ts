import {
  reqToPromise,
  runReadTransaction,
  runWriteTransaction,
  sanitizeForIndexedDb,
  STORES,
} from '../db/indexedDb';
import { Draft, Recipe, RecipeImage } from '../types/recipe';

export const recipeRepository = {
  async getAll(): Promise<Recipe[]> {
    return runReadTransaction(STORES.RECIPES, async (tx) => {
      const store = tx.objectStore(STORES.RECIPES);
      return reqToPromise<Recipe[]>(store.getAll());
    });
  },

  async getById(id: string): Promise<Recipe | undefined> {
    return runReadTransaction(STORES.RECIPES, async (tx) => {
      const store = tx.objectStore(STORES.RECIPES);
      return reqToPromise<Recipe | undefined>(store.get(id));
    });
  },

  async save(recipe: Recipe, draftIdToDelete?: string): Promise<Recipe> {
    const cleanRecipe = sanitizeForIndexedDb(recipe);
    const stores = draftIdToDelete ? [STORES.RECIPES, STORES.DRAFTS] : [STORES.RECIPES];
    await runWriteTransaction(stores, async (tx) => {
      const ops: Promise<unknown>[] = [
        reqToPromise(tx.objectStore(STORES.RECIPES).put(cleanRecipe)),
      ];
      if (draftIdToDelete) {
        ops.push(reqToPromise(tx.objectStore(STORES.DRAFTS).delete(draftIdToDelete)));
      }
      await Promise.all(ops);
    });
    return cleanRecipe;
  },

  async saveMany(recipes: Recipe[]): Promise<void> {
    if (recipes.length === 0) return;
    await runWriteTransaction(STORES.RECIPES, async (tx) => {
      const store = tx.objectStore(STORES.RECIPES);
      await Promise.all(
        recipes.map((recipe) => reqToPromise(store.put(sanitizeForIndexedDb(recipe))))
      );
    });
  },

  async softDelete(id: string): Promise<Recipe | null> {
    const existing = await this.getById(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    const updated: Recipe = {
      ...existing,
      status: 'trashed',
      deletedAt: now,
      updatedAt: now,
    };
    await this.save(updated);
    return updated;
  },

  async restore(id: string): Promise<Recipe | null> {
    const existing = await this.getById(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    const updated: Recipe = {
      ...existing,
      status: 'active',
      deletedAt: null,
      updatedAt: now,
    };
    await this.save(updated);
    return updated;
  },

  async toggleFavorite(id: string): Promise<Recipe | null> {
    const existing = await this.getById(id);
    if (!existing) return null;
    const updated: Recipe = {
      ...existing,
      favorite: !existing.favorite,
      updatedAt: new Date().toISOString(),
    };
    await this.save(updated);
    return updated;
  },

  async permanentDelete(id: string): Promise<void> {
    await runWriteTransaction([STORES.RECIPES, STORES.RECIPE_IMAGES, STORES.DRAFTS], async (tx) => {
      const recipeStore = tx.objectStore(STORES.RECIPES);
      const imgStore = tx.objectStore(STORES.RECIPE_IMAGES);
      const draftStore = tx.objectStore(STORES.DRAFTS);

      const target = await reqToPromise<Recipe | undefined>(recipeStore.get(id));
      await reqToPromise(recipeStore.delete(id));

      const draftIndex = draftStore.index('recipeId');
      const linkedDrafts = await reqToPromise<Draft[]>(draftIndex.getAll(id));
      const deletedDraftIds = new Set(linkedDrafts.map((d) => d.id));
      await Promise.all(linkedDrafts.map((d) => reqToPromise(draftStore.delete(d.id))));

      const imgIndex = imgStore.index('recipeId');
      const indexedImages = await reqToPromise<RecipeImage[]>(imgIndex.getAll(id));
      const candidateImageIds = new Set<string>(indexedImages.map((img) => img.id));
      if (target) {
        if (target.coverImageId) candidateImageIds.add(target.coverImageId);
        for (const imgId of target.imageIds || []) candidateImageIds.add(imgId);
        for (const st of target.steps || []) if (st.imageId) candidateImageIds.add(st.imageId);
      }

      if (candidateImageIds.size > 0) {
        const [allRecipes, allDrafts] = await Promise.all([
          reqToPromise<Recipe[]>(recipeStore.getAll()),
          reqToPromise<Draft[]>(draftStore.getAll()),
        ]);
        const stillReferenced = new Set<string>();
        for (const r of allRecipes) {
          if (r.id === id) continue;
          if (r.coverImageId) stillReferenced.add(r.coverImageId);
          for (const imgId of r.imageIds || []) stillReferenced.add(imgId);
          for (const st of r.steps || []) if (st.imageId) stillReferenced.add(st.imageId);
        }
        for (const d of allDrafts) {
          if (deletedDraftIds.has(d.id)) continue;
          if (d.data?.coverImageId) stillReferenced.add(d.data.coverImageId);
          for (const imgId of d.data?.imageIds || []) stillReferenced.add(imgId);
          for (const st of d.data?.steps || []) if (st.imageId) stillReferenced.add(st.imageId);
        }
        const imgDeleteOps: Promise<unknown>[] = [];
        for (const imgId of candidateImageIds) {
          if (!stillReferenced.has(imgId)) {
            imgDeleteOps.push(reqToPromise(imgStore.delete(imgId)));
          }
        }
        await Promise.all(imgDeleteOps);
      }
    });
  },

  async deleteSampleRecipes(): Promise<number> {
    return runWriteTransaction(
      [STORES.RECIPES, STORES.RECIPE_IMAGES, STORES.DRAFTS],
      async (tx) => {
        const recipeStore = tx.objectStore(STORES.RECIPES);
        const imgStore = tx.objectStore(STORES.RECIPE_IMAGES);
        const draftStore = tx.objectStore(STORES.DRAFTS);

        const [allRecipes, allDrafts] = await Promise.all([
          reqToPromise<Recipe[]>(recipeStore.getAll()),
          reqToPromise<Draft[]>(draftStore.getAll()),
        ]);

        const samples = allRecipes.filter((r) => r.isSample);
        if (samples.length === 0) return 0;

        const sampleIds = new Set(samples.map((s) => s.id));
        const candidateImageIds = new Set<string>();
        const deleteOps: Promise<unknown>[] = [];

        for (const s of samples) {
          deleteOps.push(reqToPromise(recipeStore.delete(s.id)));
          if (s.coverImageId) candidateImageIds.add(s.coverImageId);
          for (const imgId of s.imageIds || []) candidateImageIds.add(imgId);
          for (const st of s.steps || []) if (st.imageId) candidateImageIds.add(st.imageId);

          const imgIndex = imgStore.index('recipeId');
          const indexedImages = await reqToPromise<RecipeImage[]>(imgIndex.getAll(s.id));
          for (const img of indexedImages) {
            candidateImageIds.add(img.id);
          }
        }

        const deletedDraftIds = new Set<string>();
        for (const d of allDrafts) {
          if (d.recipeId && sampleIds.has(d.recipeId)) {
            deletedDraftIds.add(d.id);
            deleteOps.push(reqToPromise(draftStore.delete(d.id)));
          }
        }

        if (candidateImageIds.size > 0) {
          const stillReferenced = new Set<string>();
          for (const r of allRecipes) {
            if (sampleIds.has(r.id)) continue;
            if (r.coverImageId) stillReferenced.add(r.coverImageId);
            for (const imgId of r.imageIds || []) stillReferenced.add(imgId);
            for (const st of r.steps || []) if (st.imageId) stillReferenced.add(st.imageId);
          }
          for (const d of allDrafts) {
            if (deletedDraftIds.has(d.id)) continue;
            if (d.data?.coverImageId) stillReferenced.add(d.data.coverImageId);
            for (const imgId of d.data?.imageIds || []) stillReferenced.add(imgId);
            for (const st of d.data?.steps || []) if (st.imageId) stillReferenced.add(st.imageId);
          }
          for (const imgId of candidateImageIds) {
            if (!stillReferenced.has(imgId)) {
              deleteOps.push(reqToPromise(imgStore.delete(imgId)));
            }
          }
        }

        await Promise.all(deleteOps);
        return samples.length;
      }
    );
  },
};
