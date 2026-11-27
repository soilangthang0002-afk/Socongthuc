/// <reference types="node" />
import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_SUBCATEGORIES } from '../src/data/defaultCategories.ts';
import { DB_VERSION, STORES } from '../src/db/indexedDb.ts';
import {
  buildBackupZipFromSnapshot,
  LocalDatabaseSnapshot,
  parseAndValidateBackupZip,
} from '../src/services/backup/zipBackupService.ts';
import { createEmptyRecipeFormData } from '../src/services/draftService.ts';
import {
  COMPRESS_THRESHOLD_BYTES,
  imageService,
  isAcceptedImageFile,
  MAX_IMAGE_INPUT_BYTES,
  materializeStandaloneBlob,
} from '../src/services/imageService.ts';
import {
  ImageAttributionMetadata,
  Recipe,
  RecipeImage,
  SCHEMA_VERSION,
} from '../src/types/recipe.ts';
import {
  buildGoogleImagesSearchUrl,
  isLikelyIosDevice,
  tryOpenPhotosApp,
} from '../src/utils/photosAppLauncher.ts';

function makeValidJpegBytes(extraPadding = 0): Uint8Array<ArrayBuffer> {
  const header = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01];
  const buf = new ArrayBuffer(header.length + extraPadding);
  const view = new Uint8Array(buf);
  view.set(header, 0);
  for (let i = header.length; i < view.length; i++) {
    view[i] = i % 251;
  }
  return view;
}

function makeFakeMemoryIdb() {
  const store = new Map<string, RecipeImage>();
  return {
    store,
    deps: {
      saveImage: async (img: RecipeImage) => {
        // Clone record metadata + Blob payload separately just like IndexedDB structured clone
        const bytes = new Uint8Array(await img.blob.arrayBuffer());
        const clonedBlob = new Blob([bytes.buffer], { type: img.blob.type });
        const cloned: RecipeImage = {
          ...img,
          blob: clonedBlob,
        };
        store.set(img.id, cloned);
        return cloned;
      },
      getImage: async (id: string) => store.get(id),
      deleteImage: async (id: string) => {
        store.delete(id);
      },
      decodeImage: async () => ({ width: 1200, height: 900 }),
    },
  };
}

test('Google Images search URL builder and iOS Photos launcher handle keywords and non-iOS fallback safely', () => {
  assert.equal(
    buildGoogleImagesSearchUrl('  Phở   bò Hà Nội '),
    'https://www.google.com/search?tbm=isch&q=Ph%E1%BB%9F%20b%C3%B2%20H%C3%A0%20N%E1%BB%99i'
  );
  assert.equal(buildGoogleImagesSearchUrl('   '), null);

  assert.equal(
    isLikelyIosDevice(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15',
      'iPhone',
      5
    ),
    true
  );
  assert.equal(isLikelyIosDevice('Mozilla/5.0 Macintosh', 'MacIntel', 5), true);
  assert.equal(isLikelyIosDevice('Mozilla/5.0 Linux Android 14', 'Linux', 5), false);

  let manualGuideCalled = false;
  const openRes = tryOpenPhotosApp({
    onNeedManualGuide: () => {
      manualGuideCalled = true;
    },
  });
  assert.equal(openRes.attempted, false);
  assert.equal(openRes.needsManualGuide, true);
  assert.equal(manualGuideCalled, true);
});

test('Selecting photo from Photos stores independent standalone Blob in IndexedDB, readable after close, offline, and after original deletion', async () => {
  assert.equal(DB_VERSION, 1);
  assert.equal(SCHEMA_VERSION, 1);
  assert.ok(STORES.RECIPE_IMAGES);

  const idb = makeFakeMemoryIdb();
  const originalBytes = makeValidJpegBytes(512);
  let photosFile: File | null = new File([originalBytes], 'pho-from-photos.jpg', {
    type: 'image/jpeg',
  });

  // Simulate offline mode as well
  const { saved, errors } = await imageService.processAndStoreImages(
    [photosFile],
    'rec_pho_1',
    'cover',
    0,
    idb.deps
  );

  assert.equal(errors.length, 0);
  assert.equal(saved.length, 1);

  const savedRecord = saved[0];
  // Stored Blob must be a standalone copy, NOT a reference to the OS File handle
  assert.equal(savedRecord.blob instanceof Blob, true);
  assert.equal(savedRecord.blob instanceof File, false);
  assert.notEqual(savedRecord.blob, photosFile);
  assert.equal(savedRecord.sourceType, 'user_upload');

  // Simulate user deleting the original photo in Photos and clearing reference
  photosFile = null;
  originalBytes.fill(0);

  // Simulate reopening app & reading offline from IndexedDB
  const reopenedRecord = await idb.deps.getImage(savedRecord.id);
  assert.ok(reopenedRecord);
  const persistedBytes = new Uint8Array(await reopenedRecord.blob.arrayBuffer());
  assert.equal(persistedBytes[0], 0xff);
  assert.equal(persistedBytes[1], 0xd8);
  assert.equal(persistedBytes[2], 0xff);
  assert.equal(persistedBytes.byteLength, 12 + 512);

  // Also verify materializeStandaloneBlob rejects empty payload
  await assert.rejects(
    () => materializeStandaloneBlob(new Blob([]), 'image/jpeg'),
    /rỗng/i
  );
});

