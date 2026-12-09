import { useMemo, useState } from 'react';
import { Check, Search, ShoppingBag, X } from 'lucide-react';
import { MAIN_CATEGORY_LABELS, Recipe } from '../../types/recipe';
import { RecipeSelectionForShopping } from '../../services/shopping/shoppingListService';
import { matchesSearchQuery } from '../../utils/searchNormalize';

interface AddRecipesToShoppingModalProps {
  open: boolean;
  recipes: Recipe[];
  onClose: () => void;
  onConfirmAdd: (selections: RecipeSelectionForShopping[]) => Promise<void>;
}

interface RecipePickConfig {
  selected: boolean;
  useScaled: boolean;
  targetYieldText: string;
}

export function AddRecipesToShoppingModal({
  open,
  recipes,
  onClose,
  onConfirmAdd,
}: AddRecipesToShoppingModalProps) {
  const [query, setQuery] = useState('');
  const [configs, setConfigs] = useState<Record<string, RecipePickConfig>>({});
  const [submitting, setSubmitting] = useState(false);

  const activeRecipes = useMemo(
    () => recipes.filter((r) => r.status === 'active' && r.ingredients.length > 0),
    [recipes]
  );

  const filteredRecipes = useMemo(() => {
    if (!query.trim()) return activeRecipes;
    return activeRecipes.filter((r) =>
      matchesSearchQuery([r.vietnameseName, r.originalName, r.description], query)
    );
  }, [activeRecipes, query]);

  if (!open) return null;

  const getConfig = (recipe: Recipe): RecipePickConfig =>
    configs[recipe.id] || {
      selected: false,
      useScaled: false,
      targetYieldText:
        recipe.yield?.value !== null && recipe.yield?.value !== undefined
          ? String(recipe.yield.value)
          : '',
    };

  const toggleSelect = (recipe: Recipe) => {
    const cur = getConfig(recipe);
    setConfigs((prev) => ({
      ...prev,
      [recipe.id]: { ...cur, selected: !cur.selected },
    }));
  };

  const updateConfig = (recipe: Recipe, patch: Partial<RecipePickConfig>) => {
    const cur = getConfig(recipe);
    setConfigs((prev) => ({
      ...prev,
      [recipe.id]: { ...cur, ...patch },
    }));
  };

  const selectedEntries = activeRecipes
    .map((r) => ({ recipe: r, cfg: getConfig(r) }))
    .filter((entry) => entry.cfg.selected);

  const totalIngredientCount = selectedEntries.reduce(
    (sum, entry) => sum + entry.recipe.ingredients.length,
    0
  );

  const handleSubmit = async () => {
    if (selectedEntries.length === 0 || submitting) return;
    setSubmitting(true);
    try {
      const selections: RecipeSelectionForShopping[] = selectedEntries.map(({ recipe, cfg }) => {
        const parsedYield = Number.parseFloat(cfg.targetYieldText.replace(',', '.'));
        const canScale =
          cfg.useScaled &&
          recipe.yield?.value !== null &&
          recipe.yield?.value !== undefined &&
          recipe.yield.value > 0 &&
          Number.isFinite(parsedYield) &&
          parsedYield > 0;
        return {
          recipe,
          useScaled: canScale,
          targetYieldValue: canScale ? parsedYield : null,
        };
      });
      await onConfirmAdd(selections);
      setConfigs({});
      setQuery('');
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-recipes-shopping-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[88dvh] flex flex-col bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-2xl shadow-xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="p-4 sm:p-5 border-b border-[#E6E4DD] dark:border-[#2A2F2C] flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="add-recipes-shopping-title" className="text-base sm:text-lg font-semibold">
              Thêm nguyên liệu từ nhiều công thức
            </h2>
            <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5] mt-0.5">
              Chọn một hoặc nhiều công thức. Công thức gốc trong thư viện không bị thay đổi.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-w-[36px] min-h-[36px] rounded-xl flex items-center justify-center text-[#5C615E] hover:bg-[#F3F2EE] dark:hover:bg-[#232725]"
            aria-label="Đóng"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 border-b border-[#E6E4DD] dark:border-[#2A2F2C]">
          <div className="relative">
            <Search className="w-4 h-4 text-[#8A8F8C] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Tìm công thức để thêm nguyên liệu..."
              className="w-full min-h-[42px] pl-10 pr-3.5 py-2 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm focus:outline-none focus:border-[#2F5D50]"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto overscroll-contain p-4 space-y-2.5">
          {filteredRecipes.length === 0 ? (
            <p className="text-sm text-[#5C615E] dark:text-[#A4A9A5] text-center py-8">
              Không tìm thấy công thức nào có nguyên liệu.
            </p>
          ) : (
            filteredRecipes.map((recipe) => {
              const cfg = getConfig(recipe);
              const baseVal = recipe.yield?.value;
              const baseUnit =
                recipe.yield?.unit === 'servings'
                  ? 'người ăn'
                  : recipe.yield?.unit || (recipe.mainCategory === 'food' ? 'phần' : 'ml');
              const canScale = baseVal !== null && baseVal !== undefined && baseVal > 0;

              return (
                <div
                  key={recipe.id}
                  className={`rounded-xl border p-3.5 transition-colors ${
                    cfg.selected
                      ? 'border-[#2F5D50] dark:border-[#4E9A84] bg-[#2F5D50]/5 dark:bg-[#4E9A84]/10'
                      : 'border-[#E6E4DD] dark:border-[#2A2F2C] bg-[#FAFAF8] dark:bg-[#121413]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => toggleSelect(recipe)}
                      className="flex-1 min-w-0 flex items-start gap-3 text-left"
                    >
                      <span
                        className={`mt-0.5 w-5 h-5 rounded-md border flex items-center justify-center shrink-0 ${
                          cfg.selected
                            ? 'bg-[#2F5D50] border-[#2F5D50] dark:bg-[#4E9A84] dark:border-[#4E9A84] text-white dark:text-[#121413]'
                            : 'border-[#C8C5BC] dark:border-[#3A403D] bg-white dark:bg-[#1A1D1B]'
                        }`}
                      >
                        {cfg.selected && <Check className="w-3.5 h-3.5" />}
                      </span>
                      <div className="min-w-0">
                        <p className="text-sm font-semibold truncate">{recipe.vietnameseName}</p>
                        <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5] mt-0.5 tabular-nums">
                          {MAIN_CATEGORY_LABELS[recipe.mainCategory]} · {recipe.ingredients.length}{' '}
                          nguyên liệu
                          {recipe.yield?.label ? ` · Gốc: ${recipe.yield.label}` : ''}
                        </p>
                      </div>
                    </button>
                  </div>

                  {cfg.selected && (
                    <div className="mt-3 pt-3 border-t border-[#E6E4DD] dark:border-[#2A2F2C] flex flex-wrap items-center gap-3 text-xs">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="radio"
                          name={`scale_${recipe.id}`}
                          checked={!cfg.useScaled}
                          onChange={() => updateConfig(recipe, { useScaled: false })}
                        />
                        <span>Định lượng gốc</span>
                      </label>

                      {canScale && (
                        <div className="flex flex-wrap items-center gap-2">
                          <label className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="radio"
                              name={`scale_${recipe.id}`}
                              checked={cfg.useScaled}
                              onChange={() => updateConfig(recipe, { useScaled: true })}
                            />
                            <span>Quy đổi theo khẩu phần/sản lượng:</span>
                          </label>
                          {cfg.useScaled && (
                            <div className="inline-flex items-center gap-1.5">
                              <input
                                type="number"
                                min="0.1"
                                step="any"
                                value={cfg.targetYieldText}
                                onChange={(e) =>
                                  updateConfig(recipe, { targetYieldText: e.target.value })
                                }
                                className="w-20 min-h-[34px] px-2 py-1 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs font-semibold text-center tabular-nums"
                              />
                              <span className="text-[#5C615E] dark:text-[#A4A9A5]">
                                {baseUnit}
                              </span>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        <div className="p-4 sm:px-5 border-t border-[#E6E4DD] dark:border-[#2A2F2C] flex flex-wrap items-center justify-between gap-3 bg-[#FAFAF8] dark:bg-[#121413]">
          <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5] tabular-nums">
            Đã chọn <strong>{selectedEntries.length}</strong> công thức ({totalIngredientCount} nguyên liệu)
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[40px] px-4 py-2 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] bg-white dark:bg-[#1A1D1B] text-xs font-medium"
            >
              Hủy
            </button>
            <button
              type="button"
              disabled={selectedEntries.length === 0 || submitting}
              onClick={() => void handleSubmit()}
              className="min-h-[40px] px-4 py-2 rounded-xl bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <ShoppingBag className="w-4 h-4" />
              <span>{submitting ? 'Đang thêm...' : 'Thêm vào danh sách'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
