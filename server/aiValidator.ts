import { AI_LIMITS, type AiOperation } from './aiConfig.ts';

export type ConfidenceLevel = 'high' | 'medium' | 'low';

export interface AiIngredientInput {
  id: string;
  nameVi: string;
  originalName: string;
  nameCs: string;
  quantity: string;
  unit: string;
  preparationNote: string;
  optional: boolean;
}

export interface AiStepInput {
  id: string;
  title: string;
  description: string;
  duration: number | null;
  temperature: number | null;
  temperatureUnit: 'C' | 'F';
  note: string;
  order: number;
}

export interface AiSubCategoryInput {
  id: string;
  mainCategory: 'food' | 'beverage' | 'sauce';
  name: string;
}

export interface ImportContextInput {
  sourceType: 'url' | 'text';
  sourceUrl: string;
  rawText: string;
  selectedCandidateTitle: string;
  pageTitle: string;
  htmlLang: string;
  jsonLdRecipeJson: string;
}

export interface SanitizedAiInput {
  mainCategory: 'food' | 'beverage' | 'sauce';
  subCategoryId: string;
  vietnameseName: string;
  originalName: string;
  description: string;
  tips: string;
  cookingNotes?: string;
  yieldLabel: string;
  preparationTime: number | null;
  cookingTime: number | null;
  totalTime: number | null;
  direction?: 'vi_to_cs' | 'cs_to_vi' | 'bilingual';
  ingredients: AiIngredientInput[];
  steps: AiStepInput[];
  availableSubCategories: AiSubCategoryInput[];
  importContext?: ImportContextInput;
}

function clampStr(val: unknown, maxLen: number): string {
  if (typeof val !== 'string') return '';
  return val.slice(0, maxLen).trim();
}

function normalizeConfidence(val: unknown): ConfidenceLevel {
  if (val === 'high' || val === 'medium' || val === 'low') return val;
  return 'low';
}

function normalizeWarningsArray(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  return val
    .filter((w): w is string => typeof w === 'string' && w.trim().length > 0)
    .map((w) => w.trim().slice(0, 500));
}

