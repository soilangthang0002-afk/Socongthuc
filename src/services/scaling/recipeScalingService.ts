import { Ingredient, Recipe } from '../../types/recipe';
import { cleanFloat } from './fractionUtils';
import { formatRangeQuantity, formatScalarQuantity } from './quantityFormatter';
import { ParsedQuantity, parseQuantity } from './quantityParser';
import { validateRecipeYieldForScaling } from './scalingValidation';
import { convertParsedQuantity, convertScalarValue } from './unitConversionService';
import { IngredientDensityReference, lookupUnit } from './unitRegistry';

export type IngredientScalingStatus =
  | 'scaled'
  | 'original'
  | 'unchanged_empty'
  | 'unchanged_qualitative'
  | 'unchanged_unparseable'
  | 'conversion_blocked';

export interface ScaledIngredientResult {
  ingredientId: string;
  originalQuantity: string;
  originalUnit: string;
  displayQuantity: string;
  displayUnit: string;
  parsedOriginal: ParsedQuantity;
  scaledNumericValue: number | null;
  scaledRange: { min: number; max: number } | null;
  status: IngredientScalingStatus;
  wasScaled: boolean;
  wasUnitConverted: boolean;
  usedDensity: boolean;
  note: string | null;
}

export interface RecipeScalingOptions {
  /**
   * Desired target yield value expressed in `targetYieldUnit` (or recipe's original yield unit if omitted).
   */
  targetYieldValue?: number | null;
  targetYieldUnit?: string | null;
  /**
   * Per-ingredient target unit overrides requested by user (key = ingredient.id).
   */
  unitOverrides?: Record<string, string>;
  /**
   * Ingredient IDs where user explicitly confirmed ambiguous "cup" should be treated as US cup (240 ml).
   */
  confirmedUsCupIds?: Record<string, boolean>;
  /**
   * Optional verified density map for future/explicit use (key = ingredientId or lowercase nameVi).
   */
  densityMap?: Record<string, IngredientDensityReference>;
  useCommaDecimal?: boolean;
}

export interface RecipeScalingResult {
  canScaleYield: boolean;
  yieldValidationMessage: string | null;
  scaleFactor: number;
  isModifiedFromOriginal: boolean;
  originalYieldValue: number | null;
  originalYieldUnit: string;
  effectiveTargetYieldValue: number | null;
  effectiveTargetYieldUnit: string;
  ingredientsById: Record<string, ScaledIngredientResult>;
  items: ScaledIngredientResult[];
}

type NumericParsedQuantity = Extract<ParsedQuantity, { kind: 'scalar' | 'range' }>;

function scaleParsed(parsed: NumericParsedQuantity, factor: number): NumericParsedQuantity {
  if (factor === 1) return parsed;
  if (parsed.kind === 'scalar') {
    return {
      ...parsed,
      value: cleanFloat(parsed.value * factor),
    };
  }
  return {
    ...parsed,
    min: cleanFloat(parsed.min * factor),
    max: cleanFloat(parsed.max * factor),
  };
}

