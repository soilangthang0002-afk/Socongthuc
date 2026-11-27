import JSZip from 'jszip';
import { reqToPromise, runReadTransaction, runWriteTransaction, STORES } from '../../db/indexedDb';
import { backupMetadataRepository } from '../../repositories/backupMetadataRepository';
import {
  APP_VERSION,
  AppSettings,
  BackupMetadata,
  Draft,
  ImageAttributionMetadata,
  Recipe,
  RecipeImage,
  SCHEMA_VERSION,
  ShoppingList,
  ShoppingListItem,
  SubCategory,
} from '../../types/recipe';
import {
  BACKUP_FORMAT_VERSION,
  BackupConflictSummary,
  BackupImageManifestEntry,
  BackupManifest,
  BackupProgressEvent,
  BackupValidationResult,
  ConflictResolutionMode,
  DEFAULT_BACKUP_FILENAME,
  RestoreExecutionResult,
  RestoreStrategy,
  SelectiveRestoreGroups,
  StagedBackupData,
} from '../../types/backup';
import { generateId } from '../../utils/id';
import { analyzeDataIntegrity } from '../integrityService';
import { normalizeDraftRecord, normalizeRecipeRecord } from '../migrationService';

const ALLOWED_ROOT_JSON_FILES = new Set([
  'manifest.json',
  'recipes.json',
  'shopping-lists.json',
  'drafts.json',
  'settings.json',
  'categories.json',
]);

const MAX_ZIP_ENTRIES = 5000;
const MAX_TOTAL_UNCOMPRESSED_BYTES = 250 * 1024 * 1024; // 250 MB
const MAX_SINGLE_JSON_BYTES = 25 * 1024 * 1024; // 25 MB
const MAX_SINGLE_IMAGE_BYTES = 25 * 1024 * 1024; // 25 MB

const IMAGE_PATH_REGEX = /^images\/([a-zA-Z0-9._-]+)\.(jpg|jpeg|png|webp|gif|avif|bin)$/;

export interface LocalDatabaseSnapshot {
  recipes: Recipe[];
  images: RecipeImage[];
  drafts: Draft[];
  categories: SubCategory[];
  shoppingLists: ShoppingList[];
  shoppingListItems: ShoppingListItem[];
  settings: AppSettings | null;
}

export type ProgressCallback = (event: BackupProgressEvent) => void;

function mimeTypeToExtension(mimeType: string): string {
  const lower = (mimeType || '').toLowerCase();
  if (lower.includes('jpeg') || lower.includes('jpg')) return 'jpg';
  if (lower.includes('png')) return 'png';
  if (lower.includes('webp')) return 'webp';
  if (lower.includes('gif')) return 'gif';
  if (lower.includes('avif')) return 'avif';
  return 'bin';
}

export function isValidImageMagicBytes(bytes: Uint8Array): { valid: boolean; detectedMime?: string } {
  if (bytes.byteLength < 8) {
    return { valid: false };
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { valid: true, detectedMime: 'image/jpeg' };
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { valid: true, detectedMime: 'image/png' };
  }
  // GIF: GIF87a / GIF89a
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return { valid: true, detectedMime: 'image/gif' };
  }
  // WebP: RIFF....WEBP
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { valid: true, detectedMime: 'image/webp' };
  }
  // AVIF / HEIF: ....ftyp
  if (
    bytes.byteLength >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    return { valid: true, detectedMime: 'image/avif' };
  }
  return { valid: false };
}

export function isSafeArchivePath(rawPath: string): boolean {
  if (!rawPath || rawPath.includes('\0') || rawPath.includes('\\')) return false;
  if (rawPath.startsWith('/') || rawPath.startsWith('./')) return false;
  const parts = rawPath.split('/');
  if (parts.some((p) => p === '..' || p === '.' || p === '')) return false;
  if (ALLOWED_ROOT_JSON_FILES.has(rawPath)) return true;
  if (IMAGE_PATH_REGEX.test(rawPath)) return true;
  return false;
}

export async function computeSha256Hex(data: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Trình duyệt không hỗ trợ Web Crypto SHA-256.');
  }
  const buffer = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
  const hashBuffer = await subtle.digest('SHA-256', buffer);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

function encodeUtf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

async function blobToUint8Array(blob: Blob): Promise<Uint8Array> {
  const ab = await blob.arrayBuffer();
  return new Uint8Array(ab);
}

function isSafeHttpUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  try {
    const u = new URL(raw.trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function sanitizeImageAttribution(
  raw: unknown
): ImageAttributionMetadata | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const imageTitle = typeof obj.imageTitle === 'string' ? obj.imageTitle.trim().slice(0, 300) : '';
  const author = typeof obj.author === 'string' ? obj.author.trim().slice(0, 300) : '';
  const sourceName = typeof obj.sourceName === 'string' ? obj.sourceName.trim().slice(0, 120) : '';
  const licenseName = typeof obj.licenseName === 'string' ? obj.licenseName.trim().slice(0, 150) : '';
  const descriptionPageUrl = isSafeHttpUrl(obj.descriptionPageUrl)
    ? obj.descriptionPageUrl.trim()
    : '';
  const licenseUrl = isSafeHttpUrl(obj.licenseUrl) ? obj.licenseUrl.trim() : '';
  const originalImageUrl = isSafeHttpUrl(obj.originalImageUrl)
    ? obj.originalImageUrl.trim()
    : '';

  if (
    !imageTitle ||
    !author ||
    !sourceName ||
    !descriptionPageUrl ||
    !licenseName ||
    !licenseUrl ||
    !originalImageUrl
  ) {
    return null;
  }

  return {
    imageTitle,
    author,
    sourceName,
    descriptionPageUrl,
    licenseName,
    licenseUrl,
    originalImageUrl,
  };
}

export function sanitizeSettingsForExport(settings: AppSettings | null): AppSettings | null {
  if (!settings) return null;
  return {
    id: 'app_settings',
    schemaVersion: typeof settings.schemaVersion === 'number' ? settings.schemaVersion : SCHEMA_VERSION,
    theme:
      settings.theme === 'light' || settings.theme === 'dark' || settings.theme === 'system'
        ? settings.theme
        : 'system',
    defaultYieldUnit:
      typeof settings.defaultYieldUnit === 'string' && settings.defaultYieldUnit.trim()
        ? settings.defaultYieldUnit.trim()
        : 'servings',
    defaultYieldValue:
      typeof settings.defaultYieldValue === 'number' &&
      Number.isFinite(settings.defaultYieldValue) &&
      settings.defaultYieldValue > 0
        ? settings.defaultYieldValue
        : 4,
    kitchenUnitSystem: settings.kitchenUnitSystem === 'us' ? 'us' : 'metric',
    sampleDataInitialized: Boolean(settings.sampleDataInitialized),
  };
}

/**
 * Pure archive builder (takes a LocalDatabaseSnapshot so both live IndexedDB export
 * and deterministic Node tests execute the exact same packaging + SHA-256 logic).
 */
export async function buildBackupZipFromSnapshot(
  snapshot: LocalDatabaseSnapshot,
  onProgress?: ProgressCallback
): Promise<{
  zipBytes: Uint8Array;
  manifest: BackupManifest;
  fileName: string;
}> {
  onProgress?.({ stage: 'preparing', message: 'Đang chuẩn bị dữ liệu sao lưu...' });

  const zip = new JSZip();
  const filesMeta: Record<string, { sha256: string; byteLength: number }> = {};
  const imagesIndex: BackupImageManifestEntry[] = [];

  const sanitizedSettings = sanitizeSettingsForExport(snapshot.settings);

  const jsonEntries: Array<{ path: string; payload: unknown }> = [
    { path: 'recipes.json', payload: snapshot.recipes },
    {
      path: 'shopping-lists.json',
      payload: {
        lists: snapshot.shoppingLists,
        items: snapshot.shoppingListItems,
      },
    },
    { path: 'drafts.json', payload: snapshot.drafts },
    { path: 'categories.json', payload: snapshot.categories },
    { path: 'settings.json', payload: sanitizedSettings },
  ];

  onProgress?.({ stage: 'reading', message: 'Đang kiểm tra và đóng gói JSON...' });
  for (const entry of jsonEntries) {
    const jsonText = JSON.stringify(entry.payload, null, 2);
    const bytes = encodeUtf8(jsonText);
    const sha256 = await computeSha256Hex(bytes);
    filesMeta[entry.path] = { sha256, byteLength: bytes.byteLength };
    zip.file(entry.path, bytes);
  }

  onProgress?.({
    stage: 'images',
    message: `Đang đóng gói ${snapshot.images.length} ảnh công thức...`,
    current: 0,
    total: snapshot.images.length,
  });

  for (let i = 0; i < snapshot.images.length; i++) {
    const img = snapshot.images[i];
    if (!img || !img.id || !img.blob) continue;

    const bytes = await blobToUint8Array(img.blob);
    const ext = mimeTypeToExtension(img.mimeType);
    const safeId = img.id.replace(/[^a-zA-Z0-9._-]/g, '_');
    const filePath = `images/${safeId}.${ext}`;
    const sha256 = await computeSha256Hex(bytes);

    filesMeta[filePath] = { sha256, byteLength: bytes.byteLength };
    zip.file(filePath, bytes, { compression: 'STORE' });

    const sanitizedAttribution = sanitizeImageAttribution(img.attribution);
    imagesIndex.push({
      id: img.id,
      filePath,
      recipeId: img.recipeId,
      mimeType: img.mimeType || 'application/octet-stream',
      fileName: img.fileName || `${safeId}.${ext}`,
      size: img.size || bytes.byteLength,
      width: img.width || 0,
      height: img.height || 0,
      role: img.role || 'gallery',
      order: typeof img.order === 'number' ? img.order : i,
      sourceType: img.sourceType || 'user_upload',
      sourceUrl: img.sourceUrl ?? null,
      ...(sanitizedAttribution ? { attribution: sanitizedAttribution } : {}),
      createdAt: img.createdAt || new Date().toISOString(),
      sha256,
    });

    if ((i + 1) % 5 === 0 || i + 1 === snapshot.images.length) {
      onProgress?.({
        stage: 'images',
        message: `Đang đóng gói ảnh (${i + 1}/${snapshot.images.length})...`,
        current: i + 1,
        total: snapshot.images.length,
      });
    }
  }

  const manifest: BackupManifest = {
    backupFormatVersion: BACKUP_FORMAT_VERSION,
    appName: 'Sổ Công Thức',
    appVersion: APP_VERSION,
    schemaVersion: SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    checksumAlgorithm: 'SHA-256',
    counts: {
      recipes: snapshot.recipes.length,
      images: imagesIndex.length,
      drafts: snapshot.drafts.length,
      categories: snapshot.categories.length,
      shoppingLists: snapshot.shoppingLists.length,
      shoppingListItems: snapshot.shoppingListItems.length,
      settings: sanitizedSettings ? 1 : 0,
    },
    files: filesMeta,
    imagesIndex,
  };

  const manifestBytes = encodeUtf8(JSON.stringify(manifest, null, 2));
  zip.file('manifest.json', manifestBytes);

  onProgress?.({ stage: 'packaging', message: 'Đang nén tệp sao lưu ZIP...' });
  const zipBytes = await zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  onProgress?.({ stage: 'completed', message: 'Đã tạo xong tệp sao lưu ZIP.' });

  return {
    zipBytes,
    manifest,
    fileName: DEFAULT_BACKUP_FILENAME,
  };
}

export async function readLocalDatabaseSnapshot(): Promise<LocalDatabaseSnapshot> {
  return runReadTransaction(
    [
      STORES.RECIPES,
      STORES.RECIPE_IMAGES,
      STORES.DRAFTS,
      STORES.CATEGORIES,
      STORES.SHOPPING_LISTS,
      STORES.SHOPPING_LIST_ITEMS,
      STORES.SETTINGS,
    ],
    async (tx) => {
      const [
        recipes,
        images,
        drafts,
        categories,
        shoppingLists,
        shoppingListItems,
        settings,
      ] = await Promise.all([
        reqToPromise<Recipe[]>(tx.objectStore(STORES.RECIPES).getAll()),
        reqToPromise<RecipeImage[]>(tx.objectStore(STORES.RECIPE_IMAGES).getAll()),
        reqToPromise<Draft[]>(tx.objectStore(STORES.DRAFTS).getAll()),
        reqToPromise<SubCategory[]>(tx.objectStore(STORES.CATEGORIES).getAll()),
        reqToPromise<ShoppingList[]>(tx.objectStore(STORES.SHOPPING_LISTS).getAll()),
        reqToPromise<ShoppingListItem[]>(tx.objectStore(STORES.SHOPPING_LIST_ITEMS).getAll()),
        reqToPromise<AppSettings | undefined>(
          tx.objectStore(STORES.SETTINGS).get('app_settings')
        ),
      ]);
      return {
        recipes,
        images,
        drafts,
        categories,
        shoppingLists,
        shoppingListItems,
        settings: settings || null,
      };
    }
  );
}

/**
 * Parses, verifies checksums, validates schema/magic-bytes/references, and detects conflicts
 * WITHOUT modifying any existing data in IndexedDB.
 */
export async function parseAndValidateBackupZip(
  zipInput: File | Blob | Uint8Array | ArrayBuffer,
  existingSnapshot: LocalDatabaseSnapshot,
  onProgress?: ProgressCallback
): Promise<BackupValidationResult> {
  const blockingErrors: string[] = [];
  const warnings: string[] = [];

  onProgress?.({ stage: 'validating', message: 'Đang đọc và kiểm tra tệp ZIP...' });

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(zipInput);
  } catch {
    return {
      valid: false,
      blockingErrors: ['Tệp tải lên không phải là tệp nén ZIP hợp lệ hoặc đã bị hỏng.'],
      warnings: [],
      staged: null,
      conflicts: null,
    };
  }

  const entryNames = Object.keys(zip.files).filter((name) => !zip.files[name].dir);
  if (entryNames.length === 0) {
    return {
      valid: false,
      blockingErrors: ['Tệp ZIP trống, không có dữ liệu sao lưu.'],
      warnings: [],
      staged: null,
      conflicts: null,
    };
  }

  if (entryNames.length > MAX_ZIP_ENTRIES) {
    return {
      valid: false,
      blockingErrors: [`Tệp ZIP chứa quá nhiều tệp con (${entryNames.length}).`],
      warnings: [],
      staged: null,
      conflicts: null,
    };
  }

  // 1. Strict path traversal & unexpected entry check
  for (const name of entryNames) {
    if (!isSafeArchivePath(name)) {
      blockingErrors.push(`Phát hiện đường dẫn tệp không hợp lệ hoặc không được phép trong ZIP: "${name}".`);
    }
  }
  if (blockingErrors.length > 0) {
    return { valid: false, blockingErrors, warnings, staged: null, conflicts: null };
  }

  // 2. Load & validate manifest.json
  const manifestEntry = zip.file('manifest.json');
  if (!manifestEntry) {
    return {
      valid: false,
      blockingErrors: ['Thiếu tệp manifest.json trong bản sao lưu.'],
      warnings: [],
      staged: null,
      conflicts: null,
    };
  }

  let totalReadBytes = 0;
  const readSafeEntryBytes = async (path: string, maxSingle: number): Promise<Uint8Array> => {
    const entry = zip.file(path);
    if (!entry) {
      throw new Error(`Thiếu tệp "${path}" trong bản sao lưu.`);
    }
    const bytes = await entry.async('uint8array');
    if (bytes.byteLength > maxSingle) {
      throw new Error(`Tệp "${path}" vượt quá giới hạn dung lượng cho phép.`);
    }
    totalReadBytes += bytes.byteLength;
    if (totalReadBytes > MAX_TOTAL_UNCOMPRESSED_BYTES) {
      throw new Error('Tổng dung lượng giải nén của bản sao lưu vượt quá giới hạn an toàn (250 MB).');
    }
    return bytes;
  };

  let manifest: BackupManifest;
  try {
    const manifestBytes = await readSafeEntryBytes('manifest.json', MAX_SINGLE_JSON_BYTES);
    manifest = JSON.parse(decodeUtf8(manifestBytes)) as BackupManifest;
  } catch (err) {
    return {
      valid: false,
      blockingErrors: [
        err instanceof Error
          ? `Không thể đọc manifest.json: ${err.message}`
          : 'Tệp manifest.json bị lỗi định dạng JSON.',
      ],
      warnings: [],
      staged: null,
      conflicts: null,
    };
  }

  if (
    !manifest ||
    typeof manifest.backupFormatVersion !== 'number' ||
    manifest.backupFormatVersion > BACKUP_FORMAT_VERSION ||
    manifest.backupFormatVersion < 1
  ) {
    blockingErrors.push(
      `Phiên bản định dạng sao lưu không được hỗ trợ (${String(manifest?.backupFormatVersion)}).`
    );
  }

  if (
    typeof manifest?.schemaVersion !== 'number' ||
    manifest.schemaVersion < 1 ||
    manifest.schemaVersion > SCHEMA_VERSION
  ) {
    blockingErrors.push(
      `Phiên bản schema dữ liệu (${String(manifest?.schemaVersion)}) không tương thích với ứng dụng hiện tại (v${SCHEMA_VERSION}).`
    );
  }

  if (manifest?.checksumAlgorithm !== 'SHA-256' || !manifest.files || !Array.isArray(manifest.imagesIndex)) {
    blockingErrors.push('Tệp manifest.json thiếu thông tin checksum SHA-256 hoặc chỉ mục ảnh.');
  }

  if (blockingErrors.length > 0) {
    return { valid: false, blockingErrors, warnings, staged: null, conflicts: null };
  }

  // 3. Verify & parse JSON data files
  const verifyAndParseJson = async <T>(path: string): Promise<T> => {
    const bytes = await readSafeEntryBytes(path, MAX_SINGLE_JSON_BYTES);
    const expectedMeta = manifest.files[path];
    if (!expectedMeta || !expectedMeta.sha256) {
      throw new Error(`Tệp "${path}" không có mã kiểm tra SHA-256 trong manifest.json.`);
    }
    const actualSha = await computeSha256Hex(bytes);
    if (actualSha !== expectedMeta.sha256) {
      throw new Error(`Mã kiểm tra SHA-256 của "${path}" không khớp (tệp có thể đã bị chỉnh sửa hoặc hỏng).`);
    }
    try {
      return JSON.parse(decodeUtf8(bytes)) as T;
    } catch {
      throw new Error(`Tệp "${path}" không phải JSON hợp lệ.`);
    }
  };

  let rawRecipes: unknown[] = [];
  let rawDrafts: unknown[] = [];
  let rawCategories: unknown[] = [];
  let rawShoppingPayload: { lists?: unknown[]; items?: unknown[] } = {};
  let rawSettings: AppSettings | null = null;

  try {
    rawRecipes = await verifyAndParseJson<unknown[]>('recipes.json');
    rawShoppingPayload = await verifyAndParseJson<{ lists?: unknown[]; items?: unknown[] }>(
      'shopping-lists.json'
    );
    rawDrafts = await verifyAndParseJson<unknown[]>('drafts.json');
    rawCategories = await verifyAndParseJson<unknown[]>('categories.json');
    rawSettings = await verifyAndParseJson<AppSettings | null>('settings.json');
  } catch (err) {
    return {
      valid: false,
      blockingErrors: [err instanceof Error ? err.message : 'Lỗi xác thực tệp JSON trong bản sao lưu.'],
      warnings: [],
      staged: null,
      conflicts: null,
    };
  }

  if (!Array.isArray(rawRecipes) || !Array.isArray(rawDrafts) || !Array.isArray(rawCategories)) {
    return {
      valid: false,
      blockingErrors: ['Cấu trúc mảng dữ liệu trong bản sao lưu không hợp lệ.'],
      warnings: [],
      staged: null,
      conflicts: null,
    };
  }

  // 4. Validate & decode images + SHA-256 + magic bytes
  onProgress?.({
    stage: 'images',
    message: `Đang xác thực ${manifest.imagesIndex.length} ảnh từ bản sao lưu...`,
  });

  const images: RecipeImage[] = [];
  const seenImageIds = new Set<string>();
  const imageIdToRecord = new Map<string, RecipeImage>();

  for (const meta of manifest.imagesIndex) {
    if (!meta || !meta.id || !meta.filePath || !isSafeArchivePath(meta.filePath)) {
      blockingErrors.push(`Mục ảnh trong manifest không hợp lệ (${meta?.id || 'không rõ'}).`);
      continue;
    }
    if (seenImageIds.has(meta.id)) {
      blockingErrors.push(`Phát hiện ID ảnh trùng lặp trong bản sao lưu: ${meta.id}.`);
      continue;
    }
    seenImageIds.add(meta.id);

    let imgBytes: Uint8Array;
    try {
      imgBytes = await readSafeEntryBytes(meta.filePath, MAX_SINGLE_IMAGE_BYTES);
    } catch (err) {
      blockingErrors.push(
        err instanceof Error ? err.message : `Không thể đọc tệp ảnh ${meta.filePath}.`
      );
      continue;
    }

    const expectedSha = meta.sha256 || manifest.files[meta.filePath]?.sha256;
    if (!expectedSha) {
      blockingErrors.push(`Ảnh "${meta.filePath}" thiếu mã kiểm tra SHA-256.`);
      continue;
    }
    const actualSha = await computeSha256Hex(imgBytes);
    if (actualSha !== expectedSha) {
      blockingErrors.push(`Ảnh "${meta.fileName || meta.id}" bị sai checksum SHA-256.`);
      continue;
    }

    const magicCheck = isValidImageMagicBytes(imgBytes);
    if (!magicCheck.valid) {
      blockingErrors.push(
        `Ảnh "${meta.fileName || meta.id}" có định dạng nhị phân không hợp lệ hoặc bị hỏng.`
      );
      continue;
    }

    const mimeType = meta.mimeType && meta.mimeType.startsWith('image/')
      ? meta.mimeType
      : magicCheck.detectedMime || 'image/jpeg';
    const copiedBuffer = imgBytes.buffer.slice(
      imgBytes.byteOffset,
      imgBytes.byteOffset + imgBytes.byteLength
    ) as ArrayBuffer;
    const blob = new Blob([copiedBuffer], { type: mimeType });

    const restoredAttribution = sanitizeImageAttribution(meta.attribution);
    const imgRecord: RecipeImage = {
      id: meta.id,
      recipeId: meta.recipeId || '',
      blob,
      mimeType,
      fileName: meta.fileName || `${meta.id}.${mimeTypeToExtension(mimeType)}`,
      size: imgBytes.byteLength,
      width: typeof meta.width === 'number' ? meta.width : 0,
      height: typeof meta.height === 'number' ? meta.height : 0,
      role: meta.role || 'gallery',
      order: typeof meta.order === 'number' ? meta.order : 0,
      sourceType: meta.sourceType || 'user_upload',
      sourceUrl: meta.sourceUrl ?? null,
      ...(restoredAttribution ? { attribution: restoredAttribution } : {}),
      createdAt: meta.createdAt || new Date().toISOString(),
    };
    images.push(imgRecord);
    imageIdToRecord.set(imgRecord.id, imgRecord);
  }

  // 5. Normalize & validate Recipes, Drafts, Categories, Shopping Lists
  const recipes: Recipe[] = [];
  const seenRecipeIds = new Set<string>();
  for (const r of rawRecipes) {
    const candidate = r as Partial<Recipe>;
    if (!candidate || typeof candidate.id !== 'string' || !candidate.id.trim()) {
      blockingErrors.push('Phát hiện công thức thiếu ID hợp lệ trong recipes.json.');
      continue;
    }
    if (seenRecipeIds.has(candidate.id)) {
      blockingErrors.push(`Phát hiện ID công thức trùng lặp trong bản sao lưu: ${candidate.id}.`);
      continue;
    }
    seenRecipeIds.add(candidate.id);
    const { recipe } = normalizeRecipeRecord(candidate as Recipe);
    recipes.push(recipe);
  }

  const drafts: Draft[] = [];
  const seenDraftIds = new Set<string>();
  for (const d of rawDrafts) {
    const candidate = d as Partial<Draft>;
    if (!candidate || typeof candidate.id !== 'string' || !candidate.id.trim() || !candidate.data) {
      warnings.push('Bản nháp có cấu trúc không đầy đủ đã bị bỏ qua khi đọc bản sao lưu.');
      continue;
    }
    if (seenDraftIds.has(candidate.id)) {
      blockingErrors.push(`Phát hiện ID bản nháp trùng lặp trong bản sao lưu: ${candidate.id}.`);
      continue;
    }
    seenDraftIds.add(candidate.id);
    const { draft } = normalizeDraftRecord(candidate as Draft);
    drafts.push(draft);
  }

  const categories: SubCategory[] = [];
  const seenCatIds = new Set<string>();
  for (const c of rawCategories) {
    const candidate = c as Partial<SubCategory>;
    if (
      !candidate ||
      typeof candidate.id !== 'string' ||
      !candidate.id.trim() ||
      !['food', 'beverage', 'sauce'].includes(String(candidate.mainCategory)) ||
      typeof candidate.name !== 'string'
    ) {
      blockingErrors.push('Phát hiện danh mục phụ không hợp lệ trong categories.json.');
      continue;
    }
    if (seenCatIds.has(candidate.id)) {
      blockingErrors.push(`Phát hiện ID danh mục trùng lặp: ${candidate.id}.`);
      continue;
    }
    seenCatIds.add(candidate.id);
    categories.push({
      id: candidate.id,
      mainCategory: candidate.mainCategory as SubCategory['mainCategory'],
      name: candidate.name,
      order: typeof candidate.order === 'number' ? candidate.order : categories.length + 1,
      isDefault: Boolean(candidate.isDefault),
      isHidden: Boolean(candidate.isHidden),
    });
  }

  const rawLists = Array.isArray(rawShoppingPayload?.lists) ? rawShoppingPayload.lists : [];
  const rawItems = Array.isArray(rawShoppingPayload?.items) ? rawShoppingPayload.items : [];
  const shoppingLists: ShoppingList[] = [];
  const seenListIds = new Set<string>();
  for (const l of rawLists) {
    const candidate = l as Partial<ShoppingList>;
    if (!candidate || typeof candidate.id !== 'string' || typeof candidate.name !== 'string') {
      blockingErrors.push('Phát hiện danh sách mua sắm không hợp lệ trong shopping-lists.json.');
      continue;
    }
    if (seenListIds.has(candidate.id)) {
      blockingErrors.push(`Phát hiện ID danh sách mua sắm trùng lặp: ${candidate.id}.`);
      continue;
    }
    seenListIds.add(candidate.id);
    shoppingLists.push({
      id: candidate.id,
      name: candidate.name,
      createdAt: candidate.createdAt || new Date().toISOString(),
      updatedAt: candidate.updatedAt || new Date().toISOString(),
    });
  }

  const shoppingListItems: ShoppingListItem[] = [];
  const seenItemIds = new Set<string>();
  for (const it of rawItems) {
    const candidate = it as Partial<ShoppingListItem>;
    if (!candidate || typeof candidate.id !== 'string' || typeof candidate.listId !== 'string') {
      blockingErrors.push('Phát hiện mục mua sắm không hợp lệ trong shopping-lists.json.');
      continue;
    }
    if (seenItemIds.has(candidate.id)) {
      blockingErrors.push(`Phát hiện ID mục mua sắm trùng lặp: ${candidate.id}.`);
      continue;
    }
    seenItemIds.add(candidate.id);
    shoppingListItems.push({
      ...candidate,
      id: candidate.id,
      listId: candidate.listId,
      name: typeof candidate.name === 'string' ? candidate.name : 'Nguyên liệu',
      quantity: typeof candidate.quantity === 'string' ? candidate.quantity : '',
      unit: typeof candidate.unit === 'string' ? candidate.unit : '',
      checked: Boolean(candidate.checked),
      recipeId: typeof candidate.recipeId === 'string' ? candidate.recipeId : null,
      ingredientId: typeof candidate.ingredientId === 'string' ? candidate.ingredientId : null,
      sourceRecipeName:
        typeof candidate.sourceRecipeName === 'string' ? candidate.sourceRecipeName : null,
      order: typeof candidate.order === 'number' ? candidate.order : shoppingListItems.length + 1,
      createdAt: candidate.createdAt || new Date().toISOString(),
    });
  }

  // 6. Check broken image references inside the backup archive itself
  for (const recipe of recipes) {
    const refs = [
      ...(recipe.coverImageId ? [recipe.coverImageId] : []),
      ...recipe.imageIds,
      ...recipe.steps.map((s) => s.imageId).filter((id): id is string => Boolean(id)),
    ];
    for (const refId of refs) {
      if (!imageIdToRecord.has(refId)) {
        blockingErrors.push(
          `Công thức "${recipe.vietnameseName || recipe.id}" tham chiếu ảnh (${refId}) không tồn tại trong bản sao lưu.`
        );
      }
    }
  }

  for (const draft of drafts) {
    const refs = [
      ...(draft.data.coverImageId ? [draft.data.coverImageId] : []),
      ...(draft.data.imageIds || []),
      ...(draft.data.steps || []).map((s) => s.imageId).filter((id): id is string => Boolean(id)),
    ];
    for (const refId of refs) {
      if (!imageIdToRecord.has(refId)) {
        warnings.push(`Bản nháp "${draft.data.vietnameseName || draft.id}" thiếu ảnh (${refId}).`);
      }
    }
  }

  // Verify count alignment with manifest
  if (manifest.counts.recipes !== recipes.length) {
    warnings.push(
      `Số lượng công thức đọc được (${recipes.length}) khác với khai báo manifest (${manifest.counts.recipes}).`
    );
  }

  const sanitizedSettings = sanitizeSettingsForExport(rawSettings);

  if (blockingErrors.length > 0) {
    return { valid: false, blockingErrors, warnings, staged: null, conflicts: null };
  }

  // 7. Detect ID conflicts against existing local database
  const existingRecipeSet = new Set(existingSnapshot.recipes.map((r) => r.id));
  const existingCatSet = new Set(existingSnapshot.categories.map((c) => c.id));
  const existingListSet = new Set(existingSnapshot.shoppingLists.map((l) => l.id));
  const existingDraftSet = new Set(existingSnapshot.drafts.map((d) => d.id));
  const existingImageSet = new Set(existingSnapshot.images.map((i) => i.id));

  const conflicts: BackupConflictSummary = {
    recipeIds: recipes.filter((r) => existingRecipeSet.has(r.id)).map((r) => r.id),
    categoryIds: categories.filter((c) => existingCatSet.has(c.id)).map((c) => c.id),
    shoppingListIds: shoppingLists.filter((l) => existingListSet.has(l.id)).map((l) => l.id),
    draftIds: drafts.filter((d) => existingDraftSet.has(d.id)).map((d) => d.id),
    imageIds: images.filter((i) => existingImageSet.has(i.id)).map((i) => i.id),
    totalConflicts: 0,
  };
  conflicts.totalConflicts =
    conflicts.recipeIds.length +
    conflicts.categoryIds.length +
    conflicts.shoppingListIds.length +
    conflicts.draftIds.length +
    conflicts.imageIds.length;

  return {
    valid: true,
    blockingErrors: [],
    warnings,
    staged: {
      manifest,
      recipes,
      images,
      drafts,
      categories,
      shoppingLists,
      shoppingListItems,
      settings: sanitizedSettings,
    },
    conflicts,
  };
}

