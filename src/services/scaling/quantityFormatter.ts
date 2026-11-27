import { cleanFloat, toCommonFractionString } from './fractionUtils';
import { lookupUnit } from './unitRegistry';

export interface FormatQuantityOptions {
  /**
   * When undefined, automatically uses clean decimals for metric units (mg, g, kg, ml, l)
   * and prefers common readable fractions (1/2, 1/4, 3/4, 1 1/2...) for count/kitchen units.
   */
  preferFractions?: boolean;
  useCommaDecimal?: boolean;
}

const METRIC_CANONICAL_UNITS = new Set(['mg', 'g', 'kg', 'ml', 'l']);

/**
 * Formats a positive numeric quantity for clear cooking display without mutating stored data.
 */
export function formatScalarQuantity(
  value: number,
  unit: string,
  options?: FormatQuantityOptions
): string {
  if (!Number.isFinite(value)) return '';
  const cleaned = cleanFloat(value);
  if (cleaned === 0) return '0';

  const unitInfo = lookupUnit(unit);
  const isMetric = METRIC_CANONICAL_UNITS.has(unitInfo.canonical);
  const shouldUseFraction =
    options?.preferFractions !== undefined ? options.preferFractions : !isMetric;

  if (shouldUseFraction) {
    const frac = toCommonFractionString(cleaned);
    if (frac) return frac;
  }

  // Round to max 2 decimals for normal display, or 3 decimals for tiny amounts < 0.1
  const decimals = cleaned < 0.1 ? 3 : 2;
  const factor = 10 ** decimals;
  const rounded = Math.round((cleaned + Number.EPSILON) * factor) / factor;

  // Avoid displaying 0 for tiny positive non-zero amounts
  const finalVal = rounded === 0 && cleaned > 0 ? cleaned : rounded;
  let str = Number.isInteger(finalVal)
    ? String(finalVal)
    : finalVal.toFixed(decimals).replace(/\.?0+$/, '');

  if (options?.useCommaDecimal) {
    str = str.replace('.', ',');
  }
  return str;
}

export function formatRangeQuantity(
  min: number,
  max: number,
  separator: string,
  unit: string,
  options?: FormatQuantityOptions
): string {
  const minStr = formatScalarQuantity(min, unit, options);
  const maxStr = formatScalarQuantity(max, unit, options);
  return `${minStr}${separator}${maxStr}`;
}
