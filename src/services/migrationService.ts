import { reqToPromise, runReadTransaction, runWriteTransaction, STORES } from '../db/indexedDb';
import {
  Draft,
  Ingredient,
  IngredientRole,
  Provenance,
  Recipe,
  ReviewStatus,
  SCHEMA_VERSION,
  Step,
} from '../types/recipe';
import { generateId } from '../utils/id';

export interface MigrationReport {
  checkedRecipes: number;
  migratedRecipes: number;
  checkedDrafts: number;
  migratedDrafts: number;
  warnings: string[];
}

function isValidIso(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !Number.isNaN(Date.parse(value));
}

const VALID_INGREDIENT_ROLES = new Set<IngredientRole>([
  'main',
  'secondary',
  'seasoning',
  'liquid',
]);

function normalizeIngredient(raw: Partial<Ingredient>, index: number): {
  value: Ingredient;
  changed: boolean;
} {
  let changed = false;
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id : generateId('ing');
  if (id !== raw.id) changed = true;

  const order = typeof raw.order === 'number' && Number.isFinite(raw.order) ? raw.order : index + 1;
  if (order !== raw.order) changed = true;

  const provenance: Provenance = raw.provenance || 'user_entered';
  if (!raw.provenance) changed = true;

  const normalized: Ingredient = {
    id,
    nameVi: typeof raw.nameVi === 'string' ? raw.nameVi : '',
    originalName: typeof raw.originalName === 'string' ? raw.originalName : '',
    nameCs: typeof raw.nameCs === 'string' ? raw.nameCs : '',
    // Never coerce missing quantity to 0; preserve exact string representation
    quantity: typeof raw.quantity === 'string' ? raw.quantity : raw.quantity != null ? String(raw.quantity) : '',
    unit: typeof raw.unit === 'string' ? raw.unit : '',
    preparationNote: typeof raw.preparationNote === 'string' ? raw.preparationNote : '',
    groupId: typeof raw.groupId === 'string' ? raw.groupId : null,
    optional: Boolean(raw.optional),
    translationStatus: raw.translationStatus || 'untranslated',
    provenance,
    userEdited: typeof raw.userEdited === 'boolean' ? raw.userEdited : provenance === 'user_entered',
    order,
  };

  if (raw.role && VALID_INGREDIENT_ROLES.has(raw.role)) {
    normalized.role = raw.role;
  }
  if (typeof raw.includeInMainTotal === 'boolean') {
    normalized.includeInMainTotal = raw.includeInMainTotal;
  }
  if (typeof raw.excludedFromScaling === 'boolean') {
    normalized.excludedFromScaling = raw.excludedFromScaling;
  }

  if (
    raw.nameVi !== normalized.nameVi ||
    raw.quantity !== normalized.quantity ||
    raw.translationStatus !== normalized.translationStatus ||
    raw.userEdited !== normalized.userEdited
  ) {
    changed = true;
  }

  return { value: normalized, changed };
}

function normalizeStep(raw: Partial<Step>, index: number): {
  value: Step;
  changed: boolean;
} {
  let changed = false;
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id : generateId('step');
  if (id !== raw.id) changed = true;

  const order = typeof raw.order === 'number' && Number.isFinite(raw.order) ? raw.order : index + 1;
  if (order !== raw.order) changed = true;

  const provenance: Provenance = raw.provenance || 'user_entered';
  if (!raw.provenance) changed = true;

  const normalized: Step = {
    id,
    title: typeof raw.title === 'string' ? raw.title : '',
    description: typeof raw.description === 'string' ? raw.description : '',
    duration: typeof raw.duration === 'number' && Number.isFinite(raw.duration) ? raw.duration : null,
    temperature:
      typeof raw.temperature === 'number' && Number.isFinite(raw.temperature)
        ? raw.temperature
        : null,
    temperatureUnit: raw.temperatureUnit === 'F' ? 'F' : 'C',
    imageId: typeof raw.imageId === 'string' ? raw.imageId : null,
    note: typeof raw.note === 'string' ? raw.note : '',
    order,
    provenance,
    userEdited: typeof raw.userEdited === 'boolean' ? raw.userEdited : provenance === 'user_entered',
  };

  if (
    raw.title !== normalized.title ||
    raw.description !== normalized.description ||
    raw.temperatureUnit !== normalized.temperatureUnit ||
    raw.userEdited !== normalized.userEdited
  ) {
    changed = true;
  }

  return { value: normalized, changed };
}

