import { Ingredient, IngredientRole, Recipe } from '../../types/recipe';
import { cleanFloat } from './fractionUtils';
import { formatScalarQuantity } from './quantityFormatter';
import { parseQuantity, parseSingleQuantityToken } from './quantityParser';
import {
  scaleSingleIngredient,
  ScaledIngredientResult,
} from './recipeScalingService';
import { MAX_SCALE_FACTOR } from './scalingValidation';
import { convertScalarValue, getCompatibleUnitsForUnit } from './unitConversionService';
import { lookupUnit } from './unitRegistry';

export const SEASONING_REFERENCE_NOTE =
  'Định lượng đã được tính theo tỷ lệ công thức. Hãy nêm nếm và điều chỉnh theo khẩu vị.';

export const INGREDIENT_ROLE_LABELS: Record<IngredientRole, string> = {
  main: 'Nguyên liệu chính',
  secondary: 'Nguyên liệu phụ',
  seasoning: 'Gia vị',
  liquid: 'Chất lỏng & hỗ trợ',
};

export type IngredientScalingMode = 'single' | 'proportional' | 'main_total';

export interface IngredientClassificationOverride {
  role: IngredientRole;
  includeInMainTotal: boolean;
  excludedFromScaling: boolean;
}

export interface SmartIngredientInput {
  quantityInput: string;
  unit: string;
  confirmAmbiguousCupAsUs?: boolean;
}

export interface ReferenceIngredientCheck {
  usable: boolean;
  reason?:
    | 'missing_quantity'
    | 'unparseable_quantity'
    | 'missing_unit'
    | 'zero_quantity';
  message?: string;
  baseValue: number | null;
  baseUnit: string;
  isRangeAverage: boolean;
}

export interface ManualIngredientEdit {
  quantity: string;
  unit: string;
}

export interface IngredientScaledItemResult extends ScaledIngredientResult {
  ingredient: Ingredient;
  isReference: boolean;
  isStrongSeasoning: boolean;
  wasManuallyEdited: boolean;
  role: IngredientRole;
  includeInMainTotal: boolean;
  excludedFromScaling: boolean;
  isUserClassified: boolean;
  isSeasoning: boolean;
  surplusAmount: number | null;
  surplusUnit: string | null;
  surplusDisplay: string | null;
  isBottleneck: boolean;
  isMainInputAdjusted: boolean;
  inputError: string | null;
}

export interface ScaleByIngredientParams {
  referenceIngredientId: string | null;
  actualQuantityInput: string;
  actualUnit?: string;
  confirmAmbiguousCupAsUs?: boolean;
  manualEdits?: Record<string, ManualIngredientEdit>;
  classificationOverrides?: Record<string, IngredientClassificationOverride>;
  useCommaDecimal?: boolean;
}

export interface ScaleByIngredientResult {
  referenceIngredient: Ingredient | null;
  referenceCheck: ReferenceIngredientCheck | null;
  canCalculate: boolean;
  hasValidCalculation: boolean;
  referenceError: string | null;
  inputError: string | null;
  scaleFactor: number;
  actualInReferenceUnit: number | null;
  percentChangeSummary: string | null;
  hasStrongSeasoning: boolean;
  seasoningNote: string | null;
  adjustedYieldValue: number | null;
  adjustedYieldLabel: string | null;
  items: IngredientScaledItemResult[];
  itemsById: Record<string, IngredientScaledItemResult>;
}

export interface MainTotalBlockingIssue {
  ingredientId: string;
  ingredientName: string;
  reason: string;
}

export interface MainTotalComputation {
  canComputeTotal: boolean;
  totalGrams: number;
  includedIds: string[];
  baseGramsById: Record<string, number>;
  blockingIssues: MainTotalBlockingIssue[];
}

export interface SmartScaleParams {
  mode: IngredientScalingMode;
  referenceIngredientId?: string | null;
  actualQuantityInput?: string;
  actualUnit?: string;
  confirmAmbiguousCupAsUs?: boolean;
  multiInputs?: Record<string, SmartIngredientInput>;
  classificationOverrides?: Record<string, IngredientClassificationOverride>;
  manualEdits?: Record<string, ManualIngredientEdit>;
  useCommaDecimal?: boolean;
}

export interface SmartScaleResult extends ScaleByIngredientResult {
  mode: IngredientScalingMode;
  error: string | null;
  originalMainTotalGrams: number | null;
  newMainTotalGrams: number | null;
  mainTotalIncludedIds: string[];
  mainTotalBlockingIssues: MainTotalBlockingIssue[];
  bottleneckIngredientId: string | null;
  hasSurplusIngredients: boolean;
}

