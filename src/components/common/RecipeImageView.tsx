import { CupSoda, Droplets, Utensils } from 'lucide-react';
import { useRecipeImageUrl } from '../../hooks/useRecipeImageUrl';
import { MainCategory } from '../../types/recipe';

interface RecipeImageViewProps {
  imageId: string | null | undefined;
  mainCategory: MainCategory;
  alt: string;
  className?: string;
}

const CATEGORY_FALLBACK_STYLES: Record<MainCategory, { bg: string; iconColor: string }> = {
  food: {
    bg: 'bg-gradient-to-br from-[#F2EFE7] to-[#E5DFD2] dark:from-[#232623] dark:to-[#1B1D1B]',
    iconColor: 'text-[#2F5D50]/55 dark:text-[#4E9A84]/55',
  },
  beverage: {
    bg: 'bg-gradient-to-br from-[#EBF2F0] to-[#DCE8E4] dark:from-[#1D2624] dark:to-[#171E1C]',
    iconColor: 'text-[#2F5D50]/55 dark:text-[#4E9A84]/55',
  },
  sauce: {
    bg: 'bg-gradient-to-br from-[#F4EDE4] to-[#E9DDD0] dark:from-[#27221E] dark:to-[#1E1A17]',
    iconColor: 'text-[#8C5A2B]/55 dark:text-[#C58C58]/55',
  },
};

export function RecipeImageView({
  imageId,
  mainCategory,
  alt,
  className = 'w-full h-full',
}: RecipeImageViewProps) {
  const { url, loading } = useRecipeImageUrl(imageId);
  const style = CATEGORY_FALLBACK_STYLES[mainCategory] || CATEGORY_FALLBACK_STYLES.food;

  if (loading) {
    return (
      <div
        className={`${className} animate-pulse bg-[#EAE7DF] dark:bg-[#242725]`}
        aria-label={alt}
      />
    );
  }

  if (url) {
    return (
      <img
        src={url}
        alt={alt}
        referrerPolicy="no-referrer"
        className={`${className} object-cover`}
      />
    );
  }

  return (
    <div
      className={`${className} ${style.bg} flex items-center justify-center`}
      role="img"
      aria-label={alt}
    >
      {mainCategory === 'beverage' ? (
        <CupSoda className={`w-8 h-8 ${style.iconColor}`} strokeWidth={1.5} />
      ) : mainCategory === 'sauce' ? (
        <Droplets className={`w-8 h-8 ${style.iconColor}`} strokeWidth={1.5} />
      ) : (
        <Utensils className={`w-8 h-8 ${style.iconColor}`} strokeWidth={1.5} />
      )}
    </div>
  );
}