export function normalizeRecipeRecord(raw: Recipe): {
  recipe: Recipe;
  changed: boolean;
} {
  let changed = false;

  const now = new Date().toISOString();
  const createdAt = isValidIso(raw.createdAt) ? raw.createdAt : now;
  const updatedAt = isValidIso(raw.updatedAt) ? raw.updatedAt : createdAt;
  if (createdAt !== raw.createdAt || updatedAt !== raw.updatedAt) changed = true;

  const status = raw.status === 'trashed' ? 'trashed' : 'active';
  const deletedAt =
    status === 'trashed'
      ? isValidIso(raw.deletedAt)
        ? raw.deletedAt
        : updatedAt
      : null;
  if (status !== raw.status || deletedAt !== raw.deletedAt) changed = true;

  const rawIngredients = Array.isArray(raw.ingredients) ? raw.ingredients : [];
  const ingredients = rawIngredients.map((ing, idx) => {
    const res = normalizeIngredient(ing, idx);
    if (res.changed) changed = true;
    return res.value;
  });

  const rawSteps = Array.isArray(raw.steps) ? raw.steps : [];
  const steps = rawSteps.map((st, idx) => {
    const res = normalizeStep(st, idx);
    if (res.changed) changed = true;
    return res.value;
  });

  const imageIds = Array.isArray(raw.imageIds)
    ? Array.from(new Set(raw.imageIds.filter((id): id is string => typeof id === 'string')))
    : [];
  if (!Array.isArray(raw.imageIds) || imageIds.length !== raw.imageIds.length) {
    changed = true;
  }

  const ingredientGroups = Array.isArray(raw.ingredientGroups) ? raw.ingredientGroups : [];
  if (!Array.isArray(raw.ingredientGroups)) changed = true;

  const provenance: Provenance = raw.provenance || 'user_entered';
  const reviewStatus: ReviewStatus = raw.reviewStatus || 'saved';
  if (!raw.provenance || !raw.reviewStatus) changed = true;

  const schemaVersion =
    typeof raw.schemaVersion === 'number' && raw.schemaVersion >= 1
      ? raw.schemaVersion
      : SCHEMA_VERSION;
  if (schemaVersion !== raw.schemaVersion) changed = true;

  const totalTimeManual = Boolean(raw.totalTimeManual);
  if (typeof raw.totalTimeManual !== 'boolean') changed = true;

  const fieldProvenance = raw.fieldProvenance ? { ...raw.fieldProvenance } : {};
  if (!raw.fieldProvenance) changed = true;

  const normalized: Recipe = {
    ...raw,
    schemaVersion,
    vietnameseName: typeof raw.vietnameseName === 'string' ? raw.vietnameseName : '',
    originalName: typeof raw.originalName === 'string' ? raw.originalName : '',
    description: typeof raw.description === 'string' ? raw.description : '',
    coverImageId: typeof raw.coverImageId === 'string' ? raw.coverImageId : null,
    imageIds,
    preparationTime:
      typeof raw.preparationTime === 'number' && Number.isFinite(raw.preparationTime)
        ? raw.preparationTime
        : null,
    cookingTime:
      typeof raw.cookingTime === 'number' && Number.isFinite(raw.cookingTime)
        ? raw.cookingTime
        : null,
    totalTime:
      typeof raw.totalTime === 'number' && Number.isFinite(raw.totalTime)
        ? raw.totalTime
        : null,
    totalTimeManual,
    ingredientGroups,
    ingredients,
    steps,
    tips: typeof raw.tips === 'string' ? raw.tips : '',
    cookingNotes: typeof raw.cookingNotes === 'string' ? raw.cookingNotes : '',
    personalNotes: typeof raw.personalNotes === 'string' ? raw.personalNotes : '',
    source: raw.source || {
      sourceUrl: '',
      sourceType: 'manual',
      sourceLanguage: 'vi',
      originalTitle: '',
      originalAuthor: '',
      importDate: null,
    },
    favorite: Boolean(raw.favorite),
    status,
    createdAt,
    updatedAt,
    deletedAt,
    provenance,
    reviewStatus,
    fieldProvenance,
  };

  return { recipe: normalized, changed };
}

