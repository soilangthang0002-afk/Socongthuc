import { RecipeExtractionResult } from '../../types/ai';
import {
  ExtractedJsonLdRecipe,
  ImportReviewSelection,
  WebpageExtractionResult,
} from '../../types/import';
import {
  Ingredient,
  IngredientGroup,
  MainCategory,
  Provenance,
  RecipeFormData,
  RecipeTrackedField,
  Step,
  SubCategory,
  YieldType,
} from '../../types/recipe';
import { generateId } from '../../utils/id';
import { recipeService } from '../recipeService';
import { expandUnicodeFractions } from '../scaling/fractionUtils';
import { parseSingleQuantityToken } from '../scaling/quantityParser';
import { lookupUnit } from '../scaling/unitRegistry';
import {
  importRecipeUrlFromWorker,
  WorkerImportApiError,
  WorkerImportApiResponse,
} from './workerRecipeClient';

const MAX_URL_LENGTH = 2048;

export interface UrlValidationClientResult {
  valid: boolean;
  normalizedUrl: string;
  error?: string;
}

export function validateUrlClient(rawInput: string): UrlValidationClientResult {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { valid: false, normalizedUrl: '', error: 'Vui lòng nhập đường dẫn URL công thức.' };
  }
  if (trimmed.length > MAX_URL_LENGTH) {
    return { valid: false, normalizedUrl: '', error: 'Đường dẫn URL quá dài.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      normalizedUrl: '',
      error: 'Đường dẫn URL không đúng định dạng (cần bắt đầu bằng https:// hoặc http://).',
    };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      valid: false,
      normalizedUrl: '',
      error: 'Chỉ hỗ trợ giao thức http:// hoặc https://.',
    };
  }
  if (parsed.username || parsed.password) {
    return {
      valid: false,
      normalizedUrl: '',
      error: 'URL không được chứa thông tin đăng nhập nhúng.',
    };
  }
  parsed.hash = '';
  return { valid: true, normalizedUrl: parsed.toString() };
}

export type FetchUrlApiResponse = WorkerImportApiResponse;
export type FetchUrlApiError = WorkerImportApiError;

export async function fetchWebpageForImport(
  url: string,
  signal?: AbortSignal
): Promise<FetchUrlApiResponse> {
  return importRecipeUrlFromWorker(url, signal);
}

export async function downloadVerifiedImageBlob(
  imageUrl: string,
  signal?: AbortSignal
): Promise<{ blob: Blob; mimeType: string }> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('Thiết bị đang ngoại tuyến nên không thể tải ảnh.');
  }

  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 25_000);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const res = await fetch('/api/import/fetch-image', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: imageUrl }),
      signal: controller.signal,
    });

    if (!res.ok) {
      if (res.status === 404 || res.status === 405 || res.status === 501) {
        throw new Error(
          'Tải trực tiếp tệp ảnh từ URL ngoài chưa khả dụng trên phiên bản web tĩnh. Bạn vẫn có thể lưu công thức và thêm ảnh từ thiết bị.'
        );
      }
      const json = (await res.json().catch(() => null)) as
        | { error?: { message?: string } }
        | null;
      throw new Error(json?.error?.message || 'Không thể tải ảnh từ URL này.');
    }

    const contentType = (res.headers.get('Content-Type') || '').toLowerCase();
    if (contentType.includes('text/html')) {
      throw new Error(
        'Tải trực tiếp tệp ảnh từ URL ngoài chưa khả dụng trên phiên bản web tĩnh. Bạn vẫn có thể thêm ảnh trực tiếp từ thiết bị.'
      );
    }

    const blob = await res.blob();
    return {
      blob,
      mimeType: blob.type || contentType || 'image/jpeg',
    };
  } catch (err) {
    if (signal?.aborted) {
      throw new Error('Đã hủy tải ảnh.');
    }
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Quá thời gian chờ khi tải ảnh từ URL.');
    }
    throw err instanceof Error ? err : new Error('Không thể tải ảnh từ URL này.');
  } finally {
    window.clearTimeout(timeout);
    signal?.removeEventListener('abort', onAbort);
  }
}

function inferYieldType(unit: string, mainCategory: MainCategory): YieldType {
  const lower = unit.toLowerCase();
  if (lower === 'g' || lower === 'kg') return 'weight';
  if (lower === 'ml' || lower === 'l' || lower === 'lít') return 'volume';
  if (lower === 'servings' || lower.includes('người') || lower.includes('phần')) {
    return 'servings';
  }
  return mainCategory === 'food' ? 'servings' : 'volume';
}

