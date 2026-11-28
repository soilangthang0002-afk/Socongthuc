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
import { normalizeRecipeRecord } from '../src/services/migrationService.ts';
import { buildScaledRecipeCopyPayload } from '../src/services/recipeService.ts';
import {
  computeOriginalMainTotalGrams,
  getCompatibleInputUnitsForIngredient,
  inspectReferenceIngredient,
  isStrongSeasoningIngredient,
  resolveIngredientClassification,
  scaleRecipeByAvailableIngredient,
  scaleRecipeSmart,
  SEASONING_REFERENCE_NOTE,
  suggestIngredientClassification,
  validateActualIngredientInput,
} from '../src/services/scaling/ingredientScalingService.ts';
import { parseQuantity, parseSingleQuantityToken } from '../src/services/scaling/quantityParser.ts';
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
  partial: Omit<Ingredient, 'translationStatus' | 'provenance' | 'userEdited'>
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

function buildGioCha500gRecipe(): Recipe {
  const now = '2026-11-28T00:00:00.000Z';
  const base = createEmptyRecipeFormData('food', DEFAULT_SUBCATEGORIES);
  return {
    ...base,
    id: 'rec_gio_500',
    schemaVersion: SCHEMA_VERSION,
    vietnameseName: 'Chả lụa 500g',
    yield: {
      type: 'servings',
      value: 4,
      unit: 'servings',
      label: '4 người ăn',
    },
    ingredients: [
      makeIng({
        id: 'ing_thit',
        groupId: null,
        nameVi: 'Thịt nạc đùi heo',
        nameCs: '',
        originalName: '',
        quantity: '500',
        unit: 'g',
        preparationNote: '',
        optional: false,
        order: 1,
      }),
      makeIng({
        id: 'ing_muoi',
        groupId: null,
        nameVi: 'Muối',
        nameCs: '',
        originalName: '',
        quantity: '10',
        unit: 'g',
        preparationNote: '',
        optional: false,
        order: 2,
      }),
      makeIng({
        id: 'ing_mam',
        groupId: null,
        nameVi: 'Nước mắm',
        nameCs: '',
        originalName: '',
        quantity: '20',
        unit: 'ml',
        preparationNote: '',
        optional: false,
        order: 3,
      }),
      makeIng({
        id: 'ing_duong',
        groupId: null,
        nameVi: 'Đường',
        nameCs: '',
        originalName: '',
        quantity: '15',
        unit: 'g',
        preparationNote: '',
        optional: false,
        order: 4,
      }),
      makeIng({
        id: 'ing_tieu',
        groupId: null,
        nameVi: 'Tiêu xay',
        nameCs: '',
        originalName: '',
        quantity: '2',
        unit: 'g',
        preparationNote: '',
        optional: false,
        order: 5,
      }),
    ],
    favorite: false,
    status: 'active',
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

function buildMultiMeatGioSongRecipe(): Recipe {
  const now = '2026-11-28T00:00:00.000Z';
  const base = createEmptyRecipeFormData('food', DEFAULT_SUBCATEGORIES);
  return {
    ...base,
    id: 'rec_multi_meat',
    schemaVersion: SCHEMA_VERSION,
    vietnameseName: 'Chả tôm thịt',
    yield: {
      type: 'servings',
      value: 5,
      unit: 'servings',
      label: '5 người ăn',
    },
    ingredients: [
      makeIng({
        id: 'ing_pork',
        groupId: null,
        nameVi: 'Thịt heo xay',
        nameCs: '',
        originalName: '',
        quantity: '500',
        unit: 'g',
        preparationNote: '',
        optional: false,
        order: 1,
      }),
      makeIng({
        id: 'ing_shrimp',
        groupId: null,
        nameVi: 'Tôm tươi bóc vỏ',
        nameCs: '',
        originalName: '',
        quantity: '200',
        unit: 'g',
        preparationNote: '',
        optional: false,
        order: 2,
      }),
      makeIng({
        id: 'ing_fat',
        groupId: null,
        nameVi: 'Mỡ heo',
        nameCs: '',
        originalName: '',
        quantity: '100',
        unit: 'g',
        preparationNote: '',
        optional: false,
        order: 3,
      }),
      makeIng({
        id: 'ing_salt',
        groupId: null,
        nameVi: 'Muối',
        nameCs: '',
        originalName: '',
        quantity: '12',
        unit: 'g',
        preparationNote: '',
        optional: false,
        order: 4,
      }),
      makeIng({
        id: 'ing_fish_sauce',
        groupId: null,
        nameVi: 'Nước mắm',
        nameCs: '',
        originalName: '',
        quantity: '20',
        unit: 'ml',
        preparationNote: '',
        optional: false,
        order: 5,
      }),
      makeIng({
        id: 'ing_sugar',
        groupId: null,
        nameVi: 'Đường',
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
        groupId: null,
        nameVi: 'Tiêu',
        nameCs: '',
        originalName: '',
        quantity: '3',
        unit: 'g',
        preparationNote: '',
        optional: false,
        order: 7,
      }),
    ],
    favorite: false,
    status: 'active',
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

function buildCurryMixedRecipe(): Recipe {
  const now = '2026-11-28T00:00:00.000Z';
  const base = createEmptyRecipeFormData('food', DEFAULT_SUBCATEGORIES);
  return {
    ...base,
    id: 'rec_curry',
    schemaVersion: SCHEMA_VERSION,
    vietnameseName: 'Cà ri gà rau củ',
    yield: {
      type: 'servings',
      value: 4,
      unit: 'servings',
      label: '4 người ăn',
    },
    ingredients: [
      makeIng({
        id: 'ing_chicken',
        groupId: null,
        nameVi: 'Thịt gà',
        nameCs: '',
        originalName: '',
        quantity: '500',
        unit: 'g',
        preparationNote: '',
        optional: false,
        role: 'main',
        includeInMainTotal: true,
        order: 1,
      }),
      makeIng({
        id: 'ing_potato',
        groupId: null,
        nameVi: 'Khoai tây',
        nameCs: '',
        originalName: '',
        quantity: '300',
        unit: 'g',
        preparationNote: '',
        optional: false,
        role: 'main',
        includeInMainTotal: true,
        order: 2,
      }),
      makeIng({
        id: 'ing_carrot',
        groupId: null,
        nameVi: 'Cà rốt',
        nameCs: '',
        originalName: '',
        quantity: '150',
        unit: 'g',
        preparationNote: '',
        optional: false,
        role: 'main',
        includeInMainTotal: true,
        order: 3,
      }),
      makeIng({
        id: 'ing_onion',
        groupId: null,
        nameVi: 'Hành tây',
        nameCs: '',
        originalName: '',
        quantity: '100',
        unit: 'g',
        preparationNote: '',
        optional: false,
        role: 'main',
        includeInMainTotal: true,
        order: 4,
      }),
      makeIng({
        id: 'ing_coconut',
        groupId: null,
        nameVi: 'Nước cốt dừa',
        nameCs: '',
        originalName: '',
        quantity: '400',
        unit: 'ml',
        preparationNote: '',
        optional: false,
        order: 5,
      }),
      makeIng({
        id: 'ing_curry_powder',
        groupId: null,
        nameVi: 'Bột cà ri',
        nameCs: '',
        originalName: '',
        quantity: '15',
        unit: 'g',
        preparationNote: '',
        optional: false,
        order: 6,
      }),
      makeIng({
        id: 'ing_salt',
        groupId: null,
        nameVi: 'Muối',
        nameCs: '',
        originalName: '',
        quantity: '10',
        unit: 'g',
        preparationNote: '',
        optional: false,
        order: 7,
      }),
    ],
    favorite: false,
    status: 'active',
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

// ---------- PHASE 17 & THOUSANDS PARSER FIX ----------

test('Phase 18 Fix: Vietnamese thousands separators ("2.000 g", "1.000 g") scale spices UP 4x accurately without keeping old values', () => {
  // Parser checks for Vietnamese thousands formatting vs decimals
  assert.equal(parseSingleQuantityToken('2.000', { unitHint: 'g' })?.value, 2000);
  assert.equal(parseSingleQuantityToken('2000', { unitHint: 'g' })?.value, 2000);
  assert.equal(parseSingleQuantityToken('1.500', { unitHint: 'g' })?.value, 1500);
  assert.equal(parseSingleQuantityToken('2 000', { unitHint: 'g' })?.value, 2000);
  assert.equal(parseSingleQuantityToken('0.500', { unitHint: 'kg' })?.value, 0.5);
  assert.equal(parseSingleQuantityToken('0,6', { unitHint: 'kg' })?.value, 0.6);
  assert.equal(parseSingleQuantityToken('1.25', { unitHint: 'kg' })?.value, 1.25);

  const parsedThousand = parseQuantity('1.000', { unitHint: 'g' });
  assert.equal(parsedThousand.kind, 'scalar');
  if (parsedThousand.kind === 'scalar') {
    assert.equal(parsedThousand.value, 1000);
  }

  const recipe = buildGioCha500gRecipe();

  // User enters "2.000" (Vietnamese thousands dot) in "g" for 500 g base -> ratio MUST be 4x
  const resDot = scaleRecipeSmart(recipe, {
    mode: 'single',
    referenceIngredientId: 'ing_thit',
    actualQuantityInput: '2.000',
    actualUnit: 'g',
  });
  assert.equal(resDot.hasValidCalculation, true);
  assert.equal(resDot.scaleFactor, 4);
  assert.equal(resDot.itemsById['ing_thit'].displayQuantity, '2000');
  assert.equal(resDot.itemsById['ing_muoi'].displayQuantity, '40');
  assert.equal(resDot.itemsById['ing_mam'].displayQuantity, '80');
  assert.equal(resDot.itemsById['ing_duong'].displayQuantity, '60');
  assert.equal(resDot.itemsById['ing_tieu'].displayQuantity, '8');
  assert.equal(resDot.seasoningNote, SEASONING_REFERENCE_NOTE);

  // Also works with "2000 g" and "2 kg"
  const resKg = scaleRecipeSmart(recipe, {
    mode: 'single',
    referenceIngredientId: 'ing_thit',
    actualQuantityInput: '2',
    actualUnit: 'kg',
  });
  assert.equal(resKg.scaleFactor, 4);
  assert.equal(resKg.itemsById['ing_muoi'].displayQuantity, '40');
  assert.equal(resKg.itemsById['ing_mam'].displayQuantity, '80');
  assert.equal(resKg.itemsById['ing_duong'].displayQuantity, '60');
  assert.equal(resKg.itemsById['ing_tieu'].displayQuantity, '8');
});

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

  // Optional & non-numeric ingredient preserved cleanly WITH explanatory note
  assert.equal(res.itemsById['ing_pepper'].ingredient.optional, true);
  assert.equal(res.itemsById['ing_banana_leaf'].displayQuantity, 'vừa đủ');
  assert.equal(res.itemsById['ing_banana_leaf'].wasScaled, false);
  assert.ok(res.itemsById['ing_banana_leaf'].note);

  // Original recipe must NEVER be mutated
  assert.equal(recipe.ingredients[0].quantity, '1000');
  assert.equal(recipe.ingredients[1].quantity, '300');
});

test('2 & 3 & 4: Supports strong spice or secondary-group ingredient as base and scales UP (>100%)', () => {
  const recipe = buildNemChuaSampleRecipe();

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

  const upRes = scaleRecipeByAvailableIngredient(recipe, {
    referenceIngredientId: 'ing_skin',
    actualQuantityInput: '450',
    actualUnit: 'g',
  });
  assert.equal(upRes.hasValidCalculation, true);
  assert.equal(upRes.scaleFactor, 1.5);
  assert.match(upRes.percentChangeSummary || '', /tăng 50%/i);
  assert.equal(upRes.itemsById['ing_pork'].displayQuantity, '1500');
  assert.equal(upRes.adjustedYieldValue, 6);
});

test('6 & 7: Accepts comma/dot decimals and compatible unit conversion; blocks incompatible or missing units', () => {
  const recipe = buildNemChuaSampleRecipe();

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

  const kgDotRes = scaleRecipeByAvailableIngredient(recipe, {
    referenceIngredientId: 'ing_pork',
    actualQuantityInput: '1.25',
    actualUnit: 'kg',
  });
  assert.equal(kgDotRes.hasValidCalculation, true);
  assert.equal(kgDotRes.scaleFactor, 1.25);

  const incompatibleRes = scaleRecipeByAvailableIngredient(recipe, {
    referenceIngredientId: 'ing_pork',
    actualQuantityInput: '500',
    actualUnit: 'ml',
  });
  assert.equal(incompatibleRes.hasValidCalculation, false);
  assert.ok(incompatibleRes.inputError);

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
  const recipeNoUnit: Recipe = { ...recipe, ingredients: [missingUnitIng] };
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
  assert.equal(validateActualIngredientInput('2.000', { unitHint: 'g' }).value, 2000);

  const zeroInputRes = scaleRecipeByAvailableIngredient(recipe, {
    referenceIngredientId: 'ing_pork',
    actualQuantityInput: '0',
    actualUnit: 'g',
  });
  assert.equal(zeroInputRes.hasValidCalculation, false);
  assert.ok(zeroInputRes.inputError);

  const zeroBaseRecipe: Recipe = {
    ...recipe,
    ingredients: [{ ...recipe.ingredients[0], id: 'ing_zero', quantity: '0' }],
  };
  const zeroBaseRes = scaleRecipeByAvailableIngredient(zeroBaseRecipe, {
    referenceIngredientId: 'ing_zero',
    actualQuantityInput: '100',
    actualUnit: 'g',
  });
  assert.equal(zeroBaseRes.hasValidCalculation, false);
  assert.equal(zeroBaseRes.referenceCheck?.reason, 'zero_quantity');
});

// ---------- PHASE 18 SMART SCALING TESTS ----------

test('Phase 18 — Mode C (Main Total): Multi-meat recipe (500+200+100=800 g -> 1000+600+400=2000 g = 2.5x) scales all spices accurately', () => {
  const recipe = buildMultiMeatGioSongRecipe();

  const res = scaleRecipeSmart(recipe, {
    mode: 'main_total',
    multiInputs: {
      ing_pork: { quantityInput: '1000', unit: 'g' },
      ing_shrimp: { quantityInput: '600', unit: 'g' },
      ing_fat: { quantityInput: '400', unit: 'g' },
    },
  });

  assert.equal(res.hasValidCalculation, true);
  assert.equal(res.originalMainTotalGrams, 800);
  assert.equal(res.newMainTotalGrams, 2000);
  assert.equal(res.scaleFactor, 2.5);
  assert.match(res.percentChangeSummary || '', /tăng 150%/i);

  // User-entered main ingredients keep exact amounts entered
  assert.equal(res.itemsById['ing_pork'].displayQuantity, '1000');
  assert.equal(res.itemsById['ing_pork'].isMainInputAdjusted, true);
  assert.equal(res.itemsById['ing_shrimp'].displayQuantity, '600');
  assert.equal(res.itemsById['ing_fat'].displayQuantity, '400');

  // All seasonings scaled cleanly by 2.5x
  assert.equal(res.itemsById['ing_salt'].displayQuantity, '30'); // 12 * 2.5
  assert.equal(res.itemsById['ing_fish_sauce'].displayQuantity, '50'); // 20 * 2.5
  assert.equal(res.itemsById['ing_sugar'].displayQuantity, '75'); // 30 * 2.5
  assert.equal(res.itemsById['ing_pepper'].displayQuantity, '7.5'); // 3 * 2.5
  assert.equal(res.seasoningNote, SEASONING_REFERENCE_NOTE);
});

test('Phase 18 — Mode C (Main Total): Mixed meat + vegetables + liquid (Curry) includes veggies in main sum and scales liquid + spices', () => {
  const curry = buildCurryMixedRecipe();

  // Original main sum: 500 + 300 + 150 + 100 = 1050 g.
  // Coconut milk is liquid (excluded from main sum, scaled by ratio).
  const totalCheck = computeOriginalMainTotalGrams(curry.ingredients);
  assert.equal(totalCheck.canComputeTotal, true);
  assert.equal(totalCheck.totalGrams, 1050);
  assert.deepEqual(totalCheck.includedIds, [
    'ing_chicken',
    'ing_potato',
    'ing_carrot',
    'ing_onion',
  ]);

  // Double total main ingredients: 1000 + 600 + 300 + 200 = 2100 g (2x)
  const res = scaleRecipeSmart(curry, {
    mode: 'main_total',
    multiInputs: {
      ing_chicken: { quantityInput: '1000', unit: 'g' },
      ing_potato: { quantityInput: '600', unit: 'g' },
      ing_carrot: { quantityInput: '300', unit: 'g' },
      ing_onion: { quantityInput: '200', unit: 'g' },
    },
  });

  assert.equal(res.hasValidCalculation, true);
  assert.equal(res.originalMainTotalGrams, 1050);
  assert.equal(res.newMainTotalGrams, 2100);
  assert.equal(res.scaleFactor, 2);
  assert.equal(res.itemsById['ing_coconut'].displayQuantity, '800');
  assert.equal(res.itemsById['ing_coconut'].role, 'liquid');
  assert.equal(res.itemsById['ing_curry_powder'].displayQuantity, '30');
  assert.equal(res.itemsById['ing_salt'].displayQuantity, '20');
});

test('Phase 18 — Mode C (Main Total): Unchanged total (500+300=800 -> 600+200=800) keeps main inputs exact and seasonings 1x', () => {
  const recipe = buildMultiMeatGioSongRecipe();
  const overrides = {
    ing_pork: { role: 'main' as const, includeInMainTotal: true, excludedFromScaling: false },
    ing_shrimp: { role: 'main' as const, includeInMainTotal: true, excludedFromScaling: false },
    ing_fat: { role: 'secondary' as const, includeInMainTotal: false, excludedFromScaling: false },
  };
  // Adjust recipe pork+shrimp to 500 + 300 = 800 g
  const custom: Recipe = {
    ...recipe,
    ingredients: recipe.ingredients.map((i) =>
      i.id === 'ing_shrimp' ? { ...i, quantity: '300' } : i
    ),
  };

  const res = scaleRecipeSmart(custom, {
    mode: 'main_total',
    classificationOverrides: overrides,
    multiInputs: {
      ing_pork: { quantityInput: '600', unit: 'g' },
      ing_shrimp: { quantityInput: '200', unit: 'g' },
    },
  });

  assert.equal(res.hasValidCalculation, true);
  assert.equal(res.originalMainTotalGrams, 800);
  assert.equal(res.newMainTotalGrams, 800);
  assert.equal(res.scaleFactor, 1);
  assert.equal(res.itemsById['ing_pork'].displayQuantity, '600');
  assert.equal(res.itemsById['ing_shrimp'].displayQuantity, '200');
  assert.equal(res.itemsById['ing_salt'].displayQuantity, '12');
  assert.equal(res.itemsById['ing_fish_sauce'].displayQuantity, '20');
  assert.equal(res.itemsById['ing_fat'].displayQuantity, '100');
});

test('Phase 18 — Mode C (Main Total): +20% (960 g), -30% (560 g), and +6.25% (850 g) precision', () => {
  const recipe = buildMultiMeatGioSongRecipe();

  // +20% (800 -> 960)
  const plus20 = scaleRecipeSmart(recipe, {
    mode: 'main_total',
    multiInputs: {
      ing_pork: { quantityInput: '600', unit: 'g' },
      ing_shrimp: { quantityInput: '240', unit: 'g' },
      ing_fat: { quantityInput: '120', unit: 'g' },
    },
  });
  assert.equal(plus20.scaleFactor, 1.2);
  assert.equal(plus20.itemsById['ing_salt'].displayQuantity, '14.4');
  assert.match(plus20.percentChangeSummary || '', /tăng 20%/i);

  // -30% (800 -> 560)
  const minus30 = scaleRecipeSmart(recipe, {
    mode: 'main_total',
    multiInputs: {
      ing_pork: { quantityInput: '360', unit: 'g' },
      ing_shrimp: { quantityInput: '140', unit: 'g' },
      ing_fat: { quantityInput: '60', unit: 'g' },
    },
  });
  assert.equal(minus30.scaleFactor, 0.7);
  assert.equal(minus30.itemsById['ing_sugar'].displayQuantity, '21');
  assert.match(minus30.percentChangeSummary || '', /giảm 30%/i);

  // +6.25% (800 -> 850): 550 + 200 + 100 = 850 -> 1.0625
  const plus625 = scaleRecipeSmart(recipe, {
    mode: 'main_total',
    multiInputs: {
      ing_pork: { quantityInput: '550', unit: 'g' },
      ing_shrimp: { quantityInput: '200', unit: 'g' },
      ing_fat: { quantityInput: '100', unit: 'g' },
    },
  });
  assert.equal(plus625.scaleFactor, 1.0625);
  assert.match(plus625.percentChangeSummary || '', /tăng 6\.25%/i);
  assert.equal(plus625.itemsById['ing_fish_sauce'].displayQuantity, '21.25');
});

test('Phase 18 — Mode B (Proportional Multi-Ingredient): Takes minimum ratio and reports exact surplus', () => {
  const recipe = buildMultiMeatGioSongRecipe();
  // Adjust quantities to clean baseline: pork 1000g, shrimp 200g, fat 300g
  const custom: Recipe = {
    ...recipe,
    ingredients: recipe.ingredients.map((i) => {
      if (i.id === 'ing_pork') return { ...i, quantity: '1000' };
      if (i.id === 'ing_fat') return { ...i, quantity: '300' };
      return i;
    }),
  };

  // User has: 600g pork (0.6x), 300g shrimp (1.5x -> needs 120g, dư 180g), 300g fat (1.0x -> needs 180g, dư 120g)
  const res = scaleRecipeSmart(custom, {
    mode: 'proportional',
    multiInputs: {
      ing_pork: { quantityInput: '600', unit: 'g' },
      ing_shrimp: { quantityInput: '300', unit: 'g' },
      ing_fat: { quantityInput: '300', unit: 'g' },
    },
  });

  assert.equal(res.hasValidCalculation, true);
  assert.equal(res.scaleFactor, 0.6);
  assert.equal(res.bottleneckIngredientId, 'ing_pork');
  assert.equal(res.hasSurplusIngredients, true);

  assert.equal(res.itemsById['ing_pork'].displayQuantity, '600');
  assert.equal(res.itemsById['ing_pork'].isBottleneck, true);
  assert.equal(res.itemsById['ing_pork'].surplusDisplay, null);

  assert.equal(res.itemsById['ing_shrimp'].displayQuantity, '120');
  assert.equal(res.itemsById['ing_shrimp'].surplusAmount, 180);
  assert.equal(res.itemsById['ing_shrimp'].surplusDisplay, '180 g');

  assert.equal(res.itemsById['ing_fat'].displayQuantity, '180');
  assert.equal(res.itemsById['ing_fat'].surplusAmount, 120);
  assert.equal(res.itemsById['ing_fat'].surplusDisplay, '120 g');
});

test('Phase 18 — Classification suggestions, excludedFromScaling, compatible unit mixing (kg+g), and non-mass unit blocking', () => {
  const recipe = buildMultiMeatGioSongRecipe();

  // Heuristic check: pork & shrimp suggested main; salt/sugar suggested seasoning
  assert.equal(suggestIngredientClassification(recipe.ingredients[0]).role, 'main');
  assert.equal(suggestIngredientClassification(recipe.ingredients[1]).role, 'main');
  assert.equal(suggestIngredientClassification(recipe.ingredients[3]).role, 'seasoning');

  // Unchecking fat from main total & marking pepper excludedFromScaling
  const resExcluded = scaleRecipeSmart(recipe, {
    mode: 'main_total',
    classificationOverrides: {
      ing_pork: { role: 'main', includeInMainTotal: true, excludedFromScaling: false },
      ing_shrimp: { role: 'main', includeInMainTotal: true, excludedFromScaling: false },
      ing_fat: { role: 'secondary', includeInMainTotal: false, excludedFromScaling: false },
      ing_pepper: { role: 'seasoning', includeInMainTotal: false, excludedFromScaling: true },
    },
    multiInputs: {
      ing_pork: { quantityInput: '1', unit: 'kg' }, // 1000 g
      ing_shrimp: { quantityInput: '400', unit: 'g' }, // 400 g -> sum 1400 g / (500+200=700 g) = 2x
    },
  });

  assert.equal(resExcluded.hasValidCalculation, true);
  assert.equal(resExcluded.originalMainTotalGrams, 700);
  assert.equal(resExcluded.newMainTotalGrams, 1400);
  assert.equal(resExcluded.scaleFactor, 2);
  assert.equal(resExcluded.itemsById['ing_fat'].displayQuantity, '200'); // secondary scaled 2x
  assert.equal(resExcluded.itemsById['ing_pepper'].displayQuantity, '3'); // excluded -> kept 3 g
  assert.ok(resExcluded.itemsById['ing_pepper'].note);

  // Adding a count unit ("quả") to includeInMainTotal must block with actionable error
  const withEgg: Recipe = {
    ...recipe,
    ingredients: [
      ...recipe.ingredients,
      makeIng({
        id: 'ing_egg',
        groupId: null,
        nameVi: 'Trứng gà',
        nameCs: '',
        originalName: '',
        quantity: '2',
        unit: 'quả',
        preparationNote: '',
        optional: false,
        role: 'main',
        includeInMainTotal: true,
        order: 9,
      }),
    ],
  };
  const blockedMainTotal = scaleRecipeSmart(withEgg, { mode: 'main_total' });
  assert.equal(blockedMainTotal.hasValidCalculation, false);
  assert.equal(blockedMainTotal.mainTotalBlockingIssues.length, 1);
  assert.match(blockedMainTotal.mainTotalBlockingIssues[0].reason, /quả/);
});

test('Phase 18 — Mode switching consistency & Manual row edit isolation', () => {
  const recipe = buildNemChuaSampleRecipe();

  const singleRes = scaleRecipeSmart(recipe, {
    mode: 'single',
    referenceIngredientId: 'ing_pork',
    actualQuantityInput: '600',
    actualUnit: 'g',
    manualEdits: { ing_salt: { quantity: '10', unit: 'g' } },
  });
  assert.equal(singleRes.scaleFactor, 0.6);
  assert.equal(singleRes.itemsById['ing_salt'].displayQuantity, '10');
  assert.equal(singleRes.itemsById['ing_salt'].wasManuallyEdited, true);
  assert.equal(singleRes.itemsById['ing_skin'].displayQuantity, '180');

  // Switch to main_total on the same recipe (1000+300=1300 -> 1300+650=1950 = 1.5x)
  const mainTotalRes = scaleRecipeSmart(recipe, {
    mode: 'main_total',
    multiInputs: {
      ing_pork: { quantityInput: '1300', unit: 'g' },
      ing_skin: { quantityInput: '650', unit: 'g' },
    },
  });
  assert.equal(mainTotalRes.scaleFactor, 1.5);
  assert.equal(mainTotalRes.itemsById['ing_salt'].displayQuantity, '30');

  // Reverting back to single keeps original recipe values untouched
  const revertedSingle = scaleRecipeSmart(recipe, {
    mode: 'single',
    referenceIngredientId: 'ing_pork',
    actualQuantityInput: '1000',
    actualUnit: 'g',
  });
  assert.equal(revertedSingle.scaleFactor, 1);
  assert.equal(revertedSingle.itemsById['ing_salt'].displayQuantity, '20');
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

test('12 & 13 & Phase 18 Migration/Backup: Preserves role metadata on classified recipes, leaves legacy recipes untouched, and round-trips through ZIP backup', async () => {
  assert.equal(DB_VERSION, 1);
  assert.equal(SCHEMA_VERSION, 1);

  const original = buildNemChuaSampleRecipe();

  // Legacy recipe without role metadata must NOT be marked changed by migration
  const legacyNorm = normalizeRecipeRecord(original);
  assert.equal(legacyNorm.changed, false);
  assert.equal(legacyNorm.recipe.ingredients[0].role, undefined);

  const scaled = scaleRecipeSmart(original, {
    mode: 'main_total',
    multiInputs: {
      ing_pork: { quantityInput: '1500', unit: 'g' },
      ing_skin: { quantityInput: '450', unit: 'g' },
    },
    manualEdits: {
      ing_salt: { quantity: '28', unit: 'g' },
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
      classificationOverrides: {
        ing_pork: { role: 'main', includeInMainTotal: true, excludedFromScaling: false },
        ing_skin: { role: 'secondary', includeInMainTotal: false, excludedFromScaling: false },
      },
    },
    '2026-11-28T01:00:00.000Z'
  );

  assert.equal(copied.vietnameseName, 'Nem chua truyền thống (Điều chỉnh nguyên liệu)');
  assert.notEqual(copied.id, original.id);
  assert.equal(copied.coverImageId, 'img_nem_copy_cover');
  assert.equal(copied.favorite, false);
  assert.equal(copied.ingredientGroups.length, 2);

  const copiedPork = copied.ingredients.find((i) => i.nameVi === 'Thịt heo xay')!;
  const copiedSkin = copied.ingredients.find((i) => i.nameVi === 'Bì heo luộc thái sợi')!;
  const copiedSalt = copied.ingredients.find((i) => i.nameVi === 'Muối tinh')!;
  assert.equal(copiedPork.quantity, '1500');
  assert.equal(copiedPork.role, 'main');
  assert.equal(copiedPork.includeInMainTotal, true);
  assert.equal(copiedSkin.role, 'secondary');
  assert.equal(copiedSkin.includeInMainTotal, false);
  assert.equal(copiedSalt.quantity, '28');

  // Original remains untouched
  assert.equal(original.ingredients[0].quantity, '1000');
  assert.equal(original.ingredients[3].quantity, '20');

  // Resolved classification respects stored overrides
  assert.equal(resolveIngredientClassification(copiedSkin).role, 'secondary');

  // ZIP backup & restore preserves classification fields cleanly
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
  const restoredCopy = parsed.staged!.recipes.find((r) => r.id === copied.id)!;
  const restoredSkin = restoredCopy.ingredients.find((i) => i.nameVi === 'Bì heo luộc thái sợi')!;
  assert.equal(restoredSkin.role, 'secondary');
  assert.equal(restoredSkin.includeInMainTotal, false);
});

test('14 & 15: Remains independent from servings scaling, integrates with shopping list without duplicates, and runs 100% offline', () => {
  const recipe = buildMultiMeatGioSongRecipe();

  const prevFetch = globalThis.fetch;
  let fetchCalled = false;
  globalThis.fetch = (async () => {
    fetchCalled = true;
    throw new Error('Network should never be called');
  }) as typeof fetch;

  try {
    // Method 1: servings scaling (5 -> 10 servings = 2x)
    const servingsScaled = scaleRecipe(recipe, { targetYieldValue: 10 });
    assert.equal(servingsScaled.scaleFactor, 2);
    assert.equal(servingsScaled.ingredientsById['ing_pork'].displayQuantity, '1000');

    // Method 2: Smart Main Total scaling (500+200+100=800 -> 1000+600+400=2000 = 2.5x)
    const smartScaled = scaleRecipeSmart(recipe, {
      mode: 'main_total',
      multiInputs: {
        ing_pork: { quantityInput: '1000', unit: 'g' },
        ing_shrimp: { quantityInput: '600', unit: 'g' },
        ing_fat: { quantityInput: '400', unit: 'g' },
      },
    });
    assert.equal(smartScaled.scaleFactor, 2.5);
    assert.equal(smartScaled.itemsById['ing_salt'].displayQuantity, '30');

    // Re-running servings scaling remains unaffected
    const servingsAfter = scaleRecipe(recipe, { targetYieldValue: 10 });
    assert.equal(servingsAfter.ingredientsById['ing_pork'].displayQuantity, '1000');

    // Shopping list receives exact scaled quantities once per ingredient (zero duplicates)
    const shoppingItems = buildShoppingItemsFromRecipes(
      [
        {
          recipe,
          useScaled: true,
          scaleFactor: smartScaled.scaleFactor,
          scaledIngredientsById: smartScaled.itemsById,
        },
      ],
      'slist_1',
      0
    );
    assert.equal(shoppingItems.length, recipe.ingredients.length);
    const porkItem = shoppingItems.find((it) => it.name === 'Thịt heo xay')!;
    const saltItem = shoppingItems.find((it) => it.name === 'Muối')!;
    assert.equal(porkItem.quantity, '1000');
    assert.equal(saltItem.quantity, '30');
    assert.equal(fetchCalled, false);
  } finally {
    globalThis.fetch = prevFetch;
  }
});
