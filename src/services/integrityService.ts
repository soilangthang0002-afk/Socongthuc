import { reqToPromise, runReadTransaction, runWriteTransaction, STORES } from '../db/indexedDb';
import { Draft, Recipe, RecipeImage, SubCategory } from '../types/recipe';

export type IntegrityIssueSeverity = 'auto_fixable' | 'warning' | 'user_confirm';

export interface IntegrityIssue {
  id: string;
  severity: IntegrityIssueSeverity;
  entityType: 'recipe' | 'ingredient' | 'step' | 'image' | 'draft';
  entityId: string;
  recipeName?: string;
  message: string;
}

export interface IntegrityReport {
  scannedAt: string;
  recipeCount: number;
  imageCount: number;
  draftCount: number;
  issues: IntegrityIssue[];
  orphanedImageIds: string[];
  missingImageReferences: Array<{ recipeId: string; recipeName: string; imageId: string }>;
}

export function analyzeDataIntegrity(params: {
  recipes: Recipe[];
  images: RecipeImage[];
  drafts: Draft[];
  categories: SubCategory[];
}): IntegrityReport {
  const { recipes, images, drafts, categories } = params;
  const issues: IntegrityIssue[] = [];
  const imageMap = new Map<string, RecipeImage>(images.map((img) => [img.id, img]));
  const categoryMap = new Map<string, SubCategory>(categories.map((c) => [c.id, c]));
  const referencedImageIds = new Set<string>();
  const missingImageReferences: Array<{ recipeId: string; recipeName: string; imageId: string }> =
    [];

  const seenRecipeIds = new Set<string>();

  for (const recipe of recipes) {
    if (!recipe.id) {
      issues.push({
        id: `missing_rec_id_${Math.random().toString(36).slice(2)}`,
        severity: 'warning',
        entityType: 'recipe',
        entityId: 'unknown',
        message: `Công thức "${recipe.vietnameseName || 'Không tên'}" bị thiếu ID.`,
      });
      continue;
    }

    if (seenRecipeIds.has(recipe.id)) {
      issues.push({
        id: `dup_rec_${recipe.id}`,
        severity: 'warning',
        entityType: 'recipe',
        entityId: recipe.id,
        recipeName: recipe.vietnameseName,
        message: `Phát hiện ID công thức trùng lặp: ${recipe.id}`,
      });
    }
    seenRecipeIds.add(recipe.id);

    if (!recipe.vietnameseName || !recipe.vietnameseName.trim()) {
      issues.push({
        id: `empty_name_${recipe.id}`,
        severity: 'warning',
        entityType: 'recipe',
        entityId: recipe.id,
        message: `Công thức (${recipe.id}) chưa có tên tiếng Việt.`,
      });
    }

    const sub = categoryMap.get(recipe.subCategoryId);
    if (!sub || sub.mainCategory !== recipe.mainCategory) {
      issues.push({
        id: `bad_cat_${recipe.id}`,
        severity: 'warning',
        entityType: 'recipe',
        entityId: recipe.id,
        recipeName: recipe.vietnameseName,
        message: `Công thức "${recipe.vietnameseName}" có danh mục phụ không khớp danh mục chính (${recipe.mainCategory}).`,
      });
    }

    if (
      Number.isNaN(Date.parse(recipe.createdAt)) ||
      Number.isNaN(Date.parse(recipe.updatedAt))
    ) {
      issues.push({
        id: `bad_ts_${recipe.id}`,
        severity: 'auto_fixable',
        entityType: 'recipe',
        entityId: recipe.id,
        recipeName: recipe.vietnameseName,
        message: `Công thức "${recipe.vietnameseName}" có dấu thời gian không hợp lệ.`,
      });
    }

    if (
      (recipe.status === 'trashed' && !recipe.deletedAt) ||
      (recipe.status === 'active' && recipe.deletedAt !== null)
    ) {
      issues.push({
        id: `status_deleted_${recipe.id}`,
        severity: 'auto_fixable',
        entityType: 'recipe',
        entityId: recipe.id,
        recipeName: recipe.vietnameseName,
        message: `Trạng thái xóa mềm và deletedAt của "${recipe.vietnameseName}" chưa đồng bộ.`,
      });
    }

    // Check imageIds & coverImageId
    const uniqueImgIds = new Set(recipe.imageIds);
    if (uniqueImgIds.size !== recipe.imageIds.length) {
      issues.push({
        id: `dup_img_ids_${recipe.id}`,
        severity: 'auto_fixable',
        entityType: 'recipe',
        entityId: recipe.id,
        recipeName: recipe.vietnameseName,
        message: `Danh sách imageIds của "${recipe.vietnameseName}" có phần tử trùng lặp.`,
      });
    }

    if (recipe.coverImageId) {
      referencedImageIds.add(recipe.coverImageId);
      if (!imageMap.has(recipe.coverImageId)) {
        missingImageReferences.push({
          recipeId: recipe.id,
          recipeName: recipe.vietnameseName,
          imageId: recipe.coverImageId,
        });
        issues.push({
          id: `missing_cover_${recipe.id}`,
          severity: 'warning',
          entityType: 'image',
          entityId: recipe.coverImageId,
          recipeName: recipe.vietnameseName,
          message: `Ảnh bìa (${recipe.coverImageId}) của "${recipe.vietnameseName}" không còn trong IndexedDB.`,
        });
      }
    }

    for (const imgId of recipe.imageIds) {
      referencedImageIds.add(imgId);
      if (!imageMap.has(imgId)) {
        missingImageReferences.push({
          recipeId: recipe.id,
          recipeName: recipe.vietnameseName,
          imageId: imgId,
        });
        issues.push({
          id: `missing_gallery_${recipe.id}_${imgId}`,
          severity: 'warning',
          entityType: 'image',
          entityId: imgId,
          recipeName: recipe.vietnameseName,
          message: `Ảnh thư viện (${imgId}) của "${recipe.vietnameseName}" không tìm thấy trong IndexedDB.`,
        });
      }
    }

    // Check ingredients integrity
    const groupIds = new Set(recipe.ingredientGroups.map((g) => g.id));
    const seenIngIds = new Set<string>();
    const seenIngOrders = new Set<number>();

    for (const ing of recipe.ingredients) {
      if (!ing.id || seenIngIds.has(ing.id)) {
        issues.push({
          id: `bad_ing_id_${recipe.id}_${ing.id || 'missing'}`,
          severity: 'auto_fixable',
          entityType: 'ingredient',
          entityId: ing.id || 'missing',
          recipeName: recipe.vietnameseName,
          message: `Nguyên liệu trong "${recipe.vietnameseName}" thiếu hoặc trùng ID.`,
        });
      }
      if (ing.id) seenIngIds.add(ing.id);

      if (seenIngOrders.has(ing.order)) {
        issues.push({
          id: `dup_ing_order_${recipe.id}`,
          severity: 'auto_fixable',
          entityType: 'ingredient',
          entityId: ing.id,
          recipeName: recipe.vietnameseName,
          message: `Thứ tự nguyên liệu trong "${recipe.vietnameseName}" bị trùng.`,
        });
      }
      seenIngOrders.add(ing.order);

      if (ing.groupId && !groupIds.has(ing.groupId)) {
        issues.push({
          id: `orphan_ing_group_${recipe.id}_${ing.id}`,
          severity: 'auto_fixable',
          entityType: 'ingredient',
          entityId: ing.id,
          recipeName: recipe.vietnameseName,
          message: `Nguyên liệu "${ing.nameVi || ing.id}" trỏ tới nhóm không tồn tại.`,
        });
      }
    }

    // Check steps integrity
    const seenStepIds = new Set<string>();
    const seenStepOrders = new Set<number>();

    for (const step of recipe.steps) {
      if (!step.id || seenStepIds.has(step.id)) {
        issues.push({
          id: `bad_step_id_${recipe.id}_${step.id || 'missing'}`,
          severity: 'auto_fixable',
          entityType: 'step',
          entityId: step.id || 'missing',
          recipeName: recipe.vietnameseName,
          message: `Bước thực hiện trong "${recipe.vietnameseName}" thiếu hoặc trùng ID.`,
        });
      }
      if (step.id) seenStepIds.add(step.id);

      if (seenStepOrders.has(step.order)) {
        issues.push({
          id: `dup_step_order_${recipe.id}`,
          severity: 'auto_fixable',
          entityType: 'step',
          entityId: step.id,
          recipeName: recipe.vietnameseName,
          message: `Thứ tự bước thực hiện trong "${recipe.vietnameseName}" bị trùng.`,
        });
      }
      seenStepOrders.add(step.order);

      if (step.imageId) {
        referencedImageIds.add(step.imageId);
        if (!imageMap.has(step.imageId)) {
          missingImageReferences.push({
            recipeId: recipe.id,
            recipeName: recipe.vietnameseName,
            imageId: step.imageId,
          });
          issues.push({
            id: `missing_step_img_${recipe.id}_${step.id}`,
            severity: 'warning',
            entityType: 'image',
            entityId: step.imageId,
            recipeName: recipe.vietnameseName,
            message: `Ảnh minh họa bước ${step.order} của "${recipe.vietnameseName}" không còn trong IndexedDB.`,
          });
        }
      }
    }
  }

  // Track images referenced by Drafts so we NEVER treat draft images as orphans
  for (const draft of drafts) {
    if (!draft.id || !draft.data) {
      issues.push({
        id: `invalid_draft_${draft.id || 'unknown'}`,
        severity: 'warning',
        entityType: 'draft',
        entityId: draft.id || 'unknown',
        message: 'Phát hiện bản nháp thiếu cấu trúc dữ liệu.',
      });
      continue;
    }
    if (draft.data.coverImageId) referencedImageIds.add(draft.data.coverImageId);
    for (const imgId of draft.data.imageIds || []) {
      referencedImageIds.add(imgId);
    }
    for (const st of draft.data.steps || []) {
      if (st.imageId) referencedImageIds.add(st.imageId);
    }
  }

  // Detect orphaned images
  const orphanedImageIds: string[] = [];
  for (const img of images) {
    if (!referencedImageIds.has(img.id)) {
      orphanedImageIds.push(img.id);
      issues.push({
        id: `orphan_img_${img.id}`,
        severity: 'user_confirm',
        entityType: 'image',
        entityId: img.id,
        message: `Ảnh "${img.fileName || img.id}" (${Math.round(img.size / 1024)} KB) không còn được công thức hoặc bản nháp nào sử dụng.`,
      });
    }
  }

  return {
    scannedAt: new Date().toISOString(),
    recipeCount: recipes.length,
    imageCount: images.length,
    draftCount: drafts.length,
    issues,
    orphanedImageIds,
    missingImageReferences,
  };
}