export function createDefaultReviewSelection(
  extracted: RecipeExtractionResult['recipe']
): ImportReviewSelection {
  const acceptedIngredientIndices: Record<number, boolean> = {};
  const acceptedStepIndices: Record<number, boolean> = {};
  (extracted?.ingredients || []).forEach((_, idx) => {
    acceptedIngredientIndices[idx] = true;
  });
  (extracted?.steps || []).forEach((_, idx) => {
    acceptedStepIndices[idx] = true;
  });
  return {
    acceptNameAndDescription: true,
    acceptCategory: true,
    acceptYield: true,
    acceptTimings: true,
    acceptTipsAndNotes: true,
    acceptedIngredientIndices,
    acceptedStepIndices,
  };
}

export function buildFormDataFromExtraction(
  extracted: NonNullable<RecipeExtractionResult['recipe']>,
  meta: {
    sourceType: 'url' | 'text';
    sourceUrl: string;
    pageTitle?: string;
    author?: string;
    imageIds?: string[];
    coverImageId?: string | null;
    extractionMode?: 'ai' | 'json_ld';
  },
  categories: SubCategory[],
  selection?: ImportReviewSelection
): Partial<RecipeFormData> {
  const now = new Date().toISOString();
  const baseProvenance: Provenance =
    meta.sourceType === 'url' ? 'imported_from_url' : 'imported_from_text';
  const itemProvenance: Provenance =
    meta.extractionMode === 'json_ld' ? 'imported_from_url' : 'ai_generated';

  const sel = selection || createDefaultReviewSelection(extracted);
  const mainCategory: MainCategory = sel.acceptCategory ? extracted.mainCategory : 'food';

  const validSubCategory = categories.find(
    (c) =>
      c.id === extracted.subCategoryId &&
      c.mainCategory === mainCategory &&
      !c.isHidden
  );
  const subCategoryId =
    sel.acceptCategory && validSubCategory
      ? validSubCategory.id
      : recipeService.getDefaultSubCategoryId(mainCategory, categories);

  // Create groups with stable generated IDs
  const groupKeyToId = new Map<string, string>();
  const ingredientGroups: IngredientGroup[] = [];
  extracted.ingredientGroups.forEach((g, idx) => {
    const id = generateId('grp');
    groupKeyToId.set(g.key, id);
    ingredientGroups.push({
      id,
      name: g.name,
      order: idx + 1,
    });
  });

  const ingredients: Ingredient[] = [];
  extracted.ingredients.forEach((item, idx) => {
    if (!sel.acceptedIngredientIndices[idx]) return;
    const isCzechSource =
      extracted.sourceLanguage.toLowerCase().startsWith('cs') ||
      extracted.sourceLanguage.toLowerCase().includes('czech');
    const hasTranslation =
      Boolean(item.nameVi && item.originalName && item.nameVi !== item.originalName);

    const prepNoteParts = [item.preparationNote.trim()].filter(Boolean);
    if (item.isApproximateTranslation && item.uncertaintyReason) {
      prepNoteParts.push(`(Dịch gần đúng: ${item.uncertaintyReason})`);
    } else if (item.isApproximateTranslation) {
      prepNoteParts.push('(Dịch gần đúng)');
    }

    ingredients.push({
      id: generateId('ing'),
      nameVi: item.nameVi || item.originalName,
      originalName: item.originalName || item.nameVi,
      nameCs: item.nameCs || (isCzechSource ? item.originalName : ''),
      quantity: item.quantity,
      unit: item.unit,
      preparationNote: prepNoteParts.join(' '),
      groupId: item.groupKey ? (groupKeyToId.get(item.groupKey) ?? null) : null,
      optional: item.optional,
      translationStatus:
        hasTranslation || item.isApproximateTranslation
          ? 'ai_translated'
          : 'untranslated',
      provenance: itemProvenance,
      userEdited: false,
      order: ingredients.length + 1,
    });
  });

  const usedGroupIds = new Set(ingredients.map((i) => i.groupId).filter(Boolean));
  const cleanedGroups = ingredientGroups.filter((g) => usedGroupIds.has(g.id));

  const steps: Step[] = [];
  extracted.steps.forEach((st, idx) => {
    if (!sel.acceptedStepIndices[idx]) return;
    steps.push({
      id: generateId('step'),
      title: st.title,
      description: st.description,
      duration: st.duration,
      temperature: st.temperature,
      temperatureUnit: st.temperatureUnit || 'C',
      imageId: null,
      note: st.note,
      order: steps.length + 1,
      provenance: itemProvenance,
      userEdited: false,
    });
  });

  const yieldObj =
    sel.acceptYield && (extracted.yieldValue !== null || extracted.yieldLabel.trim())
      ? {
          value: extracted.yieldValue,
          unit:
            extracted.yieldUnit ||
            (mainCategory === 'food' ? 'servings' : 'ml'),
          label:
            extracted.yieldLabel.trim() ||
            (extracted.yieldValue !== null
              ? `${extracted.yieldValue} ${
                  extracted.yieldUnit === 'servings' ? 'người ăn' : extracted.yieldUnit
                }`.trim()
              : ''),
          type: inferYieldType(extracted.yieldUnit, mainCategory),
        }
      : null;

  const prepTime = sel.acceptTimings ? extracted.preparationTime : null;
  const cookTime = sel.acceptTimings ? extracted.cookingTime : null;
  const totalTime = sel.acceptTimings ? extracted.totalTime : null;
  const totalTimeManual =
    totalTime !== null &&
    totalTime !== ((prepTime ?? 0) + (cookTime ?? 0) || null);

  const imageIds = meta.imageIds || [];
  const coverImageId = meta.coverImageId ?? imageIds[0] ?? null;

  const makeEntry = (prov: Provenance) => ({
    provenance: prov,
    userEdited: false,
    updatedAt: now,
  });

  const fieldProvenance: Partial<
    Record<RecipeTrackedField, { provenance: Provenance; userEdited: boolean; updatedAt: string }>
  > = {
    mainCategory: makeEntry(
      meta.extractionMode === 'json_ld'
        ? baseProvenance
        : sel.acceptCategory
          ? 'ai_suggested'
          : baseProvenance
    ),
    subCategoryId: makeEntry(
      meta.extractionMode === 'json_ld'
        ? baseProvenance
        : sel.acceptCategory
          ? 'ai_suggested'
          : baseProvenance
    ),
    vietnameseName: makeEntry(itemProvenance),
    originalName: makeEntry(baseProvenance),
    description: makeEntry(itemProvenance),
    yield: makeEntry(itemProvenance),
    preparationTime: makeEntry(baseProvenance),
    cookingTime: makeEntry(baseProvenance),
    totalTime: makeEntry(baseProvenance),
    ingredients: makeEntry(itemProvenance),
    steps: makeEntry(itemProvenance),
    tips: makeEntry(itemProvenance),
    cookingNotes: makeEntry(itemProvenance),
    source: makeEntry(baseProvenance),
  };

  return {
    mainCategory,
    subCategoryId,
    vietnameseName: sel.acceptNameAndDescription
      ? extracted.vietnameseName || extracted.originalName || meta.pageTitle || ''
      : '',
    originalName: sel.acceptNameAndDescription ? extracted.originalName : '',
    description: sel.acceptNameAndDescription ? extracted.description : '',
    imageIds,
    coverImageId,
    yield: yieldObj,
    preparationTime: prepTime,
    cookingTime: cookTime,
    totalTime,
    totalTimeManual,
    ingredientGroups: cleanedGroups,
    ingredients,
    steps,
    tips: sel.acceptTipsAndNotes ? extracted.tips : '',
    cookingNotes: sel.acceptTipsAndNotes ? extracted.cookingNotes : '',
    // NEVER generate personalNotes from imported web sources or AI
    personalNotes: '',
    source: {
      sourceUrl: meta.sourceUrl,
      sourceType: meta.sourceType,
      sourceLanguage: extracted.sourceLanguage || '',
      originalTitle: extracted.originalTitle || meta.pageTitle || extracted.originalName || '',
      originalAuthor: extracted.sourceAuthor || meta.author || '',
      importDate: now,
    },
    provenance: baseProvenance,
    reviewStatus: 'pending_review',
    fieldProvenance,
  };
}

