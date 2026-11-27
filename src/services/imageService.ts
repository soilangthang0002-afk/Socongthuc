import { normalizeIndexedDbError } from '../db/indexedDb';
import { imageRepository } from '../repositories/imageRepository';
import {
  ImageAttributionMetadata,
  ImageRole,
  ImageSourceType,
  RecipeImage,
} from '../types/recipe';
import { generateId } from '../utils/id';
import { isValidImageMagicBytes } from './backup/zipBackupService';

export const MAX_IMAGE_INPUT_BYTES = 25 * 1024 * 1024; // 25 MB
export const COMPRESS_THRESHOLD_BYTES = 1.5 * 1024 * 1024; // 1.5 MB
export const MAX_IMAGE_DIMENSION = 1920;
export const MAX_IMAGES_PER_RECIPE = 20;

const SUPPORTED_MIME_PREFIXES = [
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
  'image/heic',
  'image/heif',
];

export interface ImageValidationError {
  fileName: string;
  reason: string;
}

export interface ImageDecodeResult {
  width: number;
  height: number;
  image?: HTMLImageElement;
}

export interface ImageStorageDependencies {
  saveImage?: (image: RecipeImage) => Promise<RecipeImage>;
  getImage?: (id: string) => Promise<RecipeImage | undefined>;
  deleteImage?: (id: string) => Promise<void>;
  decodeImage?: (blob: Blob) => Promise<ImageDecodeResult>;
  compressImage?: (
    blob: Blob,
    mimeType: string,
    fileName: string,
    width: number,
    height: number,
    imageEl?: HTMLImageElement
  ) => Promise<{ blob: Blob; mimeType: string; width: number; height: number }>;
}

export function isAcceptedImageFile(file: File): boolean {
  const type = file.type.toLowerCase();
  if (type) {
    if (SUPPORTED_MIME_PREFIXES.includes(type)) return true;
    // Reject explicitly non-image or unsupported image types such as image/svg+xml or application/pdf
    if (!type.startsWith('image/') || type.includes('svg')) return false;
  }
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  return ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'heic', 'heif'].includes(ext);
}

/**
 * Copies any File/Blob payload into an independent in-memory Blob via ArrayBuffer
 * so the stored image in IndexedDB never depends on the external Photos/Files handle.
 */
export async function materializeStandaloneBlob(
  source: Blob,
  mimeType: string
): Promise<Blob> {
  const buffer = await source.arrayBuffer();
  if (buffer.byteLength === 0) {
    throw new Error('Dữ liệu ảnh bị rỗng sau khi đọc.');
  }
  const safeType = (mimeType || source.type || 'image/jpeg').split(';')[0].trim() || 'image/jpeg';
  return new Blob([buffer], { type: safeType });
}

async function verifyImageBytesLookValid(blob: Blob, fileName: string, mimeType: string): Promise<void> {
  const headerSlice = blob.slice(0, Math.min(24, blob.size));
  const buffer = await headerSlice.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const magic = isValidImageMagicBytes(bytes);
  if (magic.valid) {
    return;
  }
  const lowerMime = mimeType.toLowerCase();
  const isHeic =
    lowerMime.includes('heic') ||
    lowerMime.includes('heif') ||
    /\.(heic|heif)$/i.test(fileName);
  if (isHeic) {
    // Allow Safari/device decoder step to verify HEIC/HEIF variants whose ftyp brand sits at offset 4
    return;
  }
  throw new Error('Nội dung tệp không phải dữ liệu ảnh hợp lệ (JPG, PNG, WebP, GIF, AVIF, HEIC).');
}

async function decodeImageDimensions(blob: Blob): Promise<ImageDecodeResult> {
  if (typeof Image === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error('Trình duyệt hiện tại không hỗ trợ giải mã ảnh.');
  }
  const tempUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Trình duyệt không giải mã được định dạng ảnh này.'));
      el.src = tempUrl;
    });
    return {
      width: img.naturalWidth || 0,
      height: img.naturalHeight || 0,
      image: img,
    };
  } finally {
    URL.revokeObjectURL(tempUrl);
  }
}

