/// <reference types="node" />
import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_SUBCATEGORIES } from '../src/data/defaultCategories.ts';
import { DB_VERSION } from '../src/db/indexedDb.ts';
import {
  buildBackupZipFromSnapshot,
  LocalDatabaseSnapshot,
  parseAndValidateBackupZip,
} from '../src/services/backup/zipBackupService.ts';
import { createEmptyRecipeFormData } from '../src/services/draftService.ts';
import { buildScaledRecipeCopyPayload } from '../src/services/recipeService.ts';
import {
  getCompatibleInputUnitsForIngredient,
  inspectReferenceIngredient,
  isStrongSeasoningIngredient,
  scaleRecipeByAvailableIngredient,
  SEASONING_REFERENCE_NOTE,
  validateActualIngredientInput,
} from '../src/services/scaling/ingredientScalingService.ts';
import { scaleRecipe } from '../src/services/scaling/recipeScalingService.ts';
import { buildShoppingItemsFromRecipes } from '../src/services/shopping/shoppingListService.ts';
import {
  ImageAttributionMetadata,
  Ingredient,
  Recipe,
  RecipeImage,
  SCHEMA_VERSION,
} from '../src/types/recipe.ts';

function makeIng(
  partial: Omit<
    Ingredient,
    'translationStatus' | 'provenance' | 'userEdited'
  >
): Ingredient {
  return {
    ...partial,
    translationStatus: 'user_confirmed',
    provenance: 'user_entered',
    userEdited: false,
  };
}

