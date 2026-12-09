import { useState } from 'react';
import {
  ArrowRight,
  CupSoda,
  Droplets,
  FileText,
  Link as LinkIcon,
  Plus,
  Search,
  Utensils,
} from 'lucide-react';
import { Draft, MainCategory, Recipe, SubCategory } from '../../types/recipe';
import { DraftRecoveryBanner } from '../common/DraftRecoveryBanner';
import { RecipeCard } from '../recipe/RecipeCard';

interface HomeViewProps {
  recipes: Recipe[];
  subCategories: SubCategory[];
  drafts: Draft[];
  onCreateRecipe: () => void;
  onOpenImportUrl: () => void;
  onOpenImportText: () => void;
  onQuickSearch: (query: string) => void;
  onSelectCategory: (category: MainCategory) => void;
  onOpenRecipe: (recipe: Recipe) => void;
  onToggleFavorite: (recipe: Recipe) => void;
  onResumeDraft: (draft: Draft) => void;
  onDiscardDraft: (draftId: string) => void;
  onGoToLibrary: () => void;
  onGoToFavorites: () => void;
}

export function HomeView({
  recipes,
  subCategories,
  drafts,
  onCreateRecipe,
  onOpenImportUrl,
  onOpenImportText,
  onQuickSearch,
  onSelectCategory,
  onOpenRecipe,
  onToggleFavorite,
  onResumeDraft,
  onDiscardDraft,
  onGoToLibrary,
  onGoToFavorites,
}: HomeViewProps) {
  const [searchInput, setSearchInput] = useState('');

  const activeRecipes = recipes.filter((r) => r.status === 'active');
  const recentRecipes = [...activeRecipes]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 6);
  const favoriteRecipes = activeRecipes.filter((r) => r.favorite).slice(0, 6);

  const countByCategory = (cat: MainCategory) =>
    activeRecipes.filter((r) => r.mainCategory === cat).length;

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onQuickSearch(searchInput.trim());
  };

  return (
    <div className="space-y-8 min-w-0">
      {/* Header & Quick Actions */}
      <section className="space-y-5">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-3xl sm:text-4xl font-semibold tracking-tight text-[#1A1C1B] dark:text-[#F2F1EC] text-balance">
              SỔ CÔNG THỨC
            </h1>
            <p className="mt-1.5 text-sm text-[#5C615E] dark:text-[#A4A9A5]">
              Thư viện món ăn, đồ uống và nước sốt cá nhân lưu trữ cục bộ trên thiết bị.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={onCreateRecipe}
              className="min-h-[44px] px-4 py-2.5 rounded-xl bg-[#2F5D50] hover:bg-[#264C41] dark:bg-[#4E9A84] dark:hover:bg-[#418471] text-white dark:text-[#121413] text-sm font-medium inline-flex items-center gap-2 transition-colors whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              <span>Thêm công thức</span>
            </button>
            <button
              type="button"
              onClick={onOpenImportUrl}
              className="min-h-[44px] px-3.5 py-2.5 rounded-xl bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] hover:bg-[#F3F2EE] dark:hover:bg-[#232725] text-sm font-medium inline-flex items-center gap-2 transition-colors whitespace-nowrap"
            >
              <LinkIcon className="w-4 h-4 text-[#5C615E] dark:text-[#A4A9A5]" />
              <span>Nhập từ URL</span>
            </button>
            <button
              type="button"
              onClick={onOpenImportText}
              className="min-h-[44px] px-3.5 py-2.5 rounded-xl bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] hover:bg-[#F3F2EE] dark:hover:bg-[#232725] text-sm font-medium inline-flex items-center gap-2 transition-colors whitespace-nowrap"
            >
              <FileText className="w-4 h-4 text-[#5C615E] dark:text-[#A4A9A5]" />
              <span>Nhập từ văn bản</span>
            </button>
          </div>
        </div>

        {/* Quick Search */}
        <form onSubmit={handleSearchSubmit} className="relative">
          <Search className="w-4 h-4 text-[#5C615E] dark:text-[#A4A9A5] absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Tìm nhanh theo tên món, nguyên liệu tiếng Việt hoặc tiếng Séc..."
            className="w-full min-h-[48px] pl-11 pr-24 py-3 rounded-2xl bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm text-[#1A1C1B] dark:text-[#F2F1EC] placeholder:text-[#8A8F8C] focus:outline-none focus:border-[#2F5D50] dark:focus:border-[#4E9A84]"
          />
          <button
            type="submit"
            className="absolute right-2 top-1/2 -translate-y-1/2 min-h-[36px] px-3.5 rounded-xl bg-[#F3F2EE] dark:bg-[#242826] text-xs font-medium text-[#1A1C1B] dark:text-[#F2F1EC] hover:bg-[#E6E4DD] dark:hover:bg-[#2F3431] transition-colors whitespace-nowrap"
          >
            Tìm kiếm
          </button>
        </form>
      </section>

      {/* Draft Recovery Banner */}
      <DraftRecoveryBanner
        drafts={drafts}
        onResumeDraft={onResumeDraft}
        onDiscardDraft={onDiscardDraft}
      />

      {/* 3 Quick Access Categories */}
      <section aria-labelledby="home-categories-heading">
        <h2
          id="home-categories-heading"
          className="text-lg font-semibold text-[#1A1C1B] dark:text-[#F2F1EC] mb-3.5"
        >
          Nhóm công thức
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
          {[
            {
              id: 'food' as MainCategory,
              title: 'Món ăn',
              subtitle: 'Khai vị, món chính, canh, nướng, kho...',
              icon: Utensils,
              count: countByCategory('food'),
            },
            {
              id: 'beverage' as MainCategory,
              title: 'Đồ uống',
              subtitle: 'Trà, cà phê, sinh tố, nước ép...',
              icon: CupSoda,
              count: countByCategory('beverage'),
            },
            {
              id: 'sauce' as MainCategory,
              title: 'Nước sốt',
              subtitle: 'Nước chấm, sốt ướp, sốt salad...',
              icon: Droplets,
              count: countByCategory('sauce'),
            },
          ].map((cat) => {
            const Icon = cat.icon;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => onSelectCategory(cat.id)}
                className="w-full min-w-0 text-left bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] hover:border-[#2F5D50] dark:hover:border-[#4E9A84] rounded-2xl p-4 sm:p-5 flex items-start justify-between gap-3 transition-colors group"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2.5">
                    <Icon className="w-5 h-5 text-[#2F5D50] dark:text-[#7AC4AE] shrink-0" />
                    <span className="text-base font-semibold text-[#1A1C1B] dark:text-[#F2F1EC]">
                      {cat.title}
                    </span>
                  </div>
                  <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5] truncate">
                    {cat.subtitle}
                  </p>
                  <p className="text-xs font-medium text-[#2F5D50] dark:text-[#7AC4AE] pt-1 tabular-nums">
                    {cat.count} công thức
                  </p>
                </div>
                <ArrowRight className="w-4 h-4 text-[#8A8F8C] group-hover:translate-x-0.5 group-hover:text-[#2F5D50] dark:group-hover:text-[#7AC4AE] transition-all shrink-0 mt-1" />
              </button>
            );
          })}
        </div>
      </section>

      {/* Empty State if zero active recipes */}
      {activeRecipes.length === 0 ? (
        <section className="bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-2xl p-8 sm:p-10 text-center">
          <Utensils className="w-10 h-10 mx-auto text-[#8A8F8C]" strokeWidth={1.5} />
          <h2 className="mt-4 text-xl font-semibold text-[#1A1C1B] dark:text-[#F2F1EC]">
            Sổ công thức của bạn đang trống
          </h2>
          <p className="mt-2 text-sm text-[#5C615E] dark:text-[#A4A9A5] max-w-md mx-auto">
            Bắt đầu lưu trữ công thức món ăn, đồ uống hoặc nước sốt đầu tiên. Toàn bộ dữ liệu được lưu trực tiếp trên thiết bị và dùng được khi ngoại tuyến.
          </p>
          <button
            type="button"
            onClick={onCreateRecipe}
            className="mt-6 min-h-[44px] px-5 py-2.5 rounded-xl bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-sm font-medium inline-flex items-center gap-2"
          >
            <Plus className="w-4 h-4" />
            <span>Tạo công thức đầu tiên</span>
          </button>
        </section>
      ) : (
        <>
          {/* Recently Added */}
          <section aria-labelledby="home-recent-heading">
            <div className="flex items-center justify-between mb-3.5">
              <h2
                id="home-recent-heading"
                className="text-lg font-semibold text-[#1A1C1B] dark:text-[#F2F1EC]"
              >
                Mới thêm gần đây
              </h2>
              <button
                type="button"
                onClick={onGoToLibrary}
                className="min-h-[36px] text-xs font-medium text-[#2F5D50] dark:text-[#7AC4AE] hover:underline inline-flex items-center gap-1 whitespace-nowrap"
              >
                <span>Xem tất cả</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {recentRecipes.map((recipe) => (
                <RecipeCard
                  key={recipe.id}
                  recipe={recipe}
                  subCategories={subCategories}
                  viewMode="grid"
                  onOpen={onOpenRecipe}
                  onToggleFavorite={onToggleFavorite}
                />
              ))}
            </div>
          </section>

          {/* Favorites Preview */}
          {favoriteRecipes.length > 0 && (
            <section aria-labelledby="home-favorites-heading">
              <div className="flex items-center justify-between mb-3.5">
                <h2
                  id="home-favorites-heading"
                  className="text-lg font-semibold text-[#1A1C1B] dark:text-[#F2F1EC]"
                >
                  Công thức yêu thích
                </h2>
                <button
                  type="button"
                  onClick={onGoToFavorites}
                  className="min-h-[36px] text-xs font-medium text-[#2F5D50] dark:text-[#7AC4AE] hover:underline inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <span>Xem yêu thích</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {favoriteRecipes.map((recipe) => (
                  <RecipeCard
                    key={recipe.id}
                    recipe={recipe}
                    subCategories={subCategories}
                    viewMode="grid"
                    onOpen={onOpenRecipe}
                    onToggleFavorite={onToggleFavorite}
                  />
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
