import { useMemo, useState } from 'react';
import {
  BookPlus,
  Check,
  Edit2,
  GitMerge,
  Pencil,
  Plus,
  RotateCcw,
  ShoppingBag,
  Trash2,
  X,
} from 'lucide-react';
import {
  classifyShoppingCategory,
  findSafeMergeSuggestions,
  MergeSuggestionGroup,
  RecipeSelectionForShopping,
  resolveItemRecipeLabels,
  SHOPPING_CATEGORY_LABELS,
  ShoppingCategoryId,
  ShoppingFilterMode,
  ShoppingGroupMode,
} from '../../services/shopping/shoppingListService';
import { Recipe, ShoppingList, ShoppingListItem } from '../../types/recipe';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { AddRecipesToShoppingModal } from './AddRecipesToShoppingModal';

interface ShoppingListViewProps {
  lists: ShoppingList[];
  activeListId: string | null;
  items: ShoppingListItem[];
  recipes: Recipe[];
  onSelectList: (listId: string) => void;
  onCreateList: (name: string) => Promise<void>;
  onRenameList: (listId: string, name: string) => Promise<void>;
  onDeleteList: (listId: string) => Promise<void>;
  onAddItem: (
    listId: string,
    item: { name: string; quantity: string; unit: string; note?: string }
  ) => Promise<void>;
  onAddFromRecipes: (
    listId: string,
    selections: RecipeSelectionForShopping[]
  ) => Promise<void>;
  onUpdateItem: (item: ShoppingListItem) => Promise<void>;
  onToggleItem: (item: ShoppingListItem) => Promise<void>;
  onDeleteItem: (itemId: string) => Promise<void>;
  onClearChecked: (listId: string) => Promise<void>;
  onMergeSuggestion: (listId: string, suggestion: MergeSuggestionGroup) => Promise<void>;
  onUnmergeItem: (listId: string, item: ShoppingListItem) => Promise<void>;
}

