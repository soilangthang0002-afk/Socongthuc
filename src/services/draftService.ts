import { DEFAULT_SUBCATEGORIES } from '../data/defaultCategories';
import { reqToPromise, runWriteTransaction, sanitizeForIndexedDb, STORES } from '../db/indexedDb';
import { draftRepository } from '../repositories/draftRepository';
import {
  Draft,
  DraftFormType,
  MainCategory,
  Provenance,
  Recipe,
  RecipeFormData,
  RecipeTrackedField,
  SubCategory,
} from '../types/recipe';
import { generateId } from '../utils/id';

function resolveDefaultSubCategoryId(mainCategory: MainCategory, categories: SubCategory[]): string {
  const list = categories.filter((c) => c.mainCategory === mainCategory && !c.isHidden);
  if (list.length > 0) return list[0].id;
  const fallback = DEFAULT_SUBCATEGORIES.find((c) => c.mainCategory === mainCategory);
  return fallback ? fallback.id : 'food_khac';
}

export function createEmptyRecipeFormData(
  mainCategory: MainCategory,
  categories: SubCategory[],
  prefill?: Partial<RecipeFormData>
): RecipeFormData {
  const defaultSubId = resolveDefaultSubCategoryId(mainCategory, categories);
  return {
    mainCategory,
    subCategoryId: prefill?.subCategoryId || defaultSubId,
    vietnameseName: prefill?.vietnameseName || '',
    originalName: prefill?.originalName || '',
    description: prefill?.description || '',
    coverImageId: prefill?.coverImageId ?? null,
    imageIds: prefill?.imageIds || [],
    yield: prefill?.yield ?? null,
    preparationTime: prefill?.preparationTime ?? null,
    cookingTime: prefill?.cookingTime ?? null,
    totalTime: prefill?.totalTime ?? null,
    totalTimeManual: prefill?.totalTimeManual ?? false,
    ingredientGroups: prefill?.ingredientGroups || [],
    ingredients: prefill?.ingredients || [],
    steps: prefill?.steps || [],
    tips: prefill?.tips || '',
    cookingNotes: prefill?.cookingNotes || '',
    personalNotes: prefill?.personalNotes || '',
    source: prefill?.source || {
      sourceUrl: '',
      sourceType: 'manual',
      sourceLanguage: 'vi',
      originalTitle: '',
      originalAuthor: '',
      importDate: null,
    },
    provenance: prefill?.provenance || 'user_entered',
    reviewStatus: prefill?.reviewStatus || 'draft',
    fieldProvenance: prefill?.fieldProvenance || {},
  };
}

export function recipeToFormData(recipe: Recipe): RecipeFormData {
  return {
    mainCategory: recipe.mainCategory,
    subCategoryId: recipe.subCategoryId,
    vietnameseName: recipe.vietnameseName,
    originalName: recipe.originalName,
    description: recipe.description,
    coverImageId: recipe.coverImageId,
    imageIds: [...recipe.imageIds],
    yield: recipe.yield ? { ...recipe.yield } : null,
    preparationTime: recipe.preparationTime,
    cookingTime: recipe.cookingTime,
    totalTime: recipe.totalTime,
    totalTimeManual: recipe.totalTimeManual,
    ingredientGroups: recipe.ingredientGroups.map((g) => ({ ...g })),
    ingredients: recipe.ingredients.map((i) => ({ ...i })),
    steps: recipe.steps.map((s) => ({ ...s })),
    tips: recipe.tips,
    cookingNotes: recipe.cookingNotes,
    personalNotes: recipe.personalNotes,
    source: { ...recipe.source },
    provenance: recipe.provenance,
    reviewStatus: recipe.reviewStatus,
    fieldProvenance: recipe.fieldProvenance ? { ...recipe.fieldProvenance } : {},
  };
}

/**
 * Updates field-level provenance so manually edited fields are protected from
 * future AI/import overwrites while preserving initial origin when user-entered.
 */
export function withFieldProvenance(
  prev: RecipeFormData,
  field: RecipeTrackedField
): Partial<Record<RecipeTrackedField, { provenance: Provenance; userEdited: boolean; updatedAt: string }>> {
  const existing = prev.fieldProvenance?.[field];
  const originProvenance = existing?.provenance || prev.provenance;
  const nextProvenance: Provenance =
    originProvenance === 'user_entered' ? 'user_entered' : 'manually_corrected';

  return {
    ...(prev.fieldProvenance || {}),
    [field]: {
      provenance: nextProvenance,
      userEdited: true,
      updatedAt: new Date().toISOString(),
    },
  };
}

