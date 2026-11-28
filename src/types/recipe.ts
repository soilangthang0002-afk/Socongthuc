export const SCHEMA_VERSION = 1;
export const APP_VERSION = '1.2.0';

export type MainCategory = 'food' | 'beverage' | 'sauce';

export const MAIN_CATEGORY_LABELS: Record<MainCategory, string> = {
  food: 'Món ăn',
  beverage: 'Đồ uống',
  sauce: 'Nước sốt',
};

export interface SubCategory {
  id: string;
  mainCategory: MainCategory;
  name: string;
  order: number;
  isDefault: boolean;
  isHidden: boolean;
}

export type Provenance =
  | 'user_entered'
  | 'imported_from_url'
  | 'imported_from_text'
  | 'ai_generated'
  | 'ai_translated'
  | 'ai_suggested'
  | 'manually_corrected';

export type ReviewStatus = 'draft' | 'pending_review' | 'reviewed' | 'saved';

export type TranslationStatus =
  | 'untranslated'
  | 'ai_translated'
  | 'user_confirmed'
  | 'user_edited';

export type RecipeStatus = 'active' | 'trashed';

export type RecipeTrackedField =
  | 'mainCategory'
  | 'subCategoryId'
  | 'vietnameseName'
  | 'originalName'
  | 'description'
  | 'yield'
  | 'preparationTime'
  | 'cookingTime'
  | 'totalTime'
  | 'ingredients'
  | 'steps'
  | 'tips'
  | 'cookingNotes'
  | 'source';

export interface FieldProvenanceEntry {
  provenance: Provenance;
  userEdited: boolean;
  updatedAt: string;
}

export type YieldType = 'servings' | 'volume' | 'weight' | 'pieces' | 'custom';

export interface RecipeYield {
  value: number | null;
  unit: string;
  label: string;
  type: YieldType;
}

export interface IngredientGroup {
  id: string;
  name: string;
  order: number;
}

export type IngredientRole = 'main' | 'secondary' | 'seasoning' | 'liquid';

export interface Ingredient {
  id: string;
  nameVi: string;
  originalName: string;
  nameCs: string;
  quantity: string;
  unit: string;
  preparationNote: string;
  groupId: string | null;
  optional: boolean;
  role?: IngredientRole;
  includeInMainTotal?: boolean;
  excludedFromScaling?: boolean;
  translationStatus: TranslationStatus;
  provenance: Provenance;
  userEdited: boolean;
  order: number;
}

export type TemperatureUnit = 'C' | 'F';

export interface Step {
  id: string;
  title: string;
  description: string;
  duration: number | null;
  temperature: number | null;
  temperatureUnit: TemperatureUnit;
  imageId: string | null;
  note: string;
  order: number;
  provenance: Provenance;
  userEdited: boolean;
}

export type SourceType = 'manual' | 'url' | 'text' | 'sample';

export interface RecipeSource {
  sourceUrl: string;
  sourceType: SourceType;
  sourceLanguage: string;
  originalTitle: string;
  originalAuthor: string;
  importDate: string | null;
}

export interface Recipe {
  id: string;
  schemaVersion: number;
  mainCategory: MainCategory;
  subCategoryId: string;
  vietnameseName: string;
  originalName: string;
  description: string;
  coverImageId: string | null;
  imageIds: string[];
  yield: RecipeYield | null;
  preparationTime: number | null;
  cookingTime: number | null;
  totalTime: number | null;
  totalTimeManual: boolean;
  ingredientGroups: IngredientGroup[];
  ingredients: Ingredient[];
  steps: Step[];
  tips: string;
  cookingNotes: string;
  personalNotes: string;
  source: RecipeSource;
  favorite: boolean;
  status: RecipeStatus;
  isSample?: boolean;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  provenance: Provenance;
  reviewStatus: ReviewStatus;
  fieldProvenance?: Partial<Record<RecipeTrackedField, FieldProvenanceEntry>>;
}

export type ImageRole = 'cover' | 'gallery' | 'step';
export type ImageSourceType =
  | 'user_upload'
  | 'external_import'
  | 'ai_suggestion'
  | 'wikimedia_commons';

export interface ImageAttributionMetadata {
  imageTitle: string;
  author: string;
  sourceName: string;
  descriptionPageUrl: string;
  licenseName: string;
  licenseUrl: string;
  originalImageUrl: string;
}

export interface RecipeImage {
  id: string;
  recipeId: string;
  blob: Blob;
  mimeType: string;
  fileName: string;
  size: number;
  width: number;
  height: number;
  role: ImageRole;
  order: number;
  sourceType: ImageSourceType;
  sourceUrl: string | null;
  attribution?: ImageAttributionMetadata | null;
  createdAt: string;
}

export type DraftFormType = 'create' | 'edit' | 'ai_review';
export type DraftStatus = 'editing' | 'saving' | 'saved' | 'error';

export interface RecipeFormData {
  mainCategory: MainCategory;
  subCategoryId: string;
  vietnameseName: string;
  originalName: string;
  description: string;
  coverImageId: string | null;
  imageIds: string[];
  yield: RecipeYield | null;
  preparationTime: number | null;
  cookingTime: number | null;
  totalTime: number | null;
  totalTimeManual: boolean;
  ingredientGroups: IngredientGroup[];
  ingredients: Ingredient[];
  steps: Step[];
  tips: string;
  cookingNotes: string;
  personalNotes: string;
  source: RecipeSource;
  provenance: Provenance;
  reviewStatus: ReviewStatus;
  fieldProvenance?: Partial<Record<RecipeTrackedField, FieldProvenanceEntry>>;
}

export interface Draft {
  id: string;
  recipeId: string | null;
  formType: DraftFormType;
  mainCategory: MainCategory;
  data: RecipeFormData;
  createdAt: string;
  updatedAt: string;
  lastSavedAt: string;
  status: DraftStatus;
}

export interface ShoppingList {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

export interface ShoppingItemSourceDetail {
  recipeId: string;
  recipeName: string;
  ingredientId: string | null;
  quantity: string;
  unit: string;
  scaled: boolean;
}

export interface ShoppingListItem {
  id: string;
  listId: string;
  name: string;
  originalName?: string;
  quantity: string;
  unit: string;
  note?: string;
  checked: boolean;
  recipeId: string | null;
  ingredientId: string | null;
  sourceRecipeName: string | null;
  sourceRecipeIds?: string[];
  sourceDetails?: ShoppingItemSourceDetail[];
  categoryGroup?: string;
  mergedFrom?: ShoppingListItem[];
  order: number;
  createdAt: string;
  updatedAt?: string;
}

export interface BackupMetadata {
  id: 'last_backup';
  timestamp: string;
  fileName: string;
  recipeCount: number;
  imageCount: number;
  shoppingListCount: number;
  draftCount: number;
  byteSize: number;
  manifestChecksum: string;
}

export type ThemeMode = 'light' | 'dark' | 'system';

export interface AppSettings {
  id: 'app_settings';
  schemaVersion: number;
  theme: ThemeMode;
  defaultYieldUnit: string;
  defaultYieldValue: number | null;
  kitchenUnitSystem: 'metric' | 'us';
  sampleDataInitialized: boolean;
}

export type NavTab = 'home' | 'library' | 'favorites' | 'shopping' | 'settings';

export type SortOption = 'newest' | 'oldest' | 'name_asc' | 'name_desc' | 'updated';
export type ViewMode = 'grid' | 'list';