function normalizeForMatch(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const STRONG_SEASONING_PATTERNS: RegExp[] = [
  /\bmuoi\b/,
  /\bnuoc mam\b/,
  /\bmam tom\b/,
  /\bmam ruoc\b/,
  /\bmam nem\b/,
  /\bnuoc tuong\b/,
  /\bxi dau\b/,
  /\bhat nem\b/,
  /\bbot nem\b/,
  /\bbot ngot\b/,
  /\bmi chinh\b/,
  /\btieu\b/,
  /\bhat tieu\b/,
  /\bot\b/,
  /\btuong ot\b/,
  /\bsa te\b/,
  /\btoi\b/,
  /\bgung\b/,
  /\bngu vi huong\b/,
  /\bhoa hoi\b/,
  /\bdai hoi\b/,
  /\bthao qua\b/,
  /\bmu tat\b/,
  /\bwasabi\b/,
  /\bgiam\b/,
  /\bdam\b/,
  /\bsalt\b/,
  /\bsul\b/,
  /\bfish sauce\b/,
  /\bsoy sauce\b/,
  /\bpepper\b/,
  /\bpepr\b/,
  /\bchili\b/,
  /\bchilli\b/,
  /\bcayenne\b/,
  /\btabasco\b/,
  /\bsriracha\b/,
  /\bgarlic\b/,
  /\bcesnek\b/,
  /\bginger\b/,
  /\bzazvor\b/,
  /\bvinegar\b/,
  /\bocet\b/,
  /\bmustard\b/,
  /\bhorcice\b/,
];

const GENERAL_SEASONING_PATTERNS: RegExp[] = [
  ...STRONG_SEASONING_PATTERNS,
  /\bduong\b/,
  /\bmat ong\b/,
  /\bcukr\b/,
  /\bsugar\b/,
  /\bhoney\b/,
  /\bdau hao\b/,
  /\btuong ca\b/,
  /\btuong den\b/,
  /\bmayonnaise\b/,
  /\bbo dau phong\b/,
  /\bbot ca ri\b/,
  /\bcurry powder\b/,
  /\bcurry\b/,
  /\bbot nghe\b/,
  /\bbot que\b/,
  /\bbot toi\b/,
  /\bbot hanh\b/,
  /\bbot ot\b/,
  /\bbot gung\b/,
  /\bbot sa\b/,
  /\bpaprika\b/,
  /\bcumin\b/,
  /\bcao gia vi\b/,
  /\bgia vi\b/,
  /\bthinh gao\b/,
  /\bmen\b/,
];

const LIQUID_SUPPORT_PATTERNS: RegExp[] = [
  /\bnuoc loc\b/,
  /\bnuoc soi\b/,
  /\bnuoc lanh\b/,
  /\bnuoc dung\b/,
  /\bnuoc ham\b/,
  /\bnuoc dua\b/,
  /\bnuoc cot dua\b/,
  /\bdau an\b/,
  /\bdau o liu\b/,
  /\bdau me\b/,
  /\bsua tuoi\b/,
  /\bsua dac\b/,
  /\bkem tuoi\b/,
  /\bnuoc sot\b/,
  /\bsot\b/,
  /\bbia\b/,
  /\bruou\b/,
  /\bwater\b/,
  /\bcoconut milk\b/,
  /\boil\b/,
  /\bmilk\b/,
  /\bvoda\b/,
  /\bmleko\b/,
  /\bolej\b/,
  /\bnuoc\b/,
];

const SECONDARY_AROMATIC_PATTERNS: RegExp[] = [
  /\btoi\b/,
  /\bhanh tim\b/,
  /\bhanh la\b/,
  /\bngo\b/,
  /\brau mui\b/,
  /\brau ram\b/,
  /\bhung\b/,
  /\btia to\b/,
  /\bkinh gioi\b/,
  /\bla chanh\b/,
  /\bla chuoi\b/,
  /\bsa cay\b/,
  /\bgung\b/,
  /\brieng\b/,
  /\bme trang\b/,
  /\bvung\b/,
  /\bdau phong\b/,
  /\blac\b/,
];

/**
 * Deterministic offline classifier identifying strong seasonings (salt, fish sauce,
 * pepper, chili, etc.) whose scaled values should carry a tasting advisory note.
 */
export function isStrongSeasoningIngredient(ingredient: Ingredient): boolean {
  const combined = normalizeForMatch(
    [ingredient.nameVi, ingredient.originalName, ingredient.nameCs]
      .filter(Boolean)
      .join(' ')
  );
  if (!combined) return false;
  return STRONG_SEASONING_PATTERNS.some((re) => re.test(combined));
}

/**
 * Non-mutating UI suggestion for legacy ingredients without explicit `role` saved.
 * Never persisted to IndexedDB automatically; user can always override any item.
 */
export function suggestIngredientClassification(ingredient: Ingredient): {
  role: IngredientRole;
  includeInMainTotal: boolean;
} {
  const combined = normalizeForMatch(
    [ingredient.nameVi, ingredient.originalName, ingredient.nameCs]
      .filter(Boolean)
      .join(' ')
  );
  const unitInfo = lookupUnit(ingredient.unit);

  if (combined && LIQUID_SUPPORT_PATTERNS.some((re) => re.test(combined))) {
    // Fish sauce / soy sauce are seasonings rather than generic cooking liquid
    if (
      /\bnuoc mam\b|\bnuoc tuong\b|\bxi dau\b/.test(combined)
    ) {
      return { role: 'seasoning', includeInMainTotal: false };
    }
    return { role: 'liquid', includeInMainTotal: false };
  }

  if (
    combined &&
    SECONDARY_AROMATIC_PATTERNS.some((re) => re.test(combined)) &&
    unitInfo.category !== 'mass'
  ) {
    return { role: 'secondary', includeInMainTotal: false };
  }

  if (combined && GENERAL_SEASONING_PATTERNS.some((re) => re.test(combined))) {
    // Garlic/ginger measured as count (tép/củ) or tiny seasoning role
    if (/\btoi\b|\bgung\b/.test(combined) && unitInfo.category !== 'mass') {
      return { role: 'secondary', includeInMainTotal: false };
    }
    return { role: 'seasoning', includeInMainTotal: false };
  }

  if (unitInfo.category === 'mass') {
    const parsed = parseQuantity(ingredient.quantity, { unitHint: ingredient.unit });
    if (parsed.kind === 'scalar' || parsed.kind === 'range') {
      return { role: 'main', includeInMainTotal: true };
    }
  }

  return { role: 'secondary', includeInMainTotal: false };
}

export function resolveIngredientClassification(
  ingredient: Ingredient,
  overrides?: Record<string, IngredientClassificationOverride>
): IngredientClassificationOverride & { isUserClassified: boolean } {
  const override = overrides?.[ingredient.id];
  if (override) {
    return {
      role: override.role,
      includeInMainTotal:
        override.role === 'seasoning' ? false : Boolean(override.includeInMainTotal),
      excludedFromScaling: Boolean(override.excludedFromScaling),
      isUserClassified: true,
    };
  }

  if (ingredient.role) {
    return {
      role: ingredient.role,
      includeInMainTotal:
        ingredient.role === 'seasoning'
          ? false
          : typeof ingredient.includeInMainTotal === 'boolean'
            ? ingredient.includeInMainTotal
            : ingredient.role === 'main',
      excludedFromScaling: Boolean(ingredient.excludedFromScaling),
      isUserClassified: true,
    };
  }

  const suggested = suggestIngredientClassification(ingredient);
  return {
    role: suggested.role,
    includeInMainTotal:
      typeof ingredient.includeInMainTotal === 'boolean'
        ? ingredient.includeInMainTotal
        : suggested.includeInMainTotal,
    excludedFromScaling: Boolean(ingredient.excludedFromScaling),
    isUserClassified: false,
  };
}

export function inspectReferenceIngredient(
  ingredient: Ingredient
): ReferenceIngredientCheck {
  const baseUnit = (ingredient.unit || '').trim();
  const parsed = parseQuantity(ingredient.quantity, { unitHint: baseUnit });

  if (parsed.kind === 'empty') {
    return {
      usable: false,
      reason: 'missing_quantity',
      message:
        'Nguyên liệu gốc không có số lượng rõ ràng. Hệ thống giữ nguyên định lượng và không thể tự tính tỷ lệ từ nguyên liệu này.',
      baseValue: null,
      baseUnit,
      isRangeAverage: false,
    };
  }

  if (parsed.kind === 'unscalable_text') {
    return {
      usable: false,
      reason: 'unparseable_quantity',
      message:
        'Nguyên liệu gốc có định lượng dạng chữ hoặc ước lượng nên hệ thống giữ nguyên và không thể tính tỷ lệ tự động.',
      baseValue: null,
      baseUnit,
      isRangeAverage: false,
    };
  }

  if (!baseUnit) {
    return {
      usable: false,
      reason: 'missing_unit',
      message:
        'Nguyên liệu gốc chưa có đơn vị đo lường rõ ràng. Hệ thống giữ nguyên định lượng; vui lòng chọn nguyên liệu có đơn vị cụ thể hoặc chỉnh sửa thủ công.',
      baseValue: null,
      baseUnit: '',
      isRangeAverage: false,
    };
  }

  const baseValue =
    parsed.kind === 'scalar'
      ? parsed.value
      : cleanFloat((parsed.min + parsed.max) / 2);

  if (!Number.isFinite(baseValue) || baseValue <= 0) {
    return {
      usable: false,
      reason: 'zero_quantity',
      message:
        'Định lượng gốc của nguyên liệu này bằng 0 (không thể chia cho 0). Vui lòng chọn nguyên liệu khác hoặc nhập thủ công.',
      baseValue: 0,
      baseUnit,
      isRangeAverage: parsed.kind === 'range',
    };
  }

  return {
    usable: true,
    baseValue,
    baseUnit,
    isRangeAverage: parsed.kind === 'range',
  };
}

export function getCompatibleInputUnitsForIngredient(
  ingredient: Ingredient,
  confirmAmbiguousCupAsUs = false
): string[] {
  const rawUnit = (ingredient.unit || '').trim();
  if (!rawUnit) return [];
  const compatible = getCompatibleUnitsForUnit(rawUnit, {
    confirmAmbiguousCupAsUs,
  });
  if (compatible.length === 0) {
    return [rawUnit];
  }
  const canonical = lookupUnit(rawUnit).canonical;
  const hasRaw = compatible.some((u) => lookupUnit(u).canonical === canonical);
  return hasRaw ? compatible : [rawUnit, ...compatible];
}

export function validateActualIngredientInput(
  rawInput: string,
  options?: { unitHint?: string; allowZero?: boolean }
): {
  valid: boolean;
  value: number | null;
  error: string | null;
} {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      valid: false,
      value: null,
      error: 'Vui lòng nhập số lượng thực tế bạn đang có.',
    };
  }

  if (/^-/.test(trimmed)) {
    return {
      valid: false,
      value: null,
      error: 'Không chấp nhận số âm. Vui lòng nhập số lượng hợp lệ.',
    };
  }

  const token = parseSingleQuantityToken(trimmed, { unitHint: options?.unitHint });
  if (!token || !Number.isFinite(token.value)) {
    return {
      valid: false,
      value: null,
      error:
        'Giá trị nhập không hợp lệ. Vui lòng nhập số (ví dụ: 600, 2.000 hoặc 0.5).',
    };
  }

  if (options?.allowZero ? token.value < 0 : token.value <= 0) {
    return {
      valid: false,
      value: null,
      error: options?.allowZero
        ? 'Số lượng thực tế không được âm.'
        : 'Số lượng thực tế phải lớn hơn 0.',
    };
  }

  return {
    valid: true,
    value: cleanFloat(token.value),
    error: null,
  };
}