export interface RestorePlanOptions {
  strategy: RestoreStrategy;
  conflictMode: ConflictResolutionMode;
  groups: SelectiveRestoreGroups;
}

/**
 * Pure planner computing the exact target records to write & counts without side effects.
 * Handles `replace`, `merge`, and `selective` plus deterministic ID remapping for `import_as_new`.
 */
export function buildMergeRestorePlan(
  staged: StagedBackupData,
  existing: LocalDatabaseSnapshot,
  options: RestorePlanOptions
): {
  nextRecipes: Recipe[];
  nextImages: RecipeImage[];
  nextDrafts: Draft[];
  nextCategories: SubCategory[];
  nextLists: ShoppingList[];
  nextItems: ShoppingListItem[];
  nextSettings: AppSettings | null;
  remappedIdCount: number;
} {
  const groups: SelectiveRestoreGroups =
    options.strategy === 'selective'
      ? options.groups
      : {
          recipesAndImages: true,
          shoppingLists: true,
          drafts: true,
          categories: true,
          settings: true,
        };

  const existingRecipeMap = new Map(existing.recipes.map((r) => [r.id, r]));
  const existingImageMap = new Map(existing.images.map((i) => [i.id, i]));
  const existingDraftMap = new Map(existing.drafts.map((d) => [d.id, d]));
  const existingCatMap = new Map(existing.categories.map((c) => [c.id, c]));
  const existingListMap = new Map(existing.shoppingLists.map((l) => [l.id, l]));
  const existingItemMap = new Map(existing.shoppingListItems.map((it) => [it.id, it]));

  const recipeIdRemap = new Map<string, string>();
  const imageIdRemap = new Map<string, string>();
  const listIdRemap = new Map<string, string>();
  let remappedIdCount = 0;

  // 1. Categories
  if (groups.categories) {
    for (const cat of staged.categories) {
      if (!existingCatMap.has(cat.id) || options.conflictMode === 'replace_existing') {
        existingCatMap.set(cat.id, cat);
      }
      // For categories, keep_existing and import_as_new share matching category IDs cleanly
    }
  } else if (groups.recipesAndImages) {
    // Ensure any recipe's missing category from backup doesn't become dangling
    const stagedCatMap = new Map(staged.categories.map((c) => [c.id, c]));
    for (const r of staged.recipes) {
      if (!existingCatMap.has(r.subCategoryId) && stagedCatMap.has(r.subCategoryId)) {
        existingCatMap.set(r.subCategoryId, stagedCatMap.get(r.subCategoryId)!);
      }
    }
  }

  // 2. Images & Recipes
  if (groups.recipesAndImages) {
    const skippedRecipeIds = new Set<string>();

    for (const r of staged.recipes) {
      const hasConflict = existingRecipeMap.has(r.id);
      if (hasConflict && options.conflictMode === 'keep_existing') {
        skippedRecipeIds.add(r.id);
        continue;
      }
      let targetId = r.id;
      if (hasConflict && options.conflictMode === 'import_as_new') {
        targetId = generateId('rec');
        recipeIdRemap.set(r.id, targetId);
        remappedIdCount += 1;
      }

      // Collect image IDs referenced by this recipe
      const refImageIds = Array.from(
        new Set([
          ...(r.coverImageId ? [r.coverImageId] : []),
          ...r.imageIds,
          ...r.steps.map((s) => s.imageId).filter((id): id is string => Boolean(id)),
        ])
      );

      for (const imgId of refImageIds) {
        if (
          (hasConflict && options.conflictMode === 'import_as_new') ||
          (existingImageMap.has(imgId) && options.conflictMode === 'import_as_new')
        ) {
          if (!imageIdRemap.has(imgId)) {
            imageIdRemap.set(imgId, generateId('img'));
            remappedIdCount += 1;
          }
        }
      }

      const mapImg = (id: string | null): string | null =>
        id ? imageIdRemap.get(id) ?? id : null;

      const updatedRecipe: Recipe = {
        ...r,
        id: targetId,
        coverImageId: mapImg(r.coverImageId),
        imageIds: r.imageIds.map((id) => imageIdRemap.get(id) ?? id),
        steps: r.steps.map((s) => ({
          ...s,
          imageId: mapImg(s.imageId),
        })),
      };
      existingRecipeMap.set(updatedRecipe.id, updatedRecipe);
    }

    for (const img of staged.images) {
      const wasRemapped = imageIdRemap.has(img.id);
      if (wasRemapped) {
        const newImgId = imageIdRemap.get(img.id)!;
        const newRecipeId = recipeIdRemap.get(img.recipeId) ?? img.recipeId;
        existingImageMap.set(newImgId, {
          ...img,
          id: newImgId,
          recipeId: newRecipeId,
        });
        continue;
      }

      if (img.recipeId && skippedRecipeIds.has(img.recipeId)) {
        continue;
      }

      const hasConflict = existingImageMap.has(img.id);
      if (hasConflict && options.conflictMode === 'keep_existing') {
        continue;
      }

      existingImageMap.set(img.id, {
        ...img,
        recipeId: recipeIdRemap.get(img.recipeId) ?? img.recipeId,
      });
    }
  }

  // 3. Drafts
  if (groups.drafts) {
    for (const d of staged.drafts) {
      const hasConflict = existingDraftMap.has(d.id);
      if (hasConflict && options.conflictMode === 'keep_existing') {
        continue;
      }
      const nextDraftId =
        hasConflict && options.conflictMode === 'import_as_new' ? generateId('draft') : d.id;
      if (nextDraftId !== d.id) remappedIdCount += 1;

      const mappedRecipeId = d.recipeId ? recipeIdRemap.get(d.recipeId) ?? d.recipeId : null;
      existingDraftMap.set(nextDraftId, {
        ...d,
        id: nextDraftId,
        recipeId: mappedRecipeId,
        data: {
          ...d.data,
          coverImageId: d.data.coverImageId
            ? imageIdRemap.get(d.data.coverImageId) ?? d.data.coverImageId
            : null,
          imageIds: (d.data.imageIds || []).map((id) => imageIdRemap.get(id) ?? id),
          steps: (d.data.steps || []).map((s) => ({
            ...s,
            imageId: s.imageId ? imageIdRemap.get(s.imageId) ?? s.imageId : null,
          })),
        },
      });
    }
  }

  // 4. Shopping Lists & Items
  if (groups.shoppingLists) {
    const skippedListIds = new Set<string>();
    for (const list of staged.shoppingLists) {
      const hasConflict = existingListMap.has(list.id);
      if (hasConflict && options.conflictMode === 'keep_existing') {
        skippedListIds.add(list.id);
        continue;
      }
      let nextListId = list.id;
      if (hasConflict && options.conflictMode === 'import_as_new') {
        nextListId = generateId('slist');
        listIdRemap.set(list.id, nextListId);
        remappedIdCount += 1;
      }
      existingListMap.set(nextListId, { ...list, id: nextListId });
    }

    for (const item of staged.shoppingListItems) {
      if (skippedListIds.has(item.listId)) continue;
      const targetListId = listIdRemap.get(item.listId) ?? item.listId;
      const hasItemConflict = existingItemMap.has(item.id);
      if (hasItemConflict && options.conflictMode === 'keep_existing' && !listIdRemap.has(item.listId)) {
        continue;
      }
      const nextItemId =
        hasItemConflict || listIdRemap.has(item.listId) ? generateId('sitem') : item.id;
      if (nextItemId !== item.id) remappedIdCount += 1;

      const remapRec = (rid: string | null) => (rid ? recipeIdRemap.get(rid) ?? rid : null);
      existingItemMap.set(nextItemId, {
        ...item,
        id: nextItemId,
        listId: targetListId,
        recipeId: remapRec(item.recipeId),
        sourceRecipeIds: item.sourceRecipeIds?.map((rid) => recipeIdRemap.get(rid) ?? rid),
        sourceDetails: item.sourceDetails?.map((det) => ({
          ...det,
          recipeId: recipeIdRemap.get(det.recipeId) ?? det.recipeId,
        })),
      });
    }
  }

  // 5. Settings
  const nextSettings =
    groups.settings && staged.settings ? staged.settings : existing.settings;

  return {
    nextRecipes: Array.from(existingRecipeMap.values()),
    nextImages: Array.from(existingImageMap.values()),
    nextDrafts: Array.from(existingDraftMap.values()),
    nextCategories: Array.from(existingCatMap.values()),
    nextLists: Array.from(existingListMap.values()),
    nextItems: Array.from(existingItemMap.values()),
    nextSettings,
    remappedIdCount,
  };
}