async function maybeCompressBlob(
  blob: Blob,
  mimeType: string,
  fileName: string,
  width: number,
  height: number,
  imageEl?: HTMLImageElement
): Promise<{ blob: Blob; mimeType: string; width: number; height: number }> {
  const lowerMime = mimeType.toLowerCase();
  const isHeic =
    lowerMime.includes('heic') ||
    lowerMime.includes('heif') ||
    /\.(heic|heif)$/i.test(fileName);

  const needsResize = width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION;
  const needsSizeCompress = blob.size > COMPRESS_THRESHOLD_BYTES;

  // Keep original bytes intact (as a fresh standalone Blob) when already small and within dimensions
  if (!isHeic && !needsResize && !needsSizeCompress) {
    const standalone = await materializeStandaloneBlob(blob, mimeType || 'image/jpeg');
    return {
      blob: standalone,
      mimeType: standalone.type || 'image/jpeg',
      width,
      height,
    };
  }

  if (!imageEl || typeof document === 'undefined') {
    const standalone = await materializeStandaloneBlob(blob, mimeType || 'image/jpeg');
    return { blob: standalone, mimeType: standalone.type || 'image/jpeg', width, height };
  }

  let targetW = width;
  let targetH = height;
  if (needsResize && width > 0 && height > 0) {
    const ratio = Math.min(MAX_IMAGE_DIMENSION / width, MAX_IMAGE_DIMENSION / height);
    targetW = Math.round(width * ratio);
    targetH = Math.round(height * ratio);
  }

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    const standalone = await materializeStandaloneBlob(blob, mimeType || 'image/jpeg');
    return { blob: standalone, mimeType: standalone.type || 'image/jpeg', width, height };
  }

  const outputType = lowerMime === 'image/png' && !needsSizeCompress ? 'image/png' : 'image/jpeg';
  const qualityLevels = outputType === 'image/jpeg' ? [0.85, 0.74, 0.62] : [0.9];
  let bestBlob: Blob | null = null;
  let bestW = targetW;
  let bestH = targetH;

  for (const quality of qualityLevels) {
    canvas.width = bestW;
    canvas.height = bestH;
    ctx.drawImage(imageEl, 0, 0, bestW, bestH);
    const candidate = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, outputType, quality)
    );
    if (!candidate) continue;
    bestBlob = candidate;
    if (candidate.size <= COMPRESS_THRESHOLD_BYTES) {
      break;
    }
    if (bestW > 1280 || bestH > 1280) {
      const shrink = Math.min(1280 / bestW, 1280 / bestH);
      bestW = Math.max(1, Math.round(bestW * shrink));
      bestH = Math.max(1, Math.round(bestH * shrink));
    }
  }

  if (!bestBlob || (!isHeic && bestBlob.size >= blob.size && !needsResize)) {
    const standalone = await materializeStandaloneBlob(blob, mimeType || 'image/jpeg');
    return { blob: standalone, mimeType: standalone.type || 'image/jpeg', width, height };
  }

  return {
    blob: bestBlob,
    mimeType: outputType,
    width: bestW,
    height: bestH,
  };
}

async function persistAndVerifyImageRecord(
  record: RecipeImage,
  deps?: ImageStorageDependencies
): Promise<RecipeImage> {
  const saveFn = deps?.saveImage ?? ((img: RecipeImage) => imageRepository.save(img));
  const getFn = deps?.getImage ?? ((id: string) => imageRepository.getById(id));
  const deleteFn = deps?.deleteImage ?? ((id: string) => imageRepository.delete(id));

  try {
    await saveFn(record);
  } catch (err) {
    throw normalizeIndexedDbError(err);
  }

  let readBack: RecipeImage | undefined;
  try {
    readBack = await getFn(record.id);
  } catch (err) {
    try {
      await deleteFn(record.id);
    } catch {
      // ignore cleanup errors
    }
    throw normalizeIndexedDbError(err);
  }

  if (
    !readBack ||
    !(readBack.blob instanceof Blob) ||
    readBack.blob.size === 0 ||
    readBack.blob.size !== record.blob.size
  ) {
    try {
      await deleteFn(record.id);
    } catch {
      // ignore cleanup errors
    }
    throw new Error(
      'Không thể xác nhận ảnh đã được lưu và đọc lại từ bộ nhớ thiết bị (IndexedDB).'
    );
  }

  // Confirm stored Blob payload is actually readable from IndexedDB
  try {
    const probe = await readBack.blob.slice(0, Math.min(8, readBack.blob.size)).arrayBuffer();
    if (probe.byteLength === 0) {
      throw new Error('empty');
    }
  } catch {
    try {
      await deleteFn(record.id);
    } catch {
      // ignore cleanup errors
    }
    throw new Error(
      'Dữ liệu ảnh trong IndexedDB không thể đọc lại sau khi ghi. Vui lòng thử chọn lại ảnh.'
    );
  }

  return readBack;
}

