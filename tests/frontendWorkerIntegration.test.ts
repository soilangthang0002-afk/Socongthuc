/// <reference types="node" />
import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_SUBCATEGORIES } from '../src/data/defaultCategories.ts';
import { DB_NAME, DB_VERSION, STORES } from '../src/db/indexedDb.ts';
import { directBrowserRunOperation } from '../src/services/ai/directBrowserAiClient.ts';
import { buildMinimizedAiPayload, geminiClient } from '../src/services/ai/geminiClient.ts';
import { localProviderConfigService } from '../src/services/ai/localProviderConfigService.ts';
import {
  buildDeterministicExtractionResultFromJsonLd,
  buildFallbackFormDataFromJsonLd,
  buildFormDataFromExtraction,
  validateUrlClient,
} from '../src/services/import/importService.ts';
import {
  checkWorkerHealth,
  DEFAULT_RECIPE_WORKER_URL,
  getWorkerBaseUrl,
  importRecipeUrlFromWorker,
} from '../src/services/import/workerRecipeClient.ts';
import { validateRecipeForm } from '../src/services/recipeService.ts';
import { RecipeFormData } from '../src/types/recipe.ts';
import { createWorkerHandler } from '../worker/src/index.ts';

function makeWorkerBackedFetch(
  worker: ReturnType<typeof createWorkerHandler>,
  origin = 'https://soilangthang0002-afk.github.io'
): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const headers = new Headers(req.headers);
    headers.set('Origin', origin);
    headers.set('CF-Connecting-IP', '203.0.113.42');
    const forwarded = new Request(req.url, {
      method: req.method,
      headers,
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : await req.text(),
    });
    return worker.fetch(forwarded, {});
  };
}

test('Worker URL configuration and client URL validation enforce safe HTTP(S) rules', () => {
  assert.equal(DEFAULT_RECIPE_WORKER_URL, 'https://socongthuc.soilangthang0002-c8f.workers.dev');
  assert.equal(getWorkerBaseUrl('https://custom.workers.dev/'), 'https://custom.workers.dev');
  assert.equal(getWorkerBaseUrl('javascript:alert(1)'), DEFAULT_RECIPE_WORKER_URL);
  assert.equal(getWorkerBaseUrl('https://user:pass@custom.workers.dev'), DEFAULT_RECIPE_WORKER_URL);

  assert.equal(validateUrlClient('').valid, false);
  assert.equal(validateUrlClient('ftp://example.com/pho').valid, false);
  assert.equal(validateUrlClient('https://user:pass@example.com/pho').valid, false);
  const ok = validateUrlClient('https://example.com/recipes/pho#steps');
  assert.equal(ok.valid, true);
  assert.equal(ok.normalizedUrl, 'https://example.com/recipes/pho');
});

