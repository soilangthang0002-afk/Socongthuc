import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowLeftRight,
  Check,
  Copy,
  Edit3,
  Heart,
  Minus,
  Plus,
  Printer,
  RotateCcw,
  Scale,
  ShoppingBag,
  Trash2,
  X,
} from 'lucide-react';
import { imageRepository } from '../../repositories/imageRepository';
import { recipeService } from '../../services/recipeService';
import {
  INGREDIENT_ROLE_LABELS,
  IngredientClassificationOverride,
  IngredientScaledItemResult,
  SmartScaleResult,
} from '../../services/scaling/ingredientScalingService';
import { formatScalarQuantity } from '../../services/scaling/quantityFormatter';
import {
  ScaledIngredientResult,
  scaleRecipe,
} from '../../services/scaling/recipeScalingService';
import { validateTargetYieldInput } from '../../services/scaling/scalingValidation';
import {
  convertScalarValue,
  getCompatibleUnitsForUnit,
} from '../../services/scaling/unitConversionService';
import { lookupUnit } from '../../services/scaling/unitRegistry';
import {
  ImageAttributionMetadata,
  MAIN_CATEGORY_LABELS,
  Provenance,
  Recipe,
  ReviewStatus,
  SubCategory,
} from '../../types/recipe';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { RecipeImageView } from '../common/RecipeImageView';
import {
  SavedIngredientCalculatorSession,
  ScaleByIngredientModal,
} from './ScaleByIngredientModal';

const PROVENANCE_LABELS: Record<Provenance, string> = {
  user_entered: 'Người dùng nhập thủ công',
  imported_from_url: 'Nhập từ URL',
  imported_from_text: 'Nhập từ văn bản',
  ai_generated: 'AI tạo',
  ai_translated: 'AI dịch',
  ai_suggested: 'AI gợi ý',
  manually_corrected: 'Người dùng đã chỉnh sửa',
};

const REVIEW_STATUS_LABELS: Record<ReviewStatus, string> = {
  draft: 'Bản nháp',
  pending_review: 'Chờ kiểm tra',
  reviewed: 'Đã kiểm tra',
  saved: 'Đã lưu chính thức',
};

function formatYieldUnitLabel(unit: string): string {
  if (unit === 'servings') return 'người ăn';
  return unit;
}