function formatPercentChangeSummary(scaleFactor: number): string {
  if (Math.abs(scaleFactor - 1) <= 1e-6) {
    return 'Tổng tỷ lệ công thức giữ nguyên (100%).';
  }
  const deltaPercent = Math.round((scaleFactor - 1) * 10000) / 100;
  const absDelta = Math.abs(deltaPercent)
    .toFixed(2)
    .replace(/\.?0+$/, '');
  const ratioPercent = Math.round(scaleFactor * 10000) / 100;
  const ratioStr = ratioPercent.toFixed(2).replace(/\.?0+$/, '');

  if (scaleFactor < 1) {
    return `Công thức đã giảm ${absDelta}% (tỷ lệ ${ratioStr}%).`;
  }
  return `Công thức đã tăng ${absDelta}% (tỷ lệ ${ratioStr}%).`;
}

export function computeOriginalMainTotalGrams(
  ingredients: Ingredient[],
  overrides?: Record<string, IngredientClassificationOverride>
): MainTotalComputation {
  const seenIds = new Set<string>();
  const includedIds: string[] = [];
  const baseGramsById: Record<string, number> = {};
  const blockingIssues: MainTotalBlockingIssue[] = [];
  let totalGrams = 0;

  for (const ing of ingredients) {
    if (seenIds.has(ing.id)) continue;
    seenIds.add(ing.id);

    const cls = resolveIngredientClassification(ing, overrides);
    if (!cls.includeInMainTotal) continue;

    includedIds.push(ing.id);
    const name = ing.nameVi || ing.originalName || 'Nguyên liệu';
    const check = inspectReferenceIngredient(ing);

    if (!check.usable || check.baseValue === null) {
      blockingIssues.push({
        ingredientId: ing.id,
        ingredientName: name,
        reason:
          check.message ||
          `Nguyên liệu "${name}" không có định lượng hợp lệ để cộng vào tổng.`,
      });
      continue;
    }

    const unitInfo = lookupUnit(check.baseUnit);
    if (unitInfo.category !== 'mass') {
      blockingIssues.push({
        ingredientId: ing.id,
        ingredientName: name,
        reason: `Nguyên liệu "${name}" đang dùng đơn vị "${check.baseUnit}" không thể quy đổi chính xác sang khối lượng (g). Hãy bỏ chọn khỏi tổng hoặc đổi đơn vị sang g/kg.`,
      });
      continue;
    }

    const conv = convertScalarValue(check.baseValue, check.baseUnit, 'g');
    if (!conv.ok) {
      blockingIssues.push({
        ingredientId: ing.id,
        ingredientName: name,
        reason: conv.message,
      });
      continue;
    }

    baseGramsById[ing.id] = conv.value;
    totalGrams = cleanFloat(totalGrams + conv.value);
  }

  return {
    canComputeTotal:
      includedIds.length > 0 && blockingIssues.length === 0 && totalGrams > 0,
    totalGrams,
    includedIds,
    baseGramsById,
    blockingIssues,
  };
}