export function validateAndSanitizeAiInput(
  rawBody: unknown
): { ok: true; input: SanitizedAiInput } | { ok: false; message: string } {
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return { ok: false, message: 'Payload yêu cầu AI không hợp lệ.' };
  }

  const obj = rawBody as Record<string, unknown>;

  // Privacy guard: reject if personalNotes was accidentally included by a modified client
  if ('personalNotes' in obj && typeof obj.personalNotes === 'string' && obj.personalNotes.trim()) {
    return {
      ok: false,
      message: 'Ghi chú cá nhân (personalNotes) không được phép gửi tới dịch vụ AI.',
    };
  }

  const mainCat =
    obj.mainCategory === 'food' || obj.mainCategory === 'beverage' || obj.mainCategory === 'sauce'
      ? obj.mainCategory
      : 'food';

  const rawIngredients = Array.isArray(obj.ingredients) ? obj.ingredients : [];
  if (rawIngredients.length > AI_LIMITS.MAX_INGREDIENTS) {
    return {
      ok: false,
      message: `Số lượng nguyên liệu vượt quá giới hạn xử lý (${AI_LIMITS.MAX_INGREDIENTS}).`,
    };
  }

  const rawSteps = Array.isArray(obj.steps) ? obj.steps : [];
  if (rawSteps.length > AI_LIMITS.MAX_STEPS) {
    return {
      ok: false,
      message: `Số lượng bước thực hiện vượt quá giới hạn xử lý (${AI_LIMITS.MAX_STEPS}).`,
    };
  }

  const ingredients: AiIngredientInput[] = rawIngredients
    .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
    .map((ing, idx) => ({
      id: clampStr(ing.id, 100) || `ing_idx_${idx}`,
      nameVi: clampStr(ing.nameVi, 300),
      originalName: clampStr(ing.originalName, 300),
      nameCs: clampStr(ing.nameCs, 300),
      quantity: clampStr(ing.quantity, 100),
      unit: clampStr(ing.unit, 80),
      preparationNote: clampStr(ing.preparationNote, 400),
      optional: Boolean(ing.optional),
    }));

  const steps: AiStepInput[] = rawSteps
    .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
    .map((st, idx) => ({
      id: clampStr(st.id, 100) || `step_idx_${idx}`,
      title: clampStr(st.title, 300),
      description: clampStr(st.description, 3000),
      duration:
        typeof st.duration === 'number' && Number.isFinite(st.duration) ? st.duration : null,
      temperature:
        typeof st.temperature === 'number' && Number.isFinite(st.temperature)
          ? st.temperature
          : null,
      temperatureUnit: st.temperatureUnit === 'F' ? 'F' : 'C',
      note: clampStr(st.note, 500),
      order:
        typeof st.order === 'number' && Number.isFinite(st.order) ? st.order : idx + 1,
    }));

  const rawCats = Array.isArray(obj.availableSubCategories)
    ? obj.availableSubCategories
    : [];
  const availableSubCategories: AiSubCategoryInput[] = rawCats
    .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
    .filter(
      (c) =>
        typeof c.id === 'string' &&
        (c.mainCategory === 'food' ||
          c.mainCategory === 'beverage' ||
          c.mainCategory === 'sauce') &&
        typeof c.name === 'string'
    )
    .map((c) => ({
      id: String(c.id).slice(0, 100),
      mainCategory: c.mainCategory as 'food' | 'beverage' | 'sauce',
      name: String(c.name).slice(0, 120),
    }));

  const direction =
    obj.direction === 'vi_to_cs' ||
    obj.direction === 'cs_to_vi' ||
    obj.direction === 'bilingual'
      ? obj.direction
      : 'vi_to_cs';

  let importContext: ImportContextInput | undefined;
  if (obj.importContext && typeof obj.importContext === 'object' && !Array.isArray(obj.importContext)) {
    const ic = obj.importContext as Record<string, unknown>;
    const rawText = clampStr(ic.rawText, AI_LIMITS.MAX_IMPORT_TEXT_LENGTH);
    const jsonLdRaw =
      ic.jsonLdRecipe && typeof ic.jsonLdRecipe === 'object'
        ? JSON.stringify(ic.jsonLdRecipe).slice(0, 18_000)
        : clampStr(ic.jsonLdRecipeJson, 18_000);

    if (!rawText && !jsonLdRaw) {
      return {
        ok: false,
        message: 'Không có nội dung công thức hoặc dữ liệu trang web để trích xuất.',
      };
    }

    importContext = {
      sourceType: ic.sourceType === 'url' ? 'url' : 'text',
      sourceUrl: clampStr(ic.sourceUrl, 2048),
      rawText,
      selectedCandidateTitle: clampStr(ic.selectedCandidateTitle, 300),
      pageTitle: clampStr(ic.pageTitle, 400),
      htmlLang: clampStr(ic.htmlLang, 40),
      jsonLdRecipeJson: jsonLdRaw,
    };
  }

  return {
    ok: true,
    input: {
      mainCategory: mainCat,
      subCategoryId: clampStr(obj.subCategoryId, 100),
      vietnameseName: clampStr(obj.vietnameseName, 300),
      originalName: clampStr(obj.originalName, 300),
      description: clampStr(obj.description, AI_LIMITS.MAX_TEXT_LENGTH),
      tips: clampStr(obj.tips, 4000),
      cookingNotes:
        typeof obj.cookingNotes === 'string' ? clampStr(obj.cookingNotes, 4000) : undefined,
      yieldLabel: clampStr(obj.yieldLabel, 120),
      preparationTime:
        typeof obj.preparationTime === 'number' && Number.isFinite(obj.preparationTime)
          ? obj.preparationTime
          : null,
      cookingTime:
        typeof obj.cookingTime === 'number' && Number.isFinite(obj.cookingTime)
          ? obj.cookingTime
          : null,
      totalTime:
        typeof obj.totalTime === 'number' && Number.isFinite(obj.totalTime)
          ? obj.totalTime
          : null,
      direction,
      ingredients,
      steps,
      availableSubCategories,
      ...(importContext ? { importContext } : {}),
    },
  };
}