function toSafeHttpUrl(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function getStepIncrement(value: number, unit: string, isFood: boolean): number {
  const canonical = lookupUnit(unit).canonical;
  if (canonical === 'ml' || canonical === 'g') {
    if (value >= 500) return 100;
    if (value >= 100) return 50;
    return 10;
  }
  if (canonical === 'l' || canonical === 'kg') {
    return 0.5;
  }
  if (isFood) {
    return 1;
  }
  return 1;
}

interface RecipeDetailViewProps {
  recipe: Recipe;
  subCategories: SubCategory[];
  onBack: () => void;
  onEdit: (recipe: Recipe) => void;
  onDuplicate?: (recipe: Recipe) => Promise<void> | void;
  onSaveScaledCopy?: (
    recipe: Recipe,
    options: {
      newVietnameseName: string;
      adjustedYieldValue?: number | null;
      adjustedYieldLabel?: string | null;
      ingredientOverrides: Array<{
        sourceIngredientId: string;
        quantity: string;
        unit: string;
      }>;
      classificationOverrides?: Record<string, IngredientClassificationOverride>;
    }
  ) => Promise<void>;
  onUpdateIngredientClassifications?: (
    recipe: Recipe,
    updates: Record<string, IngredientClassificationOverride>
  ) => Promise<void>;
  onToggleFavorite: (recipe: Recipe) => void;
  onSoftDelete: (recipe: Recipe) => void;
  onRestore: (recipe: Recipe) => void;
  onAddToShoppingList: (
    recipe: Recipe,
    factor: number,
    scaledIngredients?: Record<string, ScaledIngredientResult>,
    isScaled?: boolean
  ) => Promise<void>;
}

export function RecipeDetailView({
  recipe,
  subCategories,
  onBack,
  onEdit,
  onDuplicate,
  onSaveScaledCopy,
  onUpdateIngredientClassifications,
  onToggleFavorite,
  onSoftDelete,
  onRestore,
  onAddToShoppingList,
}: RecipeDetailViewProps) {
  const [confirmTrashOpen, setConfirmTrashOpen] = useState(false);
  const [isDuplicating, setIsDuplicating] = useState(false);
  const [fullscreenImageId, setFullscreenImageId] = useState<string | null>(null);
  const [shoppingAddedFeedback, setShoppingAddedFeedback] = useState(false);
  const [missingImageIds, setMissingImageIds] = useState<string[]>([]);
  const [imageAttributions, setImageAttributions] = useState<
    Array<{ imageId: string; attribution: ImageAttributionMetadata }>
  >([]);

  // Phase 3 non-destructive display scaling & unit conversion state
  const baseYieldValue =
    recipe.yield?.value !== undefined && recipe.yield?.value !== null ? recipe.yield.value : null;
  const baseYieldUnit =
    recipe.yield?.unit || (recipe.mainCategory === 'food' ? 'servings' : 'ml');

  const [targetYieldUnit, setTargetYieldUnit] = useState<string>(baseYieldUnit);
  const [committedYieldValue, setCommittedYieldValue] = useState<number | null>(baseYieldValue);
  const [yieldInputText, setYieldInputText] = useState<string>(
    baseYieldValue !== null ? String(baseYieldValue) : ''
  );
  const [yieldInputError, setYieldInputError] = useState<string | null>(null);

  const [showUnitConversion, setShowUnitConversion] = useState(false);
  const [unitOverrides, setUnitOverrides] = useState<Record<string, string>>({});
  const [confirmedUsCupIds, setConfirmedUsCupIds] = useState<Record<string, boolean>>({});

  // Phase 17 independent scale-by-available-ingredient session state
  const [ingredientScaleModalOpen, setIngredientScaleModalOpen] = useState(false);
  const [activeIngredientSession, setActiveIngredientSession] =
    useState<SavedIngredientCalculatorSession | null>(null);

  // Reset active smart scaling session only when navigating to a different recipe
  useEffect(() => {
    setIngredientScaleModalOpen(false);
    setActiveIngredientSession(null);
  }, [recipe.id]);

  // Reset ephemeral yield scaling/conversion state whenever recipe changes or updates
  useEffect(() => {
    const nextVal =
      recipe.yield?.value !== undefined && recipe.yield?.value !== null
        ? recipe.yield.value
        : null;
    const nextUnit =
      recipe.yield?.unit || (recipe.mainCategory === 'food' ? 'servings' : 'ml');
    setTargetYieldUnit(nextUnit);
    setCommittedYieldValue(nextVal);
    setYieldInputText(nextVal !== null ? String(nextVal) : '');
    setYieldInputError(null);
    setUnitOverrides({});
    setConfirmedUsCupIds({});
  }, [recipe.id, recipe.updatedAt, recipe.yield?.value, recipe.yield?.unit, recipe.mainCategory]);

  useEffect(() => {
    let active = true;
    void recipeService
      .findMissingImageIds(recipe)
      .then((missing) => {
        if (active) setMissingImageIds(missing);
      })
      .catch(() => {
        if (active) setMissingImageIds([]);
      });
    return () => {
      active = false;
    };
  }, [recipe]);

  useEffect(() => {
    let active = true;
    const orderedGalleryIds = (() => {
      const list = [...recipe.imageIds];
      if (recipe.coverImageId && list.includes(recipe.coverImageId)) {
        return [recipe.coverImageId, ...list.filter((id) => id !== recipe.coverImageId)];
      }
      return list;
    })();
    const stepImgIds = recipe.steps
      .map((s) => s.imageId)
      .filter((id): id is string => Boolean(id));
    const uniqueIds = Array.from(new Set([...orderedGalleryIds, ...stepImgIds]));

    if (uniqueIds.length === 0) {
      setImageAttributions([]);
      return;
    }

    void Promise.all(uniqueIds.map((id) => imageRepository.getById(id)))
      .then((records) => {
        if (!active) return;
        const found: Array<{ imageId: string; attribution: ImageAttributionMetadata }> = [];
        for (const rec of records) {
          if (rec?.attribution) {
            found.push({ imageId: rec.id, attribution: rec.attribution });
          }
        }
        setImageAttributions(found);
      })
      .catch(() => {
        if (active) setImageAttributions([]);
      });

    return () => {
      active = false;
    };
  }, [recipe.id, recipe.updatedAt, recipe.imageIds, recipe.coverImageId, recipe.steps]);

  const scalingResult = useMemo(
    () =>
      scaleRecipe(recipe, {
        targetYieldValue: committedYieldValue,
        targetYieldUnit,
        unitOverrides,
        confirmedUsCupIds,
      }),
    [recipe, committedYieldValue, targetYieldUnit, unitOverrides, confirmedUsCupIds]
  );

  // Determine compatible yield units for Beverages/Sauces (or metric food yields)
  const compatibleYieldUnits = useMemo(() => {
    const baseInfo = lookupUnit(baseYieldUnit);
    if (baseInfo.category === 'volume') {
      return ['ml', 'l'];
    }
    if (baseInfo.category === 'mass') {
      return ['g', 'kg'];
    }
    return [];
  }, [baseYieldUnit]);

  // Base yield expressed in currently selected targetYieldUnit for input max validation
  const baseValueInCurrentUnit = useMemo(() => {
    if (baseYieldValue === null) return null;
    if (lookupUnit(baseYieldUnit).canonical === lookupUnit(targetYieldUnit).canonical) {
      return baseYieldValue;
    }
    const conv = convertScalarValue(baseYieldValue, baseYieldUnit, targetYieldUnit);
    return conv.ok ? conv.value : baseYieldValue;
  }, [baseYieldValue, baseYieldUnit, targetYieldUnit]);

  const handleYieldTextChange = (raw: string) => {
    setYieldInputText(raw);
    const check = validateTargetYieldInput(raw, baseValueInCurrentUnit);
    if (check.isValid && check.numericValue !== null) {
      setYieldInputError(null);
      setCommittedYieldValue(check.numericValue);
    } else {
      setYieldInputError(check.errorMessage);
    }
  };

  const handleStepYield = (direction: -1 | 1) => {
    if (!scalingResult.canScaleYield || committedYieldValue === null) return;
    const step = getStepIncrement(
      committedYieldValue,
      targetYieldUnit,
      recipe.mainCategory === 'food'
    );
    let next = committedYieldValue + direction * step;
    if (next <= 0) {
      // Allow halving gracefully instead of hitting 0 or negative
      next = Math.max(0.25, Number((committedYieldValue / 2).toFixed(2)));
    }
    const formatted = formatScalarQuantity(next, targetYieldUnit, { preferFractions: false });
    const numericNext = Number.parseFloat(formatted);
    setYieldInputError(null);
    setCommittedYieldValue(numericNext);
    setYieldInputText(formatted);
  };

  const handleYieldUnitChange = (nextUnit: string) => {
    if (nextUnit === targetYieldUnit) return;
    if (committedYieldValue !== null) {
      const conv = convertScalarValue(committedYieldValue, targetYieldUnit, nextUnit);
      if (conv.ok) {
        const formatted = formatScalarQuantity(conv.value, nextUnit, {
          preferFractions: false,
        });
        setTargetYieldUnit(nextUnit);
        setCommittedYieldValue(conv.value);
        setYieldInputText(formatted);
        setYieldInputError(null);
        return;
      }
    }
    setTargetYieldUnit(nextUnit);
  };

  const handleResetToOriginal = () => {
    setTargetYieldUnit(baseYieldUnit);
    setCommittedYieldValue(baseYieldValue);
    setYieldInputText(baseYieldValue !== null ? String(baseYieldValue) : '');
    setYieldInputError(null);
    setUnitOverrides({});
    setConfirmedUsCupIds({});
  };

  const handleUnitOverrideChange = (ingredientId: string, originalUnit: string, nextUnit: string) => {
    if (!nextUnit || nextUnit === originalUnit) {
      setUnitOverrides((prev) => {
        const copy = { ...prev };
        delete copy[ingredientId];
        return copy;
      });
      return;
    }
    setUnitOverrides((prev) => ({
      ...prev,
      [ingredientId]: nextUnit,
    }));
  };

  const subCat = subCategories.find((c) => c.id === recipe.subCategoryId);
  const mainCatLabel = MAIN_CATEGORY_LABELS[recipe.mainCategory];

  const orderedImageIds = (() => {
    const list = [...recipe.imageIds];
    if (recipe.coverImageId && list.includes(recipe.coverImageId)) {
      return [recipe.coverImageId, ...list.filter((id) => id !== recipe.coverImageId)];
    }
    return list;
  })();

  const activeIngredientItemsById = activeIngredientSession?.result.itemsById;
  const effectiveFactor = activeIngredientSession
    ? activeIngredientSession.result.scaleFactor
    : scalingResult.scaleFactor;
  const effectiveScaledIngredientsById: Record<string, ScaledIngredientResult> =
    activeIngredientItemsById || scalingResult.ingredientsById;
  const effectiveIsScaled = activeIngredientSession
    ? activeIngredientSession.result.hasValidCalculation ||
      Object.keys(activeIngredientSession.manualEdits).length > 0
    : scalingResult.isModifiedFromOriginal || Object.keys(unitOverrides).length > 0;

  const handleAddShopping = async () => {
    await onAddToShoppingList(
      recipe,
      effectiveFactor,
      effectiveScaledIngredientsById,
      effectiveIsScaled
    );
    setShoppingAddedFeedback(true);
    window.setTimeout(() => setShoppingAddedFeedback(false), 2500);
  };

  const handleSaveIngredientScaledCopy = async (
    newName: string,
    result: SmartScaleResult,
    classificationOverrides: Record<string, IngredientClassificationOverride>
  ) => {
    if (!onSaveScaledCopy) return;
    await onSaveScaledCopy(recipe, {
      newVietnameseName: newName,
      adjustedYieldValue: result.adjustedYieldValue,
      adjustedYieldLabel: result.adjustedYieldLabel,
      ingredientOverrides: result.items.map((item) => ({
        sourceIngredientId: item.ingredientId,
        quantity: item.displayQuantity,
        unit: item.displayUnit,
      })),
      classificationOverrides,
    });
    setIngredientScaleModalOpen(false);
    setActiveIngredientSession(null);
  };

  const formatDate = (iso: string) => {
    try {
      return new Date(iso).toLocaleDateString('vi-VN', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
      });
    } catch {
      return iso;
    }
  };

  const ungroupedIngredients = recipe.ingredients.filter(
    (i) => !i.groupId || !recipe.ingredientGroups.some((g) => g.id === i.groupId)
  );

  const hasAnyYieldUnitChanged =
    lookupUnit(targetYieldUnit).canonical !== lookupUnit(baseYieldUnit).canonical;
  const showResetButton =
    scalingResult.isModifiedFromOriginal ||
    hasAnyYieldUnitChanged ||
    Boolean(yieldInputError) ||
    Object.keys(unitOverrides).length > 0;

  return (
    <article className="space-y-6 pb-16 min-w-0">
      {/* Top Action Bar */}
      <div className="no-print flex flex-wrap items-center justify-between gap-2.5">
        <button
          type="button"
          onClick={onBack}
          className="min-h-[44px] px-3.5 py-2 rounded-xl bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm font-medium inline-flex items-center gap-2 hover:bg-[#F3F2EE] dark:hover:bg-[#232725]"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Quay lại</span>
        </button>

        <div className="flex flex-wrap items-center gap-2">
          {recipe.status === 'active' ? (
            <>
              <button
                type="button"
                onClick={() => onToggleFavorite(recipe)}
                className="min-h-[44px] px-3.5 py-2 rounded-xl bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm font-medium inline-flex items-center gap-2 hover:bg-[#F3F2EE] dark:hover:bg-[#232725]"
              >
                <Heart
                  className={`w-4 h-4 ${
                    recipe.favorite
                      ? 'fill-rose-600 text-rose-600 dark:fill-rose-400 dark:text-rose-400'
                      : ''
                  }`}
                />
                <span>{recipe.favorite ? 'Đã thích' : 'Yêu thích'}</span>
              </button>

              <button
                type="button"
                onClick={() => onEdit(recipe)}
                className="min-h-[44px] px-3.5 py-2 rounded-xl bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-sm font-medium inline-flex items-center gap-2"
              >
                <Edit3 className="w-4 h-4" />
                <span>Chỉnh sửa</span>
              </button>

              {onDuplicate && (
                <button
                  type="button"
                  disabled={isDuplicating}
                  onClick={() => {
                    if (isDuplicating) return;
                    setIsDuplicating(true);
                    void Promise.resolve(onDuplicate(recipe)).finally(() => {
                      setIsDuplicating(false);
                    });
                  }}
                  className="min-h-[44px] px-3.5 py-2 rounded-xl bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm font-medium inline-flex items-center gap-2 hover:bg-[#F3F2EE] dark:hover:bg-[#232725] disabled:opacity-60"
                  aria-label="Nhân bản công thức"
                >
                  <Copy className="w-4 h-4" />
                  <span>{isDuplicating ? 'Đang nhân bản...' : 'Nhân bản'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => window.print()}
                className="min-h-[44px] min-w-[44px] px-3 py-2 rounded-xl bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm font-medium inline-flex items-center justify-center"
                aria-label="In công thức"
              >
                <Printer className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={() => setConfirmTrashOpen(true)}
                className="min-h-[44px] min-w-[44px] px-3 py-2 rounded-xl bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-red-600 dark:text-red-400 inline-flex items-center justify-center hover:bg-red-50 dark:hover:bg-red-950/30"
                aria-label="Chuyển vào thùng rác"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => onRestore(recipe)}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-sm font-medium inline-flex items-center gap-2"
            >
              <RotateCcw className="w-4 h-4" />
              <span>Khôi phục công thức</span>
            </button>
          )}
        </div>
      </div>

      {/* Missing Image Warning (non-destructive) */}
      {missingImageIds.length > 0 && (
        <div
          role="alert"
          className="no-print bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 rounded-2xl p-4 flex items-start gap-3 text-xs text-amber-900 dark:text-amber-200"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">
              Phát hiện {missingImageIds.length} ảnh tham chiếu chưa có dữ liệu Blob trong IndexedDB
            </p>
            <p className="mt-0.5 text-amber-800/90 dark:text-amber-300/80">
              Nội dung công thức vẫn được bảo toàn nguyên vẹn. Bạn có thể mở Chỉnh sửa để tải lại ảnh mới nếu cần.
            </p>
          </div>
        </div>
      )}

      {/* Hero Header & Gallery */}
      <section className="bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-2xl overflow-hidden">
        <div className="grid grid-cols-1 lg:grid-cols-12 items-stretch min-w-0">
          <div className="lg:col-span-5 min-w-0 relative aspect-[4/3] lg:aspect-auto lg:min-h-[300px]">
            <button
              type="button"
              onClick={() =>
                recipe.coverImageId && setFullscreenImageId(recipe.coverImageId)
              }
              disabled={!recipe.coverImageId}
              className="w-full h-full block"
            >
              <RecipeImageView
                imageId={recipe.coverImageId}
                mainCategory={recipe.mainCategory}
                alt={recipe.vietnameseName}
                className="w-full h-full"
              />
            </button>
          </div>

          <div className="lg:col-span-7 min-w-0 p-5 sm:p-7 flex flex-col justify-between gap-5">
            <div className="min-w-0">
              <p className="text-xs font-medium text-[#2F5D50] dark:text-[#7AC4AE] break-words">
                {mainCatLabel}
                {subCat ? ` · ${subCat.name}` : ''}
                {recipe.isSample ? ' · Dữ liệu mẫu' : ''}
              </p>

              <h1 className="mt-2 font-display text-2xl sm:text-3xl font-semibold text-[#1A1C1B] dark:text-[#F2F1EC] text-balance break-words">
                {recipe.vietnameseName}
              </h1>

              {recipe.originalName && (
                <p className="mt-1 text-sm italic text-[#5C615E] dark:text-[#A4A9A5] break-words">
                  {recipe.originalName}
                </p>
              )}

              {recipe.description && (
                <p className="mt-3 text-sm text-[#404442] dark:text-[#C5C9C6] leading-relaxed break-words">
                  {recipe.description}
                </p>
              )}
            </div>

            {/* Metadata Grid */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-4 border-t border-[#E6E4DD] dark:border-[#2A2F2C]">
              {recipe.yield?.label && (
                <div>
                  <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5]">
                    {recipe.mainCategory === 'food' ? 'Khẩu phần gốc' : 'Sản lượng gốc'}
                  </p>
                  <p className="text-sm font-semibold mt-0.5 tabular-nums">
                    {recipe.yield.label}
                  </p>
                </div>
              )}
              {recipe.preparationTime !== null && (
                <div>
                  <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5]">Chuẩn bị</p>
                  <p className="text-sm font-semibold mt-0.5 tabular-nums">
                    {recipe.preparationTime} phút
                  </p>
                </div>
              )}
              {recipe.cookingTime !== null && (
                <div>
                  <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5]">Chế biến</p>
                  <p className="text-sm font-semibold mt-0.5 tabular-nums">
                    {recipe.cookingTime} phút
                  </p>
                </div>
              )}
              {recipe.totalTime !== null && (
                <div>
                  <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5]">Tổng thời gian</p>
                  <p className="text-sm font-semibold mt-0.5 tabular-nums">
                    {recipe.totalTime} phút
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Additional Gallery Thumbnails */}
        {orderedImageIds.length > 1 && (
          <div className="px-5 py-3.5 border-t border-[#E6E4DD] dark:border-[#2A2F2C] flex items-center gap-2.5 overflow-x-auto">
            {orderedImageIds.map((imgId, idx) => (
              <button
                key={imgId}
                type="button"
                onClick={() => setFullscreenImageId(imgId)}
                className="w-16 h-16 rounded-xl overflow-hidden border border-[#E6E4DD] dark:border-[#2A2F2C] shrink-0"
              >
                <RecipeImageView
                  imageId={imgId}
                  mainCategory={recipe.mainCategory}
                  alt={`Ảnh ${idx + 1}`}
                  className="w-full h-full"
                />
              </button>
            ))}
          </div>
        )}
      </section>

      {/* Ingredients & Steps Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start min-w-0">
        {/* Ingredients + Scaling + Unit Conversion Panel */}
        <section className="lg:col-span-5 min-w-0 bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-2xl p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">Nguyên liệu</h2>

            {recipe.ingredients.length > 0 && !activeIngredientSession && (
              <button
                type="button"
                onClick={() => setShowUnitConversion((v) => !v)}
                className={`no-print min-h-[38px] px-3 py-1.5 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                  showUnitConversion
                    ? 'bg-[#2F5D50] text-white border-[#2F5D50] dark:bg-[#4E9A84] dark:text-[#121413] dark:border-[#4E9A84]'
                    : 'bg-[#FAFAF8] dark:bg-[#121413] border-[#E6E4DD] dark:border-[#2A2F2C] text-[#404442] dark:text-[#C5C9C6] hover:bg-[#F3F2EE] dark:hover:bg-[#232725]'
                }`}
              >
                <ArrowLeftRight className="w-3.5 h-3.5" />
                <span>Quy đổi đơn vị</span>
              </button>
            )}
          </div>

          {activeIngredientSession ? (
            <div className="no-print rounded-xl bg-[#EBF2EF] dark:bg-[#21352E] border border-[#C9DED5] dark:border-[#2E4D42] p-3.5 space-y-2.5 min-w-0">
              <div className="flex items-start justify-between gap-2 min-w-0">
                <div className="min-w-0 space-y-0.5 text-xs text-[#1D3E35] dark:text-[#D5ECE4] break-words">
                  <p className="font-semibold">
                    {activeIngredientSession.result.mode === 'main_total'
                      ? 'Đang hiển thị theo tổng nguyên liệu chính'
                      : activeIngredientSession.result.mode === 'proportional'
                        ? 'Đang hiển thị theo nhiều nguyên liệu (giữ tỷ lệ)'
                        : 'Đang hiển thị theo nguyên liệu có sẵn'}
                  </p>
                  {activeIngredientSession.result.mode === 'main_total' &&
                    activeIngredientSession.result.originalMainTotalGrams !== null &&
                    activeIngredientSession.result.newMainTotalGrams !== null && (
                      <p className="tabular-nums">
                        Tổng NL chính:{' '}
                        {formatScalarQuantity(
                          activeIngredientSession.result.originalMainTotalGrams,
                          'g',
                          { preferFractions: false }
                        )}{' '}
                        g →{' '}
                        {formatScalarQuantity(
                          activeIngredientSession.result.newMainTotalGrams,
                          'g',
                          { preferFractions: false }
                        )}{' '}
                        g
                      </p>
                    )}
                  {activeIngredientSession.result.percentChangeSummary && (
                    <p className="tabular-nums">
                      {activeIngredientSession.result.percentChangeSummary}
                    </p>
                  )}
                  {activeIngredientSession.result.adjustedYieldLabel && (
                    <p className="tabular-nums text-[#2F5D50] dark:text-[#98D5C2]">
                      Sản lượng ước tính: {activeIngredientSession.result.adjustedYieldLabel}
                    </p>
                  )}
                </div>
              </div>

              {activeIngredientSession.result.seasoningNote && (
                <div
                  role="note"
                  className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/50 text-[11px] text-amber-900 dark:text-amber-200 flex items-start gap-2"
                >
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <p>{activeIngredientSession.result.seasoningNote}</p>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={() => setIngredientScaleModalOpen(true)}
                  className="min-h-[38px] px-3 py-1.5 rounded-xl bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-xs font-medium inline-flex items-center gap-1.5"
                >
                  <Scale className="w-3.5 h-3.5" />
                  <span>Chỉnh lại nguyên liệu có sẵn</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveIngredientSession(null)}
                  className="min-h-[38px] px-3 py-1.5 rounded-xl bg-white dark:bg-[#1A1D1B] border border-[#C9DED5] dark:border-[#2E4D42] text-xs font-medium inline-flex items-center gap-1.5"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Quay lại công thức gốc</span>
                </button>
              </div>
            </div>
          ) : (
            /* Recipe Scaling Controls (Food servings / Beverage & Sauce yield) */
            <div className="no-print rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] p-3.5 space-y-3">
              {!scalingResult.canScaleYield ? (
                <div className="text-xs text-[#5C615E] dark:text-[#A4A9A5] flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <p>{scalingResult.yieldValidationMessage}</p>
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                    <span className="font-medium text-[#1A1C1B] dark:text-[#F2F1EC]">
                      {recipe.mainCategory === 'food'
                        ? 'Điều chỉnh khẩu phần'
                        : 'Điều chỉnh sản lượng mong muốn'}
                    </span>
                    <span className="text-[#5C615E] dark:text-[#A4A9A5] tabular-nums">
                      Gốc:{' '}
                      {recipe.yield?.label ||
                        `${baseYieldValue} ${formatYieldUnitLabel(baseYieldUnit)}`}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleStepYield(-1)}
                      className="min-w-[44px] min-h-[44px] rounded-xl bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] flex items-center justify-center hover:bg-[#F3F2EE] dark:hover:bg-[#232725]"
                      aria-label="Giảm khẩu phần hoặc sản lượng"
                    >
                      <Minus className="w-4 h-4" />
                    </button>

                    <div className="flex-1 min-w-[min(110px,100%)] min-w-0 flex items-center gap-1.5">
                      <input
                        type="text"
                        inputMode="decimal"
                        aria-label={
                          recipe.mainCategory === 'food'
                            ? 'Số khẩu phần hiện tại'
                            : 'Sản lượng mong muốn'
                        }
                        value={yieldInputText}
                        onChange={(e) => handleYieldTextChange(e.target.value)}
                        className={`w-full min-w-0 min-h-[44px] px-3 py-2 rounded-xl bg-white dark:bg-[#1A1D1B] border text-sm font-semibold text-center tabular-nums focus:outline-none ${
                          yieldInputError
                            ? 'border-red-500 text-red-700 dark:text-red-300'
                            : 'border-[#E6E4DD] dark:border-[#2A2F2C] focus:border-[#2F5D50]'
                        }`}
                      />

                      {compatibleYieldUnits.length > 0 ? (
                        <select
                          aria-label="Đơn vị sản lượng"
                          value={targetYieldUnit}
                          onChange={(e) => handleYieldUnitChange(e.target.value)}
                          className="max-w-full min-w-0 shrink-0 min-h-[44px] px-2.5 py-2 rounded-xl bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs font-medium focus:outline-none focus:border-[#2F5D50]"
                        >
                          {compatibleYieldUnits.map((u) => (
                            <option key={u} value={u}>
                              {formatYieldUnitLabel(u)}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="text-xs font-medium text-[#5C615E] dark:text-[#A4A9A5] whitespace-nowrap px-1">
                          {formatYieldUnitLabel(targetYieldUnit)}
                        </span>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => handleStepYield(1)}
                      className="min-w-[44px] min-h-[44px] rounded-xl bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] flex items-center justify-center hover:bg-[#F3F2EE] dark:hover:bg-[#232725]"
                      aria-label="Tăng khẩu phần hoặc sản lượng"
                    >
                      <Plus className="w-4 h-4" />
                    </button>
                  </div>

                  {yieldInputError && (
                    <p role="alert" className="text-xs text-red-600 dark:text-red-400">
                      {yieldInputError}
                    </p>
                  )}

                  {scalingResult.isModifiedFromOriginal && (
                    <div className="pt-1 flex flex-wrap items-center justify-between gap-2 border-t border-[#E6E4DD] dark:border-[#2A2F2C]">
                      <p className="text-xs text-[#2F5D50] dark:text-[#7AC4AE] tabular-nums">
                        Định lượng đã điều chỉnh (×
                        {scalingResult.scaleFactor.toFixed(2).replace(/\.?0+$/, '')}) · dữ liệu gốc được giữ nguyên.
                      </p>
                    </div>
                  )}

                  {showResetButton && (
                    <button
                      type="button"
                      onClick={handleResetToOriginal}
                      className="w-full min-h-[40px] px-3 py-1.5 rounded-xl bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] hover:bg-[#F3F2EE] dark:hover:bg-[#232725] text-xs font-medium inline-flex items-center justify-center gap-1.5"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Khôi phục công thức gốc</span>
                    </button>
                  )}
                </>
              )}

              {!scalingResult.canScaleYield && showResetButton && (
                <button
                  type="button"
                  onClick={handleResetToOriginal}
                  className="w-full min-h-[40px] px-3 py-1.5 rounded-xl bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] hover:bg-[#F3F2EE] dark:hover:bg-[#232725] text-xs font-medium inline-flex items-center justify-center gap-1.5"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Khôi phục công thức gốc</span>
                </button>
              )}

              {recipe.ingredients.length > 0 && (
                <div className="pt-2 border-t border-[#E6E4DD] dark:border-[#2A2F2C]">
                  <button
                    type="button"
                    onClick={() => setIngredientScaleModalOpen(true)}
                    className="w-full min-h-[42px] px-3.5 py-2 rounded-xl bg-white dark:bg-[#1A1D1B] border border-[#2F5D50]/40 dark:border-[#4E9A84]/50 text-[#2F5D50] dark:text-[#7AC4AE] hover:bg-[#EBF2EF] dark:hover:bg-[#21352E] text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors"
                  >
                    <Scale className="w-4 h-4" />
                    <span>Tính theo nguyên liệu có sẵn</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {recipe.ingredients.length === 0 ? (
            <p className="text-sm text-[#5C615E] dark:text-[#A4A9A5]">
              Chưa có nguyên liệu nào.
            </p>
          ) : (
            <div className="space-y-4">
              {recipe.ingredientGroups.map((grp) => {
                const groupIngs = recipe.ingredients.filter((i) => i.groupId === grp.id);
                if (groupIngs.length === 0) return null;
                return (
                  <div key={grp.id} className="space-y-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-[#5C615E] dark:text-[#A4A9A5]">
                      {grp.name}
                    </h3>
                    <ul className="divide-y divide-[#F0EFEA] dark:divide-[#242826]">
                      {groupIngs.map((ing) => {
                        const activeItem: IngredientScaledItemResult | undefined =
                          activeIngredientItemsById?.[ing.id];
                        return (
                          <IngredientRow
                            key={ing.id}
                            ing={ing}
                            scaled={
                              activeItem || scalingResult.ingredientsById[ing.id]
                            }
                            activeIngredientItem={activeItem}
                            showUnitConversion={
                              showUnitConversion && !activeIngredientSession
                            }
                            selectedTargetUnit={unitOverrides[ing.id] || ''}
                            isUsCupConfirmed={Boolean(confirmedUsCupIds[ing.id])}
                            onConfirmUsCup={() =>
                              setConfirmedUsCupIds((prev) => ({ ...prev, [ing.id]: true }))
                            }
                            onChangeUnit={(nextUnit) =>
                              handleUnitOverrideChange(ing.id, ing.unit, nextUnit)
                            }
                          />
                        );
                      })}
                    </ul>
                  </div>
                );
              })}

              {ungroupedIngredients.length > 0 && (
                <ul className="divide-y divide-[#F0EFEA] dark:divide-[#242826]">
                  {ungroupedIngredients.map((ing) => {
                    const activeItem: IngredientScaledItemResult | undefined =
                      activeIngredientItemsById?.[ing.id];
                    return (
                      <IngredientRow
                        key={ing.id}
                        ing={ing}
                        scaled={activeItem || scalingResult.ingredientsById[ing.id]}
                        activeIngredientItem={activeItem}
                        showUnitConversion={
                          showUnitConversion && !activeIngredientSession
                        }
                        selectedTargetUnit={unitOverrides[ing.id] || ''}
                        isUsCupConfirmed={Boolean(confirmedUsCupIds[ing.id])}
                        onConfirmUsCup={() =>
                          setConfirmedUsCupIds((prev) => ({ ...prev, [ing.id]: true }))
                        }
                        onChangeUnit={(nextUnit) =>
                          handleUnitOverrideChange(ing.id, ing.unit, nextUnit)
                        }
                      />
                    );
                  })}
                </ul>
              )}
            </div>
          )}

          {recipe.ingredients.length > 0 && (
            <button
              type="button"
              onClick={() => void handleAddShopping()}
              className="no-print w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-[#F3F2EE] dark:bg-[#232725] hover:bg-[#E6E4DD] dark:hover:bg-[#2C312E] text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors"
            >
              {shoppingAddedFeedback ? (
                <>
                  <Check className="w-4 h-4 text-[#2F5D50] dark:text-[#7AC4AE]" />
                  <span>Đã thêm vào Danh sách mua sắm</span>
                </>
              ) : (
                <>
                  <ShoppingBag className="w-4 h-4" />
                  <span>
                    {activeIngredientSession
                      ? 'Thêm vào danh sách mua sắm (theo nguyên liệu có sẵn)'
                      : scalingResult.isModifiedFromOriginal
                        ? `Thêm vào danh sách mua sắm (định lượng ×${scalingResult.scaleFactor.toFixed(2).replace(/\.?0+$/, '')})`
                        : 'Thêm vào danh sách mua sắm'}
                  </span>
                </>
              )}
            </button>
          )}
        </section>

        {/* Steps & Notes Panel */}
        <div className="lg:col-span-7 min-w-0 space-y-6">
          <section className="bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-2xl p-5 sm:p-6 space-y-4 min-w-0">
            <h2 className="text-lg font-semibold">Các bước thực hiện</h2>

            {recipe.steps.length === 0 ? (
              <p className="text-sm text-[#5C615E] dark:text-[#A4A9A5]">
                Chưa có hướng dẫn từng bước.
              </p>
            ) : (
              <ol className="space-y-5">
                {recipe.steps.map((step, idx) => (
                  <li
                    key={step.id}
                    className="pb-5 last:pb-0 border-b last:border-b-0 border-[#F0EFEA] dark:border-[#242826] space-y-2 min-w-0"
                  >
                    <div className="flex flex-wrap items-baseline justify-between gap-2 min-w-0">
                      <h3 className="min-w-0 text-sm font-semibold text-[#1A1C1B] dark:text-[#F2F1EC] break-words">
                        <span className="text-[#2F5D50] dark:text-[#7AC4AE] tabular-nums mr-1.5">
                          {idx + 1}.
                        </span>
                        {step.title || `Bước ${idx + 1}`}
                      </h3>
                      {(step.duration !== null || step.temperature !== null) && (
                        <span className="text-xs text-[#5C615E] dark:text-[#A4A9A5] tabular-nums">
                          {[
                            step.duration !== null ? `${step.duration} phút` : null,
                            step.temperature !== null
                              ? `${step.temperature}°${step.temperatureUnit}`
                              : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      )}
                    </div>

                    {step.description && (
                      <p className="text-sm text-[#353836] dark:text-[#D5D8D5] leading-relaxed whitespace-pre-line break-words [overflow-wrap:anywhere]">
                        {step.description}
                      </p>
                    )}

                    {step.imageId && (
                      <button
                        type="button"
                        onClick={() => setFullscreenImageId(step.imageId)}
                        className="mt-2 block w-full max-w-sm aspect-[16/10] rounded-xl overflow-hidden border border-[#E6E4DD] dark:border-[#2A2F2C]"
                      >
                        <RecipeImageView
                          imageId={step.imageId}
                          mainCategory={recipe.mainCategory}
                          alt={`Minh họa bước ${idx + 1}`}
                          className="w-full h-full"
                        />
                      </button>
                    )}

                    {step.note && (
                      <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5] italic break-words">
                        Lưu ý: {step.note}
                      </p>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </section>

          {/* Tips, Cooking Notes, Personal Notes */}
          {(recipe.tips || recipe.cookingNotes || recipe.personalNotes) && (
            <section className="bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-2xl p-5 sm:p-6 space-y-4">
              {recipe.tips && (
                <div>
                  <h3 className="text-sm font-semibold">Mẹo nấu ăn</h3>
                  <p className="mt-1 text-sm text-[#404442] dark:text-[#C5C9C6] whitespace-pre-line">
                    {recipe.tips}
                  </p>
                </div>
              )}
              {recipe.cookingNotes && (
                <div>
                  <h3 className="text-sm font-semibold">Ghi chú nấu ăn</h3>
                  <p className="mt-1 text-sm text-[#404442] dark:text-[#C5C9C6] whitespace-pre-line">
                    {recipe.cookingNotes}
                  </p>
                </div>
              )}
              {recipe.personalNotes && (
                <div>
                  <h3 className="text-sm font-semibold">Ghi chú cá nhân</h3>
                  <p className="mt-1 text-sm text-[#404442] dark:text-[#C5C9C6] whitespace-pre-line">
                    {recipe.personalNotes}
                  </p>
                </div>
              )}
            </section>
          )}

          {/* Source, Provenance & Timestamps */}
          <section className="bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-2xl p-5 text-xs text-[#5C615E] dark:text-[#A4A9A5] space-y-2 tabular-nums min-w-0">
            {(recipe.source.originalAuthor ||
              recipe.source.originalTitle ||
              recipe.source.sourceUrl) && (
              <p className="break-words [overflow-wrap:anywhere]">
                Nguồn:{' '}
                {[
                  recipe.source.originalTitle,
                  recipe.source.originalAuthor,
                  recipe.source.sourceUrl,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            )}
            {imageAttributions.length > 0 && (
              <div className="pt-1 border-t border-[#F0EFEA] dark:border-[#242826] space-y-1 min-w-0">
                <p className="font-semibold text-[#1A1C1B] dark:text-[#F2F1EC]">
                  Nguồn ảnh
                </p>
                <ul className="space-y-1">
                  {imageAttributions.map(({ imageId, attribution }, idx) => {
                    const descUrl = toSafeHttpUrl(attribution.descriptionPageUrl);
                    const licUrl = toSafeHttpUrl(attribution.licenseUrl);
                    return (
                      <li key={imageId} className="leading-relaxed break-words [overflow-wrap:anywhere]">
                        <span>
                          {imageAttributions.length > 1 ? `Ảnh ${idx + 1}: ` : ''}
                          {attribution.imageTitle ? `${attribution.imageTitle} — ` : ''}
                          Tác giả: {attribution.author || 'Không rõ'} ·{' '}
                        </span>
                        {descUrl ? (
                          <a
                            href={descUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-[#2F5D50] dark:text-[#7AC4AE] underline"
                          >
                            {attribution.sourceName || 'Wikimedia Commons'}
                          </a>
                        ) : (
                          <span>{attribution.sourceName || 'Wikimedia Commons'}</span>
                        )}
                        <span> · Giấy phép: </span>
                        {licUrl ? (
                          <a
                            href={licUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-[#2F5D50] dark:text-[#7AC4AE] underline"
                          >
                            {attribution.licenseName}
                          </a>
                        ) : (
                          <span>{attribution.licenseName}</span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
            <p>
              Nguồn gốc: {PROVENANCE_LABELS[recipe.provenance] || recipe.provenance} · Trạng thái:{' '}
              {REVIEW_STATUS_LABELS[recipe.reviewStatus] || recipe.reviewStatus}
            </p>
            <p>
              Ngày tạo: {formatDate(recipe.createdAt)} · Cập nhật:{' '}
              {formatDate(recipe.updatedAt)}
            </p>
          </section>
        </div>
      </div>

      <ConfirmDialog
        open={confirmTrashOpen}
        title="Chuyển công thức vào thùng rác?"
        description={`Bạn có thể khôi phục "${recipe.vietnameseName}" từ mục Thùng rác trong Thư viện bất cứ lúc nào.`}
        confirmLabel="Chuyển vào thùng rác"
        destructive
        onConfirm={() => {
          setConfirmTrashOpen(false);
          onSoftDelete(recipe);
        }}
        onCancel={() => setConfirmTrashOpen(false)}
      />

      {fullscreenImageId && (
        <div
          className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center p-4"
          onClick={() => setFullscreenImageId(null)}
          role="dialog"
          aria-modal="true"
        >
          <button
            type="button"
            onClick={() => setFullscreenImageId(null)}
            className="absolute top-4 right-4 w-11 h-11 rounded-full bg-white/15 text-white flex items-center justify-center"
            aria-label="Đóng ảnh toàn màn hình"
          >
            <X className="w-5 h-5" />
          </button>
          <div
            className="max-w-4xl max-h-[85dvh] flex items-center justify-center"
            onClick={(e) => e.stopPropagation()}
          >
            <RecipeImageView
              imageId={fullscreenImageId}
              mainCategory={recipe.mainCategory}
              alt={recipe.vietnameseName}
              className="max-w-full max-h-[85dvh] rounded-xl object-contain"
            />
          </div>
        </div>
      )}
      <ScaleByIngredientModal
        open={ingredientScaleModalOpen}
        recipe={recipe}
        initialSession={activeIngredientSession}
        onDismiss={() => setIngredientScaleModalOpen(false)}
        onReturnToOriginal={() => {
          setActiveIngredientSession(null);
          setIngredientScaleModalOpen(false);
        }}
        onContinueCooking={(session) => {
          setActiveIngredientSession(session);
          setIngredientScaleModalOpen(false);
        }}
        onSaveAsNewRecipe={handleSaveIngredientScaledCopy}
        onSaveClassifications={
          onUpdateIngredientClassifications
            ? (updates) => onUpdateIngredientClassifications(recipe, updates)
            : undefined
        }
      />
    </article>
  );
}

function IngredientRow({
  ing,
  scaled,
  activeIngredientItem,
  showUnitConversion,
  selectedTargetUnit,
  isUsCupConfirmed,
  onConfirmUsCup,
  onChangeUnit,
}: {
  ing: Recipe['ingredients'][number];
  scaled?: ScaledIngredientResult;
  activeIngredientItem?: IngredientScaledItemResult;
  showUnitConversion: boolean;
  selectedTargetUnit: string;
  isUsCupConfirmed: boolean;
  onConfirmUsCup: () => void;
  onChangeUnit: (nextUnit: string) => void;
}) {
  const displayQty = scaled ? scaled.displayQuantity : ing.quantity;
  const displayUnit = scaled ? scaled.displayUnit : ing.unit;
  const qtyText = [displayQty, displayUnit].filter(Boolean).join(' ');
  const origQtyText = [ing.quantity, ing.unit].filter(Boolean).join(' ');

  const unitInfo = lookupUnit(ing.unit);
  const compatibleUnits = getCompatibleUnitsForUnit(ing.unit, {
    confirmAmbiguousCupAsUs: isUsCupConfirmed,
  });
  const canAttemptConversion =
    Boolean(ing.unit.trim()) &&
    scaled &&
    scaled.parsedOriginal.kind !== 'empty' &&
    scaled.parsedOriginal.kind !== 'unscalable_text';

  const currentSelectValue = selectedTargetUnit || displayUnit || ing.unit;

  return (
    <li className="py-2.5 space-y-1.5 min-w-0">
      <div className="flex items-baseline justify-between gap-3 min-w-0">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-[#1A1C1B] dark:text-[#F2F1EC] break-words">
            {ing.nameVi || ing.originalName || 'Nguyên liệu'}
            {ing.optional && (
              <span className="ml-1.5 text-xs font-normal text-[#5C615E] dark:text-[#A4A9A5]">
                (tùy chọn)
              </span>
            )}
          </p>
          {activeIngredientItem && (
            <p className="text-[11px] text-[#5C615E] dark:text-[#A4A9A5] mt-0.5 break-words">
              {[
                INGREDIENT_ROLE_LABELS[activeIngredientItem.role],
                activeIngredientItem.isStrongSeasoning ? 'Gia vị đậm' : null,
                activeIngredientItem.isMainInputAdjusted ? 'Lượng thực tế bạn nhập' : null,
                activeIngredientItem.isBottleneck ? 'Giới hạn tỷ lệ chung' : null,
                activeIngredientItem.excludedFromScaling ? 'Giữ nguyên' : null,
                activeIngredientItem.wasManuallyEdited ? 'Đã sửa tay' : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          )}
          {(ing.nameCs || ing.originalName || ing.preparationNote) && (
            <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5] mt-0.5 break-words">
              {[
                ing.nameCs ? `CS: ${ing.nameCs}` : null,
                ing.originalName && ing.originalName !== ing.nameVi ? ing.originalName : null,
                ing.preparationNote,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          )}
        </div>

        <div className="text-right shrink-0">
          {qtyText && (
            <span className="text-sm font-semibold text-[#2F5D50] dark:text-[#7AC4AE] tabular-nums">
              {qtyText}
            </span>
          )}
          {scaled && (scaled.wasScaled || scaled.wasUnitConverted) && origQtyText && (
            <p className="text-[11px] text-[#8A8F8C] tabular-nums">
              Gốc: {origQtyText}
            </p>
          )}
          {activeIngredientItem?.surplusDisplay && (
            <p className="text-[11px] font-medium text-[#2F5D50] dark:text-[#7AC4AE] tabular-nums">
              {activeIngredientItem.surplusDisplay}
            </p>
          )}
        </div>
      </div>

      {activeIngredientItem?.note && (
        <p className="no-print text-[11px] text-[#5C615E] dark:text-[#A4A9A5] break-words">
          {activeIngredientItem.note}
        </p>
      )}

      {/* Inline per-ingredient unit converter controls when enabled */}
      {showUnitConversion && canAttemptConversion && (
        <div className="no-print flex flex-wrap items-center gap-2 pt-0.5 min-w-0">
          {unitInfo.requiresCupConfirmation && !isUsCupConfirmed ? (
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-amber-800 dark:text-amber-300">
              <span>Đơn vị "cup" chưa rõ chuẩn:</span>
              <button
                type="button"
                onClick={onConfirmUsCup}
                className="min-h-[30px] px-2.5 py-1 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 font-medium"
              >
                Xác nhận US cup (240 ml)
              </button>
            </div>
          ) : compatibleUnits.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
              <select
                aria-label={`Đổi đơn vị cho ${ing.nameVi || 'nguyên liệu'}`}
                value={currentSelectValue}
                onChange={(e) => onChangeUnit(e.target.value)}
                className="max-w-full min-w-0 min-h-[38px] px-2.5 py-1 rounded-lg bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs font-medium focus:outline-none focus:border-[#2F5D50]"
              >
                <optgroup label="Đơn vị tương thích">
                  {compatibleUnits.map((u) => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Khác hệ đo lường (cần mật độ)">
                  {unitInfo.category === 'mass' ? (
                    <option value="ml">ml (yêu cầu mật độ)</option>
                  ) : (
                    <option value="g">g (yêu cầu mật độ)</option>
                  )}
                </optgroup>
              </select>
              {selectedTargetUnit && selectedTargetUnit !== ing.unit && (
                <button
                  type="button"
                  onClick={() => onChangeUnit(ing.unit)}
                  className="text-[11px] text-[#5C615E] hover:underline"
                >
                  Về {ing.unit}
                </button>
              )}
            </div>
          ) : (
            <p className="text-[11px] text-[#8A8F8C]">
              Đơn vị "{ing.unit}" không quy đổi sang g hoặc ml.
            </p>
          )}
        </div>
      )}

      {scaled?.status === 'conversion_blocked' && scaled.note && (
        <p className="no-print text-[11px] text-amber-800 dark:text-amber-300">
          {scaled.note}
        </p>
      )}
      {scaled?.usedDensity && scaled.note && (
        <p className="no-print text-[11px] text-[#5C615E] dark:text-[#A4A9A5]">
          {scaled.note}
        </p>
      )}
    </li>
  );
}
