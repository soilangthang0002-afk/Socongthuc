const UNICODE_FRACTIONS: Record<string, [number, number]> = {
  '¼': [1, 4],
  '½': [1, 2],
  '¾': [3, 4],
  '⅐': [1, 7],
  '⅑': [1, 9],
  '⅒': [1, 10],
  '⅓': [1, 3],
  '⅔': [2, 3],
  '⅕': [1, 5],
  '⅖': [2, 5],
  '⅗': [3, 5],
  '⅘': [4, 5],
  '⅙': [1, 6],
  '⅚': [5, 6],
  '⅛': [1, 8],
  '⅜': [3, 8],
  '⅝': [5, 8],
  '⅞': [7, 8],
};

export interface CommonFraction {
  num: number;
  den: number;
  value: number;
  label: string;
}

export const COMMON_FRACTIONS: CommonFraction[] = [
  { num: 1, den: 8, value: 1 / 8, label: '1/8' },
  { num: 1, den: 4, value: 1 / 4, label: '1/4' },
  { num: 1, den: 3, value: 1 / 3, label: '1/3' },
  { num: 3, den: 8, value: 3 / 8, label: '3/8' },
  { num: 1, den: 2, value: 1 / 2, label: '1/2' },
  { num: 5, den: 8, value: 5 / 8, label: '5/8' },
  { num: 2, den: 3, value: 2 / 3, label: '2/3' },
  { num: 3, den: 4, value: 3 / 4, label: '3/4' },
  { num: 7, den: 8, value: 7 / 8, label: '7/8' },
];

/**
 * Normalizes unicode vulgar fractions (e.g. "1½" -> "1 1/2", "½" -> "1/2")
 * for deterministic parsing.
 */
export function expandUnicodeFractions(input: string): string {
  let out = input;
  for (const [sym, [num, den]] of Object.entries(UNICODE_FRACTIONS)) {
    if (out.includes(sym)) {
      out = out.replace(new RegExp(`(\\d)${sym}`, 'g'), `$1 ${num}/${den}`);
      out = out.replace(new RegExp(sym, 'g'), `${num}/${den}`);
    }
  }
  return out;
}

/**
 * Eliminates tiny IEEE-754 floating-point noise such as 0.30000000000000004.
 */
export function cleanFloat(value: number): number {
  if (!Number.isFinite(value)) return value;
  const rounded = Number(value.toPrecision(10));
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * Parses a single fraction ("1/2") or mixed number ("1 1/2") token.
 * Rejects zero denominators or negative parts.
 */
export function parseFractionToken(raw: string): {
  value: number;
  style: 'fraction' | 'mixed';
} | null {
  const expanded = expandUnicodeFractions(raw).trim();

  // Mixed number: "1 1/2"
  const mixedMatch = /^(\d+)\s+(\d+)\s*\/\s*(\d+)$/.exec(expanded);
  if (mixedMatch) {
    const whole = Number.parseInt(mixedMatch[1], 10);
    const num = Number.parseInt(mixedMatch[2], 10);
    const den = Number.parseInt(mixedMatch[3], 10);
    if (den <= 0 || !Number.isFinite(whole) || !Number.isFinite(num)) return null;
    return { value: cleanFloat(whole + num / den), style: 'mixed' };
  }

  // Simple fraction: "1/2"
  const fracMatch = /^(\d+)\s*\/\s*(\d+)$/.exec(expanded);
  if (fracMatch) {
    const num = Number.parseInt(fracMatch[1], 10);
    const den = Number.parseInt(fracMatch[2], 10);
    if (den <= 0 || !Number.isFinite(num)) return null;
    return { value: cleanFloat(num / den), style: 'fraction' };
  }

  return null;
}

/**
 * Finds an exact or near-exact common fraction representation for positive fractional part.
 */
export function toCommonFractionString(
  value: number,
  tolerance = 0.0025
): string | null {
  if (!Number.isFinite(value) || value <= 0) return null;

  const cleaned = cleanFloat(value);
  const whole = Math.floor(cleaned + tolerance);
  const remainder = cleaned - Math.floor(cleaned);

  // Near integer -> return null so integer formatting handles it cleanly
  if (Math.abs(cleaned - Math.round(cleaned)) <= tolerance) {
    return String(Math.round(cleaned));
  }

  const intPart = Math.floor(cleaned);
  for (const frac of COMMON_FRACTIONS) {
    if (Math.abs(remainder - frac.value) <= tolerance) {
      return intPart > 0 ? `${intPart} ${frac.label}` : frac.label;
    }
  }

  // Edge case: e.g. 1.999 rounding up to whole
  if (whole > intPart && Math.abs(cleaned - whole) <= tolerance) {
    return String(whole);
  }

  return null;
}