/**
 * Extracts a JSON object string from raw LLM output that may contain UTF-8 BOM,
 * reasoning blocks (<think>...</think>), prose wrappers, or markdown fences.
 */
export function extractJsonObjectText(rawText: string): string | null {
  const cleaned = rawText
    .replace(/^\uFEFF/, '')
    .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '')
    .trim();
  if (!cleaned) return null;

  const tryParseObject = (candidate: string): string | null => {
    const trimmed = candidate.trim();
    if (!trimmed.startsWith('{')) return null;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return trimmed;
      }
    } catch {
      // continue to other heuristics
    }
    return null;
  };

  // 1. Direct JSON object
  const direct = tryParseObject(cleaned);
  if (direct) return direct;

  // 2. Markdown code fences anywhere in response
  const fenceRe = /```(?:json)?\s*([\s\S]*?)\s*```/gi;
  let fenceMatch: RegExpExecArray | null;
  while ((fenceMatch = fenceRe.exec(cleaned)) !== null) {
    const fromFence = tryParseObject(fenceMatch[1]);
    if (fromFence) return fromFence;
  }

  // 3. Balanced top-level { ... } scan respecting string literals & escapes
  for (let start = cleaned.indexOf('{'); start !== -1; start = cleaned.indexOf('{', start + 1)) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < cleaned.length; i++) {
      const ch = cleaned[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\' && inString) {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (!inString) {
        if (ch === '{') {
          depth += 1;
        } else if (ch === '}') {
          depth -= 1;
          if (depth === 0) {
            const candidate = cleaned.slice(start, i + 1);
            const valid = tryParseObject(candidate);
            if (valid) return valid;
            break;
          }
        }
      }
    }
  }

  return null;
}

