import type { Recipe, RecipeFormData } from './recipe';

export type ImportPipelineStatus =
  | 'idle'
  | 'validating_url'
  | 'fetching_webpage'
  | 'extracting_content'
  | 'processing_with_gemini'
  | 'validating_recipe'
  | 'multiple_recipes'
  | 'ready_for_review'
  | 'failed'
  | 'cancelled';

export interface ExtractedJsonLdRecipe {
  name: string;
  description: string;
  images: string[];
  ingredients: string[];
  instructions: Array<{ title: string; text: string; sectionName?: string }>;
  yieldText: string;
  prepTimeMinutes: number | null;
  cookTimeMinutes: number | null;
  totalTimeMinutes: number | null;
  category: string;
  cuisine: string;
  author: string;
  datePublished: string;
  language: string;
}

export interface CandidateImportImage {
  url: string;
  alt: string;
  source: 'json_ld' | 'og_meta' | 'article';
}

export interface WebpageExtractionResult {
  url: string;
  htmlLang: string;
  pageTitle: string;
  author: string;
  accessRestriction: 'login_required' | 'captcha_or_blocked' | null;
  restrictionReason: string | null;
  jsonLdRecipes: ExtractedJsonLdRecipe[];
  mainText: string;
  mainTextTruncated: boolean;
  candidateImages: CandidateImportImage[];
  warnings: string[];
  extractionDiagnostics?: {
    method:
      | 'json_ld'
      | 'microdata'
      | 'og_meta'
      | 'article_html'
      | 'facebook_story_json'
      | 'facebook_dom'
      | 'facebook_oembed'
      | 'none';
    extractedTextLength: number;
    ingredientsFound: boolean;
    instructionsFound: boolean;
    facebook?: {
      urlKind: string;
      oembedAttempted: boolean;
      oembedSucceeded: boolean;
      oembedReason: string;
    };
  };
}

export interface ImportReviewSelection {
  acceptNameAndDescription: boolean;
  acceptCategory: boolean;
  acceptYield: boolean;
  acceptTimings: boolean;
  acceptTipsAndNotes: boolean;
  acceptedIngredientIndices: Record<number, boolean>;
  acceptedStepIndices: Record<number, boolean>;
}

export interface DuplicateCandidate {
  recipe: Recipe;
  reasons: Array<'source_url' | 'vietnamese_name' | 'original_name'>;
}

export interface ImportFormLaunchPayload {
  prefill: Partial<RecipeFormData>;
  draftIdOverride?: string;
}
