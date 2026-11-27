import {
  Recipe,
  ShoppingItemSourceDetail,
  ShoppingListItem,
} from '../../types/recipe';
import { generateId } from '../../utils/id';
import { formatScalarQuantity } from '../scaling/quantityFormatter';
import { parseQuantity } from '../scaling/quantityParser';
import {
  ScaledIngredientResult,
  scaleRecipe,
  scaleSingleIngredient,
} from '../scaling/recipeScalingService';
import { lookupUnit } from '../scaling/unitRegistry';

export type ShoppingGroupMode = 'none' | 'recipe' | 'category';
export type ShoppingFilterMode = 'all' | 'remaining' | 'purchased';

export type ShoppingCategoryId =
  | 'meat_seafood'
  | 'produce'
  | 'spices_sauces'
  | 'dry_baking'
  | 'dairy_cold'
  | 'beverages'
  | 'other';

export const SHOPPING_CATEGORY_LABELS: Record<ShoppingCategoryId, string> = {
  meat_seafood: 'Thịt, Cá & Hải sản',
  produce: 'Rau củ, Quả & Nấm',
  spices_sauces: 'Gia vị, Thảo mộc & Nước chấm',
  dry_baking: 'Đồ khô, Bột & Ngũ cốc',
  dairy_cold: 'Sữa, Trứng & Đồ lạnh',
  beverages: 'Đồ uống & Pha chế',
  other: 'Nguyên liệu khác',
};

const CATEGORY_KEYWORDS: Array<{ id: ShoppingCategoryId; keywords: string[] }> = [
  {
    id: 'meat_seafood',
    keywords: [
      'thit',
      'bo ',
      'thit bo',
      'heo',
      'lon',
      'ga ',
      'thit ga',
      'uc ga',
      'dui ga',
      'vit',
      'suon',
      'ba chi',
      'gio',
      'cha ',
      'xuc xich',
      'tom',
      'cua',
      'ca ',
      'ca hoi',
      'ca thu',
      'muc',
      'ngao',
      'so ',
      'hau',
      'xuong',
      'vepř',
      'hověz',
      'kuře',
      'losos',
    ],
  },
  {
    id: 'dairy_cold',
    keywords: [
      'trung',
      'sua',
      'bo lat',
      'bo thuc vat',
      'pho mai',
      'phomai',
      'kem tuoi',
      'whipping',
      'yogurt',
      'sua chua',
      'condensed milk',
      'sua dac',
      'mléko',
      'vejce',
      'máslo',
      'sýr',
      'smetana',
      'tvaroh',
    ],
  },
  {
    id: 'produce',
    keywords: [
      'rau',
      'hanh tay',
      'hanh tim',
      'hanh la',
      'toi',
      'gung',
      'sa ',
      'ot ',
      'ca chua',
      'khoai tay',
      'khoai lang',
      'ca rot',
      'cu cai',
      'bap cai',
      'xa lach',
      'dua leo',
      'dua chuot',
      'chanh',
      'cam',
      'tao ',
      'chuoi',
      'xoai',
      'dua ',
      'nam ',
      'nam huong',
      'nam kim cham',
      'gia do',
      'ngo ',
      'hung',
      'tia to',
      'bi do',
      'bi xanh',
      'cibule',
      'česnek',
      'mrkev',
      'brambor',
      'rajč',
    ],
  },
  {
    id: 'spices_sauces',
    keywords: [
      'muoi',
      'duong',
      'nuoc mam',
      'nuoc tuong',
      'xi dau',
      'dau hao',
      'tuong ot',
      'tuong ca',
      'tuong den',
      'hat nem',
      'bot ngot',
      'tieu',
      'hat tieu',
      'que',
      'hoi',
      'thao qua',
      'ngu vi huong',
      'bot nghe',
      'giam',
      'giam gao',
      'dau an',
      'dau o liu',
      'dau me',
      'mam tom',
      'sate',
      'sa te',
      'mayonnaise',
      'miso',
      'sůl',
      'cukr',
      'pepř',
      'ocet',
      'olej',
    ],
  },
  {
    id: 'dry_baking',
    keywords: [
      'gao',
      'bun',
      'pho',
      'banh pho',
      'mien',
      'mi ',
      'mi y',
      'bot mi',
      'bot nang',
      'bot gao',
      'bot bap',
      'bot no',
      'men no',
      'banh mi',
      'yến mạch',
      'yen mach',
      'dau phong',
      'lac',
      'me trang',
      'vung',
      'hat dieu',
      'mouka',
      'rýže',
      'těstovin',
    ],
  },
  {
    id: 'beverages',
    keywords: [
      'tra ',
      'tra den',
      'tra xanh',
      'matcha',
      'ca phe',
      'espresso',
      'cacao',
      'siro',
      'syrup',
      'soda',
      'nuoc loc',
      'da vien',
      'nuoc dua',
      'tran chau',
      'mat ong',
      'kava',
      'čaj',
    ],
  },
];

