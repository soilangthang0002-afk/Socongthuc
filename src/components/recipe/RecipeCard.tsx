import { Heart, RotateCcw, Trash2 } from 'lucide-react';
import { MAIN_CATEGORY_LABELS, Recipe, SubCategory, ViewMode } from '../../types/recipe';
import { RecipeImageView } from '../common/RecipeImageView';

interface RecipeCardProps {
  recipe: Recipe;
  subCategories: SubCategory[];
  viewMode: ViewMode;
  onOpen: (recipe: Recipe) => void;
  onToggleFavorite: (recipe: Recipe) => void;
  onRestore?: (recipe: Recipe) => void;
  onDelete?: (recipe: Recipe) => void;
}

export function RecipeCard({
  recipe,
  subCategories,
  viewMode,
  onOpen,
  onToggleFavorite,
  onRestore,
  onDelete,
}: RecipeCardProps) {
  const subCat = subCategories.find((c) => c.id === recipe.subCategoryId);
  const mainCatLabel = MAIN_CATEGORY_LABELS[recipe.mainCategory];

  const metaParts: string[] = [mainCatLabel];
  if (subCat) metaParts.push(subCat.name);
  if (recipe.totalTime !== null && recipe.totalTime > 0) {
    metaParts.push(`${recipe.totalTime} phút`);
  }
  if (recipe.yield?.label) {
    metaParts.push(recipe.yield.label);
  }
  if (recipe.isSample) {
    metaParts.push('Dữ liệu mẫu');
  }

  if (viewMode === 'list') {
    return (
      <article className="group bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-2xl p-3 flex items-center gap-3.5 hover:border-[#2F5D50]/40 dark:hover:border-[#4E9A84]/40 transition-colors">
        <button
          type="button"
          onClick={() => onOpen(recipe)}
          className="w-20 h-20 sm:w-24 sm:h-20 rounded-xl overflow-hidden shrink-0 focus-visible:outline-2 focus-visible:outline-[#2F5D50]"
        >
          <RecipeImageView
            imageId={recipe.coverImageId}
            mainCategory={recipe.mainCategory}
            alt={recipe.vietnameseName}
            className="w-full h-full"
          />
        </button>

        <div className="flex-1 min-w-0">
          <button
            type="button"
            onClick={() => onOpen(recipe)}
            className="text-left w-full focus-visible:outline-2 focus-visible:outline-[#2F5D50] rounded"
          >
            <h3 className="text-base font-semibold text-[#1A1C1B] dark:text-[#F2F1EC] truncate group-hover:text-[#2F5D50] dark:group-hover:text-[#7AC4AE] transition-colors">
              {recipe.vietnameseName}
            </h3>
            {recipe.originalName && (
              <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5] truncate mt-0.5 italic">
                {recipe.originalName}
              </p>
            )}
            <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5] mt-1.5 truncate tabular-nums">
              {metaParts.join(' · ')}
            </p>
          </button>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {recipe.status === 'active' ? (
            <button
              type="button"
              onClick={() => onToggleFavorite(recipe)}
              className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl hover:bg-[#F3F2EE] dark:hover:bg-[#242826] transition-colors"
              aria-label={recipe.favorite ? 'Bỏ yêu thích' : 'Đánh dấu yêu thích'}
            >
              <Heart
                className={`w-4 h-4 ${
                  recipe.favorite
                    ? 'fill-rose-600 text-rose-600 dark:fill-rose-400 dark:text-rose-400'
                    : 'text-[#5C615E] dark:text-[#A4A9A5]'
                }`}
              />
            </button>
          ) : (
            <>
              {onRestore && (
                <button
                  type="button"
                  onClick={() => onRestore(recipe)}
                  className="min-h-[40px] px-3 py-1.5 rounded-xl bg-[#2F5D50]/10 text-[#2F5D50] dark:bg-[#4E9A84]/15 dark:text-[#7AC4AE] text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Khôi phục</span>
                </button>
              )}
              {onDelete && (
                <button
                  type="button"
                  onClick={() => onDelete(recipe)}
                  className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30"
                  aria-label="Xóa vĩnh viễn"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </>
          )}
        </div>
      </article>
    );
  }

  return (
    <article className="group bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-2xl overflow-hidden flex flex-col hover:border-[#2F5D50]/40 dark:hover:border-[#4E9A84]/40 transition-colors">
      <div className="relative aspect-[4/3] w-full overflow-hidden">
        <button
          type="button"
          onClick={() => onOpen(recipe)}
          className="w-full h-full block focus-visible:outline-2 focus-visible:outline-[#2F5D50]"
        >
          <RecipeImageView
            imageId={recipe.coverImageId}
            mainCategory={recipe.mainCategory}
            alt={recipe.vietnameseName}
            className="w-full h-full group-hover:scale-[1.02] transition-transform duration-200"
          />
        </button>

        {recipe.status === 'active' && (
          <button
            type="button"
            onClick={() => onToggleFavorite(recipe)}
            className="absolute top-2.5 right-2.5 w-10 h-10 rounded-full bg-white/90 dark:bg-[#1A1D1B]/90 backdrop-blur-xs border border-[#E6E4DD]/80 dark:border-[#2A2F2C] flex items-center justify-center shadow-xs hover:scale-105 transition-transform"
            aria-label={recipe.favorite ? 'Bỏ yêu thích' : 'Đánh dấu yêu thích'}
          >
            <Heart
              className={`w-4 h-4 ${
                recipe.favorite
                  ? 'fill-rose-600 text-rose-600 dark:fill-rose-400 dark:text-rose-400'
                  : 'text-[#5C615E] dark:text-[#A4A9A5]'
              }`}
            />
          </button>
        )}
      </div>

      <div className="p-4 flex-1 flex flex-col justify-between gap-2">
        <button
          type="button"
          onClick={() => onOpen(recipe)}
          className="text-left focus-visible:outline-2 focus-visible:outline-[#2F5D50] rounded"
        >
          <h3 className="text-base font-semibold text-[#1A1C1B] dark:text-[#F2F1EC] line-clamp-2 group-hover:text-[#2F5D50] dark:group-hover:text-[#7AC4AE] transition-colors">
            {recipe.vietnameseName}
          </h3>
          {recipe.originalName && (
            <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5] truncate mt-0.5 italic">
              {recipe.originalName}
            </p>
          )}
        </button>

        <div className="pt-1 flex items-center justify-between gap-2">
          <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5] truncate tabular-nums">
            {metaParts.join(' · ')}
          </p>
        </div>

        {recipe.status === 'trashed' && (
          <div className="pt-2 border-t border-[#E6E4DD] dark:border-[#2A2F2C] flex items-center gap-2">
            {onRestore && (
              <button
                type="button"
                onClick={() => onRestore(recipe)}
                className="flex-1 min-h-[40px] px-3 py-1.5 rounded-xl bg-[#2F5D50]/10 text-[#2F5D50] dark:bg-[#4E9A84]/15 dark:text-[#7AC4AE] text-xs font-medium inline-flex items-center justify-center gap-1.5"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Khôi phục</span>
              </button>
            )}
            {onDelete && (
              <button
                type="button"
                onClick={() => onDelete(recipe)}
                className="min-h-[40px] min-w-[40px] px-3 py-1.5 rounded-xl text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 text-xs font-medium inline-flex items-center justify-center"
                aria-label="Xóa vĩnh viễn"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
          </div>
        )}
      </div>
    </article>
  );
}
