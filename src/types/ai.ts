import type { MainCategory } from './recipe';

export type AiOperationId =
  | 'recipe_cleanup'
  | 'ingredient_translation'
  | 'ingredient_normalization'
  | 'category_suggestion'
  | 'recipe_review'
  | 'czech_assistance'
  | 'recipe_extraction';

export type AiProviderId = 'gemini' | 'groq' | 'openrouter';

export type AiProviderConnectionStatus =
  | 'not_configured'
  | 'configured'
  | 'ready'
  | 'disabled'
  | 'checking'
  | 'connected'
  | 'quota_exceeded'
  | 'invalid_api_key'
  | 'model_unavailable'
  | 'temporarily_unavailable'
  | 'request_failed';

export type Quota429Reason =
  | 'quota_limit_zero'
  | 'quota_exhausted'
  | 'rate_limited'
  | 'overloaded'
  | 'unknown';

export interface LocalAiProviderEntry {
  apiKey: string;
  model: string;
  enabled: boolean;
  updatedAt: string;
  lastStatus: AiProviderConnectionStatus;
  lastError: string | null;
  lastCheckedAt: string | null;
  lastSuccessAt: string | null;
  availableModels?: string[];
}

export interface LocalAiProviderSummary {
  id: AiProviderId;
  hasLocalKey: boolean;
  maskedKey: string | null;
  model: string;
  enabled: boolean;
  updatedAt: string | null;
  lastStatus: AiProviderConnectionStatus;
  lastError: string | null;
  lastCheckedAt: string | null;
  lastSuccessAt: string | null;
  availableModels?: string[];
}

export interface AiProviderStatusInfo {
  id: AiProviderId;
  name: string;
  priority: number;
  model: string;
  configured: boolean;
  enabled: boolean;
  freeOnly: boolean;
  connectionStatus: AiProviderConnectionStatus;
  lastError: string | null;
  lastErrorCode: string | null;
  lastSuccessAt: string | null;
  lastCheckedAt: string | null;
  availableModels?: string[];
}

export interface AttemptedProviderInfo {
  provider: AiProviderId;
  name: string;
  model: string;
  ok: boolean;
  httpStatus?: number;
  errorCode?: string;
  message?: string;
}

export type GeminiConnectionState =
  | 'not_configured'
  | 'ready'
  | 'checking'
  | 'connected'
  | 'request_failed'
  | 'quota_exceeded'
  | 'temporarily_unavailable';

export type AiConfidence = 'high' | 'medium' | 'low';

export interface AiBackendStatus {
  backendAvailable: boolean;
  configured: boolean;
  anyConfigured?: boolean;
  state: GeminiConnectionState;
  model: string;
  providers?: AiProviderStatusInfo[];
}

export interface AiConnectionTestResult {
  ok: boolean;
  provider?: AiProviderId;
  state: GeminiConnectionState;
  model: string;
  checkedAt: string;
  message: string;
  errorCode?: string;
  quotaReason?: Quota429Reason;
  upstreamStatus?: number;
  retryAfterSeconds?: number;
  availableModels?: string[];
  modelAutoResolved?: boolean;
  providers?: AiProviderStatusInfo[];
}

export interface AiModelsDiscoveryResult {
  ok: boolean;
  provider: AiProviderId;
  models: string[];
  recommendedModel: string | null;
  message?: string;
  errorCode?: string;
  upstreamStatus?: number;
}


export interface RecipeCleanupResult {
  vietnameseName: string;
  originalName: string;
  description: string;
  tips: string;
  cleanedIngredients: Array<{
    ingredientId: string;
    nameVi: string;
    preparationNote: string;
    confidence: AiConfidence;
    warning: string | null;
  }>;
  cleanedSteps: Array<{
    stepId: string;
    title: string;
    description: string;
    note: string;
    confidence: AiConfidence;
    warning: string | null;
  }>;
}

export interface IngredientTranslationResult {
  items: Array<{
    ingredientId: string;
    originalName: string;
    quantity: string;
    unit: string;
    nameVi: string;
    nameCs: string;
    isApproximate: boolean;
    explanation: string | null;
    confidence: AiConfidence;
    warning: string | null;
  }>;
}

export interface IngredientNormalizationResult {
  items: Array<{
    ingredientId: string;
    currentNameVi: string;
    suggestedNameVi: string;
    reason: string;
    confidence: AiConfidence;
    warning: string | null;
  }>;
}

export interface CategorySuggestionResult {
  suggestions: Array<{
    mainCategory: MainCategory;
    subCategoryId: string;
    subCategoryName: string;
    reason: string;
    confidence: AiConfidence;
  }>;
  uncertain: boolean;
}

export interface RecipeReviewResult {
  summary: string;
  findings: Array<{
    area: 'ingredients' | 'steps' | 'yield' | 'timing' | 'clarity' | 'other';
    severity: 'info' | 'warning';
    targetId: string | null;
    message: string;
    suggestion: string | null;
  }>;
}

export interface CzechAssistanceResult {
  recipeTitleCs: string;
  ingredientGuides: Array<{
    ingredientId: string;
    nameVi: string;
    directTranslationCs: string;
    czechSearchTerms: string[];
    isExactMatch: boolean;
    culturalOrSubstituteNote: string | null;
    confidence: AiConfidence;
  }>;
  terminologyNotes: Array<{
    termVi: string;
    termCs: string;
    note: string;
  }>;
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

export interface AiOperationResultMap {
  recipe_cleanup: RecipeCleanupResult;
  ingredient_translation: IngredientTranslationResult;
  ingredient_normalization: IngredientNormalizationResult;
  category_suggestion: CategorySuggestionResult;
  recipe_review: RecipeReviewResult;
  czech_assistance: CzechAssistanceResult;
  recipe_extraction: RecipeExtractionResult;
}

export interface AiApiResponse<T extends AiOperationId> {
  success: boolean;
  operation: T;
  model: string;
  providerUsed?: AiProviderId;
  attemptedProviders?: AttemptedProviderInfo[];
  result: AiOperationResultMap[T] | null;
  warnings: string[];
  errorCode?: string;
  message?: string;
  retryAfterSeconds?: number;
  errors: Array<{ code: string; errorCode?: string; message: string }>;
}