/**
 * Deterministic non-AI structured fallback from Schema.org JSON-LD Recipe
 * when Gemini is unavailable or not configured.
 */
export function buildFallbackFormDataFromJsonLd(
  jsonLd: ExtractedJsonLdRecipe,
  meta: {
    sourceUrl: string;
    pageTitle?: string;
    htmlLang?: string;
    imageIds?: string[];
    coverImageId?: string | null;
  },
  categories: SubCategory[]
): Partial<RecipeFormData> {
  const now = new Date().toISOString();
  const mainCategory: MainCategory = 'food';
  const subCategoryId = recipeService.getDefaultSubCategoryId(mainCategory, categories);

  const ingredients: Ingredient[] = jsonLd.ingredients.map((line, idx) => ({
    id: generateId('ing'),
    nameVi: line,
    originalName: line,
    nameCs: '',
    quantity: '',
    unit: '',
    preparationNote: '',
    groupId: null,
    optional: false,
    translationStatus: 'untranslated',
    provenance: 'imported_from_url',
    userEdited: false,
    order: idx + 1,
  }));

  const steps: Step[] = jsonLd.instructions.map((st, idx) => ({
    id: generateId('step'),
    title: st.title || (st.sectionName ? st.sectionName : ''),
    description: st.text,
    duration: null,
    temperature: null,
    temperatureUnit: 'C',
    imageId: null,
    note: '',
    order: idx + 1,
    provenance: 'imported_from_url',
    userEdited: false,
  }));

  let yieldObj: RecipeFormData['yield'] = null;
  if (jsonLd.yieldText.trim()) {
    const numMatch = jsonLd.yieldText.match(/(\d+(?:[.,]\d+)?)/);
    const numVal = numMatch ? Number.parseFloat(numMatch[1].replace(',', '.')) : null;
    yieldObj = {
      value: numVal !== null && Number.isFinite(numVal) ? numVal : null,
      unit: 'servings',
      label: jsonLd.yieldText.trim(),
      type: 'servings',
    };
  }

  const imageIds = meta.imageIds || [];
  const coverImageId = meta.coverImageId ?? imageIds[0] ?? null;

  return {
    mainCategory,
    subCategoryId,
    vietnameseName: jsonLd.name || meta.pageTitle || '',
    originalName: jsonLd.name || '',
    description: jsonLd.description || '',
    imageIds,
    coverImageId,
    yield: yieldObj,
    preparationTime: jsonLd.prepTimeMinutes,
    cookingTime: jsonLd.cookTimeMinutes,
    totalTime:
      jsonLd.totalTimeMinutes ??
      (jsonLd.prepTimeMinutes !== null || jsonLd.cookTimeMinutes !== null
        ? (jsonLd.prepTimeMinutes ?? 0) + (jsonLd.cookTimeMinutes ?? 0)
        : null),
    totalTimeManual: jsonLd.totalTimeMinutes !== null,
    ingredientGroups: [],
    ingredients,
    steps,
    tips: '',
    cookingNotes: '',
    personalNotes: '',
    source: {
      sourceUrl: meta.sourceUrl,
      sourceType: 'url',
      sourceLanguage: jsonLd.language || meta.htmlLang || '',
      originalTitle: jsonLd.name || meta.pageTitle || '',
      originalAuthor: jsonLd.author || '',
      importDate: now,
    },
    provenance: 'imported_from_url',
    reviewStatus: 'pending_review',
    fieldProvenance: {},
  };
}