test('Large valid image triggers compression path; oversized (>25MB), corrupted, empty, and unsupported files are rejected without saving', async () => {
  const idb = makeFakeMemoryIdb();

  // 1. Large valid image (> 1.5 MB) invokes compressImage and stores compressed size
  const largeBuffer = makeValidJpegBytes(COMPRESS_THRESHOLD_BYTES + 100_000);
  const largeValidFile = new File([largeBuffer], 'large-photo.jpg', { type: 'image/jpeg' });
  let compressCalled = false;

  const largeRes = await imageService.processAndStoreImages(
    [largeValidFile],
    'rec_large',
    'cover',
    0,
    {
      ...idb.deps,
      decodeImage: async () => ({ width: 3200, height: 2400 }),
      compressImage: async () => {
        compressCalled = true;
        const compressed = new Blob([makeValidJpegBytes(4096)], { type: 'image/jpeg' });
        return { blob: compressed, mimeType: 'image/jpeg', width: 1920, height: 1440 };
      },
    }
  );
  assert.equal(compressCalled, true);
  assert.equal(largeRes.errors.length, 0);
  assert.equal(largeRes.saved.length, 1);
  assert.equal(largeRes.saved[0].width, 1920);
  assert.ok(largeRes.saved[0].size < COMPRESS_THRESHOLD_BYTES);

  // 2. Oversized > 25 MB rejected cleanly
  const tooBigBlob = new Blob([new ArrayBuffer(MAX_IMAGE_INPUT_BYTES + 1)], {
    type: 'image/jpeg',
  });
  const tooBigFile = new File([tooBigBlob], 'huge-raw.jpg', { type: 'image/jpeg' });
  const tooBigRes = await imageService.processAndStoreImages([tooBigFile], 'rec_1', 'cover', 0, idb.deps);
  assert.equal(tooBigRes.saved.length, 0);
  assert.equal(tooBigRes.errors.length, 1);
  assert.match(tooBigRes.errors[0].reason, /25 MB/i);

  // 3. Unsupported format (.svg, .txt, .pdf) rejected cleanly
  assert.equal(isAcceptedImageFile(new File(['<svg/>'], 'icon.svg', { type: 'image/svg+xml' })), false);
  const txtFile = new File(['hello'], 'notes.txt', { type: 'text/plain' });
  const txtRes = await imageService.processAndStoreImages([txtFile], 'rec_1', 'cover', 0, idb.deps);
  assert.equal(txtRes.saved.length, 0);
  assert.equal(txtRes.errors.length, 1);
  assert.match(txtRes.errors[0].reason, /không được hỗ trợ/i);

  // 4. Disguised/corrupted .jpg file rejected by magic-byte validation
  const fakeJpg = new File(['<html>not a jpeg</html>'], 'broken.jpg', { type: 'image/jpeg' });
  const fakeRes = await imageService.processAndStoreImages([fakeJpg], 'rec_1', 'cover', 0, idb.deps);
  assert.equal(fakeRes.saved.length, 0);
  assert.equal(fakeRes.errors.length, 1);
  assert.match(fakeRes.errors[0].reason, /không phải dữ liệu ảnh hợp lệ/i);

  // 5. Empty 0-byte image rejected cleanly
  const emptyJpg = new File([], 'empty.jpg', { type: 'image/jpeg' });
  const emptyRes = await imageService.processAndStoreImages([emptyJpg], 'rec_1', 'cover', 0, idb.deps);
  assert.equal(emptyRes.saved.length, 0);
  assert.equal(emptyRes.errors.length, 1);
  assert.match(emptyRes.errors[0].reason, /rỗng/i);
});

