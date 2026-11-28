import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  Check,
  ChefHat,
  Edit3,
  RotateCcw,
  Scale,
  X,
} from 'lucide-react';
import {
  getCompatibleInputUnitsForIngredient,
  IngredientScaledItemResult,
  ManualIngredientEdit,
  scaleRecipeByAvailableIngredient,
  ScaleByIngredientResult,
} from '../../services/scaling/ingredientScalingService';
import { lookupUnit } from '../../services/scaling/unitRegistry';
import { Ingredient, Recipe } from '../../types/recipe';

export interface SavedIngredientCalculatorSession {
  referenceIngredientId: string | null;
  actualQuantityInput: string;
  actualUnit: string;
  confirmAmbiguousCupAsUs: boolean;
  manualEdits: Record<string, ManualIngredientEdit>;
  result: ScaleByIngredientResult;
}

interface ScaleByIngredientModalProps {
  open: boolean;
  recipe: Recipe;
  initialSession?: SavedIngredientCalculatorSession | null;
  onDismiss: () => void;
  onReturnToOriginal: () => void;
  onContinueCooking: (session: SavedIngredientCalculatorSession) => void;
  onSaveAsNewRecipe: (
    newName: string,
    result: ScaleByIngredientResult
  ) => Promise<void>;
}

function getDefaultReferenceId(recipe: Recipe): string | null {
  if (recipe.ingredients.length === 0) return null;
  const firstUsable = recipe.ingredients.find((ing) => {
    const qty = ing.quantity.trim();
    const unit = ing.unit.trim();
    return Boolean(qty && unit && qty !== '0');
  });
  return (firstUsable || recipe.ingredients[0]).id;
}