export function ShoppingListView({
  lists,
  activeListId,
  items,
  recipes,
  onSelectList,
  onCreateList,
  onRenameList,
  onDeleteList,
  onAddItem,
  onAddFromRecipes,
  onUpdateItem,
  onToggleItem,
  onDeleteItem,
  onClearChecked,
  onMergeSuggestion,
  onUnmergeItem,
}: ShoppingListViewProps) {
  const [newListName, setNewListName] = useState('');
  const [itemName, setItemName] = useState('');
  const [itemQty, setItemQty] = useState('');
  const [itemUnit, setItemUnit] = useState('');
  const [itemNote, setItemNote] = useState('');

  const [renamingListId, setRenamingListId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');

  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editQty, setEditQty] = useState('');
  const [editUnit, setEditUnit] = useState('');
  const [editNote, setEditNote] = useState('');

  const [filterMode, setFilterMode] = useState<ShoppingFilterMode>('all');
  const [groupMode, setGroupMode] = useState<ShoppingGroupMode>('none');
  const [addRecipesOpen, setAddRecipesOpen] = useState(false);

  const [confirmDeleteListId, setConfirmDeleteListId] = useState<string | null>(null);
  const [confirmClearCheckedOpen, setConfirmClearCheckedOpen] = useState(false);

  const activeList = lists.find((l) => l.id === activeListId) || lists[0] || null;
  const activeItems = useMemo(
    () => (activeList ? items.filter((i) => i.listId === activeList.id) : []),
    [activeList, items]
  );

  const recipeById = useMemo(
    () => new Map<string, Recipe>(recipes.map((r) => [r.id, r])),
    [recipes]
  );

  const checkedCount = activeItems.filter((i) => i.checked).length;
  const remainingCount = activeItems.length - checkedCount;

  const filteredItems = useMemo(() => {
    if (filterMode === 'remaining') return activeItems.filter((i) => !i.checked);
    if (filterMode === 'purchased') return activeItems.filter((i) => i.checked);
    return activeItems;
  }, [activeItems, filterMode]);

  const mergeSuggestions = useMemo(
    () => findSafeMergeSuggestions(activeItems),
    [activeItems]
  );

  const groupedSections = useMemo(() => {
    if (groupMode === 'none') {
      return [{ key: 'all', title: null as string | null, items: filteredItems }];
    }

    if (groupMode === 'recipe') {
      const map = new Map<string, { title: string; items: ShoppingListItem[] }>();
      for (const item of filteredItems) {
        const labels = resolveItemRecipeLabels(item, recipeById);
        let groupKey = 'manual';
        let groupTitle = 'Thêm thủ công';
        if (labels.length === 1) {
          groupKey = labels[0].recipeId || `name:${labels[0].label}`;
          groupTitle = labels[0].label;
        } else if (labels.length > 1) {
          groupKey = 'multi';
          groupTitle = 'Tổng hợp nhiều công thức';
        }
        const existing = map.get(groupKey);
        if (existing) {
          existing.items.push(item);
        } else {
          map.set(groupKey, { title: groupTitle, items: [item] });
        }
      }
      return Array.from(map.entries()).map(([key, val]) => ({
        key,
        title: val.title,
        items: val.items,
      }));
    }

    // Group by ingredient category
    const catMap = new Map<ShoppingCategoryId, ShoppingListItem[]>();
    for (const item of filteredItems) {
      const cat =
        (item.categoryGroup as ShoppingCategoryId | undefined) ||
        classifyShoppingCategory(item.name);
      const safeCat: ShoppingCategoryId = SHOPPING_CATEGORY_LABELS[cat] ? cat : 'other';
      const arr = catMap.get(safeCat) || [];
      arr.push(item);
      catMap.set(safeCat, arr);
    }

    const order: ShoppingCategoryId[] = [
      'meat_seafood',
      'produce',
      'spices_sauces',
      'dry_baking',
      'dairy_cold',
      'beverages',
      'other',
    ];
    return order
      .filter((catId) => (catMap.get(catId)?.length ?? 0) > 0)
      .map((catId) => ({
        key: catId,
        title: SHOPPING_CATEGORY_LABELS[catId],
        items: catMap.get(catId)!,
      }));
  }, [filteredItems, groupMode, recipeById]);

  const handleCreateListSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newListName.trim();
    if (!name) return;
    await onCreateList(name);
    setNewListName('');
  };

  const handleAddItemSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeList || !itemName.trim()) return;
    await onAddItem(activeList.id, {
      name: itemName.trim(),
      quantity: itemQty.trim(),
      unit: itemUnit.trim(),
      note: itemNote.trim() || undefined,
    });
    setItemName('');
    setItemQty('');
    setItemUnit('');
    setItemNote('');
  };

  const handleRenameSubmit = async (listId: string) => {
    const trimmed = renameValue.trim();
    if (trimmed) {
      await onRenameList(listId, trimmed);
    }
    setRenamingListId(null);
  };

  const startEditingItem = (item: ShoppingListItem) => {
    setEditingItemId(item.id);
    setEditName(item.name);
    setEditQty(item.quantity);
    setEditUnit(item.unit);
    setEditNote(item.note || '');
  };

  const handleSaveEditItem = async (item: ShoppingListItem) => {
    const nextName = editName.trim();
    if (!nextName) return;
    await onUpdateItem({
      ...item,
      name: nextName,
      quantity: editQty.trim(),
      unit: editUnit.trim(),
      note: editNote.trim() || undefined,
      categoryGroup: classifyShoppingCategory(nextName),
      updatedAt: new Date().toISOString(),
    });
    setEditingItemId(null);
  };

  return (
    <div className="space-y-6 min-w-0">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-display text-2xl sm:text-3xl font-semibold text-[#1A1C1B] dark:text-[#F2F1EC]">
            Danh sách mua sắm
          </h1>
          <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5] mt-1">
            Hoạt động ngoại tuyến trong IndexedDB, hỗ trợ chọn nhiều công thức và giữ nguyên định lượng gốc.
          </p>
        </div>

        {activeList && (
          <button
            type="button"
            onClick={() => setAddRecipesOpen(true)}
            className="min-h-[42px] px-4 py-2 rounded-xl bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-xs font-medium inline-flex items-center gap-2 whitespace-nowrap"
          >
            <BookPlus className="w-4 h-4" />
            <span>Thêm từ công thức</span>
          </button>
        )}
      </div>

      {/* Create / Switch Shopping Lists */}
      <div className="bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-2xl p-4 space-y-3">
        <form onSubmit={handleCreateListSubmit} className="flex flex-wrap gap-2 min-w-0">
          <input
            type="text"
            value={newListName}
            onChange={(e) => setNewListName(e.target.value)}
            placeholder="Tên danh sách mới (VD: Đi chợ cuối tuần)..."
            className="flex-1 min-w-[min(190px,100%)] min-h-[44px] px-3.5 py-2 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm focus:outline-none focus:border-[#2F5D50]"
          />
          <button
            type="submit"
            className="min-h-[44px] px-4 py-2 rounded-xl bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            <span>Tạo danh sách</span>
          </button>
        </form>

        {lists.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 pt-1 min-w-0">
            {lists.map((list) => {
              const isSelected = activeList?.id === list.id;
              return (
                <div key={list.id} className="flex items-center gap-1 max-w-full min-w-0">
                  {renamingListId === list.id ? (
                    <div className="flex flex-wrap items-center gap-1.5 max-w-full min-w-0">
                      <input
                        type="text"
                        value={renameValue}
                        onChange={(e) => setRenameValue(e.target.value)}
                        className="flex-1 min-w-[min(140px,100%)] min-h-[36px] px-2.5 py-1 rounded-lg border border-[#2F5D50] text-xs bg-white dark:bg-[#121413]"
                        autoFocus
                      />
                      <button
                        type="button"
                        onClick={() => void handleRenameSubmit(list.id)}
                        className="min-h-[36px] px-2.5 rounded-lg bg-[#2F5D50] text-white text-xs shrink-0"
                      >
                        Lưu
                      </button>
                      <button
                        type="button"
                        onClick={() => setRenamingListId(null)}
                        className="min-h-[36px] px-2 rounded-lg border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs shrink-0"
                      >
                        Hủy
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onSelectList(list.id)}
                      className={`max-w-full truncate min-h-[38px] px-3.5 py-1.5 rounded-xl text-xs font-medium transition-colors ${
                        isSelected
                          ? 'bg-[#2F5D50] text-white dark:bg-[#4E9A84] dark:text-[#121413]'
                          : 'bg-[#F3F2EE] dark:bg-[#232725] text-[#5C615E] dark:text-[#A4A9A5]'
                      }`}
                    >
                      {list.name}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Active List Items */}
      {!activeList ? (
        <div className="bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-2xl p-8 text-center space-y-3">
          <ShoppingBag className="w-8 h-8 mx-auto text-[#8A8F8C]" strokeWidth={1.5} />
          <p className="text-sm font-medium">Chưa có danh sách mua sắm nào</p>
          <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5]">
            Tạo danh sách mới ở trên hoặc thêm nguyên liệu trực tiếp từ trang chi tiết công thức.
          </p>
        </div>
      ) : (
        <div className="bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-2xl p-4 sm:p-6 space-y-4">
          {/* Header & Actions */}
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#E6E4DD] dark:border-[#2A2F2C]">
            <div className="min-w-0">
              <h2 className="text-lg font-semibold break-words">{activeList.name}</h2>
              <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5] tabular-nums">
                {activeItems.length} mục · {remainingCount} cần mua · {checkedCount} đã mua
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {checkedCount > 0 && (
                <button
                  type="button"
                  onClick={() => setConfirmClearCheckedOpen(true)}
                  className="min-h-[38px] px-3 py-1.5 rounded-xl bg-[#F3F2EE] dark:bg-[#232725] text-xs font-medium hover:bg-[#E6E4DD] dark:hover:bg-[#2C312E]"
                >
                  Xóa {checkedCount} mục đã mua
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setRenamingListId(activeList.id);
                  setRenameValue(activeList.name);
                }}
                className="min-w-[38px] min-h-[38px] flex items-center justify-center rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] text-[#5C615E]"
                aria-label="Đổi tên danh sách"
              >
                <Edit2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setConfirmDeleteListId(activeList.id)}
                className="min-w-[38px] min-h-[38px] flex items-center justify-center rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] text-red-600 dark:text-red-400"
                aria-label="Xóa danh sách"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Filter & Grouping Controls */}
          <div className="flex flex-wrap items-center justify-between gap-3 min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              {[
                { id: 'all' as ShoppingFilterMode, label: `Tất cả (${activeItems.length})` },
                { id: 'remaining' as ShoppingFilterMode, label: `Chưa mua (${remainingCount})` },
                { id: 'purchased' as ShoppingFilterMode, label: `Đã mua (${checkedCount})` },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilterMode(tab.id)}
                  className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-medium transition-colors tabular-nums ${
                    filterMode === tab.id
                      ? 'bg-[#2F5D50] text-white dark:bg-[#4E9A84] dark:text-[#121413]'
                      : 'bg-[#F3F2EE] dark:bg-[#232725] text-[#5C615E] dark:text-[#A4A9A5]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs min-w-0 max-w-full">
              <span className="text-[#5C615E] dark:text-[#A4A9A5]">Nhóm:</span>
              <select
                aria-label="Cách nhóm danh sách mua sắm"
                value={groupMode}
                onChange={(e) => setGroupMode(e.target.value as ShoppingGroupMode)}
                className="min-h-[36px] max-w-full min-w-0 px-2.5 py-1 rounded-lg bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs font-medium"
              >
                <option value="none">Không nhóm</option>
                <option value="recipe">Theo công thức</option>
                <option value="category">Theo loại nguyên liệu</option>
              </select>
            </div>
          </div>

          {/* Safe Compatible Merge Suggestions Banner */}
          {mergeSuggestions.length > 0 && (
            <div className="p-3.5 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#2F5D50]/30 dark:border-[#4E9A84]/30 space-y-2.5 text-xs">
              <div className="flex items-center gap-2 font-semibold text-[#2F5D50] dark:text-[#7AC4AE]">
                <GitMerge className="w-4 h-4 shrink-0" />
                <span>
                  Gợi ý gộp an toàn ({mergeSuggestions.length} nhóm có cùng tên và đơn vị tương thích)
                </span>
              </div>
              <div className="space-y-2">
                {mergeSuggestions.map((s) => (
                  <div
                    key={s.key}
                    className="flex flex-wrap items-center justify-between gap-2 bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-lg px-3 py-2"
                  >
                    <div className="min-w-0">
                      <p className="font-medium break-words">
                        {s.displayName} →{' '}
                        <span className="text-[#2F5D50] dark:text-[#7AC4AE] font-semibold tabular-nums">
                          {s.combinedQuantity} {s.combinedUnit}
                        </span>
                      </p>
                      <p className="text-[11px] text-[#5C615E] dark:text-[#A4A9A5] tabular-nums break-words">
                        Gộp từ {s.items.length} mục:{' '}
                        {s.items
                          .map((i) => `${i.quantity} ${i.unit}`.trim())
                          .join(' + ')}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void onMergeSuggestion(activeList.id, s)}
                      className="min-h-[32px] px-3 py-1 rounded-lg bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] font-medium whitespace-nowrap"
                    >
                      Gộp mục này
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Add manual item */}
          <form onSubmit={handleAddItemSubmit} className="grid grid-cols-1 sm:grid-cols-12 gap-2 min-w-0">
            <input
              type="text"
              value={itemName}
              onChange={(e) => setItemName(e.target.value)}
              placeholder="Tên mặt hàng cần mua..."
              className="sm:col-span-4 min-w-0 w-full min-h-[42px] px-3 py-2 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm focus:outline-none focus:border-[#2F5D50]"
            />
            <input
              type="text"
              value={itemQty}
              onChange={(e) => setItemQty(e.target.value)}
              placeholder="Định lượng"
              className="sm:col-span-2 min-w-0 w-full min-h-[42px] px-3 py-2 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm tabular-nums focus:outline-none focus:border-[#2F5D50]"
            />
            <input
              type="text"
              value={itemUnit}
              onChange={(e) => setItemUnit(e.target.value)}
              placeholder="Đơn vị"
              className="sm:col-span-2 min-w-0 w-full min-h-[42px] px-3 py-2 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm focus:outline-none focus:border-[#2F5D50]"
            />
            <input
              type="text"
              value={itemNote}
              onChange={(e) => setItemNote(e.target.value)}
              placeholder="Ghi chú (tùy chọn)"
              className="sm:col-span-2 min-w-0 w-full min-h-[42px] px-3 py-2 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm focus:outline-none focus:border-[#2F5D50]"
            />
            <button
              type="submit"
              className="sm:col-span-2 min-h-[42px] px-3 py-2 rounded-xl bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-xs font-medium inline-flex items-center justify-center gap-1"
            >
              <Plus className="w-4 h-4" />
              <span>Thêm</span>
            </button>
          </form>

          {/* Items list */}
          {filteredItems.length === 0 ? (
            <p className="text-sm text-[#5C615E] dark:text-[#A4A9A5] py-6 text-center">
              {activeItems.length === 0
                ? 'Danh sách chưa có mục nào.'
                : 'Không có mục nào khớp với bộ lọc hiện tại.'}
            </p>
          ) : (
            <div className="space-y-5">
              {groupedSections.map((section) => (
                <div key={section.key} className="space-y-1.5">
                  {section.title && (
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-[#5C615E] dark:text-[#A4A9A5] pt-1">
                      {section.title} ({section.items.length})
                    </h3>
                  )}

                  <ul className="divide-y divide-[#F0EFEA] dark:divide-[#242826]">
                    {section.items.map((item) => {
                      const isEditing = editingItemId === item.id;
                      const sourceLabels = resolveItemRecipeLabels(item, recipeById);
                      const qtyText = [item.quantity, item.unit].filter(Boolean).join(' ');

                      return (
                        <li key={item.id} className="py-2.5">
                          {isEditing ? (
                            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 p-2.5 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#2F5D50] min-w-0">
                              <input
                                type="text"
                                value={editName}
                                onChange={(e) => setEditName(e.target.value)}
                                placeholder="Tên mặt hàng"
                                className="sm:col-span-4 min-w-0 w-full min-h-[38px] px-2.5 py-1 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm"
                              />
                              <input
                                type="text"
                                value={editQty}
                                onChange={(e) => setEditQty(e.target.value)}
                                placeholder="Định lượng"
                                className="sm:col-span-2 min-w-0 w-full min-h-[38px] px-2.5 py-1 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm tabular-nums"
                              />
                              <input
                                type="text"
                                value={editUnit}
                                onChange={(e) => setEditUnit(e.target.value)}
                                placeholder="Đơn vị"
                                className="sm:col-span-2 min-w-0 w-full min-h-[38px] px-2.5 py-1 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm"
                              />
                              <input
                                type="text"
                                value={editNote}
                                onChange={(e) => setEditNote(e.target.value)}
                                placeholder="Ghi chú"
                                className="sm:col-span-2 min-w-0 w-full min-h-[38px] px-2.5 py-1 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm"
                              />
                              <div className="sm:col-span-2 flex items-center justify-end gap-1">
                                <button
                                  type="button"
                                  onClick={() => void handleSaveEditItem(item)}
                                  className="min-h-[38px] px-2.5 rounded-lg bg-[#2F5D50] text-white text-xs font-medium"
                                >
                                  Lưu
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingItemId(null)}
                                  className="min-w-[34px] min-h-[38px] flex items-center justify-center rounded-lg border border-[#E6E4DD] dark:border-[#2A2F2C]"
                                  aria-label="Hủy sửa"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="flex items-start justify-between gap-2 sm:gap-3 min-w-0">
                              <button
                                type="button"
                                onClick={() => void onToggleItem(item)}
                                className="flex-1 min-w-0 flex items-start gap-3 text-left min-h-[40px] pt-0.5"
                              >
                                <span
                                  className={`mt-0.5 w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition-colors ${
                                    item.checked
                                      ? 'bg-[#2F5D50] border-[#2F5D50] dark:bg-[#4E9A84] dark:border-[#4E9A84] text-white dark:text-[#121413]'
                                      : 'border-[#C8C5BC] dark:border-[#3A403D]'
                                  }`}
                                >
                                  {item.checked && <Check className="w-3.5 h-3.5" />}
                                </span>
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                                    <p
                                      className={`text-sm font-medium break-words ${
                                        item.checked ? 'line-through text-[#8A8F8C]' : ''
                                      }`}
                                    >
                                      {item.name}
                                    </p>
                                    {qtyText && (
                                      <span
                                        className={`text-xs font-semibold tabular-nums break-words ${
                                          item.checked
                                            ? 'text-[#8A8F8C]'
                                            : 'text-[#2F5D50] dark:text-[#7AC4AE]'
                                        }`}
                                      >
                                        {qtyText}
                                      </span>
                                    )}
                                  </div>

                                  {(item.note || sourceLabels.length > 0) && (
                                    <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5] mt-0.5 break-words">
                                      {[
                                        item.note ? `Ghi chú: ${item.note}` : null,
                                        sourceLabels.length > 0
                                          ? `Từ: ${sourceLabels.map((s) => s.label).join(', ')}`
                                          : null,
                                      ]
                                        .filter(Boolean)
                                        .join(' · ')}
                                    </p>
                                  )}
                                </div>
                              </button>

                              <div className="flex items-center gap-1 shrink-0">
                                {item.mergedFrom && item.mergedFrom.length > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => void onUnmergeItem(activeList.id, item)}
                                    className="min-h-[34px] px-2 rounded-lg border border-[#E6E4DD] dark:border-[#2A2F2C] text-[11px] font-medium text-[#5C615E] hover:text-[#1A1C1B] inline-flex items-center gap-1"
                                    title="Tách lại thành các mục gốc trước khi gộp"
                                  >
                                    <RotateCcw className="w-3 h-3" />
                                    <span className="hidden sm:inline">Hoàn tác gộp</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => startEditingItem(item)}
                                  className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-[#5C615E] hover:bg-[#F3F2EE] dark:hover:bg-[#232725]"
                                  aria-label="Sửa mục"
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void onDeleteItem(item.id)}
                                  className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-[#5C615E] hover:text-red-600"
                                  aria-label="Xóa mục"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </div>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <AddRecipesToShoppingModal
        open={addRecipesOpen}
        recipes={recipes}
        onClose={() => setAddRecipesOpen(false)}
        onConfirmAdd={async (selections) => {
          if (!activeList) return;
          await onAddFromRecipes(activeList.id, selections);
        }}
      />

      <ConfirmDialog
        open={Boolean(confirmDeleteListId)}
        title="Xóa danh sách mua sắm?"
        description="Toàn bộ các mục trong danh sách này sẽ bị xóa khỏi IndexedDB."
        confirmLabel="Xóa danh sách"
        destructive
        onConfirm={() => {
          if (confirmDeleteListId) void onDeleteList(confirmDeleteListId);
          setConfirmDeleteListId(null);
        }}
        onCancel={() => setConfirmDeleteListId(null)}
      />

      <ConfirmDialog
        open={confirmClearCheckedOpen}
        title="Xóa tất cả mục đã mua?"
        description={`Xác nhận xóa ${checkedCount} mục đã đánh dấu hoàn thành khỏi "${activeList?.name || 'danh sách'}".`}
        confirmLabel="Xóa mục đã mua"
        destructive
        onConfirm={() => {
          setConfirmClearCheckedOpen(false);
          if (activeList) void onClearChecked(activeList.id);
        }}
        onCancel={() => setConfirmClearCheckedOpen(false)}
      />
    </div>
  );
}