export function parseAndValidateAiResponse(
  operation: AiOperation,
  rawText: string | undefined,
  input: SanitizedAiInput
): { ok: true; result: unknown; warnings: string[] } | { ok: false; message: string } {
  if (!rawText || !rawText.trim()) {
    return { ok: false, message: 'Empty response from AI provider.' };
  }

  const jsonText = extractJsonObjectText(rawText);
  if (!jsonText) {
    return { ok: false, message: 'Invalid JSON returned by AI provider.' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, message: 'Invalid JSON returned by AI provider.' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, message: 'Unexpected non-object JSON structure from AI provider.' };
  }

  const data = parsed as Record<string, unknown>;
  const warnings = normalizeWarningsArray(data.warnings);
  const validIngIds = new Set(input.ingredients.map((i) => i.id));
  const ingMap = new Map(input.ingredients.map((i) => [i.id, i]));
  const validStepIds = new Set(input.steps.map((s) => s.id));
  const catMap = new Map(input.availableSubCategories.map((c) => [c.id, c]));

  switch (operation) {
    case 'recipe_cleanup': {
      const cleanedIngredientsRaw = Array.isArray(data.cleanedIngredients)
        ? data.cleanedIngredients
        : [];
      const cleanedStepsRaw = Array.isArray(data.cleanedSteps) ? data.cleanedSteps : [];

      const cleanedIngredients = cleanedIngredientsRaw
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .filter((x) => typeof x.ingredientId === 'string' && validIngIds.has(x.ingredientId))
        .map((x) => ({
          ingredientId: String(x.ingredientId),
          nameVi: typeof x.nameVi === 'string' ? x.nameVi.trim() : '',
          preparationNote:
            typeof x.preparationNote === 'string' ? x.preparationNote.trim() : '',
          confidence: normalizeConfidence(x.confidence),
          warning: typeof x.warning === 'string' && x.warning.trim() ? x.warning.trim() : null,
        }));

      const cleanedSteps = cleanedStepsRaw
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .filter((x) => typeof x.stepId === 'string' && validStepIds.has(x.stepId))
        .map((x) => ({
          stepId: String(x.stepId),
          title: typeof x.title === 'string' ? x.title.trim() : '',
          description: typeof x.description === 'string' ? x.description.trim() : '',
          note: typeof x.note === 'string' ? x.note.trim() : '',
          confidence: normalizeConfidence(x.confidence),
          warning: typeof x.warning === 'string' && x.warning.trim() ? x.warning.trim() : null,
        }));

      return {
        ok: true,
        result: {
          vietnameseName:
            typeof data.vietnameseName === 'string' ? data.vietnameseName.trim() : '',
          originalName:
            typeof data.originalName === 'string' ? data.originalName.trim() : '',
          description: typeof data.description === 'string' ? data.description.trim() : '',
          tips: typeof data.tips === 'string' ? data.tips.trim() : '',
          cleanedIngredients,
          cleanedSteps,
        },
        warnings,
      };
    }

    case 'ingredient_translation': {
      if (!Array.isArray(data.items)) {
        return { ok: false, message: 'Incomplete schema for ingredient_translation.' };
      }
      const items = data.items
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .filter((x) => typeof x.ingredientId === 'string' && validIngIds.has(x.ingredientId))
        .map((x) => {
          const id = String(x.ingredientId);
          const orig = ingMap.get(id)!;
          return {
            ingredientId: id,
            // Preserve original fields & quantities/units untouched
            originalName: orig.originalName || orig.nameVi,
            quantity: orig.quantity,
            unit: orig.unit,
            nameVi: typeof x.nameVi === 'string' ? x.nameVi.trim() : orig.nameVi,
            nameCs: typeof x.nameCs === 'string' ? x.nameCs.trim() : orig.nameCs,
            isApproximate: Boolean(x.isApproximate),
            explanation:
              typeof x.explanation === 'string' && x.explanation.trim()
                ? x.explanation.trim()
                : null,
            confidence: normalizeConfidence(x.confidence),
            warning: typeof x.warning === 'string' && x.warning.trim() ? x.warning.trim() : null,
          };
        });

      return { ok: true, result: { items }, warnings };
    }

    case 'ingredient_normalization': {
      if (!Array.isArray(data.items)) {
        return { ok: false, message: 'Incomplete schema for ingredient_normalization.' };
      }
      const items = data.items
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .filter((x) => typeof x.ingredientId === 'string' && validIngIds.has(x.ingredientId))
        .map((x) => {
          const id = String(x.ingredientId);
          const orig = ingMap.get(id)!;
          return {
            ingredientId: id,
            currentNameVi: orig.nameVi,
            suggestedNameVi:
              typeof x.suggestedNameVi === 'string' && x.suggestedNameVi.trim()
                ? x.suggestedNameVi.trim()
                : orig.nameVi,
            reason: typeof x.reason === 'string' ? x.reason.trim() : '',
            confidence: normalizeConfidence(x.confidence),
            warning: typeof x.warning === 'string' && x.warning.trim() ? x.warning.trim() : null,
          };
        });

      return { ok: true, result: { items }, warnings };
    }

    case 'category_suggestion': {
      if (!Array.isArray(data.suggestions)) {
        return { ok: false, message: 'Incomplete schema for category_suggestion.' };
      }
      // Strictly reject any invented category IDs or mismatched mainCategory
      const suggestions = data.suggestions
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .filter((x) => {
          if (typeof x.subCategoryId !== 'string') return false;
          const cat = catMap.get(x.subCategoryId);
          return Boolean(cat && cat.mainCategory === x.mainCategory);
        })
        .map((x) => {
          const cat = catMap.get(String(x.subCategoryId))!;
          return {
            mainCategory: cat.mainCategory,
            subCategoryId: cat.id,
            subCategoryName: cat.name,
            reason: typeof x.reason === 'string' ? x.reason.trim() : '',
            confidence: normalizeConfidence(x.confidence),
          };
        });

      return {
        ok: true,
        result: {
          suggestions,
          uncertain: Boolean(data.uncertain) || suggestions.length !== 1,
        },
        warnings,
      };
    }

    case 'recipe_review': {
      if (typeof data.summary !== 'string' || !Array.isArray(data.findings)) {
        return { ok: false, message: 'Incomplete schema for recipe_review.' };
      }
      const findings = data.findings
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .filter((x) => typeof x.message === 'string' && x.message.trim().length > 0)
        .map((x) => ({
          area:
            x.area === 'ingredients' ||
            x.area === 'steps' ||
            x.area === 'yield' ||
            x.area === 'timing' ||
            x.area === 'clarity'
              ? x.area
              : 'other',
          severity: x.severity === 'warning' ? 'warning' : 'info',
          targetId:
            typeof x.targetId === 'string' &&
            (validIngIds.has(x.targetId) || validStepIds.has(x.targetId))
              ? x.targetId
              : null,
          message: String(x.message).trim(),
          suggestion:
            typeof x.suggestion === 'string' && x.suggestion.trim()
              ? x.suggestion.trim()
              : null,
        }));

      return {
        ok: true,
        result: {
          summary: data.summary.trim(),
          findings,
        },
        warnings,
      };
    }

    case 'czech_assistance': {
      if (!Array.isArray(data.ingredientGuides)) {
        return { ok: false, message: 'Incomplete schema for czech_assistance.' };
      }
      const ingredientGuides = data.ingredientGuides
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .filter((x) => typeof x.ingredientId === 'string' && validIngIds.has(x.ingredientId))
        .map((x) => ({
          ingredientId: String(x.ingredientId),
          nameVi: ingMap.get(String(x.ingredientId))!.nameVi,
          directTranslationCs:
            typeof x.directTranslationCs === 'string' ? x.directTranslationCs.trim() : '',
          czechSearchTerms: Array.isArray(x.czechSearchTerms)
            ? x.czechSearchTerms
                .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
                .map((t) => t.trim())
                .slice(0, 5)
            : [],
          isExactMatch: Boolean(x.isExactMatch),
          culturalOrSubstituteNote:
            typeof x.culturalOrSubstituteNote === 'string' &&
            x.culturalOrSubstituteNote.trim()
              ? x.culturalOrSubstituteNote.trim()
              : null,
          confidence: normalizeConfidence(x.confidence),
        }));

      const terminologyNotes = Array.isArray(data.terminologyNotes)
        ? data.terminologyNotes
            .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
            .filter((x) => typeof x.termVi === 'string' && typeof x.termCs === 'string')
            .map((x) => ({
              termVi: String(x.termVi).trim(),
              termCs: String(x.termCs).trim(),
              note: typeof x.note === 'string' ? x.note.trim() : '',
            }))
        : [];

      return {
        ok: true,
        result: {
          recipeTitleCs:
            typeof data.recipeTitleCs === 'string' ? data.recipeTitleCs.trim() : '',
          ingredientGuides,
          terminologyNotes,
        },
        warnings,
      };
    }

    case 'recipe_extraction': {
      const status =
        data.status === 'single_recipe' ||
        data.status === 'multiple_recipes' ||
        data.status === 'no_recipe'
          ? data.status
          : null;
      if (!status) {
        return { ok: false, message: 'Incomplete status in recipe_extraction.' };
      }

      const candidates = Array.isArray(data.candidates)
        ? data.candidates
            .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
            .filter((c) => typeof c.title === 'string' && c.title.trim().length > 0)
            .slice(0, 8)
            .map((c) => ({
              title: String(c.title).trim().slice(0, 200),
              summary: typeof c.summary === 'string' ? c.summary.trim().slice(0, 350) : '',
            }))
        : [];

      if (status !== 'single_recipe' || !data.recipe || typeof data.recipe !== 'object') {
        return {
          ok: true,
          result: {
            status,
            candidates,
            recipe: null,
          },
          warnings,
        };
      }

      const raw = data.recipe as Record<string, unknown>;
      const mainCategory: 'food' | 'beverage' | 'sauce' =
        raw.mainCategory === 'food' ||
        raw.mainCategory === 'beverage' ||
        raw.mainCategory === 'sauce'
          ? raw.mainCategory
          : 'food';

      const requestedSubId = typeof raw.subCategoryId === 'string' ? raw.subCategoryId.trim() : '';
      const matchedCat = catMap.get(requestedSubId);
      let subCategoryId = '';
      let categoryConfidence = normalizeConfidence(raw.categoryConfidence);

      if (matchedCat && matchedCat.mainCategory === mainCategory) {
        subCategoryId = matchedCat.id;
      } else {
        const fallbackCat = input.availableSubCategories.find(
          (c) => c.mainCategory === mainCategory
        );
        subCategoryId = fallbackCat?.id || '';
        categoryConfidence = 'low';
        if (requestedSubId && !matchedCat) {
          warnings.push(
            'Danh mục phụ do AI đề xuất không khớp danh mục hiện có nên đã đặt về mặc định để bạn chọn lại.'
          );
        }
      }

      const rawGroups = Array.isArray(raw.ingredientGroups) ? raw.ingredientGroups : [];
      const ingredientGroups = rawGroups
        .filter((g): g is Record<string, unknown> => Boolean(g && typeof g === 'object'))
        .filter(
          (g) =>
            typeof g.key === 'string' &&
            g.key.trim().length > 0 &&
            typeof g.name === 'string' &&
            g.name.trim().length > 0
        )
        .slice(0, 20)
        .map((g) => ({
          key: String(g.key).trim().slice(0, 80),
          name: String(g.name).trim().slice(0, 120),
        }));
      const validGroupKeys = new Set(ingredientGroups.map((g) => g.key));

      const rawIngs = Array.isArray(raw.ingredients) ? raw.ingredients : [];
      const ingredients = rawIngs
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .slice(0, AI_LIMITS.MAX_INGREDIENTS)
        .map((x) => {
          const origName = typeof x.originalName === 'string' ? x.originalName.trim() : '';
          const nameVi = typeof x.nameVi === 'string' ? x.nameVi.trim() : origName;
          const nameCs = typeof x.nameCs === 'string' ? x.nameCs.trim() : '';
          const gKey =
            typeof x.groupKey === 'string' && validGroupKeys.has(x.groupKey.trim())
              ? x.groupKey.trim()
              : null;

          return {
            originalName: origName || nameVi,
            nameVi: nameVi || origName,
            nameCs,
            quantity: typeof x.quantity === 'string' ? x.quantity.trim() : '',
            unit: typeof x.unit === 'string' ? x.unit.trim() : '',
            preparationNote:
              typeof x.preparationNote === 'string' ? x.preparationNote.trim() : '',
            groupKey: gKey,
            optional: Boolean(x.optional),
            isApproximateTranslation: Boolean(x.isApproximateTranslation),
            confidence: normalizeConfidence(x.confidence),
            uncertaintyReason:
              typeof x.uncertaintyReason === 'string' && x.uncertaintyReason.trim()
                ? x.uncertaintyReason.trim()
                : null,
          };
        })
        .filter((i) => i.nameVi.length > 0 || i.originalName.length > 0);

      const rawSteps = Array.isArray(raw.steps) ? raw.steps : [];
      const steps = rawSteps
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .slice(0, AI_LIMITS.MAX_STEPS)
        .map((x) => ({
          title: typeof x.title === 'string' ? x.title.trim() : '',
          description: typeof x.description === 'string' ? x.description.trim() : '',
          duration:
            typeof x.duration === 'number' && Number.isFinite(x.duration) && x.duration >= 0
              ? Math.round(x.duration)
              : null,
          temperature:
            typeof x.temperature === 'number' && Number.isFinite(x.temperature)
              ? x.temperature
              : null,
          temperatureUnit: (x.temperatureUnit === 'F' ? 'F' : 'C') as 'C' | 'F',
          note: typeof x.note === 'string' ? x.note.trim() : '',
          confidence: normalizeConfidence(x.confidence),
        }))
        .filter((s) => s.description.length > 0 || s.title.length > 0);

      const yieldValue =
        typeof raw.yieldValue === 'number' && Number.isFinite(raw.yieldValue) && raw.yieldValue > 0
          ? raw.yieldValue
          : null;

      const prepTime =
        typeof raw.preparationTime === 'number' &&
        Number.isFinite(raw.preparationTime) &&
        raw.preparationTime >= 0
          ? Math.round(raw.preparationTime)
          : null;
      const cookTime =
        typeof raw.cookingTime === 'number' &&
        Number.isFinite(raw.cookingTime) &&
        raw.cookingTime >= 0
          ? Math.round(raw.cookingTime)
          : null;
      const totalTime =
        typeof raw.totalTime === 'number' &&
        Number.isFinite(raw.totalTime) &&
        raw.totalTime >= 0
          ? Math.round(raw.totalTime)
          : null;

      const vietnameseName =
        typeof raw.vietnameseName === 'string' ? raw.vietnameseName.trim() : '';
      const originalName =
        typeof raw.originalName === 'string' ? raw.originalName.trim() : '';

      // Reject extracted results that contain no ingredients or instructions
      const isUrlSource = input.importContext?.sourceType === 'url';
      const missingBoth = ingredients.length === 0 && steps.length === 0;
      const missingUrlParts = isUrlSource && (ingredients.length === 0 || steps.length === 0);
      if (missingBoth || missingUrlParts) {
        return {
          ok: true,
          result: {
            status: 'no_recipe' as const,
            candidates,
            recipe: null,
          },
          warnings,
        };
      }

      return {
        ok: true,
        result: {
          status: 'single_recipe' as const,
          candidates,
          recipe: {
            vietnameseName,
            originalName,
            description: typeof raw.description === 'string' ? raw.description.trim() : '',
            sourceLanguage:
              typeof raw.sourceLanguage === 'string' ? raw.sourceLanguage.trim() : '',
            cuisineOrigin:
              typeof raw.cuisineOrigin === 'string' ? raw.cuisineOrigin.trim() : '',
            mainCategory,
            subCategoryId,
            categoryConfidence,
            yieldValue,
            yieldUnit: typeof raw.yieldUnit === 'string' ? raw.yieldUnit.trim() : '',
            yieldLabel: typeof raw.yieldLabel === 'string' ? raw.yieldLabel.trim() : '',
            yieldConfidence: normalizeConfidence(raw.yieldConfidence),
            preparationTime: prepTime,
            cookingTime: cookTime,
            totalTime,
            sourceAuthor: typeof raw.sourceAuthor === 'string' ? raw.sourceAuthor.trim() : '',
            originalTitle: typeof raw.originalTitle === 'string' ? raw.originalTitle.trim() : '',
            tips: typeof raw.tips === 'string' ? raw.tips.trim() : '',
            cookingNotes: typeof raw.cookingNotes === 'string' ? raw.cookingNotes.trim() : '',
            ingredientGroups,
            ingredients,
            steps,
          },
        },
        warnings,
      };
    }
  }
}