test('IndexedDB QuotaExceededError or readback verification failure reports clear error and never claims success', async () => {
  const validPhoto = new File([makeValidJpegBytes(256)], 'bun-cha.jpg', { type: 'image/jpeg' });

  // Case A: IndexedDB full (QuotaExceededError)
  const quotaErr = Object.assign(new Error('Quota exceeded'), { name: 'QuotaExceededError' });
  const fullResult = await imageService.processAndStoreImages(
    [validPhoto],
    'rec_full',
    'cover',
    0,
    {
      decodeImage: async () => ({ width: 800, height: 600 }),
      saveImage: async () => {
        throw quotaErr;
      },
      getImage: async () => undefined,
      deleteImage: async () => {},
    }
  );
  assert.equal(fullResult.saved.length, 0);
  assert.equal(fullResult.errors.length, 1);
  assert.match(fullResult.errors[0].reason, /IndexedDB.*đầy/i);

  // Case B: Write returns without throwing, but readback fails (missing or 0-byte blob) -> must clean up & report error
  let deletedBrokenId: string | null = null;
  const corruptedReadbackResult = await imageService.processAndStoreImages(
    [validPhoto],
    'rec_corrupt_readback',
    'cover',
    0,
    {
      decodeImage: async () => ({ width: 800, height: 600 }),
      saveImage: async (img) => img,
      getImage: async (id) => ({
        id,
        recipeId: 'rec_corrupt_readback',
        blob: new Blob([]), // corrupt 0-byte readback!
        mimeType: 'image/jpeg',
        fileName: 'bun-cha.jpg',
        size: 0,
        width: 800,
        height: 600,
        role: 'cover',
        order: 0,
        sourceType: 'user_upload',
        sourceUrl: null,
        createdAt: new Date().toISOString(),
      }),
      deleteImage: async (id) => {
        deletedBrokenId = id;
      },
    }
  );
  assert.equal(corruptedReadbackResult.saved.length, 0);
  assert.equal(corruptedReadbackResult.errors.length, 1);
  assert.match(corruptedReadbackResult.errors[0].reason, /xác nhận/i);
  assert.ok(deletedBrokenId);
});

test('ZIP backup & restore preserves Photos-saved images alongside Wikimedia metadata and existing recipes', async () => {
  const idb = makeFakeMemoryIdb();
  const photosFile = new File([makeValidJpegBytes(300)], 'photos-copy.jpg', {
    type: 'image/jpeg',
  });
  const { saved, errors } = await imageService.processAndStoreImages(
    [photosFile],
    'rec_photos_1',
    'cover',
    0,
    idb.deps
  );
  assert.equal(errors.length, 0);
  assert.equal(saved.length, 1);

  const wikiAttribution: ImageAttributionMetadata = {
    imageTitle: 'Bún chả Hà Nội',
    author: 'FoodAuthor',
    sourceName: 'Wikimedia Commons',
    descriptionPageUrl: 'https://commons.wikimedia.org/wiki/File:Bun-cha.jpg',
    licenseName: 'CC BY-SA 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0',
    originalImageUrl: 'https://upload.wikimedia.org/wikipedia/commons/1/12/Bun-cha.jpg',
  };

  const now = '2026-11-26T12:00:00.000Z';
  const baseForm = createEmptyRecipeFormData('food', DEFAULT_SUBCATEGORIES);

  const recipeWithPhotosAndWiki: Recipe = {
    ...baseForm,
    id: 'rec_photos_1',
    schemaVersion: SCHEMA_VERSION,
    vietnameseName: 'Bún chả Hà Nội',
    imageIds: [saved[0].id, 'img_wiki_meta'],
    coverImageId: saved[0].id,
    favorite: false,
    status: 'active',
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
  };

  const wikiImage: RecipeImage = {
    id: 'img_wiki_meta',
    recipeId: 'rec_photos_1',
    blob: new Blob([makeValidJpegBytes(128)], { type: 'image/jpeg' }),
    mimeType: 'image/jpeg',
    fileName: 'Bun-cha.jpg',
    size: 12 + 128,
    width: 1000,
    height: 750,
    role: 'gallery',
    order: 1,
    sourceType: 'wikimedia_commons',
    sourceUrl: wikiAttribution.descriptionPageUrl,
    attribution: wikiAttribution,
    createdAt: now,
  };

  const snapshot: LocalDatabaseSnapshot = {
    recipes: [recipeWithPhotosAndWiki],
    images: [saved[0], wikiImage],
    drafts: [],
    categories: DEFAULT_SUBCATEGORIES,
    shoppingLists: [],
    shoppingListItems: [],
    settings: null,
  };

  const { zipBytes } = await buildBackupZipFromSnapshot(snapshot);
  const validation = await parseAndValidateBackupZip(zipBytes, {
    recipes: [],
    images: [],
    drafts: [],
    categories: [],
    shoppingLists: [],
    shoppingListItems: [],
    settings: null,
  });

  assert.equal(validation.valid, true, validation.blockingErrors.join('; '));
  assert.ok(validation.staged);
  assert.equal(validation.staged.images.length, 2);

  const restoredPhotosImg = validation.staged.images.find((i) => i.id === saved[0].id)!;
  assert.equal(restoredPhotosImg.sourceType, 'user_upload');
  assert.equal(restoredPhotosImg.blob.size, saved[0].blob.size);

  const restoredWikiImg = validation.staged.images.find((i) => i.id === 'img_wiki_meta')!;
  assert.equal(restoredWikiImg.sourceType, 'wikimedia_commons');
  assert.deepEqual(restoredWikiImg.attribution, wikiAttribution);
});
