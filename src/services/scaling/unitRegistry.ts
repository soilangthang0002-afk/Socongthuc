export type UnitCategory = 'mass' | 'volume' | 'count' | 'special' | 'unknown';

export interface UnitDefinition {
  canonical: string;
  displayLabel: string;
  category: UnitCategory;
  /**
   * Multiplier to convert 1 unit into category base unit:
   * - mass base: 'g' (mg = 0.001, g = 1, kg = 1000)
   * - volume base: 'ml' (ml = 1, l = 1000, tsp = 5, tbsp = 15, US cup = 240)
   */
  baseFactor: number | null;
  requiresCupConfirmation?: boolean;
  aliases: string[];
}

/**
 * Centralized unit & conversion table.
 * All volume kitchen conventions live strictly in one place:
 * - 1 l = 1000 ml
 * - 1 tsp = 5 ml
 * - 1 tbsp = 15 ml
 * - 1 US cup = 240 ml
 */
export const UNIT_DEFINITIONS: UnitDefinition[] = [
  // MASS (base = g)
  {
    canonical: 'mg',
    displayLabel: 'mg',
    category: 'mass',
    baseFactor: 0.001,
    aliases: ['mg', 'milligram', 'milligrams', 'miligram', 'miligramů'],
  },
  {
    canonical: 'g',
    displayLabel: 'g',
    category: 'mass',
    baseFactor: 1,
    aliases: ['g', 'gr', 'gam', 'gram', 'grams', 'gramy', 'gramů'],
  },
  {
    canonical: 'kg',
    displayLabel: 'kg',
    category: 'mass',
    baseFactor: 1000,
    aliases: ['kg', 'kilogram', 'kilograms', 'kilogramů', 'kilo', 'ký'],
  },

  // VOLUME (base = ml)
  {
    canonical: 'ml',
    displayLabel: 'ml',
    category: 'volume',
    baseFactor: 1,
    aliases: ['ml', 'milliliter', 'milliliters', 'mililitr', 'mililitrů'],
  },
  {
    canonical: 'l',
    displayLabel: 'l',
    category: 'volume',
    baseFactor: 1000,
    aliases: ['l', 'lít', 'lit', 'liter', 'liters', 'litre', 'litres', 'litr', 'litrů'],
  },
  {
    canonical: 'tsp',
    displayLabel: 'tsp',
    category: 'volume',
    baseFactor: 5,
    aliases: ['tsp', 'teaspoon', 'teaspoons', 'lžička', 'lžičky', 'lžiček'],
  },
  {
    canonical: 'tbsp',
    displayLabel: 'tbsp',
    category: 'volume',
    baseFactor: 15,
    aliases: ['tbsp', 'tbs', 'tablespoon', 'tablespoons', 'lžíce', 'polévková lžíce'],
  },
  {
    canonical: 'US cup',
    displayLabel: 'US cup',
    category: 'volume',
    baseFactor: 240,
    aliases: ['us cup', 'us cups', 'cup us', 'cups us'],
  },

  // AMBIGUOUS CUP (must be confirmed as US cup before converting)
  {
    canonical: 'cup',
    displayLabel: 'cup',
    category: 'special',
    baseFactor: null,
    requiresCupConfirmation: true,
    aliases: ['cup', 'cups', 'hrnek', 'hrnky', 'hrnků'],
  },

  // COUNT & CULINARY PORTION UNITS (never converted to g or ml)
  { canonical: 'quả', displayLabel: 'quả', category: 'count', baseFactor: null, aliases: ['quả', 'trái'] },
  { canonical: 'củ', displayLabel: 'củ', category: 'count', baseFactor: null, aliases: ['củ'] },
  { canonical: 'tép', displayLabel: 'tép', category: 'count', baseFactor: null, aliases: ['tép'] },
  { canonical: 'nhánh', displayLabel: 'nhánh', category: 'count', baseFactor: null, aliases: ['nhánh', 'cọng'] },
  { canonical: 'lát', displayLabel: 'lát', category: 'count', baseFactor: null, aliases: ['lát', 'khoanh'] },
  { canonical: 'miếng', displayLabel: 'miếng', category: 'count', baseFactor: null, aliases: ['miếng', 'khúc'] },
  { canonical: 'bó', displayLabel: 'bó', category: 'count', baseFactor: null, aliases: ['bó', 'mớ'] },
  { canonical: 'gói', displayLabel: 'gói', category: 'count', baseFactor: null, aliases: ['gói', 'bịch', 'túi'] },
  { canonical: 'chai', displayLabel: 'chai', category: 'count', baseFactor: null, aliases: ['chai'] },
  { canonical: 'hộp', displayLabel: 'hộp', category: 'count', baseFactor: null, aliases: ['hộp', 'hũ', 'lọ', 'lon'] },
  { canonical: 'muỗng', displayLabel: 'muỗng', category: 'special', baseFactor: null, aliases: ['muỗng', 'thìa'] },
  { canonical: 'chén', displayLabel: 'chén', category: 'special', baseFactor: null, aliases: ['chén', 'bát', 'tô'] },
  { canonical: 'ly', displayLabel: 'ly', category: 'count', baseFactor: null, aliases: ['ly', 'cốc'] },
  { canonical: 'chiếc', displayLabel: 'chiếc', category: 'count', baseFactor: null, aliases: ['chiếc', 'cái', 'con', 'lá', 'cây', 'viên'] },
  { canonical: 'servings', displayLabel: 'người ăn', category: 'count', baseFactor: null, aliases: ['servings', 'serving', 'người', 'người ăn', 'phần', 'khẩu phần'] },
];

export const CONVERTIBLE_MASS_UNITS = ['mg', 'g', 'kg'] as const;
export const CONVERTIBLE_VOLUME_UNITS = ['ml', 'l', 'tsp', 'tbsp', 'US cup'] as const;

export interface IngredientDensityReference {
  ingredientKey: string;
  gramsPerMl: number;
  sourceLabel: string;
}

/**
 * Density lookup hook for future phases.
 * Empty by default in Phase 3: we NEVER guess density for arbitrary ingredients.
 */
export function findExplicitDensityReference(
  _ingredientName: string,
  customDensityMap?: Record<string, IngredientDensityReference>
): IngredientDensityReference | null {
  if (!customDensityMap) return null;
  const key = _ingredientName.trim().toLowerCase();
  return customDensityMap[key] || null;
}

export function lookupUnit(rawUnit: string | null | undefined): {
  raw: string;
  canonical: string;
  displayLabel: string;
  category: UnitCategory;
  baseFactor: number | null;
  requiresCupConfirmation: boolean;
} {
  const raw = typeof rawUnit === 'string' ? rawUnit.trim() : '';
  if (!raw) {
    return {
      raw: '',
      canonical: '',
      displayLabel: '',
      category: 'unknown',
      baseFactor: null,
      requiresCupConfirmation: false,
    };
  }

  const lower = raw.toLowerCase().replace(/\s+/g, ' ');
  for (const def of UNIT_DEFINITIONS) {
    if (def.aliases.includes(lower) || def.canonical.toLowerCase() === lower) {
      return {
        raw,
        canonical: def.canonical,
        displayLabel: def.displayLabel,
        category: def.category,
        baseFactor: def.baseFactor,
        requiresCupConfirmation: Boolean(def.requiresCupConfirmation),
      };
    }
  }

  return {
    raw,
    canonical: raw,
    displayLabel: raw,
    category: 'unknown',
    baseFactor: null,
    requiresCupConfirmation: false,
  };
}
