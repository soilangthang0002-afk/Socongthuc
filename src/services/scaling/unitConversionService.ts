import { cleanFloat } from './fractionUtils';
import { ParsedQuantity } from './quantityParser';
import {
  CONVERTIBLE_MASS_UNITS,
  CONVERTIBLE_VOLUME_UNITS,
  IngredientDensityReference,
  lookupUnit,
} from './unitRegistry';

export type ConversionFailureReason =
  | 'ambiguous_cup'
  | 'missing_density'
  | 'incompatible_units'
  | 'unscalable_quantity'
  | 'unknown_unit';

export interface ConversionSuccess {
  ok: true;
  value: number;
  fromCanonical: string;
  toCanonical: string;
  usedDensity: boolean;
  note?: string;
}

export interface ConversionFailure {
  ok: false;
  reason: ConversionFailureReason;
  message: string;
}

export type ScalarConversionResult = ConversionSuccess | ConversionFailure;

export interface ConversionOptions {
  confirmAmbiguousCupAsUs?: boolean;
  densityRef?: IngredientDensityReference | null;
}

export function getCompatibleUnitsForUnit(
  rawUnit: string,
  options?: { confirmAmbiguousCupAsUs?: boolean }
): string[] {
  const info = lookupUnit(rawUnit);
  if (info.category === 'mass') {
    return [...CONVERTIBLE_MASS_UNITS];
  }
  if (info.category === 'volume') {
    return [...CONVERTIBLE_VOLUME_UNITS];
  }
  if (info.requiresCupConfirmation && options?.confirmAmbiguousCupAsUs) {
    return [...CONVERTIBLE_VOLUME_UNITS];
  }
  return [];
}

export function convertScalarValue(
  value: number,
  fromUnitRaw: string,
  toUnitRaw: string,
  options?: ConversionOptions
): ScalarConversionResult {
  if (!Number.isFinite(value) || value < 0) {
    return {
      ok: false,
      reason: 'unscalable_quantity',
      message: 'Giá trị định lượng không hợp lệ để quy đổi.',
    };
  }

  const fromInfo = lookupUnit(fromUnitRaw);
  const toInfo = lookupUnit(toUnitRaw);

  if (!fromInfo.raw || !toInfo.raw) {
    return {
      ok: false,
      reason: 'unknown_unit',
      message: 'Thiếu đơn vị gốc hoặc đơn vị đích để quy đổi.',
    };
  }

  // Same canonical unit -> identity conversion
  if (fromInfo.canonical === toInfo.canonical) {
    return {
      ok: true,
      value: cleanFloat(value),
      fromCanonical: fromInfo.canonical,
      toCanonical: toInfo.canonical,
      usedDensity: false,
    };
  }

  // Ambiguous "cup" check (do not assume US cup = 240ml unless confirmed)
  if (
    (fromInfo.requiresCupConfirmation || toInfo.requiresCupConfirmation) &&
    !options?.confirmAmbiguousCupAsUs
  ) {
    return {
      ok: false,
      reason: 'ambiguous_cup',
      message:
        'Đơn vị "cup" chưa xác định chuẩn đo lường (US cup 240 ml hay hệ khác). Cần xác nhận dùng US cup trước khi quy đổi.',
    };
  }

  const effectiveFromCat =
    fromInfo.requiresCupConfirmation && options?.confirmAmbiguousCupAsUs
      ? 'volume'
      : fromInfo.category;
  const effectiveFromFactor =
    fromInfo.requiresCupConfirmation && options?.confirmAmbiguousCupAsUs
      ? 240
      : fromInfo.baseFactor;
  const effectiveFromCanonical =
    fromInfo.requiresCupConfirmation && options?.confirmAmbiguousCupAsUs
      ? 'US cup'
      : fromInfo.canonical;

  const effectiveToCat =
    toInfo.requiresCupConfirmation && options?.confirmAmbiguousCupAsUs
      ? 'volume'
      : toInfo.category;
  const effectiveToFactor =
    toInfo.requiresCupConfirmation && options?.confirmAmbiguousCupAsUs
      ? 240
      : toInfo.baseFactor;
  const effectiveToCanonical =
    toInfo.requiresCupConfirmation && options?.confirmAmbiguousCupAsUs
      ? 'US cup'
      : toInfo.canonical;

  // Same compatible category (mass <-> mass or volume <-> volume)
  if (
    (effectiveFromCat === 'mass' && effectiveToCat === 'mass') ||
    (effectiveFromCat === 'volume' && effectiveToCat === 'volume')
  ) {
    if (effectiveFromFactor === null || effectiveToFactor === null) {
      return {
        ok: false,
        reason: 'incompatible_units',
        message: `Không thể quy đổi từ "${fromInfo.raw}" sang "${toInfo.raw}".`,
      };
    }
    const baseValue = value * effectiveFromFactor;
    const converted = cleanFloat(baseValue / effectiveToFactor);
    return {
      ok: true,
      value: converted,
      fromCanonical: effectiveFromCanonical,
      toCanonical: effectiveToCanonical,
      usedDensity: false,
    };
  }

  // Cross-category mass <-> volume requires explicit density reference
  const isMassVolumePair =
    (effectiveFromCat === 'mass' && effectiveToCat === 'volume') ||
    (effectiveFromCat === 'volume' && effectiveToCat === 'mass');

  if (isMassVolumePair) {
    const density = options?.densityRef;
    if (!density || !Number.isFinite(density.gramsPerMl) || density.gramsPerMl <= 0) {
      return {
        ok: false,
        reason: 'missing_density',
        message: `Không thể quy đổi giữa "${fromInfo.raw}" và "${toInfo.raw}" vì chưa có dữ liệu mật độ đáng tin cậy cho nguyên liệu này.`,
      };
    }

    if (effectiveFromFactor === null || effectiveToFactor === null) {
      return {
        ok: false,
        reason: 'incompatible_units',
        message: `Không thể quy đổi từ "${fromInfo.raw}" sang "${toInfo.raw}".`,
      };
    }

    if (effectiveFromCat === 'volume' && effectiveToCat === 'mass') {
      const ml = value * effectiveFromFactor;
      const grams = ml * density.gramsPerMl;
      return {
        ok: true,
        value: cleanFloat(grams / effectiveToFactor),
        fromCanonical: effectiveFromCanonical,
        toCanonical: effectiveToCanonical,
        usedDensity: true,
        note: `Quy đổi tham khảo theo mật độ ${density.gramsPerMl} g/ml (${density.sourceLabel}).`,
      };
    } else {
      const grams = value * effectiveFromFactor;
      const ml = grams / density.gramsPerMl;
      return {
        ok: true,
        value: cleanFloat(ml / effectiveToFactor),
        fromCanonical: effectiveFromCanonical,
        toCanonical: effectiveToCanonical,
        usedDensity: true,
        note: `Quy đổi tham khảo theo mật độ ${density.gramsPerMl} g/ml (${density.sourceLabel}).`,
      };
    }
  }

  // Count, special, or unknown units cannot convert into mass/volume/other count units
  return {
    ok: false,
    reason: 'incompatible_units',
    message: `Không thể quy đổi trực tiếp từ "${fromInfo.raw}" sang "${toInfo.raw}" vì hai đơn vị không tương thích.`,
  };
}

