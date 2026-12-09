import { useMemo, useState } from 'react';
import {
  Archive,
  Heart,
  LayoutGrid,
  List,
  Plus,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import { filterAndSortRecipes } from '../../services/recipeService';
import {
  MAIN_CATEGORY_LABELS,
  MainCategory,
  Recipe,
  SortOption,
  SubCategory,
  ViewMode,
} from '../../types/recipe';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { RecipeCard } from '../recipe/RecipeCard';

interface RecipeLibraryViewProps {
  mode: 'library' | 'favorites';
  recipes: Recipe[];
  subCategories: SubCategory[];
  searchQuery: string;
  onSearchQueryChange: (q: string) => void;
  selectedMainCategory: MainCategory | 'all';
  onSelectMainCategory: (cat: MainCategory | 'all') => void;
  selectedSubCategoryId: string | 'all';
  onSelectSubCategoryId: (subId: string | 'all') => void;
  sortBy: SortOption;
  onSortByChange: (sort: SortOption) => void;
  viewMode: ViewMode;
  onViewModeChange: (mode: ViewMode) => void;
  onCreateRecipe: () => void;
  onOpenRecipe: (recipe: Recipe) => void;
  onToggleFavorite: (recipe: Recipe) => void;
  onRestoreRecipe: (recipe: Recipe) => void;
  onPermanentDeleteRecipe: (recipeId: string) => void;
}

export function RecipeLibraryView({
  mode,
  recipes,
  subCategories,
  searchQuery,
  onSearchQueryChange,
  selectedMainCategory,
  onSelectMainCategory,
  selectedSubCategoryId,
  onSelectSubCategoryId,
  sortBy,
  onSortByChange,
  viewMode,
  onViewModeChange,
  onCreateRecipe,
  onOpenRecipe,
  onToggleFavorite,
  onRestoreRecipe,
  onPermanentDeleteRecipe,
}: RecipeLibraryViewProps) {
  const [statusTab, setStatusTab] = useState<'active' | 'trashed'>('active');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const effectiveStatus = mode === 'favorites' ? 'active' : statusTab;

  const availableSubCategories = useMemo(() => {
    if (selectedMainCategory === 'all') return [];
    return subCategories.filter(
      (c) => c.mainCategory === selectedMainCategory && !c.isHidden
    );
  }, [subCategories, selectedMainCategory]);

  const filteredRecipes = useMemo(
    () =>
      filterAndSortRecipes(recipes, {
        searchQuery,
        mainCategory: selectedMainCategory,
        subCategoryId: selectedSubCategoryId,
        favoritesOnly: mode === 'favorites',
        status: effectiveStatus,
        sortBy,
      }),
    [
      recipes,
      searchQuery,
      selectedMainCategory,
      selectedSubCategoryId,
      mode,
      effectiveStatus,
      sortBy,
    ]
  );

  const trashedCount = useMemo(
    () => recipes.filter((r) => r.status === 'trashed').length,
    [recipes]
  );

  const handleMainCategoryChange = (cat: MainCategory | 'all') => {
    onSelectMainCategory(cat);
    onSelectSubCategoryId('all');
  };

  const targetRecipeToDelete = recipes.find((r) => r.id === confirmDeleteId);

  return (
    <div className="space-y-5 min-w-0">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-display text-2xl sm:text-3xl font-semibold text-[#1A1C1B] dark:text-[#F2F1EC]">
            {mode === 'favorites' ? 'Công thức yêu thích' : 'Thư viện công thức'}
          </h1>
          <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5] mt-1 tabular-nums">
            {filteredRecipes.length} công thức
            {effectiveStatus === 'trashed' ? ' trong thùng rác' : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 min-w-0">
          {mode === 'library' && (
            <div className="flex items-center p-1 rounded-xl bg-[#F3F2EE] dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] max-w-full overflow-x-auto">
              <button
                type="button"
                onClick={() => setStatusTab('active')}
                className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                  statusTab === 'active'
                    ? 'bg-white dark:bg-[#262A28] text-[#1A1C1B] dark:text-[#F2F1EC] shadow-xs'
                    : 'text-[#5C615E] dark:text-[#A4A9A5]'
                }`}
              >
                Đang lưu
              </button>
              <button
                type="button"
                onClick={() => setStatusTab('trashed')}
                className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap tabular-nums ${
                  statusTab === 'trashed'
                    ? 'bg-white dark:bg-[#262A28] text-[#1A1C1B] dark:text-[#F2F1EC] shadow-xs'
                    : 'text-[#5C615E] dark:text-[#A4A9A5]'
                }`}
              >
                <Archive className="w-3.5 h-3.5" />
                <span>Thùng rác ({trashedCount})</span>
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={onCreateRecipe}
            className="hidden sm:inline-flex min-h-[40px] px-3.5 py-2 rounded-xl bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-xs font-medium items-center gap-1.5 whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Thêm công thức</span>
          </button>
        </div>
      </div>

      {/* Search + Controls */}
      <div className="space-y-3 bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-2xl p-3.5 sm:p-4">
        <div className="flex flex-col sm:flex-row gap-2.5 min-w-0">
          <div className="relative flex-1 min-w-0">
            <Search className="w-4 h-4 text-[#5C615E] dark:text-[#A4A9A5] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => onSearchQueryChange(e.target.value)}
              placeholder="Tìm tên món, nguyên liệu (Việt/Séc), bước làm..."
              className="w-full min-h-[44px] pl-10 pr-3 py-2 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm text-[#1A1C1B] dark:text-[#F2F1EC] placeholder:text-[#8A8F8C] focus:outline-none focus:border-[#2F5D50] dark:focus:border-[#4E9A84]"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 min-w-0 shrink-0">
            <div className="relative flex items-center flex-1 min-w-0 sm:flex-initial">
              <SlidersHorizontal className="w-3.5 h-3.5 text-[#5C615E] dark:text-[#A4A9A5] absolute left-3 pointer-events-none" />
              <select
                value={sortBy}
                onChange={(e) => onSortByChange(e.target.value as SortOption)}
                aria-label="Sắp xếp công thức"
                className="w-full sm:w-auto max-w-full min-w-0 min-h-[44px] pl-8 pr-7 py-2 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs font-medium text-[#1A1C1B] dark:text-[#F2F1EC] focus:outline-none focus:border-[#2F5D50]"
              >
                <option value="newest">Mới nhất</option>
                <option value="oldest">Cũ nhất</option>
                <option value="updated">Cập nhật gần nhất</option>
                <option value="name_asc">Tên A–Z</option>
                <option value="name_desc">Tên Z–A</option>
              </select>
            </div>

            <div className="flex items-center p-1 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C]">
              <button
                type="button"
                onClick={() => onViewModeChange('grid')}
                className={`min-w-[38px] min-h-[36px] flex items-center justify-center rounded-lg transition-colors ${
                  viewMode === 'grid'
                    ? 'bg-white dark:bg-[#262A28] text-[#2F5D50] dark:text-[#7AC4AE] shadow-xs'
                    : 'text-[#5C615E] dark:text-[#A4A9A5]'
                }`}
                aria-label="Hiển thị dạng lưới"
              >
                <LayoutGrid className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => onViewModeChange('list')}
                className={`min-w-[38px] min-h-[36px] flex items-center justify-center rounded-lg transition-colors ${
                  viewMode === 'list'
                    ? 'bg-white dark:bg-[#262A28] text-[#2F5D50] dark:text-[#7AC4AE] shadow-xs'
                    : 'text-[#5C615E] dark:text-[#A4A9A5]'
                }`}
                aria-label="Hiển thị dạng danh sách"
              >
                <List className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

        {/* Category Filter Tabs */}
        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 pt-1">
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0">
            {(['all', 'food', 'beverage', 'sauce'] as const).map((cat) => {
              const active = selectedMainCategory === cat;
              const label = cat === 'all' ? 'Tất cả' : MAIN_CATEGORY_LABELS[cat];
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => handleMainCategoryChange(cat)}
                  className={`min-h-[38px] px-3.5 py-1.5 rounded-xl text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-[#2F5D50] text-white dark:bg-[#4E9A84] dark:text-[#121413]'
                      : 'bg-[#F3F2EE] dark:bg-[#232725] text-[#5C615E] dark:text-[#A4A9A5] hover:text-[#1A1C1B] dark:hover:text-[#F2F1EC]'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {availableSubCategories.length > 0 && (
            <select
              value={selectedSubCategoryId}
              onChange={(e) => onSelectSubCategoryId(e.target.value)}
              aria-label="Lọc theo danh mục phụ"
              className="w-full sm:w-auto max-w-full min-w-0 min-h-[38px] px-3 py-1.5 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs text-[#1A1C1B] dark:text-[#F2F1EC] focus:outline-none focus:border-[#2F5D50]"
            >
              <option value="all">Tất cả danh mục phụ</option>
              {availableSubCategories.map((sub) => (
                <option key={sub.id} value={sub.id}>
                  {sub.name}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Results */}
      {filteredRecipes.length === 0 ? (
        <div className="bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-2xl p-8 text-center">
          {mode === 'favorites' ? (
            <Heart className="w-8 h-8 mx-auto text-[#8A8F8C]" strokeWidth={1.5} />
          ) : (
            <Search className="w-8 h-8 mx-auto text-[#8A8F8C]" strokeWidth={1.5} />
          )}
          <h3 className="mt-3 text-base font-semibold text-[#1A1C1B] dark:text-[#F2F1EC]">
            {mode === 'favorites'
              ? 'Chưa có công thức yêu thích phù hợp'
              : effectiveStatus === 'trashed'
                ? 'Thùng rác đang trống'
                : 'Không tìm thấy công thức nào'}
          </h3>
          <p className="mt-1 text-sm text-[#5C615E] dark:text-[#A4A9A5]">
            {searchQuery
              ? 'Thử từ khóa khác hoặc bỏ bớt bộ lọc danh mục.'
              : mode === 'favorites'
                ? 'Nhấn biểu tượng trái tim ở công thức bất kỳ để thêm vào Yêu thích.'
                : 'Thêm công thức mới để bắt đầu xây dựng thư viện của bạn.'}
          </p>
        </div>
      ) : viewMode === 'grid' ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredRecipes.map((recipe) => (
            <RecipeCard
              key={recipe.id}
              recipe={recipe}
              subCategories={subCategories}
              viewMode="grid"
              onOpen={onOpenRecipe}
              onToggleFavorite={onToggleFavorite}
              onRestore={effectiveStatus === 'trashed' ? onRestoreRecipe : undefined}
              onDelete={
                effectiveStatus === 'trashed' ? (r) => setConfirmDeleteId(r.id) : undefined
              }
            />
          ))}
        </div>
      ) : (
        <div className="space-y-2.5">
          {filteredRecipes.map((recipe) => (
            <RecipeCard
              key={recipe.id}
              recipe={recipe}
              subCategories={subCategories}
              viewMode="list"
              onOpen={onOpenRecipe}
              onToggleFavorite={onToggleFavorite}
              onRestore={effectiveStatus === 'trashed' ? onRestoreRecipe : undefined}
              onDelete={
                effectiveStatus === 'trashed' ? (r) => setConfirmDeleteId(r.id) : undefined
              }
            />
          ))}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(confirmDeleteId)}
        title="Xóa vĩnh viễn công thức?"
        description={`Công thức "${targetRecipeToDelete?.vietnameseName || ''}" và toàn bộ ảnh liên quan sẽ bị xóa khỏi IndexedDB và không thể khôi phục.`}
        confirmLabel="Xóa vĩnh viễn"
        destructive
        onConfirm={() => {
          if (confirmDeleteId) onPermanentDeleteRecipe(confirmDeleteId);
          setConfirmDeleteId(null);
        }}
        onCancel={() => setConfirmDeleteId(null)}
      />
    </div>
  );
}