export function scaleSingleIngredient(
  ingredient: Ingredient,
  scaleFactor: number,
  options?: {
    targetUnit?: string;
    confirmAmbiguousCupAsUs?: boolean;
    densityRef?: IngredientDensityReference | null;
    useCommaDecimal?: boolean;
  }
): ScaledIngredientResult {
  const origUnit = ingredient.unit || '';
  const parsed = parseQuantity(ingredient.quantity, { unitHint: origUnit });
  const targetUnit = options?.targetUnit?.trim();
  const wantsConversion = Boolean(
    targetUnit && lookupUnit(targetUnit).canonical !== lookupUnit(origUnit).canonical
  );

  // Empty quantity -> preserve cleanly
  if (parsed.kind === 'empty') {
    return {
      ingredientId: ingredient.id,
      originalQuantity: ingredient.quantity,
      originalUnit: origUnit,
      displayQuantity: '',
      displayUnit: origUnit,
      parsedOriginal: parsed,
      scaledNumericValue: null,
      scaledRange: null,
      status: 'unchanged_empty',
      wasScaled: false,
      wasUnitConverted: false,
      usedDensity: false,
      note: wantsConversion
        ? 'Chưa có định lượng số để quy đổi đơn vị.'
        : 'Nguyên liệu chưa có định lượng số nên giữ nguyên.',
    };
  }

  // Qualitative or unparseable quantity -> preserve verbatim, never coerce to 0
  if (parsed.kind === 'unscalable_text') {
    return {
      ingredientId: ingredient.id,
      originalQuantity: ingredient.quantity,
      originalUnit: origUnit,
      displayQuantity: ingredient.quantity,
      displayUnit: origUnit,
      parsedOriginal: parsed,
      scaledNumericValue: null,
      scaledRange: null,
      status:
        parsed.reason === 'qualitative' ? 'unchanged_qualitative' : 'unchanged_unparseable',
      wasScaled: false,
      wasUnitConverted: false,
      usedDensity: false,
      note:
        parsed.reason === 'qualitative'
          ? 'Định lượng theo khẩu vị / ước lượng được giữ nguyên.'
          : 'Định lượng không phải dạng số chuẩn nên được giữ nguyên.',
    };
  }

  const scaledParsed = scaleParsed(parsed, scaleFactor);
  const wasScaled = scaleFactor !== 1;

  // Apply explicit unit conversion if requested
  if (wantsConversion && targetUnit) {
    const conv = convertParsedQuantity(scaledParsed, origUnit, targetUnit, {
      confirmAmbiguousCupAsUs: options?.confirmAmbiguousCupAsUs,
      densityRef: options?.densityRef,
    });

    if (conv.ok) {
      if (conv.kind === 'scalar') {
        return {
          ingredientId: ingredient.id,
          originalQuantity: ingredient.quantity,
          originalUnit: origUnit,
          displayQuantity: formatScalarQuantity(conv.value, conv.unit, {
            useCommaDecimal: options?.useCommaDecimal,
          }),
          displayUnit: conv.unit,
          parsedOriginal: parsed,
          scaledNumericValue: conv.value,
          scaledRange: null,
          status: wasScaled ? 'scaled' : 'original',
          wasScaled,
          wasUnitConverted: true,
          usedDensity: conv.usedDensity,
          note: conv.note || null,
        };
      }

      return {
        ingredientId: ingredient.id,
        originalQuantity: ingredient.quantity,
        originalUnit: origUnit,
        displayQuantity: formatRangeQuantity(conv.min, conv.max, conv.separator, conv.unit, {
          useCommaDecimal: options?.useCommaDecimal,
        }),
        displayUnit: conv.unit,
        parsedOriginal: parsed,
        scaledNumericValue: null,
        scaledRange: { min: conv.min, max: conv.max },
        status: wasScaled ? 'scaled' : 'original',
        wasScaled,
        wasUnitConverted: true,
        usedDensity: conv.usedDensity,
        note: conv.note || null,
      };
    }

    // Conversion safely blocked -> keep scaled (or original) value in original unit and report reason
    const fallbackQty =
      scaledParsed.kind === 'scalar'
        ? wasScaled
          ? formatScalarQuantity(scaledParsed.value, origUnit, {
              useCommaDecimal: options?.useCommaDecimal,
            })
          : ingredient.quantity
        : wasScaled
          ? formatRangeQuantity(
              scaledParsed.min,
              scaledParsed.max,
              scaledParsed.separator,
              origUnit,
              { useCommaDecimal: options?.useCommaDecimal }
            )
          : ingredient.quantity;

    return {
      ingredientId: ingredient.id,
      originalQuantity: ingredient.quantity,
      originalUnit: origUnit,
      displayQuantity: fallbackQty,
      displayUnit: origUnit,
      parsedOriginal: parsed,
      scaledNumericValue: scaledParsed.kind === 'scalar' ? scaledParsed.value : null,
      scaledRange:
        scaledParsed.kind === 'range'
          ? { min: scaledParsed.min, max: scaledParsed.max }
          : null,
      status: 'conversion_blocked',
      wasScaled,
      wasUnitConverted: false,
      usedDensity: false,
      note: conv.message,
    };
  }

  // No unit conversion requested: if not scaled, preserve original string verbatim
  if (!wasScaled) {
    return {
      ingredientId: ingredient.id,
      originalQuantity: ingredient.quantity,
      originalUnit: origUnit,
      displayQuantity: ingredient.quantity,
      displayUnit: origUnit,
      parsedOriginal: parsed,
      scaledNumericValue: parsed.kind === 'scalar' ? parsed.value : null,
      scaledRange: parsed.kind === 'range' ? { min: parsed.min, max: parsed.max } : null,
      status: 'original',
      wasScaled: false,
      wasUnitConverted: false,
      usedDensity: false,
      note: null,
    };
  }

  if (scaledParsed.kind === 'scalar') {
    return {
      ingredientId: ingredient.id,
      originalQuantity: ingredient.quantity,
      originalUnit: origUnit,
      displayQuantity: formatScalarQuantity(scaledParsed.value, origUnit, {
        useCommaDecimal: options?.useCommaDecimal,
      }),
      displayUnit: origUnit,
      parsedOriginal: parsed,
      scaledNumericValue: scaledParsed.value,
      scaledRange: null,
      status: 'scaled',
      wasScaled: true,
      wasUnitConverted: false,
      usedDensity: false,
      note: null,
    };
  }

  return {
    ingredientId: ingredient.id,
    originalQuantity: ingredient.quantity,
    originalUnit: origUnit,
    displayQuantity: formatRangeQuantity(
      scaledParsed.min,
      scaledParsed.max,
      scaledParsed.separator,
      origUnit,
      { useCommaDecimal: options?.useCommaDecimal }
    ),
    displayUnit: origUnit,
    parsedOriginal: parsed,
    scaledNumericValue: null,
    scaledRange: { min: scaledParsed.min, max: scaledParsed.max },
    status: 'scaled',
    wasScaled: true,
    wasUnitConverted: false,
    usedDensity: false,
    note: null,
  };
}