function buildExcludedScaledResult(
  ingredient: Ingredient,
  reasonNote: string
): ScaledIngredientResult {
  const origUnit = ingredient.unit || '';
  const parsed = parseQuantity(ingredient.quantity, { unitHint: origUnit });
  return {
    ingredientId: ingredient.id,
    originalQuantity: ingredient.quantity,
    originalUnit: origUnit,
    displayQuantity: ingredient.quantity,
    displayUnit: origUnit,
    parsedOriginal: parsed,
    scaledNumericValue: parsed.kind === 'scalar' ? parsed.value : null,
    scaledRange:
      parsed.kind === 'range' ? { min: parsed.min, max: parsed.max } : null,
    status:
      parsed.kind === 'empty'
        ? 'unchanged_empty'
        : parsed.kind === 'unscalable_text'
          ? parsed.reason === 'qualitative'
            ? 'unchanged_qualitative'
            : 'unchanged_unparseable'
          : 'original',
    wasScaled: false,
    wasUnitConverted: false,
    usedDensity: false,
    note: reasonNote,
  };
}

export function scaleRecipeSmart(
  recipe: Recipe,
  params: SmartScaleParams
): SmartScaleResult {
  const mode = params.mode;
  const overrides = params.classificationOverrides;

  let scaleFactor = 1;
  let hasValidCalculation = false;
  let canCalculate = false;
  let referenceError: string | null = null;
  let inputError: string | null = null;
  let globalError: string | null = null;

  let referenceIngredient: Ingredient | null = null;
  let referenceCheck: ReferenceIngredientCheck | null = null;
  let actualInReferenceUnit: number | null = null;

  let originalMainTotalGrams: number | null = null;
  let newMainTotalGrams: number | null = null;
  let mainTotalIncludedIds: string[] = [];
  let mainTotalBlockingIssues: MainTotalBlockingIssue[] = [];
  let bottleneckIngredientId: string | null = null;

  const perItemInputErrors: Record<string, string> = {};
  const surplusById: Record<
    string,
    { amount: number; unit: string; display: string }
  > = {};
  const mainAdjustedDisplayById: Record<
    string,
    { quantity: string; unit: string; numericGrams: number; changedFromOriginal: boolean }
  > = {};

  if (mode === 'single') {
    referenceIngredient = params.referenceIngredientId
      ? recipe.ingredients.find((i) => i.id === params.referenceIngredientId) ?? null
      : null;
    referenceCheck = referenceIngredient
      ? inspectReferenceIngredient(referenceIngredient)
      : null;
    canCalculate = Boolean(referenceCheck?.usable);

    if (referenceIngredient && referenceCheck) {
      if (!referenceCheck.usable || referenceCheck.baseValue === null) {
        referenceError =
          referenceCheck.message || 'Không thể dùng nguyên liệu này làm chuẩn.';
        globalError = referenceError;
      } else {
        const chosenUnit = (params.actualUnit || referenceCheck.baseUnit).trim();
        const inputCheck = validateActualIngredientInput(
          params.actualQuantityInput || '',
          { unitHint: chosenUnit }
        );
        if (!inputCheck.valid || inputCheck.value === null) {
          inputError = inputCheck.error;
          globalError = inputCheck.error;
        } else {
          if (
            lookupUnit(chosenUnit).canonical !==
            lookupUnit(referenceCheck.baseUnit).canonical
          ) {
            const conv = convertScalarValue(
              inputCheck.value,
              chosenUnit,
              referenceCheck.baseUnit,
              { confirmAmbiguousCupAsUs: params.confirmAmbiguousCupAsUs }
            );
            if (!conv.ok) {
              inputError = conv.message;
              globalError = conv.message;
            } else {
              actualInReferenceUnit = conv.value;
            }
          } else {
            actualInReferenceUnit = inputCheck.value;
          }

          if (actualInReferenceUnit !== null && !inputError) {
            const ratio = cleanFloat(
              actualInReferenceUnit / referenceCheck.baseValue
            );
            if (!Number.isFinite(ratio) || ratio <= 0) {
              inputError = 'Không thể tính tỷ lệ hợp lệ từ giá trị này.';
              globalError = inputError;
            } else if (ratio > MAX_SCALE_FACTOR) {
              inputError = `Tỷ lệ điều chỉnh quá lớn (tối đa gấp ${MAX_SCALE_FACTOR} lần công thức gốc).`;
              globalError = inputError;
            } else {
              scaleFactor = ratio;
              hasValidCalculation = true;
            }
          }
        }
      }
    }
  } else if (mode === 'proportional') {
    const multiInputs = params.multiInputs || {};
    const validEntries: Array<{
      ingredient: Ingredient;
      baseValue: number;
      baseUnit: string;
      actualInBaseUnit: number;
      ratio: number;
    }> = [];

    for (const ing of recipe.ingredients) {
      const entry = multiInputs[ing.id];
      if (!entry || !entry.quantityInput.trim()) continue;

      const check = inspectReferenceIngredient(ing);
      if (!check.usable || check.baseValue === null) {
        perItemInputErrors[ing.id] =
          check.message || 'Nguyên liệu này không đủ dữ liệu định lượng gốc.';
        continue;
      }

      const chosenUnit = (entry.unit || check.baseUnit).trim();
      const inputCheck = validateActualIngredientInput(entry.quantityInput, {
        unitHint: chosenUnit,
      });
      if (!inputCheck.valid || inputCheck.value === null) {
        perItemInputErrors[ing.id] = inputCheck.error || 'Giá trị không hợp lệ.';
        continue;
      }

      let inBase = inputCheck.value;
      if (lookupUnit(chosenUnit).canonical !== lookupUnit(check.baseUnit).canonical) {
        const conv = convertScalarValue(inputCheck.value, chosenUnit, check.baseUnit, {
          confirmAmbiguousCupAsUs: entry.confirmAmbiguousCupAsUs,
        });
        if (!conv.ok) {
          perItemInputErrors[ing.id] = conv.message;
          continue;
        }
        inBase = conv.value;
      }

      const ratio = cleanFloat(inBase / check.baseValue);
      if (!Number.isFinite(ratio) || ratio <= 0) {
        perItemInputErrors[ing.id] = 'Tỷ lệ phải lớn hơn 0.';
        continue;
      }
      if (ratio > MAX_SCALE_FACTOR) {
        perItemInputErrors[ing.id] =
          `Tỷ lệ quá lớn (tối đa gấp ${MAX_SCALE_FACTOR} lần).`;
        continue;
      }

      validEntries.push({
        ingredient: ing,
        baseValue: check.baseValue,
        baseUnit: check.baseUnit,
        actualInBaseUnit: inBase,
        ratio,
      });
    }

    canCalculate = recipe.ingredients.some(
      (i) => inspectReferenceIngredient(i).usable
    );

    const hasPerItemError = Object.keys(perItemInputErrors).length > 0;
    if (hasPerItemError) {
      globalError =
        Object.values(perItemInputErrors)[0] ||
        'Vui lòng kiểm tra lại số lượng đã nhập.';
    } else if (validEntries.length === 0) {
      globalError =
        'Vui lòng nhập số lượng hiện có của ít nhất một nguyên liệu để tính tỷ lệ khả dụng.';
    } else {
      let minRatio = validEntries[0].ratio;
      let bottleneckId = validEntries[0].ingredient.id;
      for (const item of validEntries) {
        if (item.ratio < minRatio) {
          minRatio = item.ratio;
          bottleneckId = item.ingredient.id;
        }
      }
      scaleFactor = minRatio;
      bottleneckIngredientId = bottleneckId;
      hasValidCalculation = true;

      for (const item of validEntries) {
        const needed = cleanFloat(item.baseValue * scaleFactor);
        const surplus = cleanFloat(item.actualInBaseUnit - needed);
        if (surplus > 1e-4) {
          const qtyStr = formatScalarQuantity(surplus, item.baseUnit, {
            useCommaDecimal: params.useCommaDecimal,
          });
          surplusById[item.ingredient.id] = {
            amount: surplus,
            unit: item.baseUnit,
            display: [qtyStr, item.baseUnit].filter(Boolean).join(' '),
          };
        }
      }
    }
  } else if (mode === 'main_total') {
    const mainComp = computeOriginalMainTotalGrams(recipe.ingredients, overrides);
    mainTotalIncludedIds = mainComp.includedIds;
    mainTotalBlockingIssues = mainComp.blockingIssues;

    if (mainTotalIncludedIds.length === 0) {
      globalError =
        'Chưa có nguyên liệu nào được đánh dấu là Nguyên liệu chính để tính tổng khối lượng.';
    } else if (mainTotalBlockingIssues.length > 0) {
      globalError = mainTotalBlockingIssues[0].reason;
    } else {
      canCalculate = true;
      originalMainTotalGrams = mainComp.totalGrams;

      const multiInputs = params.multiInputs || {};
      let sumNewGrams = 0;

      for (const ingId of mainTotalIncludedIds) {
        const ing = recipe.ingredients.find((i) => i.id === ingId)!;
        const origGrams = mainComp.baseGramsById[ingId];
        const entry = multiInputs[ingId];

        if (!entry) {
          // Untouched key -> keep original quantity & unit
          sumNewGrams = cleanFloat(sumNewGrams + origGrams);
          mainAdjustedDisplayById[ingId] = {
            quantity: ing.quantity,
            unit: ing.unit,
            numericGrams: origGrams,
            changedFromOriginal: false,
          };
          continue;
        }

        const chosenUnit = (entry.unit || ing.unit).trim();
        const inputCheck = validateActualIngredientInput(entry.quantityInput, {
          unitHint: chosenUnit,
          allowZero: true,
        });
        if (!inputCheck.valid || inputCheck.value === null) {
          perItemInputErrors[ingId] =
            inputCheck.error || 'Số lượng nguyên liệu chính không hợp lệ.';
          continue;
        }

        const unitInfo = lookupUnit(chosenUnit);
        if (unitInfo.category !== 'mass') {
          perItemInputErrors[ingId] =
            `Đơn vị "${chosenUnit}" không thể quy đổi về khối lượng (g) để cộng tổng.`;
          continue;
        }

        const conv = convertScalarValue(inputCheck.value, chosenUnit, 'g');
        if (!conv.ok) {
          perItemInputErrors[ingId] = conv.message;
          continue;
        }

        sumNewGrams = cleanFloat(sumNewGrams + conv.value);
        const formattedUserVal = formatScalarQuantity(
          inputCheck.value,
          chosenUnit,
          { useCommaDecimal: params.useCommaDecimal }
        );
        mainAdjustedDisplayById[ingId] = {
          quantity: formattedUserVal,
          unit: chosenUnit,
          numericGrams: conv.value,
          changedFromOriginal:
            Math.abs(conv.value - origGrams) > 1e-4 ||
            lookupUnit(chosenUnit).canonical !== lookupUnit(ing.unit).canonical,
        };
      }

      if (Object.keys(perItemInputErrors).length > 0) {
        globalError =
          Object.values(perItemInputErrors)[0] ||
          'Vui lòng kiểm tra lại định lượng nguyên liệu chính.';
      } else if (sumNewGrams <= 0) {
        globalError = 'Tổng nguyên liệu chính mới phải lớn hơn 0 g.';
      } else {
        const ratio = cleanFloat(sumNewGrams / originalMainTotalGrams);
        if (!Number.isFinite(ratio) || ratio <= 0) {
          globalError = 'Không thể tính tỷ lệ từ tổng nguyên liệu chính.';
        } else if (ratio > MAX_SCALE_FACTOR) {
          globalError = `Tỷ lệ điều chỉnh quá lớn (tối đa gấp ${MAX_SCALE_FACTOR} lần công thức gốc).`;
        } else {
          newMainTotalGrams = sumNewGrams;
          scaleFactor = ratio;
          hasValidCalculation = true;
        }
      }
    }
  }

  const items: IngredientScaledItemResult[] = recipe.ingredients.map((ing) => {
    const cls = resolveIngredientClassification(ing, overrides);
    const isStrongSeasoning = isStrongSeasoningIngredient(ing);
    const isSeasoning = cls.role === 'seasoning' || isStrongSeasoning;
    const isReference = Boolean(referenceIngredient && ing.id === referenceIngredient.id);
    const manual = params.manualEdits?.[ing.id];
    const surplusInfo = surplusById[ing.id] || null;
    const itemError = perItemInputErrors[ing.id] || null;

    let baseScaled: ScaledIngredientResult;
    let isMainInputAdjusted = false;

    if (mode === 'main_total' && cls.includeInMainTotal && mainAdjustedDisplayById[ing.id]) {
      const mainInput = mainAdjustedDisplayById[ing.id];
      const parsedOrig = parseQuantity(ing.quantity, { unitHint: ing.unit });
      isMainInputAdjusted = mainInput.changedFromOriginal;
      baseScaled = {
        ingredientId: ing.id,
        originalQuantity: ing.quantity,
        originalUnit: ing.unit,
        displayQuantity: mainInput.quantity,
        displayUnit: mainInput.unit,
        parsedOriginal: parsedOrig,
        scaledNumericValue: mainInput.numericGrams,
        scaledRange: null,
        status: mainInput.changedFromOriginal ? 'scaled' : 'original',
        wasScaled: mainInput.changedFromOriginal,
        wasUnitConverted:
          lookupUnit(mainInput.unit).canonical !== lookupUnit(ing.unit).canonical,
        usedDensity: false,
        note: null,
      };
    } else if (cls.excludedFromScaling) {
      baseScaled = buildExcludedScaledResult(
        ing,
        'Đã đánh dấu giữ nguyên (không nhân theo tỷ lệ công thức).'
      );
    } else {
      baseScaled = scaleSingleIngredient(ing, scaleFactor, {
        useCommaDecimal: params.useCommaDecimal,
      });
    }

    if (manual) {
      return {
        ...baseScaled,
        ingredient: ing,
        displayQuantity: manual.quantity,
        displayUnit: manual.unit,
        wasScaled: baseScaled.wasScaled || manual.quantity !== ing.quantity,
        wasUnitConverted: baseScaled.wasUnitConverted || manual.unit !== ing.unit,
        isReference,
        isStrongSeasoning,
        wasManuallyEdited: true,
        role: cls.role,
        includeInMainTotal: cls.includeInMainTotal,
        excludedFromScaling: cls.excludedFromScaling,
        isUserClassified: cls.isUserClassified,
        isSeasoning,
        surplusAmount: surplusInfo ? surplusInfo.amount : null,
        surplusUnit: surplusInfo ? surplusInfo.unit : null,
        surplusDisplay: surplusInfo ? surplusInfo.display : null,
        isBottleneck: bottleneckIngredientId === ing.id,
        isMainInputAdjusted,
        inputError: itemError,
      };
    }

    return {
      ...baseScaled,
      ingredient: ing,
      isReference,
      isStrongSeasoning,
      wasManuallyEdited: false,
      role: cls.role,
      includeInMainTotal: cls.includeInMainTotal,
      excludedFromScaling: cls.excludedFromScaling,
      isUserClassified: cls.isUserClassified,
      isSeasoning,
      surplusAmount: surplusInfo ? surplusInfo.amount : null,
      surplusUnit: surplusInfo ? surplusInfo.unit : null,
      surplusDisplay: surplusInfo ? surplusInfo.display : null,
      isBottleneck: bottleneckIngredientId === ing.id,
      isMainInputAdjusted,
      inputError: itemError,
    };
  });

  const itemsById: Record<string, IngredientScaledItemResult> = {};
  for (const item of items) {
    itemsById[item.ingredientId] = item;
  }

  const hasStrongSeasoning = items.some(
    (it) => it.isStrongSeasoning && !it.excludedFromScaling
  );
  const seasoningNote =
    hasStrongSeasoning && hasValidCalculation ? SEASONING_REFERENCE_NOTE : null;

  let adjustedYieldValue: number | null = null;
  let adjustedYieldLabel: string | null = null;
  if (
    hasValidCalculation &&
    recipe.yield?.value !== undefined &&
    recipe.yield?.value !== null &&
    recipe.yield.value > 0
  ) {
    adjustedYieldValue = cleanFloat(recipe.yield.value * scaleFactor);
    const unitLabel =
      recipe.yield.unit === 'servings' ? 'người ăn' : recipe.yield.unit || '';
    const qtyText = formatScalarQuantity(adjustedYieldValue, recipe.yield.unit || '', {
      useCommaDecimal: params.useCommaDecimal,
    });
    adjustedYieldLabel = [qtyText, unitLabel].filter(Boolean).join(' ').trim();
  }

  return {
    mode,
    referenceIngredient,
    referenceCheck,
    canCalculate,
    hasValidCalculation,
    referenceError,
    inputError,
    error: globalError,
    scaleFactor,
    actualInReferenceUnit,
    percentChangeSummary: hasValidCalculation
      ? formatPercentChangeSummary(scaleFactor)
      : null,
    hasStrongSeasoning,
    seasoningNote,
    adjustedYieldValue,
    adjustedYieldLabel,
    originalMainTotalGrams,
    newMainTotalGrams,
    mainTotalIncludedIds,
    mainTotalBlockingIssues,
    bottleneckIngredientId,
    hasSurplusIngredients: Object.keys(surplusById).length > 0,
    items,
    itemsById,
  };
}

/**
 * Phase 17 backwards-compatible entry point (Mode A: single ingredient scaling).
 * Delegates directly to `scaleRecipeSmart` with mode: 'single'.
 */
export function scaleRecipeByAvailableIngredient(
  recipe: Recipe,
  params: ScaleByIngredientParams
): ScaleByIngredientResult {
  return scaleRecipeSmart(recipe, {
    mode: 'single',
    referenceIngredientId: params.referenceIngredientId,
    actualQuantityInput: params.actualQuantityInput,
    actualUnit: params.actualUnit,
    confirmAmbiguousCupAsUs: params.confirmAmbiguousCupAsUs,
    manualEdits: params.manualEdits,
    classificationOverrides: params.classificationOverrides,
    useCommaDecimal: params.useCommaDecimal,
  });
}