function stripVietnameseForKeyword(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function classifyShoppingCategory(name: string): ShoppingCategoryId {
  const padded = ` ${stripVietnameseForKeyword(name)} `;
  if (!padded.trim()) return 'other';
  for (const group of CATEGORY_KEYWORDS) {
    if (group.keywords.some((kw) => padded.includes(kw.includes(' ') ? kw : ` ${kw}`) || padded.includes(kw))) {
      return group.id;
    }
  }
  return 'other';
}

export interface RecipeSelectionForShopping {
  recipe: Recipe;
  useScaled: boolean;
  scaleFactor?: number;
  targetYieldValue?: number | null;
  scaledIngredientsById?: Record<string, ScaledIngredientResult>;
}

/**
 * Builds ShoppingListItem records from one or more selected recipes without mutating any recipe.
 */
export function buildShoppingItemsFromRecipes(
  selections: RecipeSelectionForShopping[],
  listId: string,
  startOrder: number
): ShoppingListItem[] {
  const now = new Date().toISOString();
  const created: ShoppingListItem[] = [];
  let orderCounter = startOrder;

  for (const sel of selections) {
    const { recipe, useScaled, scaleFactor, targetYieldValue, scaledIngredientsById } = sel;

    let resolvedScaledMap: Record<string, ScaledIngredientResult> | undefined = scaledIngredientsById;
    if (useScaled && !resolvedScaledMap && targetYieldValue !== undefined && targetYieldValue !== null) {
      const scaled = scaleRecipe(recipe, { targetYieldValue });
      resolvedScaledMap = scaled.ingredientsById;
    }

    for (const ing of recipe.ingredients) {
      const name = (ing.nameVi || ing.originalName || 'Nguyên liệu').trim();
      if (!name) continue;

      let quantity = ing.quantity;
      let unit = ing.unit;
      let scaledFlag = false;

      if (useScaled) {
        if (resolvedScaledMap?.[ing.id]) {
          quantity = resolvedScaledMap[ing.id].displayQuantity;
          unit = resolvedScaledMap[ing.id].displayUnit;
          scaledFlag = resolvedScaledMap[ing.id].wasScaled || resolvedScaledMap[ing.id].wasUnitConverted;
        } else if (typeof scaleFactor === 'number' && Number.isFinite(scaleFactor) && scaleFactor > 0 && scaleFactor !== 1) {
          const single = scaleSingleIngredient(ing, scaleFactor);
          quantity = single.displayQuantity;
          unit = single.displayUnit;
          scaledFlag = single.wasScaled;
        }
      }

      const sourceDetail: ShoppingItemSourceDetail = {
        recipeId: recipe.id,
        recipeName: recipe.vietnameseName,
        ingredientId: ing.id,
        quantity,
        unit,
        scaled: scaledFlag,
      };

      orderCounter += 1;
      created.push({
        id: generateId('sitem'),
        listId,
        name,
        originalName: ing.originalName || undefined,
        quantity,
        unit,
        note: ing.preparationNote ? ing.preparationNote.trim() : undefined,
        checked: false,
        recipeId: recipe.id,
        ingredientId: ing.id,
        sourceRecipeName: recipe.vietnameseName,
        sourceRecipeIds: [recipe.id],
        sourceDetails: [sourceDetail],
        categoryGroup: classifyShoppingCategory(name),
        order: orderCounter,
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  return created;
}

function normalizeNameExact(name: string): string {
  return name.normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');
}

function normalizeNoteExact(note?: string): string {
  return (note || '').normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');
}

type MergeUnitGroup =
  | { kind: 'mass_metric'; baseFactorToG: number; unit: string }
  | { kind: 'volume_metric'; baseFactorToMl: number; unit: string }
  | { kind: 'exact'; unitKey: string; displayUnit: string };

function getSafeMergeUnitKey(rawUnit: string): MergeUnitGroup {
  const trimmed = rawUnit.trim();
  if (!trimmed) {
    return { kind: 'exact', unitKey: '__empty__', displayUnit: '' };
  }
  const info = lookupUnit(trimmed);
  const canonical = info.canonical;
  if (canonical === 'mg') return { kind: 'mass_metric', baseFactorToG: 0.001, unit: 'mg' };
  if (canonical === 'g') return { kind: 'mass_metric', baseFactorToG: 1, unit: 'g' };
  if (canonical === 'kg') return { kind: 'mass_metric', baseFactorToG: 1000, unit: 'kg' };
  if (canonical === 'ml') return { kind: 'volume_metric', baseFactorToMl: 1, unit: 'ml' };
  if (canonical === 'l') return { kind: 'volume_metric', baseFactorToMl: 1000, unit: 'l' };

  // Keep tsp, tbsp, cup, US cup, count units, or custom units strictly separate unless identical canonical unit
  return {
    kind: 'exact',
    unitKey: `exact:${canonical.toLowerCase()}`,
    displayUnit: canonical,
  };
}

export interface MergeSuggestionGroup {
  key: string;
  displayName: string;
  note?: string;
  combinedQuantity: string;
  combinedUnit: string;
  items: ShoppingListItem[];
}

/**
 * Safely identifies ONLY strictly compatible unchecked items:
 * 1. Exact same normalized name (preserving diacritics so distinct ingredients never collide)
 * 2. Exact same normalized note (if any)
 * 3. Identical canonical unit OR exact metric mass (g/kg/mg) / exact metric volume (ml/l)
 * 4. Strictly parseable positive scalar numeric quantity (never ranges, qualitative, or empty)
 */
export function findSafeMergeSuggestions(items: ShoppingListItem[]): MergeSuggestionGroup[] {
  const buckets = new Map<
    string,
    {
      displayName: string;
      note?: string;
      unitKind: 'mass_metric' | 'volume_metric' | 'exact';
      displayUnit: string;
      entries: Array<{ item: ShoppingListItem; baseValue: number }>;
    }
  >();

  for (const item of items) {
    if (item.checked) continue;

    const parsed = parseQuantity(item.quantity);
    if (parsed.kind !== 'scalar' || parsed.value <= 0) {
      continue;
    }

    const nameKey = normalizeNameExact(item.name);
    if (!nameKey) continue;
    const noteKey = normalizeNoteExact(item.note);

    const unitGroup = getSafeMergeUnitKey(item.unit);
    let bucketUnitKey: string;
    let baseValue = parsed.value;
    let displayUnit: string;

    if (unitGroup.kind === 'mass_metric') {
      bucketUnitKey = 'mass_metric';
      baseValue = parsed.value * unitGroup.baseFactorToG;
      displayUnit = 'g';
    } else if (unitGroup.kind === 'volume_metric') {
      bucketUnitKey = 'volume_metric';
      baseValue = parsed.value * unitGroup.baseFactorToMl;
      displayUnit = 'ml';
    } else {
      bucketUnitKey = unitGroup.unitKey;
      displayUnit = item.unit.trim() || unitGroup.displayUnit;
    }

    const bucketKey = `${nameKey}::${noteKey}::${bucketUnitKey}`;
    const existing = buckets.get(bucketKey);
    if (!existing) {
      buckets.set(bucketKey, {
        displayName: item.name.trim(),
        note: item.note?.trim() || undefined,
        unitKind: unitGroup.kind,
        displayUnit,
        entries: [{ item, baseValue }],
      });
    } else {
      existing.entries.push({ item, baseValue });
    }
  }

  const suggestions: MergeSuggestionGroup[] = [];

  for (const [key, bucket] of buckets.entries()) {
    if (bucket.entries.length < 2) continue;

    const totalBase = bucket.entries.reduce((acc, e) => acc + e.baseValue, 0);
    let finalValue = totalBase;
    let finalUnit = bucket.displayUnit;

    if (bucket.unitKind === 'mass_metric') {
      if (totalBase >= 1000 && (totalBase % 100 === 0 || totalBase >= 2000)) {
        finalValue = Number((totalBase / 1000).toFixed(3));
        finalUnit = 'kg';
      }
    } else if (bucket.unitKind === 'volume_metric') {
      if (totalBase >= 1000 && (totalBase % 100 === 0 || totalBase >= 2000)) {
        finalValue = Number((totalBase / 1000).toFixed(3));
        finalUnit = 'l';
      }
    } else {
      // Preserve existing unit label when all items match
      const firstUnit = bucket.entries[0].item.unit.trim();
      finalUnit = firstUnit || bucket.displayUnit;
    }

    suggestions.push({
      key,
      displayName: bucket.displayName,
      note: bucket.note,
      combinedQuantity: formatScalarQuantity(finalValue, finalUnit, { preferFractions: false }),
      combinedUnit: finalUnit,
      items: bucket.entries.map((e) => e.item),
    });
  }

  return suggestions;
}

/**
 * Merges a user-confirmed MergeSuggestionGroup into a single item while preserving
 * all source recipe references and storing `mergedFrom` so the user can undo at any time.
 */
export function buildMergedShoppingItem(
  suggestion: MergeSuggestionGroup,
  listId: string
): { mergedItem: ShoppingListItem; removedItemIds: string[] } {
  const now = new Date().toISOString();
  const childSnapshots: ShoppingListItem[] = [];
  const sourceRecipeIds = new Set<string>();
  const sourceDetails: ShoppingItemSourceDetail[] = [];
  const sourceNames: string[] = [];

  for (const it of suggestion.items) {
    if (it.mergedFrom && it.mergedFrom.length > 0) {
      childSnapshots.push(...it.mergedFrom);
    } else {
      childSnapshots.push(it);
    }

    const rIds = it.sourceRecipeIds && it.sourceRecipeIds.length > 0
      ? it.sourceRecipeIds
      : it.recipeId
        ? [it.recipeId]
        : [];
    for (const rid of rIds) {
      sourceRecipeIds.add(rid);
    }

    if (it.sourceDetails && it.sourceDetails.length > 0) {
      sourceDetails.push(...it.sourceDetails);
    } else if (it.recipeId || it.sourceRecipeName) {
      sourceDetails.push({
        recipeId: it.recipeId || '',
        recipeName: it.sourceRecipeName || '(Công thức đã xóa)',
        ingredientId: it.ingredientId,
        quantity: it.quantity,
        unit: it.unit,
        scaled: false,
      });
    }

    if (it.sourceRecipeName && !sourceNames.includes(it.sourceRecipeName)) {
      sourceNames.push(it.sourceRecipeName);
    }
  }

  const firstOrder = Math.min(...suggestion.items.map((i) => i.order));
  const ids = Array.from(sourceRecipeIds);

  const mergedItem: ShoppingListItem = {
    id: generateId('sitem'),
    listId,
    name: suggestion.displayName,
    originalName: suggestion.items.find((i) => i.originalName)?.originalName,
    quantity: suggestion.combinedQuantity,
    unit: suggestion.combinedUnit,
    note: suggestion.note,
    checked: false,
    recipeId: ids.length === 1 ? ids[0] : ids[0] ?? null,
    ingredientId: null,
    sourceRecipeName: sourceNames.length > 0 ? sourceNames.join(' + ') : null,
    sourceRecipeIds: ids,
    sourceDetails,
    categoryGroup: suggestion.items[0]?.categoryGroup || classifyShoppingCategory(suggestion.displayName),
    mergedFrom: childSnapshots,
    order: firstOrder,
    createdAt: now,
    updatedAt: now,
  };

  return {
    mergedItem,
    removedItemIds: suggestion.items.map((i) => i.id),
  };
}

export function restoreUnmergedItems(
  mergedItem: ShoppingListItem,
  listId: string
): ShoppingListItem[] {
  if (!mergedItem.mergedFrom || mergedItem.mergedFrom.length === 0) {
    return [];
  }
  const now = new Date().toISOString();
  return mergedItem.mergedFrom.map((child, idx) => ({
    ...child,
    listId,
    checked: false,
    order: mergedItem.order + idx * 0.01,
    updatedAt: now,
  }));
}

export function resolveItemRecipeLabels(
  item: ShoppingListItem,
  recipeById: Map<string, Recipe>
): Array<{ recipeId: string | null; label: string; isMissing: boolean }> {
  if (item.sourceDetails && item.sourceDetails.length > 0) {
    const seen = new Set<string>();
    const results: Array<{ recipeId: string | null; label: string; isMissing: boolean }> = [];
    for (const det of item.sourceDetails) {
      const key = det.recipeId || det.recipeName;
      if (seen.has(key)) continue;
      seen.add(key);

      if (det.recipeId && recipeById.has(det.recipeId)) {
        const rec = recipeById.get(det.recipeId)!;
        results.push({
          recipeId: rec.id,
          label: rec.status === 'trashed' ? `${rec.vietnameseName} (Thùng rác)` : rec.vietnameseName,
          isMissing: false,
        });
      } else if (det.recipeId) {
        results.push({
          recipeId: det.recipeId,
          label: det.recipeName ? `${det.recipeName} (Công thức đã xóa)` : '(Công thức đã xóa)',
          isMissing: true,
        });
      }
    }
    return results;
  }

  const ids = item.sourceRecipeIds && item.sourceRecipeIds.length > 0
    ? item.sourceRecipeIds
    : item.recipeId
      ? [item.recipeId]
      : [];

  if (ids.length === 0) {
    if (item.sourceRecipeName) {
      return [{ recipeId: null, label: item.sourceRecipeName, isMissing: false }];
    }
    return [];
  }

  return ids.map((rid) => {
    const found = recipeById.get(rid);
    if (found) {
      return {
        recipeId: rid,
        label: found.status === 'trashed' ? `${found.vietnameseName} (Thùng rác)` : found.vietnameseName,
        isMissing: false,
      };
    }
    return {
      recipeId: rid,
      label: item.sourceRecipeName
        ? `${item.sourceRecipeName} (Công thức đã xóa)`
        : '(Công thức đã xóa)',
      isMissing: true,
    };
  });
}
