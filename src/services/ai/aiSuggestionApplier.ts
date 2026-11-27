import {
  FieldProvenanceEntry,
  MainCategory,
  Provenance,
  RecipeFormData,
  RecipeTrackedField,
  SubCategory,
} from '../../types/recipe';

export interface AcceptedCleanupPatch {
  vietnameseName?: { value: string; userEditedInReview: boolean };
  originalName?: { value: string; userEditedInReview: boolean };
  description?: { value: string; userEditedInReview: boolean };
  tips?: { value: string; userEditedInReview: boolean };
  ingredients?: Record<
    string,
    { nameVi?: string; preparationNote?: string; userEditedInReview: boolean }
  >;
  steps?: Record<
    string,
    { title?: string; description?: string; note?: string; userEditedInReview: boolean }
  >;
}

export interface AcceptedTranslationItem {
  ingredientId: string;
  applyNameVi: boolean;
  nameVi: string;
  applyNameCs: boolean;
  nameCs: string;
  userEditedInReview: boolean;
}

export interface AcceptedNormalizationItem {
  ingredientId: string;
  suggestedNameVi: string;
  userEditedInReview: boolean;
}

export interface AcceptedCategoryPatch {
  mainCategory: MainCategory;
  subCategoryId: string;
}

export interface AcceptedCzechGuideItem {
  ingredientId: string;
  nameCs: string;
  userEditedInReview: boolean;
}

function setAiFieldProvenance(
  current: Partial<Record<RecipeTrackedField, FieldProvenanceEntry>> | undefined,
  field: RecipeTrackedField,
  provenance: Provenance,
  userEdited: boolean
): Partial<Record<RecipeTrackedField, FieldProvenanceEntry>> {
  return {
    ...(current || {}),
    [field]: {
      provenance,
      userEdited,
      updatedAt: new Date().toISOString(),
    },
  };
}

/**
 * Checks whether a tracked field was entered or manually edited by the user
 * so AI review UI can warn on conflict and never auto-select overwriting it.
 */
export function isFieldUserProtected(
  formData: RecipeFormData,
  field: RecipeTrackedField,
  currentValue: string
): boolean {
  if (!currentValue.trim()) return false;
  const entry = formData.fieldProvenance?.[field];
  if (entry) {
    return (
      entry.userEdited ||
      entry.provenance === 'user_entered' ||
      entry.provenance === 'manually_corrected'
    );
  }
  return (
    formData.provenance === 'user_entered' ||
    formData.provenance === 'manually_corrected'
  );
}

/**
 * Applies ONLY explicitly confirmed cleanup edits to RecipeFormData.
 * Never alters quantities, units, originalName of ingredients, or personalNotes.
 */
export function applyAcceptedCleanup(
  prev: RecipeFormData,
  patch: AcceptedCleanupPatch
): RecipeFormData {
  let fp = { ...(prev.fieldProvenance || {}) };
  let next = { ...prev };

  if (patch.vietnameseName) {
    const prov: Provenance = patch.vietnameseName.userEditedInReview
      ? 'manually_corrected'
      : 'ai_suggested';
    next.vietnameseName = patch.vietnameseName.value;
    fp = setAiFieldProvenance(fp, 'vietnameseName', prov, patch.vietnameseName.userEditedInReview);
  }

  if (patch.originalName) {
    const prov: Provenance = patch.originalName.userEditedInReview
      ? 'manually_corrected'
      : 'ai_suggested';
    next.originalName = patch.originalName.value;
    fp = setAiFieldProvenance(fp, 'originalName', prov, patch.originalName.userEditedInReview);
  }

  if (patch.description) {
    const prov: Provenance = patch.description.userEditedInReview
      ? 'manually_corrected'
      : 'ai_suggested';
    next.description = patch.description.value;
    fp = setAiFieldProvenance(fp, 'description', prov, patch.description.userEditedInReview);
  }

  if (patch.tips) {
    const prov: Provenance = patch.tips.userEditedInReview
      ? 'manually_corrected'
      : 'ai_suggested';
    next.tips = patch.tips.value;
    fp = setAiFieldProvenance(fp, 'tips', prov, patch.tips.userEditedInReview);
  }

  if (patch.ingredients && Object.keys(patch.ingredients).length > 0) {
    next.ingredients = prev.ingredients.map((ing) => {
      const p = patch.ingredients?.[ing.id];
      if (!p) return ing;
      return {
        ...ing,
        // Strictly preserve originalName, quantity, unit, id, groupId, order
        nameVi: p.nameVi !== undefined ? p.nameVi : ing.nameVi,
        preparationNote:
          p.preparationNote !== undefined ? p.preparationNote : ing.preparationNote,
        provenance: p.userEditedInReview ? 'manually_corrected' : 'ai_suggested',
        userEdited: p.userEditedInReview,
      };
    });
    fp = setAiFieldProvenance(fp, 'ingredients', 'ai_suggested', false);
  }

  if (patch.steps && Object.keys(patch.steps).length > 0) {
    next.steps = prev.steps.map((st) => {
      const p = patch.steps?.[st.id];
      if (!p) return st;
      return {
        ...st,
        title: p.title !== undefined ? p.title : st.title,
        description: p.description !== undefined ? p.description : st.description,
        note: p.note !== undefined ? p.note : st.note,
        provenance: p.userEditedInReview ? 'manually_corrected' : 'ai_suggested',
        userEdited: p.userEditedInReview,
      };
    });
    fp = setAiFieldProvenance(fp, 'steps', 'ai_suggested', false);
  }

  next.fieldProvenance = fp;
  return next;
}