export const zipBackupService = {
  async exportFullBackupZip(onProgress?: ProgressCallback): Promise<{
    blob: Blob;
    fileName: string;
    metadata: BackupMetadata;
  }> {
    onProgress?.({ stage: 'reading', message: 'Đang đọc toàn bộ dữ liệu IndexedDB...' });
    const snapshot = await readLocalDatabaseSnapshot();
    const { zipBytes, manifest, fileName } = await buildBackupZipFromSnapshot(
      snapshot,
      onProgress
    );

    const copiedBuffer = zipBytes.buffer.slice(
      zipBytes.byteOffset,
      zipBytes.byteOffset + zipBytes.byteLength
    ) as ArrayBuffer;
    const blob = new Blob([copiedBuffer], { type: 'application/zip' });
    const manifestChecksum = await computeSha256Hex(encodeUtf8(JSON.stringify(manifest)));

    const metadata: BackupMetadata = {
      id: 'last_backup',
      timestamp: manifest.exportedAt,
      fileName,
      recipeCount: manifest.counts.recipes,
      imageCount: manifest.counts.images,
      shoppingListCount: manifest.counts.shoppingLists,
      draftCount: manifest.counts.drafts,
      byteSize: blob.size,
      manifestChecksum,
    };

    await backupMetadataRepository.saveLastBackup(metadata);
    return { blob, fileName, metadata };
  },

  triggerZipDownload(blob: Blob, fileName: string): void {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    window.setTimeout(() => {
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
    }, 10_000);
  },

  async validateBackupFile(
    file: File,
    onProgress?: ProgressCallback
  ): Promise<BackupValidationResult> {
    const snapshot = await readLocalDatabaseSnapshot();
    return parseAndValidateBackupZip(file, snapshot, onProgress);
  },

  /**
   * Commits a validated StagedBackupData inside ONE atomic IndexedDB transaction.
   * Any write failure triggers IndexedDB's native transaction rollback so existing data is never lost.
   */
  async commitRestore(
    staged: StagedBackupData,
    options: RestorePlanOptions,
    onProgress?: ProgressCallback
  ): Promise<RestoreExecutionResult> {
    onProgress?.({ stage: 'committing', message: 'Đang ghi dữ liệu vào IndexedDB an toàn...' });

    const existing = await readLocalDatabaseSnapshot();
    let targetRecipes: Recipe[];
    let targetImages: RecipeImage[];
    let targetDrafts: Draft[];
    let targetCategories: SubCategory[];
    let targetLists: ShoppingList[];
    let targetItems: ShoppingListItem[];
    let targetSettings: AppSettings | null;
    let remappedIdCount = 0;

    if (options.strategy === 'replace') {
      targetRecipes = staged.recipes;
      targetImages = staged.images;
      targetDrafts = staged.drafts;
      targetCategories =
        staged.categories.length > 0 ? staged.categories : existing.categories;
      targetLists = staged.shoppingLists;
      targetItems = staged.shoppingListItems;
      targetSettings = staged.settings || existing.settings;
    } else {
      const plan = buildMergeRestorePlan(staged, existing, options);
      targetRecipes = plan.nextRecipes;
      targetImages = plan.nextImages;
      targetDrafts = plan.nextDrafts;
      targetCategories = plan.nextCategories;
      targetLists = plan.nextLists;
      targetItems = plan.nextItems;
      targetSettings = plan.nextSettings;
      remappedIdCount = plan.remappedIdCount;
    }

    await runWriteTransaction(
      [
        STORES.RECIPES,
        STORES.RECIPE_IMAGES,
        STORES.DRAFTS,
        STORES.CATEGORIES,
        STORES.SHOPPING_LISTS,
        STORES.SHOPPING_LIST_ITEMS,
        STORES.SETTINGS,
      ],
      (tx) => {
        const storesToWrite = [
          { name: STORES.RECIPES, items: targetRecipes },
          { name: STORES.RECIPE_IMAGES, items: targetImages },
          { name: STORES.DRAFTS, items: targetDrafts },
          { name: STORES.CATEGORIES, items: targetCategories },
          { name: STORES.SHOPPING_LISTS, items: targetLists },
          { name: STORES.SHOPPING_LIST_ITEMS, items: targetItems },
        ] as const;

        for (const entry of storesToWrite) {
          const store = tx.objectStore(entry.name);
          store.clear();
          for (const rec of entry.items) {
            store.put(rec);
          }
        }

        if (targetSettings) {
          tx.objectStore(STORES.SETTINGS).put(targetSettings);
        }
      }
    );

    // Post-restore verification
    onProgress?.({ stage: 'verifying', message: 'Đang kiểm tra toàn vẹn sau khôi phục...' });
    const postSnapshot = await readLocalDatabaseSnapshot();
    const integrity = analyzeDataIntegrity({
      recipes: postSnapshot.recipes,
      images: postSnapshot.images,
      drafts: postSnapshot.drafts,
      categories: postSnapshot.categories,
    });

    const warnings = integrity.missingImageReferences.map(
      (m) => `Thiếu ảnh "${m.imageId}" cho công thức "${m.recipeName}".`
    );

    onProgress?.({ stage: 'completed', message: 'Khôi phục dữ liệu hoàn tất.' });

    return {
      strategy: options.strategy,
      counts: {
        recipes: postSnapshot.recipes.length,
        images: postSnapshot.images.length,
        drafts: postSnapshot.drafts.length,
        categories: postSnapshot.categories.length,
        shoppingLists: postSnapshot.shoppingLists.length,
        shoppingListItems: postSnapshot.shoppingListItems.length,
      },
      remappedIdCount,
      verificationPassed: integrity.missingImageReferences.length === 0,
      verificationWarnings: warnings,
    };
  },
};
