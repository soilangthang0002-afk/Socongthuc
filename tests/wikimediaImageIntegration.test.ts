/// <reference types="node" />
import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_SUBCATEGORIES } from '../src/data/defaultCategories.ts';
import { DB_VERSION, STORES } from '../src/db/indexedDb.ts';
import {
  buildBackupZipFromSnapshot,
  buildMergeRestorePlan,
  LocalDatabaseSnapshot,
  parseAndValidateBackupZip,
  sanitizeImageAttribution,
} from '../src/services/backup/zipBackupService.ts';
import {
  buildRelaxedFoodQuery,
  downloadWikimediaImageBlob,
  parseWikimediaPageToCandidate,
  searchWikimediaFoodImages,
  stripHtmlAndDecodeEntities,
  WIKIMEDIA_API_ENDPOINT,
} from '../src/services/import/wikimediaImageService.ts';
import { createEmptyRecipeFormData } from '../src/services/draftService.ts';
import {
  ImageAttributionMetadata,
  Recipe,
  RecipeImage,
  SCHEMA_VERSION,
} from '../src/types/recipe.ts';

function makeValidJpegBuffer(): ArrayBuffer {
  const bytes = new Uint8Array([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
  ]);
  return bytes.buffer;
}

interface MockExtMetadata {
  [key: string]: { value?: string } | undefined;
  LicenseShortName?: { value: string };
  LicenseUrl?: { value: string };
  Artist?: { value: string };
  Credit?: { value: string };
  ObjectName?: { value: string };
  ImageDescription?: { value: string };
  Copyrighted?: { value: string };
}

function makeWikimediaPage(overrides: Record<string, unknown> = {}) {
  const extmetadata: MockExtMetadata = {
    LicenseShortName: { value: 'CC BY-SA 4.0' },
    LicenseUrl: { value: 'https://creativecommons.org/licenses/by-sa/4.0' },
    Artist: { value: '<a href="https://commons.wikimedia.org/wiki/User:PhoChef">PhoChef</a>' },
    ObjectName: { value: 'Phở bò Hà Nội' },
    ImageDescription: { value: '<p>A bowl of Vietnamese beef pho noodle soup</p>' },
    Copyrighted: { value: 'True' },
  };
  return {
    pageid: 12345,
    title: 'File:Pho-bo-Ha-Noi.jpg',
    imageinfo: [
      {
        url: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Pho-bo-Ha-Noi.jpg',
        thumburl:
          'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Pho-bo-Ha-Noi.jpg/1280px-Pho-bo-Ha-Noi.jpg',
        descriptionurl: 'https://commons.wikimedia.org/wiki/File:Pho-bo-Ha-Noi.jpg',
        mime: 'image/jpeg',
        size: 350_000,
        width: 1600,
        height: 1200,
        extmetadata,
      },
    ],
    ...overrides,
  };
}

test('stripHtmlAndDecodeEntities cleanly strips HTML tags and decodes entities without XSS', () => {
  const dirty =
    '<a href="https://example.com" onclick="alert(1)">Nguyễn &amp; Cộng sự</a> &lt;script&gt;alert(1)&lt;/script&gt; &#169; 2026';
  const cleaned = stripHtmlAndDecodeEntities(dirty);
  assert.equal(cleaned, 'Nguyễn & Cộng sự <script>alert(1)</script> © 2026');
  assert.equal(cleaned.includes('<a '), false);
  assert.equal(cleaned.includes('onclick'), false);
});