export function normalizeDraftRecord(raw: Draft): {
  draft: Draft;
  changed: boolean;
} {
  let changed = false;
  const now = new Date().toISOString();
  const createdAt = isValidIso(raw.createdAt) ? raw.createdAt : now;
  const updatedAt = isValidIso(raw.updatedAt) ? raw.updatedAt : createdAt;
  const lastSavedAt = isValidIso(raw.lastSavedAt) ? raw.lastSavedAt : updatedAt;

  if (
    createdAt !== raw.createdAt ||
    updatedAt !== raw.updatedAt ||
    lastSavedAt !== raw.lastSavedAt
  ) {
    changed = true;
  }

  const rawData = raw.data;
  const ingredients = Array.isArray(rawData?.ingredients)
    ? rawData.ingredients.map((ing, idx) => {
        const res = normalizeIngredient(ing, idx);
        if (res.changed) changed = true;
        return res.value;
      })
    : [];

  const steps = Array.isArray(rawData?.steps)
    ? rawData.steps.map((st, idx) => {
        const res = normalizeStep(st, idx);
        if (res.changed) changed = true;
        return res.value;
      })
    : [];

  const fieldProvenance = rawData?.fieldProvenance ? { ...rawData.fieldProvenance } : {};
  if (!rawData?.fieldProvenance) changed = true;

  const normalized: Draft = {
    ...raw,
    createdAt,
    updatedAt,
    lastSavedAt,
    data: {
      ...rawData,
      ingredients,
      steps,
      ingredientGroups: Array.isArray(rawData?.ingredientGroups)
        ? rawData.ingredientGroups
        : [],
      imageIds: Array.isArray(rawData?.imageIds) ? rawData.imageIds : [],
      fieldProvenance,
    },
  };

  return { draft: normalized, changed };
}

export const migrationService = {
  /**
   * Safely normalizes/migrates existing Phase 1 records in IndexedDB without resetting
   * the database or overwriting user values. Snapshots records before committing.
   */
  async runSafeDataMigration(): Promise<MigrationReport> {
    const warnings: string[] = [];

    const { rawRecipes, rawDrafts } = await runReadTransaction(
      [STORES.RECIPES, STORES.DRAFTS],
      async (tx) => {
        const recipes = await reqToPromise<Recipe[]>(tx.objectStore(STORES.RECIPES).getAll());
        const drafts = await reqToPromise<Draft[]>(tx.objectStore(STORES.DRAFTS).getAll());
        return { rawRecipes: recipes, rawDrafts: drafts };
      }
    );

    const recipesToUpdate: Recipe[] = [];
    for (const raw of rawRecipes) {
      if (!raw || typeof raw.id !== 'string' || !raw.id.trim()) {
        warnings.push('Phát hiện công thức thiếu ID hợp lệ; bỏ qua migration để bảo toàn dữ liệu gốc.');
        continue;
      }
      const { recipe, changed } = normalizeRecipeRecord(raw);
      if (changed) {
        recipesToUpdate.push(recipe);
      }
    }

    const draftsToUpdate: Draft[] = [];
    for (const raw of rawDrafts) {
      if (!raw || typeof raw.id !== 'string' || !raw.id.trim() || !raw.data) {
        warnings.push('Phát hiện bản nháp không hợp lệ; giữ nguyên để người dùng kiểm tra.');
        continue;
      }
      const { draft, changed } = normalizeDraftRecord(raw);
      if (changed) {
        draftsToUpdate.push(draft);
      }
    }

    if (recipesToUpdate.length > 0 || draftsToUpdate.length > 0) {
      // Single atomic transaction for all migrated records; IndexedDB aborts atomically on error
      await runWriteTransaction([STORES.RECIPES, STORES.DRAFTS], (tx) => {
        const recipeStore = tx.objectStore(STORES.RECIPES);
        for (const r of recipesToUpdate) {
          recipeStore.put(r);
        }
        const draftStore = tx.objectStore(STORES.DRAFTS);
        for (const d of draftsToUpdate) {
          draftStore.put(d);
        }
      });
    }

    return {
      checkedRecipes: rawRecipes.length,
      migratedRecipes: recipesToUpdate.length,
      checkedDrafts: rawDrafts.length,
      migratedDrafts: draftsToUpdate.length,
      warnings,
    };
  },
};