/**
 * Applies explicitly accepted translations without EVER changing quantity, unit, or originalName.
 */
export function applyAcceptedTranslations(
  prev: RecipeFormData,
  accepted: AcceptedTranslationItem[]
): RecipeFormData {
  if (accepted.length === 0) return prev;
  const map = new Map(accepted.map((item) => [item.ingredientId, item]));

  const ingredients = prev.ingredients.map((ing) => {
    const item = map.get(ing.id);
    if (!item) return ing;
    const prov: Provenance = item.userEditedInReview
      ? 'manually_corrected'
      : 'ai_translated';

    return {
      ...ing,
      // Strictly preserve originalName, quantity, unit
      nameVi: item.applyNameVi ? item.nameVi : ing.nameVi,
      nameCs: item.applyNameCs ? item.nameCs : ing.nameCs,
      translationStatus: item.userEditedInReview
        ? ('user_edited' as const)
        : ('ai_translated' as const),
      provenance: prov,
      userEdited: item.userEditedInReview,
    };
  });

  return {
    ...prev,
    ingredients,
    fieldProvenance: setAiFieldProvenance(prev.fieldProvenance, 'ingredients', 'ai_translated', false),
  };
}

/**
 * Applies accepted Vietnamese ingredient name normalization while preserving originalName, quantity, unit.
 */
export function applyAcceptedNormalizations(
  prev: RecipeFormData,
  accepted: AcceptedNormalizationItem[]
): RecipeFormData {
  if (accepted.length === 0) return prev;
  const map = new Map(accepted.map((item) => [item.ingredientId, item]));

  const ingredients = prev.ingredients.map((ing) => {
    const item = map.get(ing.id);
    if (!item) return ing;
    return {
      ...ing,
      // Preserve originalName if it wasn't set yet, so user never loses prior name
      originalName: ing.originalName || ing.nameVi,
      nameVi: item.suggestedNameVi,
      provenance: item.userEditedInReview ? ('manually_corrected' as const) : ('ai_suggested' as const),
      userEdited: item.userEditedInReview,
    };
  });

  return {
    ...prev,
    ingredients,
    fieldProvenance: setAiFieldProvenance(prev.fieldProvenance, 'ingredients', 'ai_suggested', false),
  };
}

/**
 * Applies accepted category suggestion ONLY if the target subCategory exists in the app's categories.
 */
export function applyAcceptedCategory(
  prev: RecipeFormData,
  patch: AcceptedCategoryPatch,
  categories: SubCategory[]
): RecipeFormData {
  const valid = categories.find(
    (c) => c.id === patch.subCategoryId && c.mainCategory === patch.mainCategory
  );
  if (!valid) return prev;

  let fp = setAiFieldProvenance(prev.fieldProvenance, 'mainCategory', 'ai_suggested', false);
  fp = setAiFieldProvenance(fp, 'subCategoryId', 'ai_suggested', false);

  return {
    ...prev,
    mainCategory: valid.mainCategory,
    subCategoryId: valid.id,
    fieldProvenance: fp,
  };
}

/**
 * Applies accepted Czech search/ingredient naming assistance to nameCs only.
 */
export function applyAcceptedCzechGuides(
  prev: RecipeFormData,
  accepted: AcceptedCzechGuideItem[]
): RecipeFormData {
  if (accepted.length === 0) return prev;
  const map = new Map(accepted.map((item) => [item.ingredientId, item]));

  const ingredients = prev.ingredients.map((ing) => {
    const item = map.get(ing.id);
    if (!item || !item.nameCs.trim()) return ing;
    return {
      ...ing,
      nameCs: item.nameCs.trim(),
      translationStatus: item.userEditedInReview
        ? ('user_edited' as const)
        : ('ai_translated' as const),
      provenance: item.userEditedInReview
        ? ('manually_corrected' as const)
        : ('ai_translated' as const),
      userEdited: item.userEditedInReview,
    };
  });

  return {
    ...prev,
    ingredients,
    fieldProvenance: setAiFieldProvenance(prev.fieldProvenance, 'ingredients', 'ai_translated', false),
  };
}
