import { DEFAULT_SUBCATEGORIES } from '../data/defaultCategories';
import { SAMPLE_RECIPES } from '../data/sampleRecipes';
import {
  reqToPromise,
  runReadTransaction,
  runWriteTransaction,
  sanitizeForIndexedDb,
  STORES,
} from '../db/indexedDb';
import { categoryRepository } from '../repositories/categoryRepository';
import { recipeRepository } from '../repositories/recipeRepository';
import { settingsRepository } from '../repositories/settingsRepository';
import {
  Draft,
  IngredientRole,
  MainCategory,
  Recipe,
  RecipeFormData,
  RecipeImage,
  ReviewStatus,
  SCHEMA_VERSION,
  SortOption,
  SubCategory,
} from '../types/recipe';
import { generateId } from '../utils/id';
import { matchesSearchQuery, normalizeForSearch } from '../utils/searchNormalize';
import { draftService } from './draftService';
import { migrationService } from './migrationService';

export interface RecipeValidationResult {
  isValid: boolean;
  blockingErrors: string[];
  warnings: string[];
}

export function validateRecipeForm(
  data: RecipeFormData,
  categories: SubCategory[]
): RecipeValidationResult {
  const blockingErrors: string[] = [];
  const warnings: string[] = [];

  if (!data.vietnameseName.trim()) {
    blockingErrors.push('Tên tiếng Việt của công thức là bắt buộc.');
  }

  if (!['food', 'beverage', 'sauce'].includes(data.mainCategory)) {
    blockingErrors.push('Danh mục chính không hợp lệ.');
  }

  const validSub = categories.find(
    (c) => c.id === data.subCategoryId && c.mainCategory === data.mainCategory
  );
  if (!validSub) {
    blockingErrors.push('Vui lòng chọn danh mục phụ thuộc đúng danh mục chính.');
  }

  if (data.ingredients.length === 0) {
    warnings.push('Công thức chưa có nguyên liệu nào.');
  } else {
    const missingQty = data.ingredients.some((i) => !i.quantity.trim());
    if (missingQty) {
      warnings.push('Một số nguyên liệu chưa có định lượng (vẫn có thể lưu).');
    }
  }

  if (data.steps.length === 0) {
    warnings.push('Công thức chưa có các bước thực hiện.');
  }

  if (!data.yield || (data.yield.value === null && !data.yield.label.trim())) {
    warnings.push('Chưa nhập khẩu phần hoặc sản lượng.');
  }

  if (data.preparationTime === null && data.cookingTime === null && data.totalTime === null) {
    warnings.push('Chưa có thông tin thời gian thực hiện.');
  }

  return {
    isValid: blockingErrors.length === 0,
    blockingErrors,
    warnings,
  };
}

export function computeAutoTotalTime(
  prepTime: number | null,
  cookTime: number | null
): number | null {
  if (prepTime !== null && cookTime !== null) {
    return prepTime + cookTime;
  }
  return null;
}

export function filterAndSortRecipes(
  recipes: Recipe[],
  options: {
    searchQuery?: string;
    mainCategory?: MainCategory | 'all';
    subCategoryId?: string | 'all';
    favoritesOnly?: boolean;
    status?: 'active' | 'trashed';
    sortBy?: SortOption;
  }
): Recipe[] {
  const {
    searchQuery = '',
    mainCategory = 'all',
    subCategoryId = 'all',
    favoritesOnly = false,
    status = 'active',
    sortBy = 'newest',
  } = options;

  const filtered = recipes.filter((recipe) => {
    if (recipe.status !== status) return false;
    if (favoritesOnly && !recipe.favorite) return false;
    if (mainCategory !== 'all' && recipe.mainCategory !== mainCategory) return false;
    if (subCategoryId !== 'all' && recipe.subCategoryId !== subCategoryId) return false;

    if (searchQuery.trim()) {
      const ingredientStrings = recipe.ingredients.flatMap((ing) => [
        ing.nameVi,
        ing.originalName,
        ing.nameCs,
      ]);
      const stepStrings = recipe.steps.flatMap((st) => [st.title, st.description]);

      const matched = matchesSearchQuery(
        [
          recipe.vietnameseName,
          recipe.originalName,
          recipe.description,
          ...ingredientStrings,
          ...stepStrings,
        ],
        searchQuery
      );
      if (!matched) return false;
    }

    return true;
  });

  return [...filtered].sort((a, b) => {
    switch (sortBy) {
      case 'oldest':
        return a.createdAt.localeCompare(b.createdAt);
      case 'name_asc':
        return normalizeForSearch(a.vietnameseName).localeCompare(
          normalizeForSearch(b.vietnameseName)
        );
      case 'name_desc':
        return normalizeForSearch(b.vietnameseName).localeCompare(
          normalizeForSearch(a.vietnameseName)
        );
      case 'updated':
        return b.updatedAt.localeCompare(a.updatedAt);
      case 'newest':
      default:
        return b.createdAt.localeCompare(a.createdAt);
    }
  });
}

