import { Ingredient, Recipe } from '../../types/recipe';
import { cleanFloat } from './fractionUtils';
import { formatScalarQuantity } from './quantityFormatter';
import { parseQuantity } from './quantityParser';
import {
  scaleSingleIngredient,
  ScaledIngredientResult,
} from './recipeScalingService';
import { MAX_SCALE_FACTOR } from './scalingValidation';
import { convertScalarValue, getCompatibleUnitsForUnit } from './unitConversionService';
import { lookupUnit } from './unitRegistry';

export const SEASONING_REFERENCE_NOTE =
  'Định lượng gia vị là mức tham khảo. Hãy nêm nếm và điều chỉnh theo khẩu vị.';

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
}

export interface ScaleByIngredientParams {
  referenceIngredientId: string | null;
  actualQuantityInput: string;
  actualUnit?: string;
  confirmAmbiguousCupAsUs?: boolean;
  manualEdits?: Record<string, ManualIngredientEdit>;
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

export function inspectReferenceIngredient(
  ingredient: Ingredient
): ReferenceIngredientCheck {
  const parsed = parseQuantity(ingredient.quantity);
  const baseUnit = (ingredient.unit || '').trim();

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

export function validateActualIngredientInput(rawInput: string): {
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
      error: 'Không chấp nhận số âm. Vui lòng nhập số lượng lớn hơn 0.',
    };
  }

  if (!/^\d+([.,]\d+)?$/.test(trimmed)) {
    return {
      valid: false,
      value: null,
      error: 'Giá trị nhập không hợp lệ. Vui lòng chỉ nhập số (ví dụ: 600 hoặc 0.5).',
    };
  }

  const parsed = Number.parseFloat(trimmed.replace(',', '.'));
  if (!Number.isFinite(parsed)) {
    return {
      valid: false,
      value: null,
      error: 'Giá trị nhập không hợp lệ.',
    };
  }

  if (parsed <= 0) {
    return {
      valid: false,
      value: null,
      error: 'Số lượng thực tế phải lớn hơn 0.',
    };
  }

  return {
    valid: true,
    value: cleanFloat(parsed),
    error: null,
  };
}

function formatPercentChangeSummary(scaleFactor: number): string {
  if (scaleFactor === 1) {
    return 'Giữ nguyên tỷ lệ công thức gốc (100%).';
  }
  const deltaPercent = Math.round((scaleFactor - 1) * 1000) / 10;
  const absDelta = Math.abs(deltaPercent)
    .toFixed(1)
    .replace(/\.0$/, '');
  const ratioPercent = Math.round(scaleFactor * 1000) / 10;
  const ratioStr = ratioPercent.toFixed(1).replace(/\.0$/, '');

  if (scaleFactor < 1) {
    return `Công thức đã giảm ${absDelta}% (tỷ lệ ${ratioStr}%).`;
  }
  return `Công thức đã tăng ${absDelta}% (tỷ lệ ${ratioStr}%).`;
}

/**
 * Pure calculation engine for scaling an entire recipe based on the available quantity
 * of any chosen ingredient. Reuses `scaleSingleIngredient` and `unitConversionService`
 * without mutating the source Recipe or touching IndexedDB.
 */
export function scaleRecipeByAvailableIngredient(
  recipe: Recipe,
  params: ScaleByIngredientParams
): ScaleByIngredientResult {
  const refIng = params.referenceIngredientId
    ? recipe.ingredients.find((i) => i.id === params.referenceIngredientId) ?? null
    : null;

  const refCheck = refIng ? inspectReferenceIngredient(refIng) : null;

  let scaleFactor = 1;
  let actualInReferenceUnit: number | null = null;
  let referenceError: string | null = null;
  let inputError: string | null = null;
  let hasValidCalculation = false;

  if (refIng && refCheck) {
    if (!refCheck.usable || refCheck.baseValue === null) {
      referenceError = refCheck.message || 'Không thể dùng nguyên liệu này làm chuẩn.';
    } else {
      const inputCheck = validateActualIngredientInput(params.actualQuantityInput);
      if (!inputCheck.valid || inputCheck.value === null) {
        inputError = inputCheck.error;
      } else {
        const chosenUnit = (params.actualUnit || refCheck.baseUnit).trim();
        if (lookupUnit(chosenUnit).canonical !== lookupUnit(refCheck.baseUnit).canonical) {
          const conv = convertScalarValue(inputCheck.value, chosenUnit, refCheck.baseUnit, {
            confirmAmbiguousCupAsUs: params.confirmAmbiguousCupAsUs,
          });
          if (!conv.ok) {
            inputError = conv.message;
          } else {
            actualInReferenceUnit = conv.value;
          }
        } else {
          actualInReferenceUnit = inputCheck.value;
        }

        if (actualInReferenceUnit !== null && !inputError) {
          const ratio = cleanFloat(actualInReferenceUnit / refCheck.baseValue);
          if (!Number.isFinite(ratio) || ratio <= 0) {
            inputError = 'Không thể tính tỷ lệ hợp lệ từ giá trị này.';
          } else if (ratio > MAX_SCALE_FACTOR) {
            inputError = `Tỷ lệ điều chỉnh quá lớn (tối đa gấp ${MAX_SCALE_FACTOR} lần công thức gốc).`;
          } else {
            scaleFactor = ratio;
            hasValidCalculation = true;
          }
        }
      }
    }
  }

  const items: IngredientScaledItemResult[] = recipe.ingredients.map((ing) => {
    const baseScaled = scaleSingleIngredient(ing, scaleFactor, {
      useCommaDecimal: params.useCommaDecimal,
    });
    const manual = params.manualEdits?.[ing.id];
    const isStrongSeasoning = isStrongSeasoningIngredient(ing);
    const isReference = Boolean(refIng && ing.id === refIng.id);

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
      };
    }

    return {
      ...baseScaled,
      ingredient: ing,
      isReference,
      isStrongSeasoning,
      wasManuallyEdited: false,
    };
  });

  const itemsById: Record<string, IngredientScaledItemResult> = {};
  for (const item of items) {
    itemsById[item.ingredientId] = item;
  }

  const hasStrongSeasoning = items.some((it) => it.isStrongSeasoning);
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
    referenceIngredient: refIng,
    referenceCheck: refCheck,
    canCalculate: Boolean(refCheck?.usable),
    hasValidCalculation,
    referenceError,
    inputError,
    scaleFactor,
    actualInReferenceUnit,
    percentChangeSummary: hasValidCalculation
      ? formatPercentChangeSummary(scaleFactor)
      : null,
    hasStrongSeasoning,
    seasoningNote,
    adjustedYieldValue,
    adjustedYieldLabel,
    items,
    itemsById,
  };
}
