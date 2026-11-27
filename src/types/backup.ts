import {
  AppSettings,
  Draft,
  ImageAttributionMetadata,
  ImageRole,
  ImageSourceType,
  Recipe,
  RecipeImage,
  ShoppingList,
  ShoppingListItem,
  SubCategory,
} from './recipe';

export const BACKUP_FORMAT_VERSION = 1;
export const DEFAULT_BACKUP_FILENAME = 'S0-CONG-THUC-backup.zip';

export type BackupProgressStage =
  | 'preparing'
  | 'reading'
  | 'images'
  | 'packaging'
  | 'validating'
  | 'committing'
  | 'verifying'
  | 'completed'
  | 'failed';

export interface BackupProgressEvent {
  stage: BackupProgressStage;
  message: string;
  current?: number;
  total?: number;
}

export interface BackupImageManifestEntry {
  id: string;
  filePath: string;
  recipeId: string;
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
  sha256: string;
}

export interface BackupManifest {
  backupFormatVersion: number;
  appName: 'Sổ Công Thức';
  appVersion: string;
  schemaVersion: number;
  exportedAt: string;
  checksumAlgorithm: 'SHA-256';
  counts: {
    recipes: number;
    images: number;
    drafts: number;
    categories: number;
    shoppingLists: number;
    shoppingListItems: number;
    settings: number;
  };
  files: Record<string, { sha256: string; byteLength: number }>;
  imagesIndex: BackupImageManifestEntry[];
}

export interface StagedBackupData {
  manifest: BackupManifest;
  recipes: Recipe[];
  images: RecipeImage[];
  drafts: Draft[];
  categories: SubCategory[];
  shoppingLists: ShoppingList[];
  shoppingListItems: ShoppingListItem[];
  settings: AppSettings | null;
}

export interface BackupConflictSummary {
  recipeIds: string[];
  categoryIds: string[];
  shoppingListIds: string[];
  draftIds: string[];
  imageIds: string[];
  totalConflicts: number;
}

export interface BackupValidationResult {
  valid: boolean;
  blockingErrors: string[];
  warnings: string[];
  staged: StagedBackupData | null;
  conflicts: BackupConflictSummary | null;
}

export type RestoreStrategy = 'replace' | 'merge' | 'selective';
export type ConflictResolutionMode = 'keep_existing' | 'import_as_new' | 'replace_existing';

export interface SelectiveRestoreGroups {
  recipesAndImages: boolean;
  shoppingLists: boolean;
  drafts: boolean;
  categories: boolean;
  settings: boolean;
}

export interface RestoreExecutionResult {
  strategy: RestoreStrategy;
  counts: {
    recipes: number;
    images: number;
    drafts: number;
    categories: number;
    shoppingLists: number;
    shoppingListItems: number;
  };
  remappedIdCount: number;
  verificationPassed: boolean;
  verificationWarnings: string[];
}