export const imageService = {
  async processAndStoreImages(
    files: File[],
    recipeId: string,
    role: ImageRole,
    existingCount: number,
    deps?: ImageStorageDependencies
  ): Promise<{ saved: RecipeImage[]; errors: ImageValidationError[] }> {
    const saved: RecipeImage[] = [];
    const errors: ImageValidationError[] = [];
    const decodeFn = deps?.decodeImage ?? decodeImageDimensions;
    const compressFn = deps?.compressImage ?? maybeCompressBlob;

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (existingCount + saved.length >= MAX_IMAGES_PER_RECIPE) {
        errors.push({
          fileName: file.name,
          reason: `Đã đạt giới hạn tối đa ${MAX_IMAGES_PER_RECIPE} ảnh cho mỗi công thức.`,
        });
        continue;
      }

      if (!isAcceptedImageFile(file)) {
        errors.push({
          fileName: file.name,
          reason: 'Định dạng tệp không được hỗ trợ (chỉ hỗ trợ JPG, PNG, WebP, GIF, AVIF, HEIC/HEIF).',
        });
        continue;
      }

      if (file.size === 0) {
        errors.push({
          fileName: file.name,
          reason: 'Tệp ảnh bị rỗng, không có dữ liệu để lưu.',
        });
        continue;
      }

      if (file.size > MAX_IMAGE_INPUT_BYTES) {
        errors.push({
          fileName: file.name,
          reason: 'Kích thước ảnh vượt quá 25 MB.',
        });
        continue;
      }

      let finalBlob: Blob;
      let finalMime = file.type || 'image/jpeg';
      let width = 0;
      let height = 0;

      try {
        await verifyImageBytesLookValid(file, file.name, finalMime);
        const decoded = await decodeFn(file);
        width = decoded.width;
        height = decoded.height;
        const processed = await compressFn(
          file,
          finalMime,
          file.name,
          width,
          height,
          decoded.image
        );
        finalBlob = processed.blob;
        finalMime = processed.mimeType;
        width = processed.width;
        height = processed.height;
      } catch (err) {
        const isHeic =
          file.type.toLowerCase().includes('heic') ||
          file.type.toLowerCase().includes('heif') ||
          /\.(heic|heif)$/i.test(file.name);
        if (isHeic) {
          errors.push({
            fileName: file.name,
            reason:
              'Trình duyệt hiện tại không giải mã trực tiếp ảnh HEIC/HEIF. Vui lòng chụp/chọn định dạng JPG hoặc mở trên Safari iPhone.',
          });
          continue;
        }
        errors.push({
          fileName: file.name,
          reason:
            err instanceof Error && err.message
              ? err.message
              : 'Không thể đọc dữ liệu ảnh. Tệp có thể bị hỏng.',
        });
        continue;
      }

      const imageRecord: RecipeImage = {
        id: generateId('img'),
        recipeId,
        blob: finalBlob,
        mimeType: finalMime,
        fileName: file.name,
        size: finalBlob.size,
        width,
        height,
        role,
        order: existingCount + saved.length,
        sourceType: 'user_upload',
        sourceUrl: null,
        createdAt: new Date().toISOString(),
      };

      try {
        const verifiedRecord = await persistAndVerifyImageRecord(imageRecord, deps);
        saved.push(verifiedRecord);
      } catch (err) {
        errors.push({
          fileName: file.name,
          reason:
            err instanceof Error && err.message
              ? err.message
              : 'Không thể lưu ảnh vào bộ nhớ thiết bị (IndexedDB).',
        });
      }
    }

    return { saved, errors };
  },

  async storeExternalImageBlob(
    blob: Blob,
    options: {
      recipeId: string;
      role: ImageRole;
      order: number;
      fileName: string;
      sourceUrl: string;
      sourceType?: ImageSourceType;
      attribution?: ImageAttributionMetadata | null;
    },
    deps?: ImageStorageDependencies
  ): Promise<RecipeImage> {
    if (blob.size === 0) {
      throw new Error('Ảnh tải về bị rỗng.');
    }
    if (blob.size > MAX_IMAGE_INPUT_BYTES) {
      throw new Error('Kích thước ảnh tải về vượt quá giới hạn lưu trữ.');
    }

    const mime = blob.type.split(';')[0].trim() || 'image/jpeg';
    if (!SUPPORTED_MIME_PREFIXES.includes(mime.toLowerCase())) {
      throw new Error('Định dạng ảnh tải về không được hỗ trợ.');
    }

    const decodeFn = deps?.decodeImage ?? decodeImageDimensions;
    const compressFn = deps?.compressImage ?? maybeCompressBlob;

    await verifyImageBytesLookValid(blob, options.fileName, mime);
    const decoded = await decodeFn(blob);
    const processed = await compressFn(
      blob,
      mime,
      options.fileName,
      decoded.width,
      decoded.height,
      decoded.image
    );

    const imageRecord: RecipeImage = {
      id: generateId('img'),
      recipeId: options.recipeId,
      blob: processed.blob,
      mimeType: processed.mimeType,
      fileName: options.fileName,
      size: processed.blob.size,
      width: processed.width,
      height: processed.height,
      role: options.role,
      order: options.order,
      sourceType: options.sourceType || 'external_import',
      sourceUrl: options.sourceUrl,
      ...(options.attribution ? { attribution: options.attribution } : {}),
      createdAt: new Date().toISOString(),
    };

    return persistAndVerifyImageRecord(imageRecord, deps);
  },

  async deleteImageIfUnused(
    imageId: string,
    remainingImageIds: string[],
    stepImageIds: Array<string | null>
  ): Promise<boolean> {
    const stillUsedInGallery = remainingImageIds.includes(imageId);
    const stillUsedInStep = stepImageIds.includes(imageId);
    if (stillUsedInGallery || stillUsedInStep) {
      return false;
    }
    await imageRepository.delete(imageId);
    return true;
  },
};