test('importRecipeUrlFromWorker sends ONLY { url } with credentials omit and never sends AI keys', async () => {
  localProviderConfigService.clearAllForTesting();
  localProviderConfigService.saveApiKey('gemini', 'AIzaSyFakeSecretKey1234567890');
  localProviderConfigService.saveApiKey('groq', 'gsk_FakeSecretKey1234567890');

  let capturedUrl = '';
  let capturedInit: RequestInit | undefined;
  let callCount = 0;

  const mockFetch: typeof fetch = async (input, init) => {
    callCount += 1;
    capturedUrl = String(input);
    capturedInit = init;
    return new Response(
      JSON.stringify({
        success: true,
        needsAiStructuring: false,
        data: {
          url: 'https://example.com/pho',
          htmlLang: 'vi',
          pageTitle: 'Phở bò Hà Nội',
          author: 'Bếp Nhà',
          accessRestriction: null,
          restrictionReason: null,
          jsonLdRecipes: [
            {
              name: 'Phở bò Hà Nội',
              description: 'Nước dùng trong và thơm.',
              language: 'vi',
              category: 'Món nước',
              cuisine: 'Vietnamese',
              yieldText: '4 tô',
              prepTimeMinutes: 30,
              cookTimeMinutes: 180,
              totalTimeMinutes: 210,
              author: 'Bếp Nhà',
              ingredients: ['500 g bánh phở tươi', '1 kg xương bò'],
              instructions: [{ title: 'Hầm xương', text: 'Rửa sạch xương rồi hầm 3 giờ.' }],
              imageUrls: [],
            },
          ],
          mainText: 'Phở bò Hà Nội...',
          mainTextTruncated: false,
          candidateImages: [],
          warnings: [],
        },
        extraction: null,
      }),
      {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  };

  try {
    const res = await importRecipeUrlFromWorker('https://example.com/pho#top', undefined, {
      fetchImpl: mockFetch,
    });
    assert.equal(res.success, true);
    assert.equal(callCount, 1);
    assert.equal(capturedUrl, `${DEFAULT_RECIPE_WORKER_URL}/api/recipe/import`);
    assert.equal(capturedInit?.method, 'POST');
    assert.equal(capturedInit?.credentials, 'omit');

    const bodyText = String(capturedInit?.body || '');
    assert.deepEqual(JSON.parse(bodyText), { url: 'https://example.com/pho' });
    assert.equal(bodyText.includes('AIza'), false);
    assert.equal(bodyText.includes('gsk_'), false);
    assert.equal(JSON.stringify(capturedInit?.headers || {}).includes('AIza'), false);
  } finally {
    localProviderConfigService.clearAllForTesting();
  }
});

test('Worker client maps 403/404/429/500/malformed/network/timeout cleanly with ZERO auto-retry', async () => {
  const scenarios: Array<{
    name: string;
    impl: typeof fetch;
    expectedErrorCode: string;
    expectedCode?: string;
    expectedRetryAfter?: number;
  }> = [
    {
      name: '403 Facebook restricted',
      impl: async () =>
        new Response(
          JSON.stringify({
            success: false,
            errorCode: 'FACEBOOK_POST_ACCESS_RESTRICTED',
            error: {
              code: 'facebook_access_restricted',
              errorCode: 'FACEBOOK_POST_ACCESS_RESTRICTED',
              message: 'Bài viết yêu cầu đăng nhập.',
            },
          }),
          { status: 403, headers: { 'Content-Type': 'application/json' } }
        ),
      expectedErrorCode: 'FACEBOOK_POST_ACCESS_RESTRICTED',
    },
    {
      name: '403 robots disallowed',
      impl: async () =>
        new Response(
          JSON.stringify({
            success: false,
            errorCode: 'URL_CONTENT_UNAVAILABLE',
            error: {
              code: 'robots_disallowed',
              errorCode: 'URL_CONTENT_UNAVAILABLE',
              message: 'robots.txt disallowed.',
            },
          }),
          { status: 403, headers: { 'Content-Type': 'application/json' } }
        ),
      expectedErrorCode: 'URL_CONTENT_UNAVAILABLE',
      expectedCode: 'robots_disallowed',
    },
    {
      name: '404 not found',
      impl: async () =>
        new Response(
          JSON.stringify({
            success: false,
            errorCode: 'URL_FETCH_FAILED',
            error: {
              code: 'page_not_found',
              errorCode: 'URL_FETCH_FAILED',
              message: 'Không tìm thấy trang (404).',
            },
          }),
          { status: 404, headers: { 'Content-Type': 'application/json' } }
        ),
      expectedErrorCode: 'URL_FETCH_FAILED',
      expectedCode: 'page_not_found',
    },
    {
      name: '429 rate limited',
      impl: async () =>
        new Response(
          JSON.stringify({
            success: false,
            errorCode: 'RATE_LIMITED',
            error: {
              code: 'rate_limited',
              errorCode: 'RATE_LIMITED',
              message: 'Thử lại sau.',
            },
          }),
          {
            status: 429,
            headers: { 'Content-Type': 'application/json', 'Retry-After': '45' },
          }
        ),
      expectedErrorCode: 'RATE_LIMITED',
      expectedRetryAfter: 45,
    },
    {
      name: '502 server error',
      impl: async () => new Response('<html>Bad Gateway</html>', { status: 502 }),
      expectedErrorCode: 'WORKER_INVALID_RESPONSE',
    },
    {
      name: 'malformed 200 payload missing fields',
      impl: async () =>
        new Response(JSON.stringify({ success: true, data: { url: 'https://example.com' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      expectedErrorCode: 'WORKER_INVALID_RESPONSE',
    },
    {
      name: 'network error',
      impl: async () => {
        throw new TypeError('Failed to fetch');
      },
      expectedErrorCode: 'WORKER_UNREACHABLE',
    },
    {
      name: 'timeout error',
      impl: async (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }),
      expectedErrorCode: 'WORKER_TIMEOUT',
    },
  ];

  for (const s of scenarios) {
    let calls = 0;
    const countedFetch: typeof fetch = async (input, init) => {
      calls += 1;
      return s.impl(input, init);
    };
    const res = await importRecipeUrlFromWorker('https://example.com/recipe', undefined, {
      fetchImpl: countedFetch,
      timeoutMs: s.name === 'timeout error' ? 20 : 5000,
    });
    assert.equal(res.success, false, `Expected failure for ${s.name}`);
    assert.equal(calls, 1, `Expected zero auto-retries for ${s.name}`);
    assert.equal(res.error?.errorCode, s.expectedErrorCode, `ErrorCode mismatch for ${s.name}`);
    if (s.expectedCode) {
      assert.equal(res.error?.code, s.expectedCode);
    }
    if (s.expectedRetryAfter) {
      assert.equal(res.error?.retryAfterSeconds, s.expectedRetryAfter);
    }
  }
});

test('End-to-end: Worker JSON-LD -> deterministic frontend schema -> valid RecipeFormData (never auto-saved)', async () => {
  const html = `<!doctype html>
  <html lang="en">
    <head>
      <title>Classic Beef Pho</title>
      <script type="application/ld+json">
        {
          "@context": "https://schema.org",
          "@type": "Recipe",
          "name": "Classic Beef Pho",
          "description": "Fragrant noodle soup.",
          "recipeYield": "4 servings",
          "prepTime": "PT25M",
          "cookTime": "PT90M",
          "recipeIngredient": [
            "500 g rice noodles",
            "1.5 l beef broth",
            "2 tbsp fish sauce"
          ],
          "recipeInstructions": [
            { "@type": "HowToStep", "name": "Simmer broth", "text": "Simmer spices and broth for 90 minutes." },
            { "@type": "HowToStep", "name": "Serve", "text": "Pour hot broth over noodles." }
          ]
        }
      </script>
    </head>
    <body><main>Classic Beef Pho recipe</main></body>
  </html>`;

  const worker = createWorkerHandler({
    checkRobots: false,
    fetchImpl: async () =>
      new Response(html, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
  });

  const workerRes = await importRecipeUrlFromWorker('https://recipes.example.com/pho', undefined, {
    fetchImpl: makeWorkerBackedFetch(worker),
  });
  assert.equal(workerRes.success, true);
  assert.equal(workerRes.needsAiStructuring, false);
  assert.equal(workerRes.data?.jsonLdRecipes.length, 1);

  const deterministic = buildDeterministicExtractionResultFromJsonLd(
    workerRes.data!.jsonLdRecipes[0],
    {
      pageTitle: workerRes.data!.pageTitle,
      htmlLang: workerRes.data!.htmlLang,
      author: workerRes.data!.author,
    },
    DEFAULT_SUBCATEGORIES
  );
  assert.equal(deterministic.status, 'single_recipe');
  assert.ok(deterministic.recipe);

  const partial = buildFormDataFromExtraction(
    deterministic.recipe!,
    {
      sourceType: 'url',
      sourceUrl: workerRes.data!.url,
      pageTitle: workerRes.data!.pageTitle,
      extractionMode: 'json_ld',
    },
    DEFAULT_SUBCATEGORIES
  );

  const fullForm = {
    mainCategory: partial.mainCategory!,
    subCategoryId: partial.subCategoryId!,
    vietnameseName: partial.vietnameseName!,
    originalName: partial.originalName || '',
    description: partial.description || '',
    coverImageId: null,
    imageIds: [],
    yield: partial.yield ?? null,
    preparationTime: partial.preparationTime ?? null,
    cookingTime: partial.cookingTime ?? null,
    totalTime: partial.totalTime ?? null,
    totalTimeManual: Boolean(partial.totalTimeManual),
    ingredientGroups: partial.ingredientGroups || [],
    ingredients: partial.ingredients || [],
    steps: partial.steps || [],
    tips: partial.tips || '',
    cookingNotes: partial.cookingNotes || '',
    personalNotes: partial.personalNotes || '',
    source: partial.source!,
    provenance: partial.provenance!,
    reviewStatus: partial.reviewStatus!,
    fieldProvenance: partial.fieldProvenance,
  } as RecipeFormData;

  assert.equal(fullForm.reviewStatus, 'pending_review');
  assert.equal(fullForm.personalNotes, '');
  assert.equal(fullForm.ingredients.length, 3);
  assert.equal(fullForm.steps.length, 2);
  const validation = validateRecipeForm(fullForm, DEFAULT_SUBCATEGORIES);
  assert.equal(validation.isValid, true);

  const fallback = buildFallbackFormDataFromJsonLd(
    workerRes.data!.jsonLdRecipes[0],
    { sourceUrl: workerRes.data!.url },
    DEFAULT_SUBCATEGORIES
  );
  assert.equal(fallback.reviewStatus, 'pending_review');
});

test('End-to-end: Worker HTML without JSON-LD & public Facebook best-effort integrate with browser AI fallback', async () => {
  const htmlNoJsonLd = `<!doctype html>
  <html lang="vi">
    <head><title>Trà tắc mật ong</title></head>
    <body>
      <article>
        <h1>Trà tắc mật ong giải nhiệt</h1>
        <h2>Nguyên liệu</h2>
        <ul><li>200 ml trà xanh</li><li>4 quả tắc</li><li>2 muỗng canh mật ong</li></ul>
        <h2>Cách làm</h2>
        <ol><li>Ủ trà 10 phút rồi lọc lấy nước cốt.</li><li>Khuấy đều mật ong và nước cốt tắc với đá.</li></ol>
      </article>
    </body>
  </html>`;

  const worker = createWorkerHandler({
    checkRobots: false,
    fetchImpl: async () =>
      new Response(htmlNoJsonLd, {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      }),
  });

  const workerRes = await importRecipeUrlFromWorker('https://blog.example.com/tra-tac', undefined, {
    fetchImpl: makeWorkerBackedFetch(worker),
  });
  assert.equal(workerRes.success, true);
  assert.equal(workerRes.needsAiStructuring, true);
  assert.ok(workerRes.data?.mainText.includes('200 ml trà xanh'));

  // Simulate GitHub Pages static host (no /api/ai/run) + direct Gemini browser AI response
  localProviderConfigService.clearAllForTesting();
  localProviderConfigService.saveApiKey('gemini', 'AIzaSyTestLocalKey1234567890');
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith('/api/ai/run')) {
      return new Response('<!doctype html><html>404</html>', {
        status: 404,
        headers: { 'Content-Type': 'text/html' },
      });
    }
    if (url.includes('generativelanguage.googleapis.com')) {
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      status: 'single_recipe',
                      candidates: [],
                      recipe: {
                        vietnameseName: 'Trà tắc mật ong',
                        originalName: 'Trà tắc mật ong',
                        description: 'Thức uống giải nhiệt.',
                        sourceLanguage: 'vi',
                        cuisineOrigin: 'Việt Nam',
                        mainCategory: 'beverage',
                        subCategoryId: 'bev_tra',
                        categoryConfidence: 'high',
                        yieldValue: 1,
                        yieldUnit: 'servings',
                        yieldLabel: '1 ly',
                        yieldConfidence: 'high',
                        preparationTime: 5,
                        cookingTime: 10,
                        totalTime: 15,
                        sourceAuthor: '',
                        originalTitle: 'Trà tắc mật ong',
                        tips: '',
                        cookingNotes: '',
                        ingredientGroups: [],
                        ingredients: [
                          {
                            originalName: '200 ml trà xanh',
                            nameVi: 'Trà xanh',
                            nameCs: '',
                            quantity: '200',
                            unit: 'ml',
                            preparationNote: '',
                            groupKey: null,
                            optional: false,
                            isApproximateTranslation: false,
                            confidence: 'high',
                            uncertaintyReason: null,
                          },
                        ],
                        steps: [
                          {
                            title: 'Pha trà',
                            description: 'Ủ trà 10 phút rồi pha với tắc và mật ong.',
                            duration: 10,
                            temperature: null,
                            temperatureUnit: 'C',
                            note: '',
                            confidence: 'high',
                          },
                        ],
                      },
                      warnings: [],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  }) as typeof fetch;

  try {
    // Provide minimal window stub so geminiClient's window.setTimeout works cleanly in Node
    const hadWindow = 'window' in globalThis;
    if (!hadWindow) {
      (globalThis as Record<string, unknown>).window = {
        setTimeout: globalThis.setTimeout.bind(globalThis),
        clearTimeout: globalThis.clearTimeout.bind(globalThis),
      };
    }

    const aiRes = await geminiClient.extractRecipe(
      {
        sourceType: 'url',
        sourceUrl: workerRes.data!.url,
        rawText: workerRes.data!.mainText,
        pageTitle: workerRes.data!.pageTitle,
        htmlLang: workerRes.data!.htmlLang,
      },
      DEFAULT_SUBCATEGORIES
    );

    assert.equal(aiRes.success, true);
    assert.equal(aiRes.providerUsed, 'gemini');
    assert.equal(aiRes.result?.status, 'single_recipe');
    assert.equal(aiRes.result?.recipe?.vietnameseName, 'Trà tắc mật ong');
    assert.equal(aiRes.result?.recipe?.mainCategory, 'beverage');

    // Public Facebook post best-effort extraction check
    const fbHtml = `<!doctype html><html><head>
      <meta property="og:title" content="Bếp Nhà Lan" />
      <meta property="og:description" content="Cách làm bún chả: 500g thịt ba chỉ, 3 muỗng nước mắm. Ướp thịt 1 tiếng rồi nướng than hoa." />
    </head><body></body></html>`;
    const fbWorker = createWorkerHandler({
      checkRobots: false,
      fetchImpl: async () =>
        new Response(fbHtml, {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        }),
    });
    const fbRes = await importRecipeUrlFromWorker(
      'https://www.facebook.com/bepnhalan/posts/1234567890',
      undefined,
      { fetchImpl: makeWorkerBackedFetch(fbWorker) }
    );
    assert.equal(fbRes.success, true);
    assert.equal(fbRes.needsAiStructuring, true);
    assert.ok(fbRes.data?.mainText.includes('500g thịt ba chỉ'));

    if (!hadWindow) {
      delete (globalThis as Record<string, unknown>).window;
    }
  } finally {
    globalThis.fetch = originalFetch;
    localProviderConfigService.clearAllForTesting();
  }
});

test('Direct browser AI classifies invalid key and quota errors distinctly, and text import works without Worker', async () => {
  localProviderConfigService.clearAllForTesting();
  localProviderConfigService.saveApiKey('gemini', 'AIzaSyInvalidKeyForTesting12345');

  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ error: { message: 'API key not valid. Please pass a valid API key.' } }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    const invalidKeyRes = await directBrowserRunOperation('recipe_extraction', {
      mainCategory: 'food',
      subCategoryId: 'food_khac',
      vietnameseName: '',
      originalName: '',
      description: '',
      tips: '',
      yieldLabel: '',
      preparationTime: null,
      cookingTime: null,
      totalTime: null,
      ingredients: [],
      steps: [],
      availableSubCategories: DEFAULT_SUBCATEGORIES.map((c) => ({
        id: c.id,
        mainCategory: c.mainCategory,
        name: c.name,
      })),
      importContext: {
        sourceType: 'text',
        sourceUrl: '',
        rawText: '500g thịt bò, 1 lít nước. Hầm mềm trong 60 phút.',
      },
    });
    assert.equal(invalidKeyRes.success, false);
    assert.equal(invalidKeyRes.errorCode, 'INVALID_API_KEY');

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: { message: 'RESOURCE_EXHAUSTED quota exceeded' } }), {
        status: 429,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    const quotaRes = await directBrowserRunOperation('recipe_extraction', {
      mainCategory: 'food',
      subCategoryId: 'food_khac',
      vietnameseName: '',
      originalName: '',
      description: '',
      tips: '',
      yieldLabel: '',
      preparationTime: null,
      cookingTime: null,
      totalTime: null,
      ingredients: [],
      steps: [],
      availableSubCategories: DEFAULT_SUBCATEGORIES.map((c) => ({
        id: c.id,
        mainCategory: c.mainCategory,
        name: c.name,
      })),
      importContext: {
        sourceType: 'text',
        sourceUrl: '',
        rawText: '500g thịt bò, 1 lít nước. Hầm mềm trong 60 phút.',
      },
    });
    assert.equal(quotaRes.success, false);
    assert.equal(quotaRes.errorCode, 'API_QUOTA_EXCEEDED');

    // Text-import minimized payload never calls or depends on Worker
    const payload = buildMinimizedAiPayload(
      {
        mainCategory: 'food',
        subCategoryId: 'food_mon_chinh',
        vietnameseName: 'Bún chả',
        originalName: '',
        description: 'Món nướng Hà Nội',
        coverImageId: null,
        imageIds: [],
        yield: null,
        preparationTime: 20,
        cookingTime: 25,
        totalTime: 45,
        totalTimeManual: false,
        ingredientGroups: [],
        ingredients: [],
        steps: [],
        tips: '',
        cookingNotes: '',
        personalNotes: 'Ghi chú riêng tư không gửi AI',
        source: {
          sourceUrl: '',
          sourceType: 'text',
          sourceLanguage: 'vi',
          originalTitle: '',
          originalAuthor: '',
          importDate: '',
        },
        provenance: 'imported_from_text',
        reviewStatus: 'pending_review',
      },
      DEFAULT_SUBCATEGORIES
    );
    assert.equal('personalNotes' in payload, false);
  } finally {
    globalThis.fetch = originalFetch;
    localProviderConfigService.clearAllForTesting();
  }
});

test('IndexedDB schema constants and object store names remain strictly compatible', () => {
  assert.equal(DB_NAME, 'so_cong_thuc_db');
  assert.equal(DB_VERSION, 1);
  assert.deepEqual(Object.values(STORES).sort(), [
    'ai_metadata',
    'backup_metadata',
    'categories',
    'drafts',
    'recipe_images',
    'recipes',
    'settings',
    'shopping_list_items',
    'shopping_lists',
  ]);
});

test('Live Cloudflare Worker smoke checks (/health, JSON-LD, invalid URL, Facebook best-effort)', async () => {
  const health = await checkWorkerHealth();
  assert.equal(health.ok, true);
  assert.equal(health.status, 'healthy');
  assert.equal(health.stateless, true);
  assert.equal(health.aiKeysConfiguredInWorker, false);

  const invalidRes = await importRecipeUrlFromWorker('ftp://example.com/pho');
  assert.equal(invalidRes.success, false);
  assert.equal(invalidRes.error?.errorCode, 'INVALID_URL');

  const jsonLdRes = await importRecipeUrlFromWorker(
    'https://www.recipetineats.com/vietnamese-pho-recipe/'
  );
  assert.equal(jsonLdRes.success, true);
  assert.ok((jsonLdRes.data?.jsonLdRecipes.length ?? 0) >= 1);

  const fbRes = await importRecipeUrlFromWorker(
    'https://www.facebook.com/zuck/posts/10114624417816111'
  );
  assert.equal(fbRes.success, false);
  assert.equal(fbRes.error?.errorCode, 'FACEBOOK_POST_ACCESS_RESTRICTED');
});