export function ScaleByIngredientModal({
  open,
  recipe,
  initialSession,
  onDismiss,
  onReturnToOriginal,
  onContinueCooking,
  onSaveAsNewRecipe,
}: ScaleByIngredientModalProps) {
  const [referenceIngredientId, setReferenceIngredientId] = useState<string | null>(null);
  const [actualQuantityInput, setActualQuantityInput] = useState('');
  const [actualUnit, setActualUnit] = useState('');
  const [confirmAmbiguousCupAsUs, setConfirmAmbiguousCupAsUs] = useState(false);
  const [manualEdits, setManualEdits] = useState<Record<string, ManualIngredientEdit>>({});

  // Inline row editor state
  const [editingIngredientId, setEditingIngredientId] = useState<string | null>(null);
  const [editQtyText, setEditQtyText] = useState('');
  const [editUnitText, setEditUnitText] = useState('');

  // Save-as-new-recipe inline confirmation bar state
  const [showSaveNameBar, setShowSaveNameBar] = useState(false);
  const [copyNameInput, setCopyNameInput] = useState('');
  const [isSavingCopy, setIsSavingCopy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;

    if (initialSession) {
      setReferenceIngredientId(initialSession.referenceIngredientId);
      setActualQuantityInput(initialSession.actualQuantityInput);
      setActualUnit(initialSession.actualUnit);
      setConfirmAmbiguousCupAsUs(initialSession.confirmAmbiguousCupAsUs);
      setManualEdits(initialSession.manualEdits);
    } else {
      const defId = getDefaultReferenceId(recipe);
      const defIng = recipe.ingredients.find((i) => i.id === defId) || null;
      setReferenceIngredientId(defId);
      setActualQuantityInput('');
      setActualUnit(defIng?.unit.trim() || '');
      setConfirmAmbiguousCupAsUs(false);
      setManualEdits({});
    }

    setEditingIngredientId(null);
    setShowSaveNameBar(false);
    setCopyNameInput(`${recipe.vietnameseName} (Điều chỉnh nguyên liệu)`);
    setIsSavingCopy(false);
    setSaveError(null);
  }, [open, recipe, initialSession]);

  const selectedRefIngredient: Ingredient | null = useMemo(
    () =>
      referenceIngredientId
        ? recipe.ingredients.find((i) => i.id === referenceIngredientId) || null
        : null,
    [recipe.ingredients, referenceIngredientId]
  );

  const compatibleInputUnits = useMemo(() => {
    if (!selectedRefIngredient) return [];
    return getCompatibleInputUnitsForIngredient(
      selectedRefIngredient,
      confirmAmbiguousCupAsUs
    );
  }, [selectedRefIngredient, confirmAmbiguousCupAsUs]);

  const result = useMemo(
    () =>
      scaleRecipeByAvailableIngredient(recipe, {
        referenceIngredientId,
        actualQuantityInput,
        actualUnit,
        confirmAmbiguousCupAsUs,
        manualEdits,
      }),
    [
      recipe,
      referenceIngredientId,
      actualQuantityInput,
      actualUnit,
      confirmAmbiguousCupAsUs,
      manualEdits,
    ]
  );

  if (!open) return null;

  const handleSelectReference = (ing: Ingredient) => {
    setReferenceIngredientId(ing.id);
    setActualQuantityInput('');
    setActualUnit(ing.unit.trim());
    setConfirmAmbiguousCupAsUs(false);
    setManualEdits({});
    setEditingIngredientId(null);
    setSaveError(null);
  };

  const handleStartRowEdit = (item: IngredientScaledItemResult) => {
    setEditingIngredientId(item.ingredientId);
    setEditQtyText(item.displayQuantity);
    setEditUnitText(item.displayUnit);
  };

  const handleCommitRowEdit = (item: IngredientScaledItemResult) => {
    const nextQty = editQtyText.trim();
    const nextUnit = editUnitText.trim();
    setManualEdits((prev) => ({
      ...prev,
      [item.ingredientId]: {
        quantity: nextQty,
        unit: nextUnit,
      },
    }));
    setEditingIngredientId(null);
  };

  const handleRevertRowEdit = (ingredientId: string) => {
    setManualEdits((prev) => {
      const next = { ...prev };
      delete next[ingredientId];
      return next;
    });
    if (editingIngredientId === ingredientId) {
      setEditingIngredientId(null);
    }
  };

  const handleOpenSaveBar = () => {
    setSaveError(null);
    setCopyNameInput(`${recipe.vietnameseName} (Điều chỉnh nguyên liệu)`);
    setShowSaveNameBar(true);
  };

  const handleConfirmSaveCopy = async () => {
    const trimmedName = copyNameInput.trim();
    if (!trimmedName) {
      setSaveError('Vui lòng nhập tên cho công thức mới.');
      return;
    }
    setIsSavingCopy(true);
    setSaveError(null);
    try {
      await onSaveAsNewRecipe(trimmedName, result);
      setShowSaveNameBar(false);
    } catch (err) {
      setSaveError(
        err instanceof Error
          ? err.message
          : 'Không thể lưu bản sao công thức vào IndexedDB.'
      );
    } finally {
      setIsSavingCopy(false);
    }
  };

  const canProceedWithAdjusted =
    result.hasValidCalculation || Object.keys(manualEdits).length > 0;

  const handleClickContinueCooking = () => {
    if (!canProceedWithAdjusted) return;
    onContinueCooking({
      referenceIngredientId,
      actualQuantityInput,
      actualUnit: actualUnit || selectedRefIngredient?.unit.trim() || '',
      confirmAmbiguousCupAsUs,
      manualEdits,
      result,
    });
  };

  const groupedSections = recipe.ingredientGroups
    .map((grp) => ({
      group: grp,
      items: result.items.filter((it) => it.ingredient.groupId === grp.id),
    }))
    .filter((s) => s.items.length > 0);

  const ungroupedItems = result.items.filter(
    (it) =>
      !it.ingredient.groupId ||
      !recipe.ingredientGroups.some((g) => g.id === it.ingredient.groupId)
  );

  const showLiveInputError =
    Boolean(result.inputError) && actualQuantityInput.trim().length > 0;
  const refUnitRequiresCupConfirm =
    Boolean(selectedRefIngredient?.unit.trim()) &&
    lookupUnit(selectedRefIngredient?.unit || '').requiresCupConfirmation &&
    !confirmAmbiguousCupAsUs;

  const renderIngredientItemRow = (item: IngredientScaledItemResult) => {
    const ing = item.ingredient;
    const origDisplay = [ing.quantity, ing.unit].filter(Boolean).join(' ').trim();
    const newDisplay = [item.displayQuantity, item.displayUnit]
      .filter(Boolean)
      .join(' ')
      .trim();
    const isEditing = editingIngredientId === item.ingredientId;

    return (
      <li key={item.ingredientId} className="py-2.5 space-y-2">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-sm font-medium text-[#1A1C1B] dark:text-[#F2F1EC]">
                {ing.nameVi || ing.originalName || 'Nguyên liệu'}
              </span>
              {ing.optional && (
                <span className="text-[11px] text-[#5C615E] dark:text-[#A4A9A5]">
                  (tùy chọn)
                </span>
              )}
              {item.isReference && (
                <span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-[#EBF2EF] dark:bg-[#21352E] text-[#2F5D50] dark:text-[#7AC4AE]">
                  Làm chuẩn
                </span>
              )}
              {item.isStrongSeasoning && (
                <span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-900/50">
                  Gia vị đậm
                </span>
              )}
              {item.wasManuallyEdited && (
                <span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-sky-50 dark:bg-sky-950/40 text-sky-800 dark:text-sky-300 border border-sky-200 dark:border-sky-900/50">
                  Đã sửa tay
                </span>
              )}
            </div>
            {ing.preparationNote && (
              <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5] mt-0.5">
                {ing.preparationNote}
              </p>
            )}
          </div>

          <div className="text-right shrink-0 space-y-0.5">
            <p className="text-sm font-semibold text-[#2F5D50] dark:text-[#7AC4AE] tabular-nums">
              {newDisplay || 'Theo khẩu vị'}
            </p>
            {origDisplay && (
              <p className="text-[11px] text-[#8A8F8C] tabular-nums">
                Gốc: {origDisplay}
              </p>
            )}
          </div>
        </div>

        {/* Inline manual row editing */}
        {isEditing ? (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <input
              type="text"
              value={editQtyText}
              onChange={(e) => setEditQtyText(e.target.value)}
              placeholder="Số lượng"
              aria-label={`Sửa số lượng cho ${ing.nameVi || 'nguyên liệu'}`}
              className="w-28 min-h-[38px] px-2.5 py-1 rounded-lg bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs font-medium tabular-nums focus:outline-none focus:border-[#2F5D50]"
            />
            <input
              type="text"
              value={editUnitText}
              onChange={(e) => setEditUnitText(e.target.value)}
              placeholder="Đơn vị"
              aria-label={`Sửa đơn vị cho ${ing.nameVi || 'nguyên liệu'}`}
              className="w-24 min-h-[38px] px-2.5 py-1 rounded-lg bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs font-medium focus:outline-none focus:border-[#2F5D50]"
            />
            <button
              type="button"
              onClick={() => handleCommitRowEdit(item)}
              className="min-h-[38px] px-3 py-1 rounded-lg bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-xs font-medium inline-flex items-center gap-1"
            >
              <Check className="w-3.5 h-3.5" />
              <span>Áp dụng</span>
            </button>
            <button
              type="button"
              onClick={() => setEditingIngredientId(null)}
              className="min-h-[38px] px-2.5 py-1 rounded-lg border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs"
            >
              Hủy
            </button>
          </div>
        ) : (
          <div className="flex items-center justify-end gap-2">
            {item.wasManuallyEdited && (
              <button
                type="button"
                onClick={() => handleRevertRowEdit(item.ingredientId)}
                className="min-h-[32px] px-2.5 py-1 rounded-lg text-[11px] font-medium text-[#5C615E] dark:text-[#A4A9A5] hover:bg-[#F3F2EE] dark:hover:bg-[#232725] inline-flex items-center gap-1"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Hoàn tác dòng này</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => handleStartRowEdit(item)}
              className="min-h-[32px] px-2.5 py-1 rounded-lg text-[11px] font-medium text-[#2F5D50] dark:text-[#7AC4AE] hover:bg-[#EBF2EF] dark:hover:bg-[#21352E] inline-flex items-center gap-1"
            >
              <Edit3 className="w-3 h-3" />
              <span>Chỉnh sửa</span>
            </button>
          </div>
        )}
      </li>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="scale-by-ingredient-title"
    >
      <div className="w-full sm:max-w-2xl max-h-[92vh] bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-t-2xl sm:rounded-2xl shadow-xl flex flex-col overflow-hidden">
        {/* Header */}
        <header className="px-4 sm:px-6 py-4 border-b border-[#E6E4DD] dark:border-[#2A2F2C] flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-[#2F5D50] dark:text-[#7AC4AE]">
              <Scale className="w-4 h-4 shrink-0" />
              <h2
                id="scale-by-ingredient-title"
                className="text-base font-semibold text-[#1A1C1B] dark:text-[#F2F1EC] truncate"
              >
                Tính theo nguyên liệu có sẵn
              </h2>
            </div>
            <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5] mt-0.5 truncate">
              {recipe.vietnameseName} · Không làm thay đổi công thức gốc
            </p>
          </div>
          <button
            type="button"
            onClick={onDismiss}
            className="min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center hover:bg-[#F3F2EE] dark:hover:bg-[#232725] shrink-0"
            aria-label="Đóng cửa sổ tính theo nguyên liệu"
          >
            <X className="w-5 h-5" />
          </button>
        </header>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-5">
          {recipe.ingredients.length === 0 ? (
            <div className="p-4 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm text-[#5C615E] dark:text-[#A4A9A5]">
              Công thức này chưa có nguyên liệu nào để tính tỷ lệ.
            </div>
          ) : (
            <>
              {/* Step 1: Select Reference Ingredient */}
              <section className="space-y-2.5">
                <div className="flex items-baseline justify-between gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-[#5C615E] dark:text-[#A4A9A5]">
                    Bước 1 · Chọn nguyên liệu làm chuẩn
                  </h3>
                  <span className="text-[11px] text-[#8A8F8C]">
                    {recipe.ingredients.length} nguyên liệu
                  </span>
                </div>

                <div className="max-h-52 overflow-y-auto rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] divide-y divide-[#F0EFEA] dark:divide-[#242826]">
                  {recipe.ingredients.map((ing) => {
                    const isSelected = ing.id === referenceIngredientId;
                    const origText = [ing.quantity, ing.unit]
                      .filter(Boolean)
                      .join(' ')
                      .trim();
                    const groupName = ing.groupId
                      ? recipe.ingredientGroups.find((g) => g.id === ing.groupId)?.name
                      : null;

                    return (
                      <button
                        key={ing.id}
                        type="button"
                        onClick={() => handleSelectReference(ing)}
                        className={`w-full min-h-[44px] px-3.5 py-2.5 text-left flex items-center justify-between gap-3 transition-colors ${
                          isSelected
                            ? 'bg-[#EBF2EF] dark:bg-[#21352E]'
                            : 'bg-white dark:bg-[#1A1D1B] hover:bg-[#FAFAF8] dark:hover:bg-[#232725]'
                        }`}
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-[#1A1C1B] dark:text-[#F2F1EC] truncate">
                            {ing.nameVi || ing.originalName || 'Nguyên liệu'}
                          </p>
                          {groupName && (
                            <p className="text-[11px] text-[#5C615E] dark:text-[#A4A9A5] truncate">
                              Nhóm: {groupName}
                            </p>
                          )}
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="text-xs font-medium text-[#5C615E] dark:text-[#A4A9A5] tabular-nums">
                            {origText || 'Không có số lượng'}
                          </span>
                          <span
                            className={`w-4 h-4 rounded-full border flex items-center justify-center ${
                              isSelected
                                ? 'border-[#2F5D50] bg-[#2F5D50] text-white dark:border-[#7AC4AE] dark:bg-[#7AC4AE] dark:text-[#121413]'
                                : 'border-[#C9C7BF] dark:border-[#3A403D]'
                            }`}
                          >
                            {isSelected && <Check className="w-2.5 h-2.5" />}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* Step 2: Enter Actual Available Quantity */}
              {selectedRefIngredient && (
                <section className="rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] p-4 space-y-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-[#5C615E] dark:text-[#A4A9A5]">
                      Bước 2 · Nhập định lượng thực tế
                    </h3>
                    <span className="text-xs text-[#5C615E] dark:text-[#A4A9A5] tabular-nums">
                      Gốc:{' '}
                      <strong className="text-[#1A1C1B] dark:text-[#F2F1EC]">
                        {[selectedRefIngredient.quantity, selectedRefIngredient.unit]
                          .filter(Boolean)
                          .join(' ') || 'Chưa rõ'}
                      </strong>
                    </span>
                  </div>

                  {result.referenceError ? (
                    <div
                      role="alert"
                      className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2"
                    >
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <p>{result.referenceError}</p>
                    </div>
                  ) : (
                    <>
                      {refUnitRequiresCupConfirm && (
                        <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900 dark:text-amber-200">
                          <span>
                            Nguyên liệu dùng đơn vị "cup". Xác nhận US cup (240 ml) để đổi sang ml/l.
                          </span>
                          <button
                            type="button"
                            onClick={() => setConfirmAmbiguousCupAsUs(true)}
                            className="min-h-[34px] px-3 py-1 rounded-lg bg-white dark:bg-[#1A1D1B] border border-amber-300 dark:border-amber-800 font-medium"
                          >
                            Xác nhận US cup
                          </button>
                        </div>
                      )}

                      <div className="flex flex-wrap items-stretch gap-2">
                        <div className="flex-1 min-w-[150px]">
                          <label
                            htmlFor="actual-ingredient-qty-input"
                            className="sr-only"
                          >
                            Số lượng thực tế của{' '}
                            {selectedRefIngredient.nameVi || 'nguyên liệu'}
                          </label>
                          <input
                            id="actual-ingredient-qty-input"
                            type="text"
                            inputMode="decimal"
                            value={actualQuantityInput}
                            onChange={(e) => setActualQuantityInput(e.target.value)}
                            placeholder={`Nhập số lượng (gốc: ${selectedRefIngredient.quantity})`}
                            className={`w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-white dark:bg-[#1A1D1B] border text-sm font-semibold tabular-nums focus:outline-none ${
                              showLiveInputError
                                ? 'border-red-500 text-red-700 dark:text-red-300'
                                : 'border-[#E6E4DD] dark:border-[#2A2F2C] focus:border-[#2F5D50]'
                            }`}
                          />
                        </div>

                        {compatibleInputUnits.length > 1 ? (
                          <select
                            aria-label="Đơn vị thực tế"
                            value={actualUnit || selectedRefIngredient.unit.trim()}
                            onChange={(e) => setActualUnit(e.target.value)}
                            className="min-h-[44px] px-3 py-2 rounded-xl bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm font-medium focus:outline-none focus:border-[#2F5D50]"
                          >
                            {compatibleInputUnits.map((u) => (
                              <option key={u} value={u}>
                                {u}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <div className="min-h-[44px] px-3.5 py-2 rounded-xl bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm font-medium text-[#5C615E] dark:text-[#A4A9A5] flex items-center">
                            {selectedRefIngredient.unit.trim()}
                          </div>
                        )}
                      </div>

                      {showLiveInputError ? (
                        <p role="alert" className="text-xs text-red-600 dark:text-red-400">
                          {result.inputError}
                        </p>
                      ) : !result.hasValidCalculation ? (
                        <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5]">
                          Nhập số lượng thực tế bạn có để tự động tính tỷ lệ toàn bộ nguyên liệu còn lại.
                        </p>
                      ) : null}
                    </>
                  )}
                </section>
              )}

              {/* Summary & Seasoning Note */}
              {result.hasValidCalculation && (
                <section className="space-y-2.5">
                  <div className="p-3.5 rounded-xl bg-[#EBF2EF] dark:bg-[#21352E] border border-[#C9DED5] dark:border-[#2E4D42] text-xs text-[#1D3E35] dark:text-[#D5ECE4] space-y-1">
                    <p className="font-semibold">
                      {selectedRefIngredient?.nameVi || 'Nguyên liệu chuẩn'}:{' '}
                      {selectedRefIngredient?.quantity} {selectedRefIngredient?.unit} →{' '}
                      {actualQuantityInput.trim()}{' '}
                      {actualUnit || selectedRefIngredient?.unit}
                    </p>
                    {result.percentChangeSummary && (
                      <p className="tabular-nums">{result.percentChangeSummary}</p>
                    )}
                    {result.adjustedYieldLabel && (
                      <p className="tabular-nums text-[#2F5D50] dark:text-[#98D5C2]">
                        Sản lượng ước tính theo tỷ lệ: {result.adjustedYieldLabel}
                      </p>
                    )}
                  </div>

                  {result.seasoningNote && (
                    <div
                      role="note"
                      className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2"
                    >
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <p>{result.seasoningNote}</p>
                    </div>
                  )}
                </section>
              )}

              {/* Calculated Ingredients Preview + Per-row Manual Edit */}
              <section className="space-y-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-[#5C615E] dark:text-[#A4A9A5]">
                    {result.hasValidCalculation
                      ? 'Kết quả định lượng mới (có thể sửa từng dòng)'
                      : 'Danh sách nguyên liệu hiện tại'}
                  </h3>
                  {Object.keys(manualEdits).length > 0 && (
                    <button
                      type="button"
                      onClick={() => setManualEdits({})}
                      className="text-[11px] font-medium text-[#2F5D50] dark:text-[#7AC4AE] hover:underline"
                    >
                      Xóa tất cả chỉnh tay
                    </button>
                  )}
                </div>

                <div className="space-y-4">
                  {groupedSections.map(({ group, items }) => (
                    <div key={group.id} className="space-y-1.5">
                      <h4 className="text-xs font-semibold text-[#5C615E] dark:text-[#A4A9A5]">
                        {group.name}
                      </h4>
                      <ul className="divide-y divide-[#F0EFEA] dark:divide-[#242826] border-t border-b border-[#F0EFEA] dark:border-[#242826]">
                        {items.map(renderIngredientItemRow)}
                      </ul>
                    </div>
                  ))}

                  {ungroupedItems.length > 0 && (
                    <ul className="divide-y divide-[#F0EFEA] dark:divide-[#242826] border-t border-b border-[#F0EFEA] dark:border-[#242826]">
                      {ungroupedItems.map(renderIngredientItemRow)}
                    </ul>
                  )}
                </div>
              </section>
            </>
          )}
        </div>

        {/* Footer Actions */}
        <footer className="px-4 sm:px-6 py-3.5 border-t border-[#E6E4DD] dark:border-[#2A2F2C] bg-[#FAFAF8] dark:bg-[#121413] space-y-2.5 shrink-0">
          {showSaveNameBar && (
            <div className="p-3 rounded-xl bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] space-y-2">
              <label
                htmlFor="scaled-copy-name-input"
                className="block text-xs font-medium text-[#1A1C1B] dark:text-[#F2F1EC]"
              >
                Tên công thức mới (công thức gốc được giữ nguyên)
              </label>
              <input
                id="scaled-copy-name-input"
                type="text"
                value={copyNameInput}
                onChange={(e) => setCopyNameInput(e.target.value)}
                className="w-full min-h-[42px] px-3 py-2 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm focus:outline-none focus:border-[#2F5D50]"
              />
              {saveError && (
                <p role="alert" className="text-xs text-red-600 dark:text-red-400">
                  {saveError}
                </p>
              )}
              <div className="flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={isSavingCopy}
                  onClick={() => setShowSaveNameBar(false)}
                  className="min-h-[40px] px-3.5 py-2 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs font-medium"
                >
                  Hủy
                </button>
                <button
                  type="button"
                  disabled={isSavingCopy}
                  onClick={() => void handleConfirmSaveCopy()}
                  className="min-h-[40px] px-4 py-2 rounded-xl bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-xs font-medium disabled:opacity-60"
                >
                  {isSavingCopy ? 'Đang lưu công thức mới...' : 'Xác nhận lưu bản sao'}
                </button>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={onReturnToOriginal}
              className="min-h-[44px] px-3.5 py-2 rounded-xl bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs sm:text-sm font-medium inline-flex items-center gap-1.5 hover:bg-[#F3F2EE] dark:hover:bg-[#232725]"
            >
              <RotateCcw className="w-4 h-4" />
              <span>Quay lại công thức gốc</span>
            </button>

            <div className="flex flex-wrap items-center gap-2">
              {!showSaveNameBar && (
                <button
                  type="button"
                  disabled={
                    !result.hasValidCalculation && Object.keys(manualEdits).length === 0
                  }
                  onClick={handleOpenSaveBar}
                  className="min-h-[44px] px-3.5 py-2 rounded-xl bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs sm:text-sm font-medium inline-flex items-center gap-1.5 hover:bg-[#F3F2EE] dark:hover:bg-[#232725] disabled:opacity-50"
                >
                  <BookmarkPlus className="w-4 h-4" />
                  <span>Lưu kết quả thành công thức mới</span>
                </button>
              )}

              <button
                type="button"
                disabled={!canProceedWithAdjusted}
                onClick={handleClickContinueCooking}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-xs sm:text-sm font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                <ChefHat className="w-4 h-4" />
                <span>Tiếp tục nấu</span>
              </button>
            </div>
          </div>
        </footer>
      </div>
    </div>
  );
}