function buildNemChuaSampleRecipe(): Recipe {
  const now = '2026-11-28T00:00:00.000Z';
  const base = createEmptyRecipeFormData('food', DEFAULT_SUBCATEGORIES);
  return {
    ...base,
    id: 'rec_nem_chua',
    schemaVersion: SCHEMA_VERSION,
    vietnameseName: 'Nem chua truyền thống',
    imageIds: ['img_nem_cover'],
    coverImageId: 'img_nem_cover',
    yield: {
      type: 'servings',
      value: 4,
      unit: 'servings',
      label: '4 người ăn',
    },
    ingredientGroups: [
      { id: 'grp_main', name: 'Phần thịt & bì', order: 1 },
      { id: 'grp_spice', name: 'Gia vị ướp & gói', order: 2 },
    ],
    ingredients: [
      makeIng({
        id: 'ing_pork',
        groupId: 'grp_main',
        nameVi: 'Thịt heo xay',
        nameCs: 'Mleté vepřové maso',
        originalName: 'Thịt heo',
        quantity: '1000',
        unit: 'g',
        preparationNote: 'Xay nhuyễn lạnh',
        optional: false,
        order: 1,
      }),
      makeIng({
        id: 'ing_skin',
        groupId: 'grp_main',
        nameVi: 'Bì heo luộc thái sợi',
        nameCs: '',
        originalName: '',
        quantity: '300',
        unit: 'g',
        preparationNote: '',
        optional: false,
        order: 2,
      }),
      makeIng({
        id: 'ing_sugar',
        groupId: 'grp_spice',
        nameVi: 'Đường',
        nameCs: 'Cukr',
        originalName: '',
        quantity: '50',
        unit: 'g',
        preparationNote: '',
        optional: false,
        order: 3,
      }),
      makeIng({
        id: 'ing_salt',
        groupId: 'grp_spice',
        nameVi: 'Muối tinh',
        nameCs: 'Sůl',
        originalName: '',
        quantity: '20',
        unit: 'g',
        preparationNote: '',
        optional: false,
        order: 4,
      }),
      makeIng({
        id: 'ing_fish_sauce',
        groupId: 'grp_spice',
        nameVi: 'Nước mắm',
        nameCs: '',
        originalName: '',
        quantity: '30',
        unit: 'ml',
        preparationNote: '',
        optional: false,
        order: 5,
      }),
      makeIng({
        id: 'ing_garlic',
        groupId: 'grp_spice',
        nameVi: 'Tỏi băm',
        nameCs: '',
        originalName: '',
        quantity: '30',
        unit: 'g',
        preparationNote: '',
        optional: false,
        order: 6,
      }),
      makeIng({
        id: 'ing_pepper',
        groupId: 'grp_spice',
        nameVi: 'Tiêu xay',
        nameCs: '',
        originalName: '',
        quantity: '5',
        unit: 'g',
        preparationNote: '',
        optional: true,
        order: 7,
      }),
      makeIng({
        id: 'ing_banana_leaf',
        groupId: 'grp_spice',
        nameVi: 'Lá chuối gói',
        nameCs: '',
        originalName: '',
        quantity: 'vừa đủ',
        unit: '',
        preparationNote: 'Lau sạch',
        optional: false,
        order: 8,
      }),
    ],
    favorite: true,
    status: 'active',
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

test('1 & 5: Scales entire recipe proportionally from main ingredient (1000 g -> 600 g, 60%)', () => {
  const recipe = buildNemChuaSampleRecipe();
  const res = scaleRecipeByAvailableIngredient(recipe, {
    referenceIngredientId: 'ing_pork',
    actualQuantityInput: '600',
    actualUnit: 'g',
  });

  assert.equal(res.hasValidCalculation, true);
  assert.equal(res.inputError, null);
  assert.equal(res.referenceError, null);
  assert.equal(res.scaleFactor, 0.6);
  assert.match(res.percentChangeSummary || '', /giảm 40%/i);

  assert.equal(res.itemsById['ing_pork'].displayQuantity, '600');
  assert.equal(res.itemsById['ing_skin'].displayQuantity, '180');
  assert.equal(res.itemsById['ing_sugar'].displayQuantity, '30');
  assert.equal(res.itemsById['ing_salt'].displayQuantity, '12');
  assert.equal(res.itemsById['ing_fish_sauce'].displayQuantity, '18');
  assert.equal(res.itemsById['ing_garlic'].displayQuantity, '18');
  assert.equal(res.itemsById['ing_pepper'].displayQuantity, '3');

  // Optional & non-numeric ingredient preserved cleanly
  assert.equal(res.itemsById['ing_pepper'].ingredient.optional, true);
  assert.equal(res.itemsById['ing_banana_leaf'].displayQuantity, 'vừa đủ');
  assert.equal(res.itemsById['ing_banana_leaf'].wasScaled, false);

  // Original recipe must NEVER be mutated
  assert.equal(recipe.ingredients[0].quantity, '1000');
  assert.equal(recipe.ingredients[1].quantity, '300');
});

test('2 & 3 & 4: Supports strong spice or secondary-group ingredient as base and scales UP (>100%)', () => {
  const recipe = buildNemChuaSampleRecipe();

  // Secondary group strong seasoning: Muối 20 g -> 10 g (0.5x)
  const downFromSpice = scaleRecipeByAvailableIngredient(recipe, {
    referenceIngredientId: 'ing_salt',
    actualQuantityInput: '10',
    actualUnit: 'g',
  });
  assert.equal(downFromSpice.hasValidCalculation, true);
  assert.equal(downFromSpice.scaleFactor, 0.5);
  assert.equal(downFromSpice.itemsById['ing_pork'].displayQuantity, '500');
  assert.equal(downFromSpice.itemsById['ing_skin'].ingredient.groupId, 'grp_main');
  assert.equal(downFromSpice.itemsById['ing_salt'].ingredient.groupId, 'grp_spice');

  // Scale UP from Bì heo 300 g -> 450 g (+50%)
  const upRes = scaleRecipeByAvailableIngredient(recipe, {
    referenceIngredientId: 'ing_skin',
    actualQuantityInput: '450',
    actualUnit: 'g',
  });
  assert.equal(upRes.hasValidCalculation, true);
  assert.equal(upRes.scaleFactor, 1.5);
  assert.match(upRes.percentChangeSummary || '', /tăng 50%/i);
  assert.equal(upRes.itemsById['ing_pork'].displayQuantity, '1500');
  assert.equal(upRes.itemsById['ing_pork'].displayUnit, 'g');
  assert.equal(upRes.adjustedYieldValue, 6);
});

test('6 & 7: Accepts comma/dot decimals and compatible unit conversion (0.6 kg == 600 g); blocks incompatible or missing units', () => {
  const recipe = buildNemChuaSampleRecipe();

  // 0.6 kg against 1000 g -> 0.6x
  const compatibleUnits = getCompatibleInputUnitsForIngredient(recipe.ingredients[0]);
  assert.ok(compatibleUnits.includes('g'));
  assert.ok(compatibleUnits.includes('kg'));

  const kgCommaRes = scaleRecipeByAvailableIngredient(recipe, {
    referenceIngredientId: 'ing_pork',
    actualQuantityInput: '0,6',
    actualUnit: 'kg',
  });
  assert.equal(kgCommaRes.hasValidCalculation, true);
  assert.equal(kgCommaRes.scaleFactor, 0.6);
  assert.equal(kgCommaRes.itemsById['ing_skin'].displayQuantity, '180');

  // Decimal scale up 1.25 kg -> 1.25x
  const kgDotRes = scaleRecipeByAvailableIngredient(recipe, {
    referenceIngredientId: 'ing_pork',
    actualQuantityInput: '1.25',
    actualUnit: 'kg',
  });
  assert.equal(kgDotRes.hasValidCalculation, true);
  assert.equal(kgDotRes.scaleFactor, 1.25);

  // Incompatible unit (ml entered for g base) must NOT guess conversion
  const incompatibleRes = scaleRecipeByAvailableIngredient(recipe, {
    referenceIngredientId: 'ing_pork',
    actualQuantityInput: '500',
    actualUnit: 'ml',
  });
  assert.equal(incompatibleRes.hasValidCalculation, false);
  assert.ok(incompatibleRes.inputError);

  // Reference ingredient without unit -> blocked safely with clear guidance
  const missingUnitIng: Ingredient = makeIng({
    id: 'ing_no_unit',
    groupId: null,
    nameVi: 'Trứng gà',
    nameCs: '',
    originalName: '',
    quantity: '4',
    unit: '',
    preparationNote: '',
    optional: false,
    order: 99,
  });
  const recipeNoUnit: Recipe = {
    ...recipe,
    ingredients: [missingUnitIng],
  };
  const check = inspectReferenceIngredient(missingUnitIng);
  assert.equal(check.usable, false);
  assert.equal(check.reason, 'missing_unit');
  const blockedRes = scaleRecipeByAvailableIngredient(recipeNoUnit, {
    referenceIngredientId: 'ing_no_unit',
    actualQuantityInput: '2',
  });
  assert.equal(blockedRes.hasValidCalculation, false);
  assert.ok(blockedRes.referenceError);
});

test('8 & 9: Blocks zero/negative/invalid inputs safely and rejects zero-quantity base ingredients without dividing by zero', () => {
  const recipe = buildNemChuaSampleRecipe();

  assert.equal(validateActualIngredientInput('').valid, false);
  assert.equal(validateActualIngredientInput('0').valid, false);
  assert.equal(validateActualIngredientInput('-50').valid, false);
  assert.equal(validateActualIngredientInput('abc').valid, false);
  assert.equal(validateActualIngredientInput('0,5').value, 0.5);

  const zeroInputRes = scaleRecipeByAvailableIngredient(recipe, {
    referenceIngredientId: 'ing_pork',
    actualQuantityInput: '0',
    actualUnit: 'g',
  });
  assert.equal(zeroInputRes.hasValidCalculation, false);
  assert.ok(zeroInputRes.inputError);

  const negativeInputRes = scaleRecipeByAvailableIngredient(recipe, {
    referenceIngredientId: 'ing_pork',
    actualQuantityInput: '-200',
    actualUnit: 'g',
  });
  assert.equal(negativeInputRes.hasValidCalculation, false);
  assert.ok(negativeInputRes.inputError);

  const zeroBaseRecipe: Recipe = {
    ...recipe,
    ingredients: [
      {
        ...recipe.ingredients[0],
        id: 'ing_zero',
        quantity: '0',
      },
    ],
  };
  const zeroBaseRes = scaleRecipeByAvailableIngredient(zeroBaseRecipe, {
    referenceIngredientId: 'ing_zero',
    actualQuantityInput: '100',
    actualUnit: 'g',
  });
  assert.equal(zeroBaseRes.hasValidCalculation, false);
  assert.equal(zeroBaseRes.referenceCheck?.reason, 'zero_quantity');
});

test('10: Manual edit on one ingredient updates only that row without altering scaleFactor or other rows', () => {
  const recipe = buildNemChuaSampleRecipe();
  const edited = scaleRecipeByAvailableIngredient(recipe, {
    referenceIngredientId: 'ing_pork',
    actualQuantityInput: '600',
    actualUnit: 'g',
    manualEdits: {
      ing_salt: { quantity: '10', unit: 'g' },
    },
  });

  assert.equal(edited.scaleFactor, 0.6);
  assert.equal(edited.itemsById['ing_salt'].displayQuantity, '10');
  assert.equal(edited.itemsById['ing_salt'].displayUnit, 'g');
  assert.equal(edited.itemsById['ing_salt'].wasManuallyEdited, true);
  assert.equal(edited.itemsById['ing_salt'].wasScaled, true);

  // Other rows remain unaffected by manual edit on ing_salt
  assert.equal(edited.itemsById['ing_skin'].displayQuantity, '180');
  assert.equal(edited.itemsById['ing_skin'].wasManuallyEdited, false);
  assert.equal(edited.itemsById['ing_sugar'].displayQuantity, '30');
});

test('11: Strong seasoning classifier triggers note accurately without false positives on non-spices', () => {
  const recipe = buildNemChuaSampleRecipe();
  const res = scaleRecipeByAvailableIngredient(recipe, {
    referenceIngredientId: 'ing_pork',
    actualQuantityInput: '600',
    actualUnit: 'g',
  });

  assert.equal(res.hasStrongSeasoning, true);
  assert.equal(res.seasoningNote, SEASONING_REFERENCE_NOTE);
  assert.equal(res.itemsById['ing_salt'].isStrongSeasoning, true);
  assert.equal(res.itemsById['ing_fish_sauce'].isStrongSeasoning, true);
  assert.equal(res.itemsById['ing_pepper'].isStrongSeasoning, true);
  assert.equal(res.itemsById['ing_garlic'].isStrongSeasoning, true);
  assert.equal(res.itemsById['ing_pork'].isStrongSeasoning, false);
  assert.equal(res.itemsById['ing_sugar'].isStrongSeasoning, false);

  // Ensure words like "cà rốt" or "bột mì" do NOT false-match "\bot\b"
  const carrotIng: Ingredient = makeIng({
    id: 'ing_carrot',
    groupId: null,
    nameVi: 'Cà rốt thái lát',
    nameCs: 'Mrkev',
    originalName: 'Carrot',
    quantity: '200',
    unit: 'g',
    preparationNote: '',
    optional: false,
    order: 1,
  });
  const flourIng: Ingredient = {
    ...carrotIng,
    id: 'ing_flour',
    nameVi: 'Bột mì đa dụng',
    nameCs: 'Hladká mouka',
    originalName: 'Flour',
  };
  assert.equal(isStrongSeasoningIngredient(carrotIng), false);
  assert.equal(isStrongSeasoningIngredient(flourIng), false);
});

test('12 & 13: Saving scaled copy preserves original recipe, preserves image metadata + groups, and round-trips through ZIP backup cleanly', async () => {
  assert.equal(DB_VERSION, 1);
  assert.equal(SCHEMA_VERSION, 1);

  const original = buildNemChuaSampleRecipe();
  const scaled = scaleRecipeByAvailableIngredient(original, {
    referenceIngredientId: 'ing_pork',
    actualQuantityInput: '600',
    actualUnit: 'g',
    manualEdits: {
      ing_salt: { quantity: '10', unit: 'g' },
    },
  });

  const attribution: ImageAttributionMetadata = {
    imageTitle: 'Nem chua',
    author: 'CookAuthor',
    sourceName: 'Wikimedia Commons',
    descriptionPageUrl: 'https://commons.wikimedia.org/wiki/File:Nem_chua.jpg',
    licenseName: 'CC BY-SA 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0',
    originalImageUrl: 'https://upload.wikimedia.org/nem_chua.jpg',
  };

  const originalImg: RecipeImage = {
    id: 'img_nem_cover',
    recipeId: original.id,
    blob: new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])], {
      type: 'image/jpeg',
    }),
    mimeType: 'image/jpeg',
    fileName: 'nem.jpg',
    size: 8,
    width: 800,
    height: 600,
    role: 'cover',
    order: 0,
    sourceType: 'wikimedia_commons',
    sourceUrl: attribution.descriptionPageUrl,
    attribution,
    createdAt: original.createdAt,
  };

  const clonedImg: RecipeImage = {
    ...originalImg,
    id: 'img_nem_copy_cover',
    recipeId: 'rec_nem_chua_copy',
  };

  const imageMap = new Map<string, string>([['img_nem_cover', 'img_nem_copy_cover']]);
  const copied = buildScaledRecipeCopyPayload(
    original,
    'rec_nem_chua_copy',
    imageMap,
    {
      adjustedYieldValue: scaled.adjustedYieldValue,
      adjustedYieldLabel: scaled.adjustedYieldLabel,
      ingredientOverrides: scaled.items.map((it) => ({
        sourceIngredientId: it.ingredientId,
        quantity: it.displayQuantity,
        unit: it.displayUnit,
      })),
    },
    '2026-11-28T01:00:00.000Z'
  );

  // Default copy title & independent metadata
  assert.equal(copied.vietnameseName, 'Nem chua truyền thống (Điều chỉnh nguyên liệu)');
  assert.notEqual(copied.id, original.id);
  assert.equal(copied.coverImageId, 'img_nem_copy_cover');
  assert.equal(copied.favorite, false);
  assert.equal(copied.ingredientGroups.length, 2);

  // Scaled & manually edited quantities persisted in copy, original remains untouched
  const copiedPork = copied.ingredients.find((i) => i.nameVi === 'Thịt heo xay')!;
  const copiedSalt = copied.ingredients.find((i) => i.nameVi === 'Muối tinh')!;
  assert.equal(copiedPork.quantity, '600');
  assert.equal(copiedSalt.quantity, '10');
  assert.equal(original.ingredients[0].quantity, '1000');
  assert.equal(original.ingredients[3].quantity, '20');

  // Verify group mapping stayed intact
  const copiedMainGroup = copied.ingredientGroups.find((g) => g.name === 'Phần thịt & bì')!;
  assert.equal(copiedPork.groupId, copiedMainGroup.id);

  // Verify ZIP backup & restore round-trips both original and scaled copy without loss
  const snapshot: LocalDatabaseSnapshot = {
    recipes: [original, copied],
    images: [originalImg, clonedImg],
    drafts: [],
    categories: DEFAULT_SUBCATEGORIES,
    shoppingLists: [],
    shoppingListItems: [],
    settings: null,
  };
  const { zipBytes } = await buildBackupZipFromSnapshot(snapshot);
  const parsed = await parseAndValidateBackupZip(zipBytes, {
    recipes: [],
    images: [],
    drafts: [],
    categories: [],
    shoppingLists: [],
    shoppingListItems: [],
    settings: null,
  });
  assert.equal(parsed.valid, true, parsed.blockingErrors.join('; '));
  assert.equal(parsed.staged?.recipes.length, 2);
  assert.equal(parsed.staged?.images.length, 2);
});