function hasContentChanged(existing: Recipe, next: Recipe): boolean {
  const pick = (r: Recipe) => ({
    mainCategory: r.mainCategory,
    subCategoryId: r.subCategoryId,
    vietnameseName: r.vietnameseName,
    originalName: r.originalName,
    description: r.description,
    coverImageId: r.coverImageId,
    imageIds: r.imageIds,
    yield: r.yield,
    preparationTime: r.preparationTime,
    cookingTime: r.cookingTime,
    totalTime: r.totalTime,
    totalTimeManual: r.totalTimeManual,
    ingredientGroups: r.ingredientGroups,
    ingredients: r.ingredients,
    steps: r.steps,
    tips: r.tips,
    cookingNotes: r.cookingNotes,
    personalNotes: r.personalNotes,
    source: r.source,
    provenance: r.provenance,
  });
  return JSON.stringify(pick(existing)) !== JSON.stringify(pick(next));
}

export const recipeService = {
  async bootstrapAppData(): Promise<{
    recipes: Recipe[];
    categories: SubCategory[];
  }> {
    const [categories, settings] = await Promise.all([
      categoryRepository.ensureInitialized(),
      settingsRepository.get(),
    ]);

    await migrationService.runSafeDataMigration();
    const existingRecipes = await recipeRepository.getAll();

    if (!settings.sampleDataInitialized && existingRecipes.length === 0) {
      await recipeRepository.saveMany(SAMPLE_RECIPES);
      await settingsRepository.save({
        ...settings,
        sampleDataInitialized: true,
      });
      return {
        recipes: SAMPLE_RECIPES,
        categories,
      };
    }

    return {
      recipes: existingRecipes,
      categories,
    };
  },

  /**
   * Saves a recipe, updates/reassigns image ownership, safely deletes deferred removed images
   * if unreferenced elsewhere, and deletes the completed draft — all in ONE atomic transaction.
   */
  async saveRecipeFromForm(
    formData: RecipeFormData,
    options: {
      existingRecipe?: Recipe | null;
      draftIdToDelete?: string;
      pendingDeleteImageIds?: string[];
      reviewStatusOverride?: ReviewStatus;
    }
  ): Promise<Recipe> {
    // Ensure any queued debounced draft autosave settles before we delete the draft atomically.
    if (options.draftIdToDelete) {
      await draftService.flushPendingDraftWrite(options.draftIdToDelete);
    }

    const now = new Date().toISOString();
    const existing = options.existingRecipe;
    const recipeId = existing ? existing.id : generateId('rec');

    const normalizedIngredients = formData.ingredients.map((ing, idx) => ({
      ...ing,
      order: idx + 1,
    }));

    const normalizedSteps = formData.steps.map((step, idx) => ({
      ...step,
      order: idx + 1,
    }));

    const dedupedImageIds = Array.from(new Set(formData.imageIds));
    let coverImageId = formData.coverImageId ?? null;
    if (coverImageId && !dedupedImageIds.includes(coverImageId)) {
      coverImageId = dedupedImageIds[0] ?? null;
    } else if (!coverImageId && dedupedImageIds.length > 0) {
      coverImageId = dedupedImageIds[0];
    }

    const stepImageIds = normalizedSteps
      .map((s) => s.imageId)
      .filter((id): id is string => Boolean(id));
    const retainedImageIds = Array.from(new Set([...dedupedImageIds, ...stepImageIds]));

    const finalReviewStatus: ReviewStatus =
      options.reviewStatusOverride ||
      (formData.reviewStatus === 'pending_review' ? 'reviewed' : 'saved');

    const pendingDeletes = options.pendingDeleteImageIds || [];

    return runWriteTransaction(
      [STORES.RECIPES, STORES.RECIPE_IMAGES, STORES.DRAFTS],
      async (tx) => {
        const recipeStore = tx.objectStore(STORES.RECIPES);
        const imgStore = tx.objectStore(STORES.RECIPE_IMAGES);
        const draftStore = tx.objectStore(STORES.DRAFTS);

        // Read freshest stored record on edit so background favorite/status changes are never lost
        const storedExisting = existing
          ? await reqToPromise<Recipe | undefined>(recipeStore.get(recipeId))
          : undefined;
        const baseExisting = storedExisting || existing || null;

        const baseForComparison: Recipe | null = baseExisting
          ? {
              ...baseExisting,
              mainCategory: formData.mainCategory,
              subCategoryId: formData.subCategoryId,
              vietnameseName: formData.vietnameseName.trim(),
              originalName: formData.originalName.trim(),
              description: formData.description.trim(),
              coverImageId,
              imageIds: dedupedImageIds,
              yield: formData.yield ?? null,
              preparationTime: formData.preparationTime ?? null,
              cookingTime: formData.cookingTime ?? null,
              totalTime: formData.totalTime ?? null,
              totalTimeManual: Boolean(formData.totalTimeManual),
              ingredientGroups: formData.ingredientGroups.map((g, idx) => ({
                ...g,
                order: idx + 1,
              })),
              ingredients: normalizedIngredients,
              steps: normalizedSteps,
              tips: formData.tips ?? '',
              cookingNotes: formData.cookingNotes ?? '',
              personalNotes: formData.personalNotes ?? '',
              source: {
                ...(baseExisting.source || {}),
                ...formData.source,
              },
              provenance: formData.provenance,
            }
          : null;

        const candidateRecipe: Recipe = sanitizeForIndexedDb({
          ...(baseExisting || {}),
          id: recipeId,
          schemaVersion: baseExisting?.schemaVersion || SCHEMA_VERSION,
          mainCategory: formData.mainCategory,
          subCategoryId: formData.subCategoryId,
          vietnameseName: formData.vietnameseName.trim(),
          originalName: formData.originalName.trim(),
          description: formData.description.trim(),
          coverImageId,
          imageIds: dedupedImageIds,
          yield: formData.yield ?? null,
          preparationTime: formData.preparationTime ?? null,
          cookingTime: formData.cookingTime ?? null,
          totalTime: formData.totalTime ?? null,
          totalTimeManual: Boolean(formData.totalTimeManual),
          ingredientGroups: formData.ingredientGroups.map((g, idx) => ({ ...g, order: idx + 1 })),
          ingredients: normalizedIngredients,
          steps: normalizedSteps,
          tips: formData.tips ?? '',
          cookingNotes: formData.cookingNotes ?? '',
          personalNotes: formData.personalNotes ?? '',
          source: {
            ...(baseExisting?.source || {}),
            ...formData.source,
          },
          favorite: baseExisting ? baseExisting.favorite : false,
          status: baseExisting ? baseExisting.status : 'active',
          isSample: baseExisting ? baseExisting.isSample : false,
          createdAt: baseExisting ? baseExisting.createdAt : now,
          updatedAt:
            baseExisting && baseForComparison && !hasContentChanged(baseExisting, baseForComparison)
              ? baseExisting.updatedAt
              : now,
          deletedAt: baseExisting ? (baseExisting.deletedAt ?? null) : null,
          provenance: formData.provenance,
          reviewStatus: finalReviewStatus === 'reviewed' ? 'saved' : finalReviewStatus,
          fieldProvenance: {
            ...(baseExisting?.fieldProvenance || {}),
            ...(formData.fieldProvenance || {}),
          },
        });

        // 1. Reassign retained images to recipeId ONLY when metadata actually changed
        // (avoids unnecessarily rewriting IndexedDB Blob records during routine text edits).
        const imgWriteOps: Promise<unknown>[] = [];
        for (let i = 0; i < retainedImageIds.length; i++) {
          const imgId = retainedImageIds[i];
          const img = await reqToPromise<RecipeImage | undefined>(imgStore.get(imgId));
          if (img) {
            const role: RecipeImage['role'] =
              imgId === coverImageId
                ? 'cover'
                : stepImageIds.includes(imgId) && !dedupedImageIds.includes(imgId)
                  ? 'step'
                  : 'gallery';
            if (img.recipeId !== recipeId || img.role !== role || img.order !== i) {
              imgWriteOps.push(
                reqToPromise(
                  imgStore.put(
                    sanitizeForIndexedDb({
                      ...img,
                      recipeId,
                      role,
                      order: i,
                    })
                  )
                )
              );
            }
          }
        }
        if (imgWriteOps.length > 0) {
          await Promise.all(imgWriteOps);
        }

        // 2. Put the recipe and await completion of the IDBRequest
        await reqToPromise(recipeStore.put(candidateRecipe));

        // 3. Delete completed draft
        if (options.draftIdToDelete) {
          await reqToPromise(draftStore.delete(options.draftIdToDelete));
        }

        // 4. Safely delete deferred removed images ONLY if unreferenced across all recipes & drafts
        if (pendingDeletes.length > 0) {
          const [allRecipes, allDrafts] = await Promise.all([
            reqToPromise<Recipe[]>(recipeStore.getAll()),
            reqToPromise<Draft[]>(draftStore.getAll()),
          ]);
          const stillReferenced = new Set<string>(retainedImageIds);
          for (const r of allRecipes) {
            if (r.id === recipeId) continue;
            if (r.coverImageId) stillReferenced.add(r.coverImageId);
            for (const id of r.imageIds || []) stillReferenced.add(id);
            for (const s of r.steps || []) if (s.imageId) stillReferenced.add(s.imageId);
          }
          for (const d of allDrafts) {
            if (d.id === options.draftIdToDelete) continue;
            if (d.data?.coverImageId) stillReferenced.add(d.data.coverImageId);
            for (const id of d.data?.imageIds || []) stillReferenced.add(id);
            for (const s of d.data?.steps || []) if (s.imageId) stillReferenced.add(s.imageId);
          }
          const deleteOps: Promise<unknown>[] = [];
          for (const delId of pendingDeletes) {
            if (!stillReferenced.has(delId)) {
              deleteOps.push(reqToPromise(imgStore.delete(delId)));
            }
          }
          if (deleteOps.length > 0) {
            await Promise.all(deleteOps);
          }
        }

        return candidateRecipe;
      }
    );
  },

  /**
   * Duplicates an active or trashed recipe into a brand-new active recipe with fresh IDs
   * and independent cloned RecipeImage Blobs inside one atomic IndexedDB transaction.
   */
  async duplicateRecipe(recipeId: string): Promise<Recipe> {
    return createRecipeCopyInIndexedDb(recipeId, {});
  },

  /**
   * Saves a scaled-by-ingredient version as a brand-new active recipe with independent
   * cloned images and adjusted quantities, leaving the original recipe untouched.
   */
  async saveScaledCopyFromRecipe(
    sourceRecipeId: string,
    options: {
      newVietnameseName?: string;
      adjustedYieldValue?: number | null;
      adjustedYieldLabel?: string | null;
      ingredientOverrides: Array<{
        sourceIngredientId: string;
        quantity: string;
        unit: string;
      }>;
      classificationOverrides?: Record<
        string,
        {
          role: IngredientRole;
          includeInMainTotal: boolean;
          excludedFromScaling: boolean;
        }
      >;
    }
  ): Promise<Recipe> {
    return createRecipeCopyInIndexedDb(sourceRecipeId, options);
  },

  /**
   * Persists ONLY user-chosen ingredient role classifications (`role`, `includeInMainTotal`,
   * `excludedFromScaling`) on an existing recipe without modifying quantities, units, steps,
   * images, or other recipe fields.
   */
  async updateIngredientClassifications(
    recipeId: string,
    updates: Record<
      string,
      {
        role?: IngredientRole;
        includeInMainTotal?: boolean;
        excludedFromScaling?: boolean;
      }
    >
  ): Promise<Recipe> {
    const now = new Date().toISOString();
    return runWriteTransaction(STORES.RECIPES, async (tx) => {
      const recipeStore = tx.objectStore(STORES.RECIPES);
      const existing = await reqToPromise<Recipe | undefined>(
        recipeStore.get(recipeId)
      );
      if (!existing) {
        throw new Error('Không tìm thấy công thức để lưu phân loại nguyên liệu.');
      }

      const nextIngredients = (existing.ingredients || []).map((ing) => {
        const patch = updates[ing.id];
        if (!patch) return ing;
        const nextIng = { ...ing };
        if (patch.role !== undefined) nextIng.role = patch.role;
        if (patch.includeInMainTotal !== undefined) {
          nextIng.includeInMainTotal = patch.includeInMainTotal;
        }
        if (patch.excludedFromScaling !== undefined) {
          nextIng.excludedFromScaling = patch.excludedFromScaling;
        }
        return nextIng;
      });

      const updated: Recipe = sanitizeForIndexedDb({
        ...existing,
        ingredients: nextIngredients,
        updatedAt: now,
      });
      await reqToPromise(recipeStore.put(updated));
      return updated;
    });
  },

  async findMissingImageIds(recipe: Recipe): Promise<string[]> {
    const idsToCheck = Array.from(
      new Set([
        ...(recipe.coverImageId ? [recipe.coverImageId] : []),
        ...recipe.imageIds,
        ...recipe.steps.map((s) => s.imageId).filter((id): id is string => Boolean(id)),
      ])
    );
    if (idsToCheck.length === 0) return [];

    return runReadTransaction(STORES.RECIPE_IMAGES, async (tx) => {
      const store = tx.objectStore(STORES.RECIPE_IMAGES);
      const missing: string[] = [];
      for (const id of idsToCheck) {
        const rec = await reqToPromise<RecipeImage | undefined>(store.get(id));
        if (!rec) missing.push(id);
      }
      return missing;
    });
  },

  getDefaultSubCategoryId(mainCategory: MainCategory, categories: SubCategory[]): string {
    const list = categories.filter((c) => c.mainCategory === mainCategory && !c.isHidden);
    if (list.length > 0) return list[0].id;
    const fallback = DEFAULT_SUBCATEGORIES.find((c) => c.mainCategory === mainCategory);
    return fallback ? fallback.id : 'food_khac';
  },
};