export const integrityService = {
  async scanDatabase(): Promise<IntegrityReport> {
    const { recipes, images, drafts, categories } = await runReadTransaction(
      [STORES.RECIPES, STORES.RECIPE_IMAGES, STORES.DRAFTS, STORES.CATEGORIES],
      async (tx) => {
        const [recipesRes, imagesRes, draftsRes, catsRes] = await Promise.all([
          reqToPromise<Recipe[]>(tx.objectStore(STORES.RECIPES).getAll()),
          reqToPromise<RecipeImage[]>(tx.objectStore(STORES.RECIPE_IMAGES).getAll()),
          reqToPromise<Draft[]>(tx.objectStore(STORES.DRAFTS).getAll()),
          reqToPromise<SubCategory[]>(tx.objectStore(STORES.CATEGORIES).getAll()),
        ]);
        return {
          recipes: recipesRes,
          images: imagesRes,
          drafts: draftsRes,
          categories: catsRes,
        };
      }
    );

    return analyzeDataIntegrity({ recipes, images, drafts, categories });
  },

  /**
   * Repairs ONLY safe structural issues (order sequences, deduplicated imageIds,
   * broken groupId reset to null, trashed/deletedAt alignment) without ever altering
   * user text, quantities, or deleting recipes/images.
   */
  async applySafeAutoFixes(): Promise<number> {
    const recipes = await runReadTransaction(STORES.RECIPES, (tx) =>
      reqToPromise<Recipe[]>(tx.objectStore(STORES.RECIPES).getAll())
    );

    const updatedRecipes: Recipe[] = [];
    for (const recipe of recipes) {
      let modified = false;
      const now = new Date().toISOString();

      let createdAt = recipe.createdAt;
      let updatedAt = recipe.updatedAt;
      if (Number.isNaN(Date.parse(createdAt))) {
        createdAt = now;
        modified = true;
      }
      if (Number.isNaN(Date.parse(updatedAt))) {
        updatedAt = createdAt;
        modified = true;
      }

      let deletedAt = recipe.deletedAt;
      if (recipe.status === 'trashed' && !deletedAt) {
        deletedAt = updatedAt;
        modified = true;
      } else if (recipe.status === 'active' && deletedAt !== null) {
        deletedAt = null;
        modified = true;
      }

      const dedupImageIds = Array.from(new Set(recipe.imageIds));
      if (dedupImageIds.length !== recipe.imageIds.length) {
        modified = true;
      }

      const groupIds = new Set(recipe.ingredientGroups.map((g) => g.id));
      const fixedIngredients = recipe.ingredients.map((ing, idx) => {
        const nextOrder = idx + 1;
        const nextGroupId = ing.groupId && groupIds.has(ing.groupId) ? ing.groupId : null;
        if (ing.order !== nextOrder || ing.groupId !== nextGroupId) {
          modified = true;
          return { ...ing, order: nextOrder, groupId: nextGroupId };
        }
        return ing;
      });

      const fixedSteps = recipe.steps.map((st, idx) => {
        const nextOrder = idx + 1;
        if (st.order !== nextOrder) {
          modified = true;
          return { ...st, order: nextOrder };
        }
        return st;
      });

      if (modified) {
        updatedRecipes.push({
          ...recipe,
          createdAt,
          updatedAt,
          deletedAt,
          imageIds: dedupImageIds,
          ingredients: fixedIngredients,
          steps: fixedSteps,
        });
      }
    }

    if (updatedRecipes.length > 0) {
      await runWriteTransaction(STORES.RECIPES, (tx) => {
        const store = tx.objectStore(STORES.RECIPES);
        for (const r of updatedRecipes) {
          store.put(r);
        }
      });
    }

    return updatedRecipes.length;
  },

  /**
   * Deletes ONLY images explicitly confirmed by user that are still unreferenced
   * by any recipe or draft at transaction time.
   */
  async deleteOrphanedImagesConfirmed(candidateIds: string[]): Promise<number> {
    if (candidateIds.length === 0) return 0;

    const report = await this.scanDatabase();
    const confirmedStillOrphaned = candidateIds.filter((id) =>
      report.orphanedImageIds.includes(id)
    );

    if (confirmedStillOrphaned.length === 0) return 0;

    await runWriteTransaction(STORES.RECIPE_IMAGES, (tx) => {
      const store = tx.objectStore(STORES.RECIPE_IMAGES);
      for (const id of confirmedStillOrphaned) {
        store.delete(id);
      }
    });

    return confirmedStillOrphaned.length;
  },
};