function parseIngredientLineDeterministic(rawLine: string) {
  const clean = rawLine.replace(/\s+/g, ' ').trim();
  const optional = /\((optional|tùy chọn|volitelné)\)|\boptional\b/i.test(clean);
  const expanded = expandUnicodeFractions(clean);

  // Match leading quantity (integer/decimal/fraction/mixed or simple range) followed by rest
  const qtyRegex =
    /^(\d+(?:[.,]\d+)?(?:\s+\d+\/\d+)?|\d+\/\d+)(?:\s*(?:-|–|to|đến)\s*(\d+(?:[.,]\d+)?(?:\s+\d+\/\d+)?|\d+\/\d+))?\s+(.+)$/i;
  const qtyMatch = qtyRegex.exec(expanded);

  let quantity = '';
  let unit = '';
  let remainder = clean;

  if (qtyMatch) {
    const left = qtyMatch[1].trim();
    const right = qtyMatch[2]?.trim();
    if (parseSingleQuantityToken(left)) {
      quantity = right ? `${left}-${right}` : left;
      remainder = qtyMatch[3].trim();

      // Check whether the first word (or two-word "US cup") is a known kitchen unit
      const twoWords = remainder.split(/\s+/).slice(0, 2).join(' ').replace(/[.,;:]+$/, '');
      const oneWord = remainder.split(/\s+/)[0]?.replace(/[.,;:]+$/, '') || '';
      const unitTwo = lookupUnit(twoWords);
      const unitOne = lookupUnit(oneWord);
      if (unitTwo.category !== 'unknown' && twoWords.includes(' ')) {
        unit = unitTwo.canonical;
        remainder = remainder.slice(twoWords.length).trim().replace(/^of\s+/i, '');
      } else if (unitOne.category !== 'unknown') {
        unit = unitOne.canonical;
        remainder = remainder.slice(oneWord.length).trim().replace(/^of\s+/i, '');
      }
    }
  }

  // Extract simple trailing parenthetical / comma prep note if distinct from name
  let namePart = remainder;
  let preparationNote = '';
  const commaIdx = remainder.indexOf(',');
  if (commaIdx > 2 && commaIdx < remainder.length - 2) {
    namePart = remainder.slice(0, commaIdx).trim();
    preparationNote = remainder.slice(commaIdx + 1).trim();
  }

  return {
    originalName: clean,
    nameVi: namePart || clean,
    nameCs: '',
    quantity,
    unit,
    preparationNote,
    groupKey: null,
    optional,
    isApproximateTranslation: false,
    confidence: 'high' as const,
    uncertaintyReason: null,
  };
}