export interface ScaledCopyOptions {
  newVietnameseName?: string;
  adjustedYieldValue?: number | null;
  adjustedYieldLabel?: string | null;
  ingredientOverrides?: Array<{
    sourceIngredientId: string;
    quantity: string;
    unit: string;
  }>;
  classificationOverrides?: Record<
    string,
    {
      role: IngredientRole;
      includeInMainTotal: boolean;
      excludedFromScaling: boolean;
    }
  >;
}

export function buildScaledRecipeCopyPayload(
  source: Recipe,
  newRecipeId: string,
  imageIdMap: Map<string, string>,
  options: ScaledCopyOptions = {},
  now = new Date().toISOString()
): Recipe {
  const groupIdMap = new Map<string, string>();
  const clonedGroups = (source.ingredientGroups || []).map((grp, idx) => {
    const newGrpId = generateId('grp');
    groupIdMap.set(grp.id, newGrpId);
    return {
      ...grp,
      id: newGrpId,
      order: idx + 1,
    };
  });

  const overrideMap = new Map(
    (options.ingredientOverrides || []).map((ov) => [ov.sourceIngredientId, ov])
  );

  const clonedIngredients = (source.ingredients || []).map((ing, idx) => {
    const ov = overrideMap.get(ing.id);
    const cls = options.classificationOverrides?.[ing.id];
    const hasOverride = Boolean(
      ov && (ov.quantity !== ing.quantity || ov.unit !== ing.unit)
    );
    return {
      ...ing,
      ...(cls
        ? {
            role: cls.role,
            includeInMainTotal: cls.includeInMainTotal,
            excludedFromScaling: cls.excludedFromScaling,
          }
        : {}),
      id: generateId('ing'),
      groupId: ing.groupId ? (groupIdMap.get(ing.groupId) ?? null) : null,
      quantity: ov ? ov.quantity : ing.quantity,
      unit: ov ? ov.unit : ing.unit,
      userEdited: hasOverride ? true : ing.userEdited,
      provenance: hasOverride ? ('manually_corrected' as const) : ing.provenance,
      order: idx + 1,
    };
  });

  const clonedSteps = (source.steps || []).map((st, idx) => ({
    ...st,
    id: generateId('step'),
    imageId: st.imageId ? (imageIdMap.get(st.imageId) ?? null) : null,
    order: idx + 1,
  }));

  const clonedImageIds = (source.imageIds || [])
    .map((id) => imageIdMap.get(id))
    .filter((id): id is string => Boolean(id));

  const clonedCoverId = source.coverImageId
    ? (imageIdMap.get(source.coverImageId) ?? clonedImageIds[0] ?? null)
    : (clonedImageIds[0] ?? null);

  const defaultSuffix = options.ingredientOverrides ? 'Điều chỉnh nguyên liệu' : 'Bản sao';
  const nextName =
    options.newVietnameseName?.trim() || `${source.vietnameseName} (${defaultSuffix})`;

  let nextYield = source.yield ? { ...source.yield } : null;
  if (
    nextYield &&
    typeof options.adjustedYieldValue === 'number' &&
    Number.isFinite(options.adjustedYieldValue) &&
    options.adjustedYieldValue > 0
  ) {
    nextYield = {
      ...nextYield,
      value: options.adjustedYieldValue,
      label: options.adjustedYieldLabel || nextYield.label,
    };
  }

  return sanitizeForIndexedDb({
    ...source,
    id: newRecipeId,
    schemaVersion: SCHEMA_VERSION,
    vietnameseName: nextName,
    coverImageId: clonedCoverId,
    imageIds: clonedImageIds,
    yield: nextYield,
    ingredientGroups: clonedGroups,
    ingredients: clonedIngredients,
    steps: clonedSteps,
    source: { ...source.source },
    favorite: false,
    status: 'active',
    isSample: false,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    reviewStatus: 'saved',
    fieldProvenance: source.fieldProvenance ? { ...source.fieldProvenance } : {},
  });
}

