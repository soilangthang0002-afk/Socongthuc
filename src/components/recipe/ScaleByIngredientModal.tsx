import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  Check,
  ChefHat,
  ChevronDown,
  ChevronUp,
  Edit3,
  RotateCcw,
  Save,
  Scale,
  X,
} from 'lucide-react';
import {
  getCompatibleInputUnitsForIngredient,
  INGREDIENT_ROLE_LABELS,
  IngredientClassificationOverride,
  IngredientScaledItemResult,
  IngredientScalingMode,
  ManualIngredientEdit,
  resolveIngredientClassification,
  scaleRecipeSmart,
  SmartIngredientInput,
  SmartScaleResult,
} from '../../services/scaling/ingredientScalingService';
import { formatScalarQuantity } from '../../services/scaling/quantityFormatter';
import { lookupUnit } from '../../services/scaling/unitRegistry';
import { Ingredient, IngredientRole, Recipe } from '../../types/recipe';

export interface SavedIngredientCalculatorSession {
  mode: IngredientScalingMode;
  referenceIngredientId: string | null;
  actualQuantityInput: string;
  actualUnit: string;
  confirmAmbiguousCupAsUs: boolean;
  proportionalInputs: Record<string, SmartIngredientInput>;
  mainTotalInputs: Record<string, SmartIngredientInput>;
  classificationOverrides: Record<string, IngredientClassificationOverride>;
  manualEdits: Record<string, ManualIngredientEdit>;
  result: SmartScaleResult;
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
    result: SmartScaleResult,
    classificationOverrides: Record<string, IngredientClassificationOverride>
  ) => Promise<void>;
  onSaveClassifications?: (
    updates: Record<string, IngredientClassificationOverride>
  ) => Promise<void>;
}

const ALL_ROLES: IngredientRole[] = ['main', 'secondary', 'seasoning', 'liquid'];

function getDefaultReferenceId(recipe: Recipe): string | null {
  if (recipe.ingredients.length === 0) return null;
  const firstUsable = recipe.ingredients.find((ing) => {
    const qty = ing.quantity.trim();
    const unit = ing.unit.trim();
    return Boolean(qty && unit && qty !== '0');
  });
  return (firstUsable || recipe.ingredients[0]).id;
}

function buildInitialClassifications(
  recipe: Recipe,
  fromSession?: Record<string, IngredientClassificationOverride>
): Record<string, IngredientClassificationOverride> {
  const map: Record<string, IngredientClassificationOverride> = {};
  for (const ing of recipe.ingredients) {
    if (fromSession?.[ing.id]) {
      map[ing.id] = fromSession[ing.id];
    } else {
      const resolved = resolveIngredientClassification(ing);
      map[ing.id] = {
        role: resolved.role,
        includeInMainTotal: resolved.includeInMainTotal,
        excludedFromScaling: resolved.excludedFromScaling,
      };
    }
  }
  return map;
}

function buildInitialMainTotalInputs(
  recipe: Recipe,
  classifications: Record<string, IngredientClassificationOverride>,
  existing?: Record<string, SmartIngredientInput>
): Record<string, SmartIngredientInput> {
  const next: Record<string, SmartIngredientInput> = {};
  for (const ing of recipe.ingredients) {
    const cls = classifications[ing.id];
    if (!cls?.includeInMainTotal) continue;
    if (existing?.[ing.id]) {
      next[ing.id] = existing[ing.id];
    } else {
      next[ing.id] = {
        quantityInput: ing.quantity,
        unit: ing.unit.trim(),
      };
    }
  }
  return next;
}