function inferDeterministicMainCategory(
  jsonLd: ExtractedJsonLdRecipe
): MainCategory {
  const haystack = `${jsonLd.category} ${jsonLd.name}`.toLowerCase();
  if (
    /\b(drink|drinks|beverage|cocktail|smoothie|tea|coffee|juice|lemonade|sinh tố|nước ép|trà|cà phê|nápoj)\b/.test(
      haystack
    )
  ) {
    return 'beverage';
  }
  if (
    /\b(sauce|dressing|dip|marinade|salsa|gravy|nước chấm|nước sốt|sốt|omáčka)\b/.test(
      haystack
    )
  ) {
    return 'sauce';
  }
  return 'food';
}

/**
 * Deterministic structured extraction from valid Schema.org JSON-LD Recipe
 * BEFORE calling any AI provider (saves free-tier AI quota cleanly).
 */
export function buildDeterministicExtractionResultFromJsonLd(
  jsonLd: ExtractedJsonLdRecipe,
  meta: {
    pageTitle?: string;
    htmlLang?: string;
    author?: string;
  },
  categories: SubCategory[]
): RecipeExtractionResult {
  const mainCategory = inferDeterministicMainCategory(jsonLd);
  const subCategoryId = recipeService.getDefaultSubCategoryId(mainCategory, categories);

  let yieldValue: number | null = null;
  let yieldUnit = mainCategory === 'food' ? 'servings' : 'ml';
  const yieldLabel = jsonLd.yieldText.trim();
  if (yieldLabel) {
    const numMatch = yieldLabel.match(/(\d+(?:[.,]\d+)?)/);
    if (numMatch) {
      const parsedVal = Number.parseFloat(numMatch[1].replace(',', '.'));
      if (Number.isFinite(parsedVal) && parsedVal > 0) {
        yieldValue = parsedVal;
      }
    }
    if (/\b(ml|milliliter)\b/i.test(yieldLabel)) yieldUnit = 'ml';
    else if (/\b(l|liter|litre|lít)\b/i.test(yieldLabel)) yieldUnit = 'l';
    else if (/\b(g|gram)\b/i.test(yieldLabel)) yieldUnit = 'g';
  }

  const prepTime = jsonLd.prepTimeMinutes;
  const cookTime = jsonLd.cookTimeMinutes;
  const totalTime =
    jsonLd.totalTimeMinutes ??
    (prepTime !== null || cookTime !== null ? (prepTime ?? 0) + (cookTime ?? 0) : null);

  return {
    status: 'single_recipe',
    candidates: [],
    recipe: {
      vietnameseName: jsonLd.name.trim() || meta.pageTitle?.trim() || '',
      originalName: jsonLd.name.trim(),
      description: jsonLd.description.trim(),
      sourceLanguage: (jsonLd.language || meta.htmlLang || '').trim(),
      cuisineOrigin: jsonLd.cuisine.trim(),
      mainCategory,
      subCategoryId,
      categoryConfidence: 'medium',
      yieldValue,
      yieldUnit,
      yieldLabel,
      yieldConfidence: yieldLabel ? 'high' : 'low',
      preparationTime: prepTime,
      cookingTime: cookTime,
      totalTime,
      sourceAuthor: (jsonLd.author || meta.author || '').trim(),
      originalTitle: (jsonLd.name || meta.pageTitle || '').trim(),
      tips: '',
      cookingNotes: '',
      ingredientGroups: [],
      ingredients: jsonLd.ingredients.map(parseIngredientLineDeterministic),
      steps: jsonLd.instructions.map((st) => ({
        title: st.title || st.sectionName || '',
        description: st.text.trim(),
        duration: null,
        temperature: null,
        temperatureUnit: 'C' as const,
        note: '',
        confidence: 'high' as const,
      })),
    },
  };
}