async function createRecipeCopyInIndexedDb(
  sourceRecipeId: string,
  options: ScaledCopyOptions
): Promise<Recipe> {
  const now = new Date().toISOString();
  const newRecipeId = generateId('rec');

  return runWriteTransaction([STORES.RECIPES, STORES.RECIPE_IMAGES], async (tx) => {
    const recipeStore = tx.objectStore(STORES.RECIPES);
    const imgStore = tx.objectStore(STORES.RECIPE_IMAGES);

    const source = await reqToPromise<Recipe | undefined>(recipeStore.get(sourceRecipeId));
    if (!source) {
      throw new Error('Không tìm thấy công thức gốc để tạo bản sao.');
    }

    const sourceImageIds = Array.from(
      new Set([
        ...(source.coverImageId ? [source.coverImageId] : []),
        ...(source.imageIds || []),
        ...(source.steps || [])
          .map((s) => s.imageId)
          .filter((id): id is string => Boolean(id)),
      ])
    );

    const imageIdMap = new Map<string, string>();
    const imgWriteOps: Promise<unknown>[] = [];
    for (const oldImgId of sourceImageIds) {
      const oldImg = await reqToPromise<RecipeImage | undefined>(imgStore.get(oldImgId));
      if (oldImg) {
        const newImgId = generateId('img');
        imageIdMap.set(oldImgId, newImgId);
        const clonedImg: RecipeImage = sanitizeForIndexedDb({
          ...oldImg,
          id: newImgId,
          recipeId: newRecipeId,
          createdAt: now,
        });
        imgWriteOps.push(reqToPromise(imgStore.put(clonedImg)));
      }
    }
    if (imgWriteOps.length > 0) {
      await Promise.all(imgWriteOps);
    }

    const copied = buildScaledRecipeCopyPayload(
      source,
      newRecipeId,
      imageIdMap,
      options,
      now
    );

    await reqToPromise(recipeStore.put(copied));
    return copied;
  });
}