test('14 & 15: Remains independent from servings scaling, integrates with shopping list, and runs 100% offline', () => {
  const recipe = buildNemChuaSampleRecipe();

  // Mock fetch to verify zero network requests happen
  const prevFetch = globalThis.fetch;
  let fetchCalled = false;
  globalThis.fetch = (async () => {
    fetchCalled = true;
    throw new Error('Network should never be called');
  }) as typeof fetch;

  try {
    // Method 1: servings scaling (4 -> 8 servings = 2x)
    const servingsScaled = scaleRecipe(recipe, { targetYieldValue: 8 });
    assert.equal(servingsScaled.scaleFactor, 2);
    assert.equal(servingsScaled.ingredientsById['ing_pork'].displayQuantity, '2000');

    // Method 2: ingredient scaling (1000 g -> 600 g = 0.6x)
    const ingredientScaled = scaleRecipeByAvailableIngredient(recipe, {
      referenceIngredientId: 'ing_pork',
      actualQuantityInput: '600',
      actualUnit: 'g',
    });
    assert.equal(ingredientScaled.scaleFactor, 0.6);
    assert.equal(ingredientScaled.itemsById['ing_pork'].displayQuantity, '600');

    // Re-running Method 1 still uses recipe's unchanged 4-serving baseline
    const servingsAfter = scaleRecipe(recipe, { targetYieldValue: 8 });
    assert.equal(servingsAfter.ingredientsById['ing_pork'].displayQuantity, '2000');

    // Shopping list accepts ingredient-scaled output cleanly
    const shoppingItems = buildShoppingItemsFromRecipes(
      [
        {
          recipe,
          useScaled: true,
          scaleFactor: ingredientScaled.scaleFactor,
          scaledIngredientsById: ingredientScaled.itemsById,
        },
      ],
      'slist_1',
      0
    );
    const porkItem = shoppingItems.find((it) => it.name === 'Thịt heo xay')!;
    assert.equal(porkItem.quantity, '600');
    assert.equal(porkItem.unit, 'g');
    assert.equal(fetchCalled, false);
  } finally {
    globalThis.fetch = prevFetch;
  }
});