test('parseWikimediaPageToCandidate enforces strict license and attribution requirements', () => {
  const validPage = makeWikimediaPage();
  const validRes = parseWikimediaPageToCandidate(validPage, ['phở', 'bò']);
  assert.equal(validRes.rejectedForLicense, false);
  assert.ok(validRes.candidate);
  assert.equal(validRes.candidate.attribution.author, 'PhoChef');
  assert.equal(validRes.candidate.attribution.sourceName, 'Wikimedia Commons');
  assert.equal(validRes.candidate.attribution.licenseName, 'CC BY-SA 4.0');
  assert.equal(
    validRes.candidate.attribution.licenseUrl,
    'https://creativecommons.org/licenses/by-sa/4.0'
  );
  assert.equal(
    validRes.candidate.attribution.descriptionPageUrl,
    'https://commons.wikimedia.org/wiki/File:Pho-bo-Ha-Noi.jpg'
  );

  // Missing licenseUrl -> must reject, never guess
  const missingUrl = makeWikimediaPage();
  delete missingUrl.imageinfo[0].extmetadata.LicenseUrl;
  const resMissingUrl = parseWikimediaPageToCandidate(missingUrl, ['pho']);
  assert.equal(resMissingUrl.candidate, null);
  assert.equal(resMissingUrl.rejectedForLicense, true);

  // Missing artist and credit -> must reject
  const missingAuthor = makeWikimediaPage();
  delete missingAuthor.imageinfo[0].extmetadata.Artist;
  const resMissingAuthor = parseWikimediaPageToCandidate(missingAuthor, ['pho']);
  assert.equal(resMissingAuthor.candidate, null);
  assert.equal(resMissingAuthor.rejectedForLicense, true);

  // Non-commercial / Fair use / All rights reserved -> must reject
  for (const badLicense of ['CC BY-NC 4.0', 'CC BY-NC-ND 3.0', 'Fair use', 'All rights reserved']) {
    const restricted = makeWikimediaPage();
    restricted.imageinfo[0].extmetadata.LicenseShortName = { value: badLicense };
    const res = parseWikimediaPageToCandidate(restricted, ['pho']);
    assert.equal(res.candidate, null, `Expected rejection for license "${badLicense}"`);
    assert.equal(res.rejectedForLicense, true);
  }
});