/**
 * Pure Recipe Calculation Engine.
 * Takes an immutable Recipe + scaling/conversion parameters and returns computed display rows
 * without EVER mutating the original Recipe or writing to IndexedDB.
 */
export function scaleRecipe(
  recipe: Recipe,
  options: RecipeScalingOptions = {}
): RecipeScalingResult {
  const yieldCheck = validateRecipeYieldForScaling(recipe);
  const originalUnit = yieldCheck.baseUnit;
  const targetUnit = options.targetYieldUnit || originalUnit;

  let scaleFactor = 1;
  let effectiveTargetValue: number | null = yieldCheck.baseValue;
  let effectiveTargetUnit = originalUnit;
  let validationMsg = yieldCheck.message || null;

  if (
    yieldCheck.canScale &&
    yieldCheck.baseValue !== null &&
    options.targetYieldValue !== undefined &&
    options.targetYieldValue !== null
  ) {
    if (
      lookupUnit(targetUnit).canonical !== lookupUnit(originalUnit).canonical
    ) {
      const yieldConv = convertScalarValue(
        options.targetYieldValue,
        targetUnit,
        originalUnit
      );
      if (yieldConv.ok) {
        scaleFactor = cleanFloat(yieldConv.value / yieldCheck.baseValue);
        effectiveTargetValue = options.targetYieldValue;
        effectiveTargetUnit = targetUnit;
      } else {
        validationMsg = yieldConv.message;
        scaleFactor = 1;
        effectiveTargetValue = yieldCheck.baseValue;
        effectiveTargetUnit = originalUnit;
      }
    } else {
      scaleFactor = cleanFloat(options.targetYieldValue / yieldCheck.baseValue);
      effectiveTargetValue = options.targetYieldValue;
      effectiveTargetUnit = targetUnit;
    }
  } else if (
    yieldCheck.canScale &&
    yieldCheck.baseValue !== null &&
    targetUnit &&
    lookupUnit(targetUnit).canonical !== lookupUnit(originalUnit).canonical
  ) {
    const convBase = convertScalarValue(yieldCheck.baseValue, originalUnit, targetUnit);
    if (convBase.ok) {
      effectiveTargetValue = convBase.value;
      effectiveTargetUnit = targetUnit;
    }
  }

  const items: ScaledIngredientResult[] = recipe.ingredients.map((ing) => {
    const densityRef =
      options.densityMap?.[ing.id] ||
      options.densityMap?.[ing.nameVi.trim().toLowerCase()] ||
      null;

    return scaleSingleIngredient(ing, scaleFactor, {
      targetUnit: options.unitOverrides?.[ing.id],
      confirmAmbiguousCupAsUs: Boolean(options.confirmedUsCupIds?.[ing.id]),
      densityRef,
      useCommaDecimal: options.useCommaDecimal,
    });
  });

  const ingredientsById: Record<string, ScaledIngredientResult> = {};
  for (const item of items) {
    ingredientsById[item.ingredientId] = item;
  }

  const anyUnitConverted = items.some((i) => i.wasUnitConverted);

  return {
    canScaleYield: yieldCheck.canScale,
    yieldValidationMessage: validationMsg,
    scaleFactor,
    isModifiedFromOriginal: scaleFactor !== 1 || anyUnitConverted,
    originalYieldValue: yieldCheck.baseValue,
    originalYieldUnit: originalUnit,
    effectiveTargetYieldValue: effectiveTargetValue,
    effectiveTargetYieldUnit: effectiveTargetUnit,
    ingredientsById,
    items,
  };
}
