export interface WorkerEnv {
  ALLOWED_ORIGINS?: string;
  RATE_LIMIT_MAX_REQUESTS?: string;
  RATE_LIMIT_WINDOW_SECONDS?: string;
}

export interface WorkerExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

export type MainCategory = 'food' | 'beverage' | 'sauce';
export type AiConfidence = 'high' | 'medium' | 'low';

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

export interface ExtractionDiagnostics {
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
  extractionDiagnostics?: ExtractionDiagnostics;
}

export interface ExtractedRecipeCandidate {
  title: string;
  summary: string;
}

export interface ExtractedIngredientGroup {
  key: string;
  name: string;
}

export interface ExtractedIngredientItem {
  originalName: string;
  nameVi: string;
  nameCs: string;
  quantity: string;
  unit: string;
  preparationNote: string;
  groupKey: string | null;
  optional: boolean;
  isApproximateTranslation: boolean;
  confidence: AiConfidence;
  uncertaintyReason: string | null;
}

export interface ExtractedStepItem {
  title: string;
  description: string;
  duration: number | null;
  temperature: number | null;
  temperatureUnit: 'C' | 'F';
  note: string;
  confidence: AiConfidence;
}

export interface ExtractedRecipePayload {
  vietnameseName: string;
  originalName: string;
  description: string;
  sourceLanguage: string;
  cuisineOrigin: string;
  mainCategory: MainCategory;
  subCategoryId: string;
  categoryConfidence: AiConfidence;
  yieldValue: number | null;
  yieldUnit: string;
  yieldLabel: string;
  yieldConfidence: AiConfidence;
  preparationTime: number | null;
  cookingTime: number | null;
  totalTime: number | null;
  sourceAuthor: string;
  originalTitle: string;
  tips: string;
  cookingNotes: string;
  ingredientGroups: ExtractedIngredientGroup[];
  ingredients: ExtractedIngredientItem[];
  steps: ExtractedStepItem[];
}

export interface RecipeExtractionResult {
  status: 'single_recipe' | 'multiple_recipes' | 'no_recipe';
  candidates: ExtractedRecipeCandidate[];
  recipe: ExtractedRecipePayload | null;
}
