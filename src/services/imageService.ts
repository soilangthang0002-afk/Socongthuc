import { imageRepository } from '../repositories/imageRepository';
import {
  ImageAttributionMetadata,
  ImageRole,
  ImageSourceType,
  RecipeImage,
} from '../types/recipe';
import { generateId } from '../utils/id';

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

export function isAcceptedImageFile(file: File): boolean {
  const type = file.type.toLowerCase();
  if (SUPPORTED_MIME_PREFIXES.includes(type)) return true;
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  return ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'heic', 'heif'].includes(ext);
}

async function decodeImageDimensions(blob: Blob): Promise<{ width: number; height: number; image?: HTMLImageElement }> {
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
  imageEl: HTMLImageElement
): Promise<{ blob: Blob; mimeType: string; width: number; height: number }> {
  const lowerMime = mimeType.toLowerCase();
  const isHeic =
    lowerMime.includes('heic') ||
    lowerMime.includes('heif') ||
    /\.(heic|heif)$/i.test(fileName);

  const needsResize = width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION;
  const needsSizeCompress = blob.size > COMPRESS_THRESHOLD_BYTES;

  // Keep original intact when already small, standard format, and within dimensions
  if (!isHeic && !needsResize && !needsSizeCompress) {
    return {
      blob,
      mimeType: mimeType || 'image/jpeg',
      width,
      height,
    };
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
    return { blob, mimeType: mimeType || 'image/jpeg', width, height };
  }

  ctx.drawImage(imageEl, 0, 0, targetW, targetH);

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

  if (!bestBlob) {
    return { blob, mimeType: mimeType || 'image/jpeg', width, height };
  }

  if (!isHeic && bestBlob.size >= blob.size && !needsResize) {
    return { blob, mimeType: mimeType || 'image/jpeg', width, height };
  }

  return {
    blob: bestBlob,
    mimeType: outputType,
    width: bestW,
    height: bestH,
  };
}

export const imageService = {
  async processAndStoreImages(
    files: File[],
    recipeId: string,
    role: ImageRole,
    existingCount: number
  ): Promise<{ saved: RecipeImage[]; errors: ImageValidationError[] }> {
    const saved: RecipeImage[] = [];
    const errors: ImageValidationError[] = [];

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

      if (file.size > MAX_IMAGE_INPUT_BYTES) {
        errors.push({
          fileName: file.name,
          reason: 'Kích thước ảnh vượt quá 25 MB.',
        });
        continue;
      }

      let finalBlob: Blob = file;
      let finalMime = file.type || 'image/jpeg';
      let width = 0;
      let height = 0;

      try {
        const decoded = await decodeImageDimensions(file);
        width = decoded.width;
        height = decoded.height;
        if (decoded.image) {
          const processed = await maybeCompressBlob(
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
        }
      } catch {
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
          reason: 'Không thể đọc dữ liệu ảnh. Tệp có thể bị hỏng.',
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

      await imageRepository.save(imageRecord);
      saved.push(imageRecord);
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
    }
  ): Promise<RecipeImage> {
    if (blob.size > MAX_IMAGE_INPUT_BYTES) {
      throw new Error('Kích thước ảnh tải về vượt quá giới hạn lưu trữ.');
    }

    const mime = blob.type.split(';')[0].trim() || 'image/jpeg';
    if (!SUPPORTED_MIME_PREFIXES.includes(mime.toLowerCase())) {
      throw new Error('Định dạng ảnh tải về không được hỗ trợ.');
    }

    const decoded = await decodeImageDimensions(blob);
    let finalBlob = blob;
    let finalMime = mime;
    let width = decoded.width;
    let height = decoded.height;

    if (decoded.image) {
      const processed = await maybeCompressBlob(
        blob,
        mime,
        options.fileName,
        width,
        height,
        decoded.image
      );
      finalBlob = processed.blob;
      finalMime = processed.mimeType;
      width = processed.width;
      height = processed.height;
    }

    const imageRecord: RecipeImage = {
      id: generateId('img'),
      recipeId: options.recipeId,
      blob: finalBlob,
      mimeType: finalMime,
      fileName: options.fileName,
      size: finalBlob.size,
      width,
      height,
      role: options.role,
      order: options.order,
      sourceType: options.sourceType || 'external_import',
      sourceUrl: options.sourceUrl,
      ...(options.attribution ? { attribution: options.attribution } : {}),
      createdAt: new Date().toISOString(),
    };

    await imageRepository.save(imageRecord);
    return imageRecord;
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