export type QuantityConversionResult =
  | {
      ok: true;
      kind: 'scalar';
      value: number;
      unit: string;
      usedDensity: boolean;
      note?: string;
    }
  | {
      ok: true;
      kind: 'range';
      min: number;
      max: number;
      separator: string;
      unit: string;
      usedDensity: boolean;
      note?: string;
    }
  | ConversionFailure;

export function convertParsedQuantity(
  parsed: ParsedQuantity,
  fromUnit: string,
  toUnit: string,
  options?: ConversionOptions
): QuantityConversionResult {
  if (parsed.kind === 'empty' || parsed.kind === 'unscalable_text') {
    return {
      ok: false,
      reason: 'unscalable_quantity',
      message: 'Định lượng dạng mô tả hoặc chưa xác định nên giữ nguyên.',
    };
  }

  if (parsed.kind === 'scalar') {
    const res = convertScalarValue(parsed.value, fromUnit, toUnit, options);
    if (!res.ok) return res;
    return {
      ok: true,
      kind: 'scalar',
      value: res.value,
      unit: res.toCanonical,
      usedDensity: res.usedDensity,
      note: res.note,
    };
  }

  const minRes = convertScalarValue(parsed.min, fromUnit, toUnit, options);
  if (!minRes.ok) return minRes;
  const maxRes = convertScalarValue(parsed.max, fromUnit, toUnit, options);
  if (!maxRes.ok) return maxRes;

  return {
    ok: true,
    kind: 'range',
    min: minRes.value,
    max: maxRes.value,
    separator: parsed.separator,
    unit: minRes.toCanonical,
    usedDensity: minRes.usedDensity,
    note: minRes.note,
  };
}