export function ScaleByIngredientModal({
  open,
  recipe,
  initialSession,
  onDismiss,
  onReturnToOriginal,
  onContinueCooking,
  onSaveAsNewRecipe,
  onSaveClassifications,
}: ScaleByIngredientModalProps) {
  const [mode, setMode] = useState<IngredientScalingMode>('single');
  const [referenceIngredientId, setReferenceIngredientId] = useState<string | null>(null);
  const [actualQuantityInput, setActualQuantityInput] = useState('');
  const [actualUnit, setActualUnit] = useState('');
  const [confirmAmbiguousCupAsUs, setConfirmAmbiguousCupAsUs] = useState(false);

  const [proportionalInputs, setProportionalInputs] = useState<
    Record<string, SmartIngredientInput>
  >({});
  const [mainTotalInputs, setMainTotalInputs] = useState<
    Record<string, SmartIngredientInput>
  >({});
  const [classificationOverrides, setClassificationOverrides] = useState<
    Record<string, IngredientClassificationOverride>
  >({});
  const [manualEdits, setManualEdits] = useState<Record<string, ManualIngredientEdit>>({});

  // Role classification editor visibility + save feedback
  const [showRoleEditor, setShowRoleEditor] = useState(false);
  const [rolesDirty, setRolesDirty] = useState(false);
  const [isSavingRoles, setIsSavingRoles] = useState(false);
  const [rolesSavedNotice, setRolesSavedNotice] = useState<string | null>(null);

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

    const cls = buildInitialClassifications(
      recipe,
      initialSession?.classificationOverrides
    );
    setClassificationOverrides(cls);

    if (initialSession) {
      setMode(initialSession.mode);
      setReferenceIngredientId(initialSession.referenceIngredientId);
      setActualQuantityInput(initialSession.actualQuantityInput);
      setActualUnit(initialSession.actualUnit);
      setConfirmAmbiguousCupAsUs(initialSession.confirmAmbiguousCupAsUs);
      setProportionalInputs(initialSession.proportionalInputs);
      setMainTotalInputs(
        buildInitialMainTotalInputs(recipe, cls, initialSession.mainTotalInputs)
      );
      setManualEdits(initialSession.manualEdits);
    } else {
      const defId = getDefaultReferenceId(recipe);
      const defIng = recipe.ingredients.find((i) => i.id === defId) || null;
      setMode('single');
      setReferenceIngredientId(defId);
      setActualQuantityInput('');
      setActualUnit(defIng?.unit.trim() || '');
      setConfirmAmbiguousCupAsUs(false);
      setProportionalInputs({});
      setMainTotalInputs(buildInitialMainTotalInputs(recipe, cls));
      setManualEdits({});
    }

    setShowRoleEditor(false);
    setRolesDirty(false);
    setIsSavingRoles(false);
    setRolesSavedNotice(null);
    setEditingIngredientId(null);
    setShowSaveNameBar(false);
    setCopyNameInput(`${recipe.vietnameseName} (Điều chỉnh nguyên liệu)`);
    setIsSavingCopy(false);
    setSaveError(null);
  }, [open, recipe.id, initialSession]);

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
      scaleRecipeSmart(recipe, {
        mode,
        referenceIngredientId,
        actualQuantityInput,
        actualUnit,
        confirmAmbiguousCupAsUs,
        multiInputs:
          mode === 'proportional'
            ? proportionalInputs
            : mode === 'main_total'
              ? mainTotalInputs
              : undefined,
        classificationOverrides,
        manualEdits,
      }),
    [
      recipe,
      mode,
      referenceIngredientId,
      actualQuantityInput,
      actualUnit,
      confirmAmbiguousCupAsUs,
      proportionalInputs,
      mainTotalInputs,
      classificationOverrides,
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

  const handleSwitchMode = (nextMode: IngredientScalingMode) => {
    setMode(nextMode);
    setEditingIngredientId(null);
    setSaveError(null);
    if (nextMode === 'main_total') {
      setMainTotalInputs((prev) =>
        buildInitialMainTotalInputs(recipe, classificationOverrides, prev)
      );
    }
  };

  const handleProportionalInputChange = (
    ing: Ingredient,
    patch: Partial<SmartIngredientInput>
  ) => {
    setProportionalInputs((prev) => {
      const existing = prev[ing.id] || {
        quantityInput: '',
        unit: ing.unit.trim(),
      };
      return {
        ...prev,
        [ing.id]: { ...existing, ...patch },
      };
    });
  };

  const handleMainTotalInputChange = (
    ing: Ingredient,
    patch: Partial<SmartIngredientInput>
  ) => {
    setMainTotalInputs((prev) => {
      const existing = prev[ing.id] || {
        quantityInput: ing.quantity,
        unit: ing.unit.trim(),
      };
      return {
        ...prev,
        [ing.id]: { ...existing, ...patch },
      };
    });
  };

  const handleUpdateClassification = (
    ing: Ingredient,
    patch: Partial<IngredientClassificationOverride>
  ) => {
    setRolesDirty(true);
    setRolesSavedNotice(null);
    setClassificationOverrides((prev) => {
      const current = prev[ing.id] || {
        role: resolveIngredientClassification(ing).role,
        includeInMainTotal: resolveIngredientClassification(ing).includeInMainTotal,
        excludedFromScaling: Boolean(ing.excludedFromScaling),
      };
      const nextItem: IngredientClassificationOverride = {
        ...current,
        ...patch,
      };
      if (patch.role !== undefined && patch.includeInMainTotal === undefined) {
        nextItem.includeInMainTotal = patch.role === 'main';
      }
      if (nextItem.role === 'seasoning') {
        nextItem.includeInMainTotal = false;
      }
      const nextMap = { ...prev, [ing.id]: nextItem };

      if (nextItem.includeInMainTotal) {
        setMainTotalInputs((mPrev) =>
          mPrev[ing.id]
            ? mPrev
            : {
                ...mPrev,
                [ing.id]: { quantityInput: ing.quantity, unit: ing.unit.trim() },
              }
        );
      }
      return nextMap;
    });
  };

  const handlePersistClassifications = async () => {
    if (!onSaveClassifications || isSavingRoles) return;
    setIsSavingRoles(true);
    setRolesSavedNotice(null);
    try {
      await onSaveClassifications(classificationOverrides);
      setRolesDirty(false);
      setRolesSavedNotice('Đã lưu phân loại nguyên liệu vào công thức.');
    } catch (err) {
      setRolesSavedNotice(
        err instanceof Error ? err.message : 'Không thể lưu phân loại nguyên liệu.'
      );
    } finally {
      setIsSavingRoles(false);
    }
  };

  const handleStartRowEdit = (item: IngredientScaledItemResult) => {
    setEditingIngredientId(item.ingredientId);
    setEditQtyText(item.displayQuantity);
    setEditUnitText(item.displayUnit);
  };

  const handleCommitRowEdit = (item: IngredientScaledItemResult) => {
    setManualEdits((prev) => ({
      ...prev,
      [item.ingredientId]: {
        quantity: editQtyText.trim(),
        unit: editUnitText.trim(),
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
      await onSaveAsNewRecipe(trimmedName, result, classificationOverrides);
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
    if (rolesDirty && onSaveClassifications) {
      void onSaveClassifications(classificationOverrides).catch(() => {});
    }
    onContinueCooking({
      mode,
      referenceIngredientId,
      actualQuantityInput,
      actualUnit: actualUnit || selectedRefIngredient?.unit.trim() || '',
      confirmAmbiguousCupAsUs,
      proportionalInputs,
      mainTotalInputs,
      classificationOverrides,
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

  const showSingleLiveError =
    mode === 'single' &&
    Boolean(result.inputError) &&
    actualQuantityInput.trim().length > 0;
  const refUnitRequiresCupConfirm =
    mode === 'single' &&
    Boolean(selectedRefIngredient?.unit.trim()) &&
    lookupUnit(selectedRefIngredient?.unit || '').requiresCupConfirmation &&
    !confirmAmbiguousCupAsUs;

  const mainIncludedIngredients = recipe.ingredients.filter(
    (ing) => classificationOverrides[ing.id]?.includeInMainTotal
  );

  const renderIngredientResultRow = (item: IngredientScaledItemResult) => {
    const ing = item.ingredient;
    const origDisplay = [ing.quantity, ing.unit].filter(Boolean).join(' ').trim();
    const newDisplay = [item.displayQuantity, item.displayUnit]
      .filter(Boolean)
      .join(' ')
      .trim();
    const isEditing = editingIngredientId === item.ingredientId;

    const metaTokens: string[] = [INGREDIENT_ROLE_LABELS[item.role]];
    if (ing.optional) metaTokens.push('tùy chọn');
    if (mode === 'single' && item.isReference) metaTokens.push('Làm chuẩn');
    if (mode === 'main_total' && item.includeInMainTotal) metaTokens.push('Tính tổng chính');
    if (item.isBottleneck) metaTokens.push('Giới hạn tỷ lệ');
    if (item.isStrongSeasoning) metaTokens.push('Gia vị đậm');
    if (item.excludedFromScaling) metaTokens.push('Giữ nguyên');
    if (item.wasManuallyEdited) metaTokens.push('Đã sửa tay');

    return (
      <li key={item.ingredientId} className="py-3 space-y-1.5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-[#1A1C1B] dark:text-[#F2F1EC]">
              {ing.nameVi || ing.originalName || 'Nguyên liệu'}
            </p>
            <p className="text-[11px] text-[#5C615E] dark:text-[#A4A9A5] mt-0.5">
              {metaTokens.join(' · ')}
            </p>
            {item.note && (
              <p className="text-[11px] text-amber-700 dark:text-amber-300 mt-1">
                {item.note}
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
            {item.surplusDisplay && (
              <p className="text-[11px] font-medium text-sky-700 dark:text-sky-300 tabular-nums">
                Còn dư: {item.surplusDisplay}
              </p>
            )}
          </div>
        </div>

        {isEditing ? (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <input
              type="text"
              value={editQtyText}
              onChange={(e) => setEditQtyText(e.target.value)}
              placeholder="Số lượng"
              aria-label={`Sửa số lượng cho ${ing.nameVi || 'nguyên liệu'}`}
              className="w-28 min-h-[40px] px-2.5 py-1.5 rounded-lg bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs font-medium tabular-nums focus:outline-none focus:border-[#2F5D50]"
            />
            <input
              type="text"
              value={editUnitText}
              onChange={(e) => setEditUnitText(e.target.value)}
              placeholder="Đơn vị"
              aria-label={`Sửa đơn vị cho ${ing.nameVi || 'nguyên liệu'}`}
              className="w-24 min-h-[40px] px-2.5 py-1.5 rounded-lg bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs font-medium focus:outline-none focus:border-[#2F5D50]"
            />
            <button
              type="button"
              onClick={() => handleCommitRowEdit(item)}
              className="min-h-[40px] px-3 py-1.5 rounded-lg bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap"
            >
              <Check className="w-3.5 h-3.5" />
              <span>Áp dụng</span>
            </button>
            <button
              type="button"
              onClick={() => setEditingIngredientId(null)}
              className="min-h-[40px] px-3 py-1.5 rounded-lg border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs whitespace-nowrap"
            >
              Hủy
            </button>
          </div>
        ) : (
          <div className="flex items-center justify-end gap-3">
            {item.wasManuallyEdited && (
              <button
                type="button"
                onClick={() => handleRevertRowEdit(item.ingredientId)}
                className="min-h-[36px] px-2 py-1 text-[11px] font-medium text-[#5C615E] dark:text-[#A4A9A5] hover:underline inline-flex items-center gap-1 whitespace-nowrap"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Khôi phục tự động</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => handleStartRowEdit(item)}
              className="min-h-[36px] px-2 py-1 text-[11px] font-medium text-[#2F5D50] dark:text-[#7AC4AE] hover:underline inline-flex items-center gap-1 whitespace-nowrap"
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
      aria-labelledby="smart-scaling-title"
    >
      <div className="w-full sm:max-w-3xl max-h-[92dvh] bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-t-2xl sm:rounded-2xl shadow-xl flex flex-col overflow-hidden">
        {/* Header */}
        <header className="px-4 sm:px-6 py-4 border-b border-[#E6E4DD] dark:border-[#2A2F2C] flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-[#2F5D50] dark:text-[#7AC4AE]">
              <Scale className="w-4 h-4 shrink-0" />
              <h2
                id="smart-scaling-title"
                className="text-base font-semibold text-[#1A1C1B] dark:text-[#F2F1EC] truncate"
              >
                Tính định lượng thông minh
              </h2>
            </div>
            <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5] mt-0.5 truncate">
              {recipe.vietnameseName} · Không làm thay đổi định lượng gốc
            </p>
          </div>
          <button
            type="button"
            onClick={onDismiss}
            className="min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center hover:bg-[#F3F2EE] dark:hover:bg-[#232725] shrink-0"
            aria-label="Đóng cửa sổ tính định lượng"
          >
            <X className="w-5 h-5" />
          </button>
        </header>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto overscroll-contain px-4 sm:px-6 py-4 space-y-5">
          {recipe.ingredients.length === 0 ? (
            <div className="p-4 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm text-[#5C615E] dark:text-[#A4A9A5]">
              Công thức này chưa có nguyên liệu nào để tính tỷ lệ.
            </div>
          ) : (
            <>
              {/* 1. Calculation Mode Selector (3 Modes) */}
              <section className="space-y-2">
                <h3 className="text-xs font-semibold text-[#5C615E] dark:text-[#A4A9A5]">
                  1. Chọn phương thức tính
                </h3>
                <div
                  role="tablist"
                  aria-label="Phương thức tính định lượng"
                  className="grid grid-cols-1 sm:grid-cols-3 gap-1.5 p-1 rounded-xl bg-[#F3F2EE] dark:bg-[#121413]"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === 'single'}
                    onClick={() => handleSwitchMode('single')}
                    className={`min-h-[44px] px-3 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                      mode === 'single'
                        ? 'bg-white dark:bg-[#1A1D1B] text-[#1A1C1B] dark:text-[#F2F1EC] shadow-sm'
                        : 'text-[#5C615E] dark:text-[#A4A9A5] hover:text-[#1A1C1B] dark:hover:text-[#F2F1EC]'
                    }`}
                  >
                    Một nguyên liệu
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === 'proportional'}
                    onClick={() => handleSwitchMode('proportional')}
                    className={`min-h-[44px] px-3 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                      mode === 'proportional'
                        ? 'bg-white dark:bg-[#1A1D1B] text-[#1A1C1B] dark:text-[#F2F1EC] shadow-sm'
                        : 'text-[#5C615E] dark:text-[#A4A9A5] hover:text-[#1A1C1B] dark:hover:text-[#F2F1EC]'
                    }`}
                  >
                    Nhiều NL (giữ tỷ lệ)
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === 'main_total'}
                    onClick={() => handleSwitchMode('main_total')}
                    className={`min-h-[44px] px-3 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                      mode === 'main_total'
                        ? 'bg-white dark:bg-[#1A1D1B] text-[#1A1C1B] dark:text-[#F2F1EC] shadow-sm'
                        : 'text-[#5C615E] dark:text-[#A4A9A5] hover:text-[#1A1C1B] dark:hover:text-[#F2F1EC]'
                    }`}
                  >
                    Tổng NL chính
                  </button>
                </div>
              </section>

              {/* Optional Toggle for Ingredient Role Classification */}
              <section className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setShowRoleEditor((v) => !v)}
                    className="min-h-[40px] px-3 py-1.5 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] bg-[#FAFAF8] dark:bg-[#121413] text-xs font-medium text-[#1A1C1B] dark:text-[#F2F1EC] inline-flex items-center gap-1.5"
                  >
                    {showRoleEditor ? (
                      <ChevronUp className="w-4 h-4" />
                    ) : (
                      <ChevronDown className="w-4 h-4" />
                    )}
                    <span>Phân loại vai trò nguyên liệu</span>
                  </button>

                  {rolesDirty && onSaveClassifications && (
                    <button
                      type="button"
                      disabled={isSavingRoles}
                      onClick={() => void handlePersistClassifications()}
                      className="min-h-[40px] px-3.5 py-1.5 rounded-xl bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-60"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>{isSavingRoles ? 'Đang lưu...' : 'Lưu phân loại'}</span>
                    </button>
                  )}
                </div>

                {rolesSavedNotice && (
                  <p className="text-xs text-[#2F5D50] dark:text-[#7AC4AE]">
                    {rolesSavedNotice}
                  </p>
                )}

                {showRoleEditor && (
                  <div className="rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] divide-y divide-[#F0EFEA] dark:divide-[#242826]">
                    {recipe.ingredients.map((ing) => {
                      const cls = classificationOverrides[ing.id] || {
                        role: resolveIngredientClassification(ing).role,
                        includeInMainTotal:
                          resolveIngredientClassification(ing).includeInMainTotal,
                        excludedFromScaling: Boolean(ing.excludedFromScaling),
                      };
                      return (
                        <div
                          key={ing.id}
                          className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                        >
                          <div className="min-w-0">
                            <p className="text-xs font-medium text-[#1A1C1B] dark:text-[#F2F1EC] truncate">
                              {ing.nameVi || ing.originalName || 'Nguyên liệu'}
                            </p>
                            <p className="text-[11px] text-[#5C615E] dark:text-[#A4A9A5] tabular-nums">
                              Gốc: {[ing.quantity, ing.unit].filter(Boolean).join(' ') || 'Chưa rõ'}
                            </p>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full sm:shrink-0">
                            <select
                              aria-label={`Vai trò cho ${ing.nameVi || 'nguyên liệu'}`}
                              value={cls.role}
                              onChange={(e) =>
                                handleUpdateClassification(ing, {
                                  role: e.target.value as IngredientRole,
                                })
                              }
                              className="max-w-full min-w-0 min-h-[38px] px-2.5 py-1 rounded-lg bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs font-medium"
                            >
                              {ALL_ROLES.map((r) => (
                                <option key={r} value={r}>
                                  {INGREDIENT_ROLE_LABELS[r]}
                                </option>
                              ))}
                            </select>

                            {cls.role !== 'seasoning' && (
                              <label className="min-h-[38px] inline-flex items-center gap-1.5 text-xs text-[#404442] dark:text-[#C5C9C6] cursor-pointer px-1">
                                <input
                                  type="checkbox"
                                  checked={cls.includeInMainTotal}
                                  onChange={(e) =>
                                    handleUpdateClassification(ing, {
                                      includeInMainTotal: e.target.checked,
                                    })
                                  }
                                  className="rounded border-[#C9C7BF] text-[#2F5D50]"
                                />
                                <span>Tính vào tổng chính</span>
                              </label>
                            )}

                            <label className="min-h-[38px] inline-flex items-center gap-1.5 text-xs text-[#404442] dark:text-[#C5C9C6] cursor-pointer px-1">
                              <input
                                type="checkbox"
                                checked={cls.excludedFromScaling}
                                onChange={(e) =>
                                  handleUpdateClassification(ing, {
                                    excludedFromScaling: e.target.checked,
                                  })
                                }
                                className="rounded border-[#C9C7BF] text-[#2F5D50]"
                              />
                              <span>Giữ nguyên</span>
                            </label>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* 2. Mode-Specific Inputs */}
              {mode === 'single' && (
                <section className="space-y-3">
                  <h3 className="text-xs font-semibold text-[#5C615E] dark:text-[#A4A9A5]">
                    2. Chọn nguyên liệu làm chuẩn và nhập lượng có sẵn
                  </h3>

                  <div className="max-h-48 overflow-y-auto rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] divide-y divide-[#F0EFEA] dark:divide-[#242826]">
                    {recipe.ingredients.map((ing) => {
                      const isSelected = ing.id === referenceIngredientId;
                      const origText = [ing.quantity, ing.unit]
                        .filter(Boolean)
                        .join(' ')
                        .trim();
                      const cls = classificationOverrides[ing.id];
                      const roleLabel = cls ? INGREDIENT_ROLE_LABELS[cls.role] : '';

                      return (
                        <button
                          key={ing.id}
                          type="button"
                          onClick={() => handleSelectReference(ing)}
                          className={`w-full min-h-[44px] px-3.5 py-2 text-left flex items-center justify-between gap-3 transition-colors ${
                            isSelected
                              ? 'bg-[#EBF2EF] dark:bg-[#21352E]'
                              : 'bg-white dark:bg-[#1A1D1B] hover:bg-[#FAFAF8] dark:hover:bg-[#232725]'
                          }`}
                        >
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-[#1A1C1B] dark:text-[#F2F1EC] truncate">
                              {ing.nameVi || ing.originalName || 'Nguyên liệu'}
                            </p>
                            {roleLabel && (
                              <p className="text-[11px] text-[#5C615E] dark:text-[#A4A9A5] truncate">
                                {roleLabel}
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

                  {selectedRefIngredient && (
                    <div className="rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] p-4 space-y-3">
                      <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                        <span className="font-medium text-[#1A1C1B] dark:text-[#F2F1EC]">
                          {selectedRefIngredient.nameVi || 'Nguyên liệu chuẩn'}
                        </span>
                        <span className="text-[#5C615E] dark:text-[#A4A9A5] tabular-nums">
                          Gốc:{' '}
                          {[selectedRefIngredient.quantity, selectedRefIngredient.unit]
                            .filter(Boolean)
                            .join(' ') || 'Chưa rõ'}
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
                                Đơn vị "cup" cần xác nhận US cup (240 ml) trước khi quy đổi.
                              </span>
                              <button
                                type="button"
                                onClick={() => setConfirmAmbiguousCupAsUs(true)}
                                className="min-h-[36px] px-3 py-1 rounded-lg bg-white dark:bg-[#1A1D1B] border border-amber-300 dark:border-amber-800 font-medium"
                              >
                                Xác nhận US cup
                              </button>
                            </div>
                          )}

                          <div className="flex flex-wrap items-stretch gap-2 min-w-0 max-w-full">
                            <div className="flex-1 min-w-[min(150px,100%)] min-w-0">
                              <input
                                id="actual-ingredient-qty-input"
                                type="text"
                                inputMode="decimal"
                                aria-label="Số lượng thực tế"
                                value={actualQuantityInput}
                                onChange={(e) => setActualQuantityInput(e.target.value)}
                                placeholder={`Nhập số lượng (gốc: ${selectedRefIngredient.quantity})`}
                                className={`w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-white dark:bg-[#1A1D1B] border text-sm font-semibold tabular-nums focus:outline-none ${
                                  showSingleLiveError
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
                                className="max-w-full min-w-0 min-h-[44px] px-3 py-2 rounded-xl bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm font-medium focus:outline-none focus:border-[#2F5D50]"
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

                          {showSingleLiveError ? (
                            <p role="alert" className="text-xs text-red-600 dark:text-red-400">
                              {result.inputError}
                            </p>
                          ) : !result.hasValidCalculation ? (
                            <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5]">
                              Nhập số lượng bạn có (ví dụ 2.000) để tính lại toàn bộ công thức và gia vị theo đúng tỷ lệ.
                            </p>
                          ) : null}
                        </>
                      )}
                    </div>
                  )}
                </section>
              )}

              {mode === 'proportional' && (
                <section className="space-y-3">
                  <div>
                    <h3 className="text-xs font-semibold text-[#5C615E] dark:text-[#A4A9A5]">
                      2. Nhập lượng thực tế của các nguyên liệu bạn đang có
                    </h3>
                    <p className="text-[11px] text-[#5C615E] dark:text-[#A4A9A5] mt-0.5">
                      Để trống các nguyên liệu không cần ràng buộc. Ứng dụng lấy tỷ lệ nhỏ nhất và báo phần nguyên liệu còn dư.
                    </p>
                  </div>

                  <div className="rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] divide-y divide-[#F0EFEA] dark:divide-[#242826]">
                    {recipe.ingredients.map((ing) => {
                      const val = proportionalInputs[ing.id] || {
                        quantityInput: '',
                        unit: ing.unit.trim(),
                      };
                      const compat = getCompatibleInputUnitsForIngredient(ing);
                      const rowError = result.itemsById[ing.id]?.inputError;
                      const origText = [ing.quantity, ing.unit]
                        .filter(Boolean)
                        .join(' ')
                        .trim();

                      return (
                        <div key={ing.id} className="p-3 space-y-1.5">
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                            <div className="min-w-0">
                              <p className="text-sm font-medium text-[#1A1C1B] dark:text-[#F2F1EC] truncate">
                                {ing.nameVi || ing.originalName || 'Nguyên liệu'}
                              </p>
                              <p className="text-[11px] text-[#5C615E] dark:text-[#A4A9A5] tabular-nums">
                                Gốc: {origText || 'Không có số lượng'}
                              </p>
                            </div>

                            <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full sm:shrink-0">
                              <input
                                type="text"
                                inputMode="decimal"
                                aria-label={`Lượng có sẵn cho ${ing.nameVi || 'nguyên liệu'}`}
                                value={val.quantityInput}
                                onChange={(e) =>
                                  handleProportionalInputChange(ing, {
                                    quantityInput: e.target.value,
                                  })
                                }
                                placeholder="Để trống"
                                className="w-24 sm:w-28 min-w-0 min-h-[42px] px-3 py-1.5 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs font-semibold tabular-nums focus:outline-none focus:border-[#2F5D50]"
                              />
                              {compat.length > 1 ? (
                                <select
                                  aria-label={`Đơn vị có sẵn cho ${ing.nameVi || 'nguyên liệu'}`}
                                  value={val.unit || ing.unit.trim()}
                                  onChange={(e) =>
                                    handleProportionalInputChange(ing, {
                                      unit: e.target.value,
                                    })
                                  }
                                  className="max-w-full min-w-0 min-h-[42px] px-2.5 py-1.5 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs font-medium"
                                >
                                  {compat.map((u) => (
                                    <option key={u} value={u}>
                                      {u}
                                    </option>
                                  ))}
                                </select>
                              ) : (
                                <span className="min-w-[40px] text-xs text-[#5C615E] dark:text-[#A4A9A5]">
                                  {ing.unit.trim() || '—'}
                                </span>
                              )}
                            </div>
                          </div>
                          {rowError && (
                            <p role="alert" className="text-xs text-red-600 dark:text-red-400">
                              {rowError}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {mode === 'main_total' && (
                <section className="space-y-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h3 className="text-xs font-semibold text-[#5C615E] dark:text-[#A4A9A5]">
                      2. Nhập lượng thực tế của các nguyên liệu chính
                    </h3>
                    <span className="text-[11px] text-[#5C615E] dark:text-[#A4A9A5]">
                      Gia vị & thành phần phụ sẽ tính theo tổng khối lượng chính
                    </span>
                  </div>

                  {result.mainTotalBlockingIssues.length > 0 && (
                    <div
                      role="alert"
                      className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 text-xs text-amber-900 dark:text-amber-200 space-y-2"
                    >
                      <div className="flex items-start gap-2">
                        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                        <p className="font-semibold">
                          Có nguyên liệu chính chưa thể quy đổi sang gam để cộng tổng:
                        </p>
                      </div>
                      <ul className="space-y-1.5 pl-6">
                        {result.mainTotalBlockingIssues.map((issue) => {
                          const targetIng = recipe.ingredients.find(
                            (i) => i.id === issue.ingredientId
                          );
                          return (
                            <li key={issue.ingredientId} className="space-y-1">
                              <p>{issue.reason}</p>
                              {targetIng && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleUpdateClassification(targetIng, {
                                      includeInMainTotal: false,
                                      role: 'secondary',
                                    })
                                  }
                                  className="underline font-medium"
                                >
                                  Bỏ "{issue.ingredientName}" khỏi tổng nguyên liệu chính
                                </button>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}

                  {mainIncludedIngredients.length === 0 ? (
                    <div className="p-4 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs text-[#5C615E] dark:text-[#A4A9A5] space-y-2">
                      <p>
                        Chưa có nguyên liệu nào được chọn vào nhóm Nguyên liệu chính. Mở "Phân loại vai trò nguyên liệu" ở trên để chọn các nguyên liệu cần cộng tổng.
                      </p>
                    </div>
                  ) : (
                    <>
                      <div className="rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] divide-y divide-[#F0EFEA] dark:divide-[#242826]">
                        {mainIncludedIngredients.map((ing) => {
                          const val = mainTotalInputs[ing.id] || {
                            quantityInput: ing.quantity,
                            unit: ing.unit.trim(),
                          };
                          const compat = getCompatibleInputUnitsForIngredient(ing);
                          const rowError = result.itemsById[ing.id]?.inputError;
                          const origText = [ing.quantity, ing.unit]
                            .filter(Boolean)
                            .join(' ')
                            .trim();

                          return (
                            <div key={ing.id} className="p-3 space-y-1.5">
                              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                <div className="min-w-0">
                                  <p className="text-sm font-medium text-[#1A1C1B] dark:text-[#F2F1EC] truncate">
                                    {ing.nameVi || ing.originalName || 'Nguyên liệu chính'}
                                  </p>
                                  <p className="text-[11px] text-[#5C615E] dark:text-[#A4A9A5] tabular-nums">
                                    Gốc: {origText}
                                  </p>
                                </div>

                                <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full sm:shrink-0">
                                  <input
                                    type="text"
                                    inputMode="decimal"
                                    aria-label={`Khối lượng mới cho ${ing.nameVi || 'nguyên liệu'}`}
                                    value={val.quantityInput}
                                    onChange={(e) =>
                                      handleMainTotalInputChange(ing, {
                                        quantityInput: e.target.value,
                                      })
                                    }
                                    className="w-24 sm:w-28 min-w-0 min-h-[42px] px-3 py-1.5 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs font-semibold tabular-nums focus:outline-none focus:border-[#2F5D50]"
                                  />
                                  {compat.length > 1 ? (
                                    <select
                                      aria-label={`Đơn vị cho ${ing.nameVi || 'nguyên liệu'}`}
                                      value={val.unit || ing.unit.trim()}
                                      onChange={(e) =>
                                        handleMainTotalInputChange(ing, {
                                          unit: e.target.value,
                                        })
                                      }
                                      className="max-w-full min-w-0 min-h-[42px] px-2.5 py-1.5 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs font-medium"
                                    >
                                      {compat.map((u) => (
                                        <option key={u} value={u}>
                                          {u}
                                        </option>
                                      ))}
                                    </select>
                                  ) : (
                                    <span className="min-w-[36px] text-xs text-[#5C615E] dark:text-[#A4A9A5]">
                                      {ing.unit.trim()}
                                    </span>
                                  )}
                                </div>
                              </div>
                              {rowError && (
                                <p role="alert" className="text-xs text-red-600 dark:text-red-400">
                                  {rowError}
                                </p>
                              )}
                            </div>
                          );
                        })}
                      </div>

                      {result.originalMainTotalGrams !== null && (
                        <div className="grid grid-cols-2 gap-2.5 p-3.5 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C]">
                          <div>
                            <p className="text-[11px] text-[#5C615E] dark:text-[#A4A9A5]">
                              Tổng nguyên liệu chính gốc
                            </p>
                            <p className="text-sm font-semibold text-[#1A1C1B] dark:text-[#F2F1EC] tabular-nums mt-0.5">
                              {formatScalarQuantity(result.originalMainTotalGrams, 'g')} g
                            </p>
                          </div>
                          <div>
                            <p className="text-[11px] text-[#5C615E] dark:text-[#A4A9A5]">
                              Tổng nguyên liệu chính mới
                            </p>
                            <p className="text-sm font-semibold text-[#2F5D50] dark:text-[#7AC4AE] tabular-nums mt-0.5">
                              {result.newMainTotalGrams !== null
                                ? `${formatScalarQuantity(result.newMainTotalGrams, 'g')} g`
                                : '—'}
                            </p>
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </section>
              )}

              {/* Global Validation Error if any (for non-single modes) */}
              {mode !== 'single' && result.error && result.mainTotalBlockingIssues.length === 0 && (
                <p role="alert" className="text-xs text-amber-700 dark:text-amber-300">
                  {result.error}
                </p>
              )}

              {/* 3. Summary & Seasoning Warning */}
              {result.hasValidCalculation && (
                <section className="space-y-2.5">
                  <div className="p-3.5 rounded-xl bg-[#EBF2EF] dark:bg-[#21352E] border border-[#C9DED5] dark:border-[#2E4D42] text-xs text-[#1D3E35] dark:text-[#D5ECE4] space-y-1">
                    {result.percentChangeSummary && (
                      <p className="font-semibold tabular-nums">
                        {result.percentChangeSummary} (Hệ số: ×
                        {result.scaleFactor.toFixed(4).replace(/\.?0+$/, '')})
                      </p>
                    )}
                    {mode === 'main_total' &&
                      result.originalMainTotalGrams !== null &&
                      result.newMainTotalGrams !== null && (
                        <p className="tabular-nums">
                          Tổng nguyên liệu chính: {formatScalarQuantity(result.originalMainTotalGrams, 'g')} g →{' '}
                          {formatScalarQuantity(result.newMainTotalGrams, 'g')} g
                        </p>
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

              {/* 4. Calculated Results & Per-Row Manual Overrides */}
              <section className="space-y-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="text-xs font-semibold text-[#5C615E] dark:text-[#A4A9A5]">
                    {result.hasValidCalculation
                      ? '3. Kết quả định lượng (có thể chỉnh tay từng dòng)'
                      : 'Danh sách nguyên liệu hiện tại'}
                  </h3>
                  {Object.keys(manualEdits).length > 0 && (
                    <button
                      type="button"
                      onClick={() => setManualEdits({})}
                      className="text-xs font-medium text-[#2F5D50] dark:text-[#7AC4AE] hover:underline"
                    >
                      Khôi phục tất cả về mức tự động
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
                        {items.map(renderIngredientResultRow)}
                      </ul>
                    </div>
                  ))}

                  {ungroupedItems.length > 0 && (
                    <ul className="divide-y divide-[#F0EFEA] dark:divide-[#242826] border-t border-b border-[#F0EFEA] dark:border-[#242826]">
                      {ungroupedItems.map(renderIngredientResultRow)}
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

          <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
            <button
              type="button"
              onClick={onReturnToOriginal}
              className="min-h-[44px] max-w-full px-3.5 py-2 rounded-xl bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs sm:text-sm font-medium inline-flex items-center gap-1.5 hover:bg-[#F3F2EE] dark:hover:bg-[#232725]"
            >
              <RotateCcw className="w-4 h-4 shrink-0" />
              <span>Quay lại công thức gốc</span>
            </button>

            <div className="flex flex-wrap items-center gap-2 max-w-full min-w-0">
              {!showSaveNameBar && (
                <button
                  type="button"
                  disabled={!canProceedWithAdjusted}
                  onClick={handleOpenSaveBar}
                  className="min-h-[44px] max-w-full px-3.5 py-2 rounded-xl bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs sm:text-sm font-medium inline-flex items-center gap-1.5 hover:bg-[#F3F2EE] dark:hover:bg-[#232725] disabled:opacity-50"
                >
                  <BookmarkPlus className="w-4 h-4 shrink-0" />
                  <span>Lưu công thức mới</span>
                </button>
              )}

              <button
                type="button"
                disabled={!canProceedWithAdjusted}
                onClick={handleClickContinueCooking}
                className="min-h-[44px] max-w-full px-4 py-2 rounded-xl bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-xs sm:text-sm font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                <ChefHat className="w-4 h-4 shrink-0" />
                <span>Tiếp tục nấu</span>
              </button>
            </div>
          </div>
        </footer>
      </div>
    </div>
  );
}
