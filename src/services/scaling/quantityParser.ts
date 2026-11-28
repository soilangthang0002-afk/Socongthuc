import { cleanFloat, expandUnicodeFractions, parseFractionToken } from './fractionUtils';

export type QuantityStyle = 'integer' | 'decimal' | 'fraction' | 'mixed';

export type ParsedQuantity =
  | {
      kind: 'empty';
      raw: string;
    }
  | {
      kind: 'scalar';
      value: number;
      raw: string;
      style: QuantityStyle;
      hadCommaDecimal: boolean;
    }
  | {
      kind: 'range';
      min: number;
      max: number;
      raw: string;
      separator: string;
      style: QuantityStyle;
    }
  | {
      kind: 'unscalable_text';
      raw: string;
      reason: 'qualitative' | 'unparseable';
    };

const QUALITATIVE_PHRASES = [
  'mot it',
  'it',
  'chut',
  'mot chut',
  'vua du',
  'du dung',
  'tuy khau vi',
  'nem theo khau vi',
  'theo khau vi',
  'tuy nhu cau',
  'tuy thich',
  'tuy y',
  'tuy chon',
  'to taste',
  'as needed',
  'pinch',
  'dash',
  'podle chuti',
];

function stripAccentsLower(str: string): string {
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const THOUSANDS_SMALL_UNITS = new Set(['mg', 'g', 'gram', 'gr', 'gam', 'ml', 'milliliter']);

function isLikelyThousandsUnitHint(unitHint?: string): boolean {
  if (!unitHint) return false;
  const norm = unitHint.trim().toLowerCase();
  if (!norm) return false;
  if (norm === 'kg' || norm === 'l' || norm === 'lít' || norm === 'lit' || norm === 'liter') {
    return false;
  }
  return THOUSANDS_SMALL_UNITS.has(norm);
}

/**
 * Parses a single numeric token supporting:
 * - integers: "2", "250"
 * - Vietnamese thousands grouping: "1.000", "2.000", "1.000.000", "2 000", and "1.500" for g/ml/mg
 * - decimals with dot or Vietnamese comma: "0.5", "1,25", "0.500", "1.250" (for kg/l)
 * - fractions and mixed numbers: "1/2", "1 1/2", "½"
 */
export function parseSingleQuantityToken(
  rawToken: string,
  options?: { unitHint?: string }
): {
  value: number;
  style: QuantityStyle;
  hadCommaDecimal: boolean;
} | null {
  const trimmed = expandUnicodeFractions(rawToken).trim();
  if (!trimmed) return null;

  const frac = parseFractionToken(trimmed);
  if (frac) {
    return {
      value: frac.value,
      style: frac.style,
      hadCommaDecimal: false,
    };
  }

  // Space-grouped integer thousands: e.g. "2 000", "1 500" (no slash so never collides with "1 1/2")
  if (/^[1-9]\d{0,2}(\s\d{3})+$/.test(trimmed)) {
    const val = Number.parseInt(trimmed.replace(/\s+/g, ''), 10);
    if (!Number.isFinite(val)) return null;
    return { value: val, style: 'integer', hadCommaDecimal: false };
  }

  // Multi-dot thousands: "1.000.000"
  if (/^[1-9]\d{0,2}(\.\d{3}){2,}$/.test(trimmed)) {
    const val = Number.parseInt(trimmed.replace(/\./g, ''), 10);
    if (!Number.isFinite(val)) return null;
    return { value: val, style: 'integer', hadCommaDecimal: false };
  }

  // Single dot with exact ".000" trailing zeros: e.g. "2.000", "1.000", "12.000"
  if (/^[1-9]\d{0,2}\.000$/.test(trimmed)) {
    const val = Number.parseInt(trimmed.replace('.', ''), 10);
    if (!Number.isFinite(val)) return null;
    return { value: val, style: 'integer', hadCommaDecimal: false };
  }

  // Single dot with 3 digits under small base units (g, ml, mg): e.g. "1.500 g" -> 1500
  if (
    /^[1-9]\d{0,2}\.\d{3}$/.test(trimmed) &&
    isLikelyThousandsUnitHint(options?.unitHint)
  ) {
    const val = Number.parseInt(trimmed.replace('.', ''), 10);
    if (!Number.isFinite(val)) return null;
    return { value: val, style: 'integer', hadCommaDecimal: false };
  }

  // Strictly match integer or decimal with single "." or single ","
  // Disallows ambiguous strings like "1,2,3" or "1.2.3"
  if (/^\d+$/.test(trimmed)) {
    const val = Number.parseInt(trimmed, 10);
    if (!Number.isFinite(val)) return null;
    return { value: val, style: 'integer', hadCommaDecimal: false };
  }

  if (/^\d+\.\d+$/.test(trimmed)) {
    const val = Number.parseFloat(trimmed);
    if (!Number.isFinite(val)) return null;
    return { value: cleanFloat(val), style: 'decimal', hadCommaDecimal: false };
  }

  if (/^\d+,\d+$/.test(trimmed)) {
    const val = Number.parseFloat(trimmed.replace(',', '.'));
    if (!Number.isFinite(val)) return null;
    return { value: cleanFloat(val), style: 'decimal', hadCommaDecimal: true };
  }

  return null;
}

/**
 * Parses any stored `ingredient.quantity` string into a typed representation
 * while preserving ranges, fractions, decimals, and qualitative text.
 */
export function parseQuantity(
  rawInput: string | null | undefined,
  options?: { unitHint?: string }
): ParsedQuantity {
  const raw = typeof rawInput === 'string' ? rawInput : '';
  const trimmed = raw.trim();

  if (!trimmed) {
    return { kind: 'empty', raw };
  }

  const normalizedPhrase = stripAccentsLower(trimmed);
  if (
    QUALITATIVE_PHRASES.some(
      (p) => normalizedPhrase === p || normalizedPhrase.startsWith(`${p} `)
    )
  ) {
    return {
      kind: 'unscalable_text',
      raw,
      reason: 'qualitative',
    };
  }

  // 1. Check single scalar first
  const single = parseSingleQuantityToken(trimmed, options);
  if (single) {
    return {
      kind: 'scalar',
      value: single.value,
      raw,
      style: single.style,
      hadCommaDecimal: single.hadCommaDecimal,
    };
  }

  // 2. Check range patterns: "1–2", "100-150", "1/2 – 3/4", "1 đến 2", "1 ~ 2", "1 to 2"
  const expanded = expandUnicodeFractions(trimmed);
  const rangeMatch = /^(.+?)\s*(–|—|-|~|đến|den|to)\s*(.+)$/i.exec(expanded);
  if (rangeMatch) {
    const leftRaw = rangeMatch[1].trim();
    const sepRaw = rangeMatch[2];
    const rightRaw = rangeMatch[3].trim();
    const left = parseSingleQuantityToken(leftRaw, options);
    const right = parseSingleQuantityToken(rightRaw, options);

    if (left && right && right.value >= left.value) {
      const separator =
        sepRaw.toLowerCase() === 'đến' || sepRaw.toLowerCase() === 'den'
          ? ' đến '
          : sepRaw.toLowerCase() === 'to'
            ? ' to '
            : '–';
      const style: QuantityStyle =
        left.style === 'mixed' || right.style === 'mixed'
          ? 'mixed'
          : left.style === 'fraction' || right.style === 'fraction'
            ? 'fraction'
            : left.style === 'decimal' || right.style === 'decimal'
              ? 'decimal'
              : 'integer';

      return {
        kind: 'range',
        min: left.value,
        max: right.value,
        raw,
        separator,
        style,
      };
    }
  }

  return {
    kind: 'unscalable_text',
    raw,
    reason: 'unparseable',
  };
}