/**
 * Ensures we never persist an empty draft just because the user opened the form.
 */
export function hasMeaningfulDraftContent(data: RecipeFormData): boolean {
  return Boolean(
    data.vietnameseName.trim() ||
      data.originalName.trim() ||
      data.description.trim() ||
      data.imageIds.length > 0 ||
      data.ingredients.length > 0 ||
      data.steps.length > 0 ||
      data.tips.trim() ||
      data.cookingNotes.trim() ||
      data.personalNotes.trim() ||
      data.source.sourceUrl.trim() ||
      data.yield !== null ||
      data.preparationTime !== null ||
      data.cookingTime !== null ||
      data.totalTime !== null
  );
}

export function isValidDraft(draft: Draft | null | undefined): draft is Draft {
  return Boolean(
    draft &&
      typeof draft.id === 'string' &&
      draft.id.trim() &&
      draft.data &&
      typeof draft.data === 'object'
  );
}

// Per-draft sequential write queue so concurrent autosaves never write out of order
const draftWriteQueues = new Map<string, Promise<unknown>>();

export const draftService = {
  createDraftId(formType: DraftFormType, recipeId: string | null): string {
    if (recipeId) {
      return `draft_edit_${recipeId}`;
    }
    return generateId(`draft_${formType}`);
  },

  async flushPendingDraftWrite(draftId: string): Promise<void> {
    const pending = draftWriteQueues.get(draftId);
    if (!pending) return;
    await pending.catch(() => undefined);
  },

  persistDraft(params: {
    draftId: string;
    recipeId: string | null;
    formType: DraftFormType;
    data: RecipeFormData;
    createdAt: string;
  }): Promise<Draft> {
    const previous = draftWriteQueues.get(params.draftId) || Promise.resolve();
    const task = previous
      .catch(() => undefined)
      .then(async () => {
        const now = new Date().toISOString();
        const draft: Draft = sanitizeForIndexedDb({
          id: params.draftId,
          recipeId: params.recipeId,
          formType: params.formType,
          mainCategory: params.data.mainCategory,
          data: params.data,
          createdAt: params.createdAt,
          updatedAt: now,
          lastSavedAt: now,
          status: 'saved',
        });
        return draftRepository.save(draft);
      });

    draftWriteQueues.set(params.draftId, task);
    return task;
  },

  /**
   * Safely discards a draft and cleans up ONLY uncommitted images belonging exclusively
   * to this draft (never touches images referenced by any saved recipe or other draft).
   */
  async discardDraftSafely(draftId: string, uncommittedImageIds: string[] = []): Promise<void> {
    await this.flushPendingDraftWrite(draftId);

    await runWriteTransaction([STORES.DRAFTS, STORES.RECIPES, STORES.RECIPE_IMAGES], async (tx) => {
      const draftStore = tx.objectStore(STORES.DRAFTS);
      const recipeStore = tx.objectStore(STORES.RECIPES);
      const imgStore = tx.objectStore(STORES.RECIPE_IMAGES);

      await reqToPromise(draftStore.delete(draftId));

      if (uncommittedImageIds.length > 0) {
        const [allRecipes, allDrafts] = await Promise.all([
          reqToPromise<Recipe[]>(recipeStore.getAll()),
          reqToPromise<Draft[]>(draftStore.getAll()),
        ]);

        const referenced = new Set<string>();
        for (const r of allRecipes) {
          if (r.coverImageId) referenced.add(r.coverImageId);
          for (const id of r.imageIds || []) referenced.add(id);
          for (const s of r.steps || []) if (s.imageId) referenced.add(s.imageId);
        }
        for (const d of allDrafts) {
          if (d.id === draftId) continue;
          if (d.data?.coverImageId) referenced.add(d.data.coverImageId);
          for (const id of d.data?.imageIds || []) referenced.add(id);
          for (const s of d.data?.steps || []) if (s.imageId) referenced.add(s.imageId);
        }

        const deletePromises: Promise<unknown>[] = [];
        for (const imgId of uncommittedImageIds) {
          if (!referenced.has(imgId)) {
            deletePromises.push(reqToPromise(imgStore.delete(imgId)));
          }
        }
        await Promise.all(deletePromises);
      }
    });
  },
};
