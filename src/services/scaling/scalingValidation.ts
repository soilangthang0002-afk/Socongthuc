import { Recipe } from '../../types/recipe';

export const MAX_SCALE_FACTOR = 1000;

export interface RecipeYieldValidation {
  canScale: boolean;
  reason?: 'missing_yield' | 'invalid_yield';
  message?: string;
  baseValue: number | null;
  baseUnit: string;
}

export function validateRecipeYieldForScaling(recipe: Recipe): RecipeYieldValidation {
  const y = recipe.yield;
  if (!y || y.value === null || y.value === undefined) {
    return {
      canScale: false,
      reason: 'missing_yield',
      message:
        recipe.mainCategory === 'food'
          ? 'Công thức chưa có số khẩu phần gốc. Hãy bổ sung khẩu phần gốc trong phần Chỉnh sửa để sử dụng tính năng điều chỉnh.'
          : 'Công thức chưa có sản lượng gốc. Hãy bổ sung sản lượng gốc trong phần Chỉnh sửa để sử dụng tính năng điều chỉnh tỷ lệ.',
      baseValue: null,
      baseUnit: y?.unit || (recipe.mainCategory === 'food' ? 'servings' : 'ml'),
    };
  }

  if (typeof y.value !== 'number' || !Number.isFinite(y.value) || y.value <= 0) {
    return {
      canScale: false,
      reason: 'invalid_yield',
      message: 'Khẩu phần hoặc sản lượng gốc phải là số lớn hơn 0 để tính tỷ lệ.',
      baseValue: null,
      baseUnit: y.unit || (recipe.mainCategory === 'food' ? 'servings' : 'ml'),
    };
  }

  return {
    canScale: true,
    baseValue: y.value,
    baseUnit: y.unit || (recipe.mainCategory === 'food' ? 'servings' : 'ml'),
  };
}

export interface TargetYieldInputValidation {
  isValid: boolean;
  numericValue: number | null;
  errorMessage: string | null;
}

/**
 * Parses and validates direct user input in the scaling field (supports "." and ",").
 */
export function validateTargetYieldInput(
  rawInput: string,
  baseValueInSameUnit: number | null
): TargetYieldInputValidation {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      isValid: false,
      numericValue: null,
      errorMessage: 'Vui lòng nhập giá trị lớn hơn 0.',
    };
  }

  if (!/^-?\d+([.,]\d+)?$/.test(trimmed)) {
    return {
      isValid: false,
      numericValue: null,
      errorMessage: 'Giá trị điều chỉnh phải là một số hợp lệ.',
    };
  }

  const parsed = Number.parseFloat(trimmed.replace(',', '.'));
  if (!Number.isFinite(parsed)) {
    return {
      isValid: false,
      numericValue: null,
      errorMessage: 'Giá trị không hợp lệ.',
    };
  }

  if (parsed <= 0) {
    return {
      isValid: false,
      numericValue: null,
      errorMessage: 'Khẩu phần hoặc sản lượng phải lớn hơn 0.',
    };
  }

  if (baseValueInSameUnit && baseValueInSameUnit > 0) {
    const ratio = parsed / baseValueInSameUnit;
    if (ratio > MAX_SCALE_FACTOR) {
      return {
        isValid: false,
        numericValue: null,
        errorMessage: `Tỷ lệ điều chỉnh quá lớn (tối đa gấp ${MAX_SCALE_FACTOR} lần công thức gốc).`,
      };
    }
  } else if (parsed > 1_000_000) {
    return {
      isValid: false,
      numericValue: null,
      errorMessage: 'Giá trị nhập vượt quá giới hạn hợp lý.',
    };
  }

  return {
    isValid: true,
    numericValue: parsed,
    errorMessage: null,
  };
}