test('searchWikimediaFoodImages supports Vietnamese, Czech (with relaxed fallback), and English queries without API keys', async () => {
  assert.equal(buildRelaxedFoodQuery('Česká gulášová polévka'), 'gulášová polévka');

  const requestedSearches: string[] = [];
  const mockFetch: typeof fetch = async (input) => {
    const url = new URL(String(input));
    assert.equal(`${url.origin}${url.pathname}`, WIKIMEDIA_API_ENDPOINT);
    assert.equal(url.searchParams.get('origin'), '*');
    assert.equal(url.searchParams.get('action'), 'query');
    assert.equal(url.searchParams.get('generator'), 'search');
    const gsr = url.searchParams.get('gsrsearch') || '';
    requestedSearches.push(gsr);

    if (gsr.includes('Česká gulášová polévka')) {
      return new Response(JSON.stringify({ query: { pages: {} } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (gsr.includes('gulášová polévka')) {
      const czechPage = makeWikimediaPage({
        pageid: 9991,
        title: 'File:Gulasova-polevka.jpg',
        imageinfo: [
          {
            url: 'https://upload.wikimedia.org/wikipedia/commons/b/b2/Gulasova-polevka.jpg',
            thumburl:
              'https://upload.wikimedia.org/wikipedia/commons/thumb/b/b2/Gulasova-polevka.jpg/1280px-Gulasova-polevka.jpg',
            descriptionurl: 'https://commons.wikimedia.org/wiki/File:Gulasova-polevka.jpg',
            mime: 'image/jpeg',
            width: 1280,
            height: 960,
            extmetadata: {
              LicenseShortName: { value: 'CC0' },
              LicenseUrl: { value: 'https://creativecommons.org/publicdomain/zero/1.0/' },
              Artist: { value: 'Jan Novák' },
              ObjectName: { value: 'Gulášová polévka' },
            },
          },
        ],
      });
      return new Response(JSON.stringify({ query: { pages: { '9991': czechPage } } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const badLicensePage = makeWikimediaPage({ pageid: 12346, title: 'File:Unknown-license.jpg' });
    delete badLicensePage.imageinfo[0].extmetadata.LicenseShortName;

    return new Response(
      JSON.stringify({
        query: {
          pages: {
            '12345': makeWikimediaPage(),
            '12346': badLicensePage,
          },
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const viRes = await searchWikimediaFoodImages('Phở bò', undefined, { fetchImpl: mockFetch });
  assert.equal(viRes.ok, true);
  assert.equal(viRes.items.length, 1);
  assert.equal(viRes.filteredMissingLicenseCount, 1);
  assert.equal(viRes.items[0].attribution.licenseName, 'CC BY-SA 4.0');

  const csRes = await searchWikimediaFoodImages('Česká gulášová polévka', undefined, {
    fetchImpl: mockFetch,
  });
  assert.equal(csRes.ok, true);
  assert.equal(csRes.items.length, 1);
  assert.equal(csRes.items[0].attribution.imageTitle, 'Gulášová polévka');
  assert.ok(requestedSearches.some((q) => q.includes('Česká gulášová polévka')));
  assert.ok(requestedSearches.some((q) => q === 'filetype:bitmap gulášová polévka'));

  const enRes = await searchWikimediaFoodImages('Vietnamese beef pho', undefined, {
    fetchImpl: mockFetch,
  });
  assert.equal(enRes.ok, true);
  assert.equal(enRes.items.length, 1);
});

test('searchWikimediaFoodImages handles empty queries, HTTP 429, and network failures gracefully', async () => {
  const emptyRes = await searchWikimediaFoodImages('   ');
  assert.equal(emptyRes.ok, false);
  assert.equal(emptyRes.errorCode, 'INVALID_QUERY');

  const rateLimitedRes = await searchWikimediaFoodImages('Bún chả', undefined, {
    fetchImpl: async () => new Response('Too many requests', { status: 429 }),
  });
  assert.equal(rateLimitedRes.ok, false);
  assert.equal(rateLimitedRes.errorCode, 'RATE_LIMITED');

  const netErrRes = await searchWikimediaFoodImages('Bún chả', undefined, {
    fetchImpl: async () => {
      throw new TypeError('Failed to fetch');
    },
  });
  assert.equal(netErrRes.ok, false);
  assert.equal(netErrRes.errorCode, 'NETWORK_ERROR');
});

test('downloadWikimediaImageBlob validates magic bytes and rejects invalid/non-image or unattributed files', async () => {
  const parsed = parseWikimediaPageToCandidate(makeWikimediaPage(), ['phở']);
  assert.ok(parsed.candidate);

  // Valid JPEG magic bytes
  const validDownload = await downloadWikimediaImageBlob(parsed.candidate, undefined, {
    fetchImpl: async () =>
      new Response(makeValidJpegBuffer(), {
        status: 200,
        headers: { 'Content-Type': 'image/jpeg' },
      }),
  });
  assert.equal(validDownload.mimeType, 'image/jpeg');
  assert.equal(validDownload.blob.size, 12);
  assert.equal(validDownload.attribution.author, 'PhoChef');

  // HTML disguise rejected
  await assert.rejects(
    () =>
      downloadWikimediaImageBlob(parsed.candidate!, undefined, {
        fetchImpl: async () =>
          new Response('<html>Not an image</html>', {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          }),
      }),
    /bitmap/i
  );

  // Fake JPEG header with invalid magic bytes rejected
  await assert.rejects(
    () =>
      downloadWikimediaImageBlob(parsed.candidate!, undefined, {
        fetchImpl: async () =>
          new Response(new Uint8Array([0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08]).buffer, {
            status: 200,
            headers: { 'Content-Type': 'image/jpeg' },
          }),
      }),
    /không phải tệp ảnh hợp lệ/i
  );

  // Unattributed candidate rejected before network call
  let calledFetch = false;
  await assert.rejects(
    () =>
      downloadWikimediaImageBlob(
        {
          ...parsed.candidate!,
          licenseEligible: false,
        },
        undefined,
        {
          fetchImpl: async () => {
            calledFetch = true;
            return new Response(makeValidJpegBuffer(), { status: 200 });
          },
        }
      ),
    /giấy phép/i
  );
  assert.equal(calledFetch, false);
});

test('ZIP backup and restore preserve Wikimedia Blob + ImageAttributionMetadata alongside legacy imageless and user-uploaded recipes', async () => {
  assert.equal(DB_VERSION, 1);
  assert.equal(SCHEMA_VERSION, 1);
  assert.ok(STORES.RECIPE_IMAGES);

  // Security check on attribution sanitizer
  assert.equal(
    sanitizeImageAttribution({
      imageTitle: 'Phở bò',
      author: 'Author',
      sourceName: 'Wikimedia Commons',
      descriptionPageUrl: 'javascript:alert(1)',
      licenseName: 'CC0',
      licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      originalImageUrl: 'https://upload.wikimedia.org/test.jpg',
    }),
    null
  );

  const attribution: ImageAttributionMetadata = {
    imageTitle: 'Phở bò Hà Nội',
    author: 'PhoChef',
    sourceName: 'Wikimedia Commons',
    descriptionPageUrl: 'https://commons.wikimedia.org/wiki/File:Pho-bo-Ha-Noi.jpg',
    licenseName: 'CC BY-SA 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0',
    originalImageUrl: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Pho-bo-Ha-Noi.jpg',
  };

  const now = '2026-11-26T10:00:00.000Z';
  const baseForm = createEmptyRecipeFormData('food', DEFAULT_SUBCATEGORIES);

  const recipeWithWikimedia: Recipe = {
    ...baseForm,
    id: 'rec_with_wiki_1',
    schemaVersion: SCHEMA_VERSION,
    vietnameseName: 'Phở bò',
    originalName: 'Vietnamese beef pho',
    imageIds: ['img_wiki_1', 'img_user_legacy'],
    coverImageId: 'img_wiki_1',
    favorite: false,
    status: 'active',
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
  };

  const legacyImagelessRecipe: Recipe = {
    ...baseForm,
    id: 'rec_legacy_no_img',
    schemaVersion: SCHEMA_VERSION,
    vietnameseName: 'Bún chả truyền thống',
    imageIds: [],
    coverImageId: null,
    favorite: true,
    status: 'active',
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
  };

  const wikiBlob = new Blob([makeValidJpegBuffer()], { type: 'image/jpeg' });
  const wikiImageRecord: RecipeImage = {
    id: 'img_wiki_1',
    recipeId: 'rec_with_wiki_1',
    blob: wikiBlob,
    mimeType: 'image/jpeg',
    fileName: 'Pho-bo-Ha-Noi.jpg',
    size: wikiBlob.size,
    width: 1280,
    height: 960,
    role: 'cover',
    order: 0,
    sourceType: 'wikimedia_commons',
    sourceUrl: attribution.descriptionPageUrl,
    attribution,
    createdAt: now,
  };

  const legacyUserUploadRecord: RecipeImage = {
    id: 'img_user_legacy',
    recipeId: 'rec_with_wiki_1',
    blob: wikiBlob,
    mimeType: 'image/jpeg',
    fileName: 'user-photo.jpg',
    size: wikiBlob.size,
    width: 800,
    height: 600,
    role: 'gallery',
    order: 1,
    sourceType: 'user_upload',
    sourceUrl: null,
    createdAt: now,
  };

  const snapshot: LocalDatabaseSnapshot = {
    recipes: [recipeWithWikimedia, legacyImagelessRecipe],
    images: [wikiImageRecord, legacyUserUploadRecord],
    drafts: [],
    categories: DEFAULT_SUBCATEGORIES,
    shoppingLists: [],
    shoppingListItems: [],
    settings: null,
  };

  const { zipBytes, manifest } = await buildBackupZipFromSnapshot(snapshot);
  assert.equal(manifest.counts.recipes, 2);
  assert.equal(manifest.counts.images, 2);
  assert.deepEqual(manifest.imagesIndex[0].attribution, attribution);
  assert.equal(manifest.imagesIndex[1].attribution, undefined);

  const emptyExisting: LocalDatabaseSnapshot = {
    recipes: [],
    images: [],
    drafts: [],
    categories: [],
    shoppingLists: [],
    shoppingListItems: [],
    settings: null,
  };

  const validation = await parseAndValidateBackupZip(zipBytes, emptyExisting);
  assert.equal(validation.valid, true, validation.blockingErrors.join('; '));
  assert.ok(validation.staged);
  assert.equal(validation.staged.recipes.length, 2);
  assert.equal(validation.staged.images.length, 2);

  const restoredWikiImg = validation.staged.images.find((i) => i.id === 'img_wiki_1')!;
  assert.equal(restoredWikiImg.sourceType, 'wikimedia_commons');
  assert.deepEqual(restoredWikiImg.attribution, attribution);
  assert.equal(restoredWikiImg.blob.size, wikiBlob.size);

  const restoredLegacyImg = validation.staged.images.find((i) => i.id === 'img_user_legacy')!;
  assert.equal(restoredLegacyImg.sourceType, 'user_upload');
  assert.equal(restoredLegacyImg.attribution, undefined);

  const plan = buildMergeRestorePlan(validation.staged, emptyExisting, {
    strategy: 'merge',
    conflictMode: 'replace_existing',
    groups: {
      recipesAndImages: true,
      shoppingLists: true,
      drafts: true,
      categories: true,
      settings: true,
    },
  });
  assert.equal(plan.nextRecipes.length, 2);
  assert.equal(plan.nextImages.length, 2);
  assert.deepEqual(plan.nextImages.find((i) => i.id === 'img_wiki_1')?.attribution, attribution);
});
