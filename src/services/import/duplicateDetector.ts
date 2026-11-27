import { DuplicateCandidate } from '../../types/import';
import { Recipe, RecipeFormData } from '../../types/recipe';
import { normalizeForSearch } from '../../utils/searchNormalize';

const TRACKING_QUERY_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'fbclid',
  'gclid',
  'mc_cid',
  'mc_eid',
]);

export function normalizeUrlForComparison(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    parsed.hash = '';
    if (parsed.pathname.length > 1) {
      parsed.pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    }
    const keys = Array.from(parsed.searchParams.keys());
    for (const k of keys) {
      if (TRACKING_QUERY_PARAMS.has(k.toLowerCase())) {
        parsed.searchParams.delete(k);
      }
    }
    parsed.searchParams.sort();
    return parsed.toString().toLowerCase().replace(/\/+$/, '');
  } catch {
    return trimmed.toLowerCase().replace(/\/+$/, '');
  }
}

export function findPotentialDuplicates(
  candidate: Pick<RecipeFormData, 'vietnameseName' | 'originalName' | 'source'>,
  existingRecipes: Recipe[],
  excludeRecipeId?: string | null
): DuplicateCandidate[] {
  const targetUrl = normalizeUrlForComparison(candidate.source?.sourceUrl || '');
  const targetVi = normalizeForSearch(candidate.vietnameseName || '');
  const targetOrig = normalizeForSearch(candidate.originalName || '');

  const matches: DuplicateCandidate[] = [];

  for (const recipe of existingRecipes) {
    if (excludeRecipeId && recipe.id === excludeRecipeId) continue;

    const reasons: DuplicateCandidate['reasons'] = [];
    const existingUrl = normalizeUrlForComparison(recipe.source?.sourceUrl || '');
    const existingVi = normalizeForSearch(recipe.vietnameseName || '');
    const existingOrig = normalizeForSearch(recipe.originalName || '');

    if (targetUrl && existingUrl && targetUrl === existingUrl) {
      reasons.push('source_url');
    }
    if (targetVi && existingVi && targetVi === existingVi) {
      reasons.push('vietnamese_name');
    }
    if (targetOrig && existingOrig && targetOrig === existingOrig) {
      reasons.push('original_name');
    }

    if (reasons.length > 0) {
      matches.push({ recipe, reasons });
    }
  }

  // Sort active recipes first, and URL matches above title-only matches
  return matches.sort((a, b) => {
    if (a.recipe.status !== b.recipe.status) {
      return a.recipe.status === 'active' ? -1 : 1;
    }
    const aHasUrl = a.reasons.includes('source_url') ? 1 : 0;
    const bHasUrl = b.reasons.includes('source_url') ? 1 : 0;
    return bHasUrl - aHasUrl;
  });
}
