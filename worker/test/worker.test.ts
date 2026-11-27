import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkerHandler } from '../src/index.ts';
import { SlidingWindowRateLimiter } from '../src/rateLimiter.ts';
import {
  isBlockedIpAddress,
  isPathAllowedByRobotsTxt,
  validateAndNormalizePublicUrl,
} from '../src/urlSecurity.ts';

function makeJsonResponse(body: string, status = 200, headers: Record<string, string> = {}) {
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      ...headers,
    },
  });
}

function makeImportRequest(
  body: unknown,
  options?: {
    ip?: string;
    origin?: string;
    contentType?: string;
    rawBody?: string;
  }
): Request {
  const headers = new Headers({
    'Content-Type': options?.contentType ?? 'application/json',
    'CF-Connecting-IP': options?.ip ?? '203.0.113.10',
  });
  if (options?.origin) {
    headers.set('Origin', options.origin);
  }
  return new Request('https://importer.example.workers.dev/api/recipe/import', {
    method: 'POST',
    headers,
    body: options?.rawBody ?? JSON.stringify(body),
  });
}

test('GET /health returns 200 healthy status with no AI keys and stateless flag', async () => {
  const worker = createWorkerHandler();
  const req = new Request('https://importer.example.workers.dev/health', {
    method: 'GET',
    headers: { Origin: 'https://soilangthang0002-afk.github.io' },
  });
  const res = await worker.fetch(req, {});
  assert.equal(res.status, 200);
  assert.equal(
    res.headers.get('Access-Control-Allow-Origin'),
    'https://soilangthang0002-afk.github.io'
  );
  const json = (await res.json()) as Record<string, unknown>;
  assert.equal(json.ok, true);
  assert.equal(json.status, 'healthy');
  assert.equal(json.stateless, true);
  assert.equal(json.aiKeysConfiguredInWorker, false);
});

test('OPTIONS preflight returns 204 for allowed origin and omits header for disallowed origin', async () => {
  const worker = createWorkerHandler();
  const allowedRes = await worker.fetch(
    new Request('https://importer.example.workers.dev/api/recipe/import', {
      method: 'OPTIONS',
      headers: { Origin: 'https://soilangthang0002-afk.github.io' },
    }),
    {}
  );
  assert.equal(allowedRes.status, 204);
  assert.equal(
    allowedRes.headers.get('Access-Control-Allow-Origin'),
    'https://soilangthang0002-afk.github.io'
  );

  const blockedRes = await worker.fetch(
    new Request('https://importer.example.workers.dev/api/recipe/import', {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example.com' },
    }),
    {}
  );
  assert.equal(blockedRes.status, 204);
  assert.equal(blockedRes.headers.get('Access-Control-Allow-Origin'), null);
});

test('URL validation and SSRF protection block private, loopback, metadata, non-HTTP(S), and unsafe ports', () => {
  const valid = validateAndNormalizePublicUrl('https://example.com/recipes/pho#section');
  assert.equal(valid.toString(), 'https://example.com/recipes/pho');

  const blockedUrls = [
    'ftp://example.com/recipe.html',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'https://user:pass@example.com/recipe',
    'http://localhost:3000/admin',
    'http://127.0.0.1/secret',
    'http://10.0.0.5/internal',
    'http://172.16.4.2/internal',
    'http://192.168.1.10/router',
    'http://169.254.169.254/latest/meta-data/',
    'http://metadata.google.internal/computeMetadata/v1/',
    'http://[::1]/admin',
    'http://[::ffff:127.0.0.1]/admin',
    'http://[fc00::1]/internal',
    'http://[fe80::1]/link-local',
    'http://redis/keys',
    'https://example.com:6379/',
    'http://2130706433/',
  ];

  for (const url of blockedUrls) {
    assert.throws(() => validateAndNormalizePublicUrl(url), `Expected SSRF/validation block for ${url}`);
  }

  assert.equal(isBlockedIpAddress('8.8.8.8'), false);
  assert.equal(isBlockedIpAddress('100.64.0.1'), true);
  assert.equal(isBlockedIpAddress('::ffff:192.168.0.1'), true);
});

test('POST /api/recipe/import blocks unsafe redirect to private metadata IP', async () => {
  const worker = createWorkerHandler({
    checkRobots: false,
    fetchImpl: async () =>
      new Response(null, {
        status: 302,
        headers: { Location: 'http://169.254.169.254/latest/meta-data/' },
      }),
  });

  const res = await worker.fetch(makeImportRequest({ url: 'https://public.example.com/r' }), {});
  assert.equal(res.status, 403);
  const body = (await res.json()) as { success: boolean; errorCode: string };
  assert.equal(body.success, false);
  assert.equal(body.errorCode, 'SSRF_BLOCKED');
});

test('POST /api/recipe/import enforces request content-type, payload size limit, and valid url field', async () => {
  const worker = createWorkerHandler({ checkRobots: false });

  const wrongCt = await worker.fetch(
    makeImportRequest({ url: 'https://example.com' }, { contentType: 'text/plain' }),
    {}
  );
  assert.equal(wrongCt.status, 415);

  const oversized = await worker.fetch(
    makeImportRequest(null, { rawBody: JSON.stringify({ url: 'https://example.com/' + 'a'.repeat(20_000) }) }),
    {}
  );
  assert.equal(oversized.status, 413);

  const missingUrl = await worker.fetch(makeImportRequest({ foo: 'bar' }), {});
  assert.equal(missingUrl.status, 400);
});

test('POST /api/recipe/import extracts Schema.org JSON-LD Recipe into normalized schema', async () => {
  const html = `<!doctype html>
  <html lang="vi">
    <head>
      <title>Phở Bò Hà Nội | Bếp Nhà</title>
      <meta property="og:image" content="https://cdn.example.com/pho-og.jpg" />
      <script type="application/ld+json">
      {
        "@context": "https://schema.org",
        "@graph": [
          {
            "@type": "Person",
            "@id": "#author1",
            "name": "Bếp Minh"
          },
          {
            "@type": "Recipe",
            "name": "Phở Bò Hà Nội",
            "description": "Nước dùng trong ngọt thanh từ xương bò hầm.",
            "author": { "@id": "#author1" },
            "recipeYield": "4 servings",
            "prepTime": "PT30M",
            "cookTime": "PT3H",
            "image": ["https://cdn.example.com/pho-1.jpg"],
            "recipeIngredient": [
              "500 g thịt bò thăn",
              "1 kg xương ống bò",
              "2 tbsp nước mắm"
            ],
            "recipeInstructions": [
              { "@type": "HowToStep", "name": "Chần xương", "text": "Rửa sạch xương ống và chần qua nước sôi 5 phút." },
              { "@type": "HowToStep", "name": "Ninh nước dùng", "text": "Hầm xương lửa nhỏ 3 tiếng cùng gừng hành nướng." }
            ]
          }
        ]
      }
      </script>
    </head>
    <body><main><h1>Phở Bò Hà Nội</h1><p>Công thức nấu phở bò truyền thống.</p></main></body>
  </html>`;

  const worker = createWorkerHandler({
    checkRobots: false,
    fetchImpl: async () => makeJsonResponse(html),
  });

  const res = await worker.fetch(makeImportRequest({ url: 'https://bepnha.example.com/pho-bo' }), {});
  assert.equal(res.status, 200);

  const body = (await res.json()) as {
    success: boolean;
    needsAiStructuring: boolean;
    data: {
      url: string;
      htmlLang: string;
      author: string;
      jsonLdRecipes: Array<{ name: string; ingredients: string[]; prepTimeMinutes: number; cookTimeMinutes: number }>;
      candidateImages: Array<{ url: string; source: string }>;
      extractionDiagnostics: { method: string };
    };
    extraction: {
      status: string;
      recipe: {
        vietnameseName: string;
        mainCategory: string;
        yieldValue: number;
        totalTime: number;
        ingredients: Array<{ quantity: string; unit: string; nameVi: string }>;
        steps: Array<{ title: string; description: string }>;
      };
    };
  };

  assert.equal(body.success, true);
  assert.equal(body.needsAiStructuring, false);
  assert.equal(body.data.url, 'https://bepnha.example.com/pho-bo');
  assert.equal(body.data.htmlLang, 'vi');
  assert.equal(body.data.author, 'Bếp Minh');
  assert.equal(body.data.extractionDiagnostics.method, 'json_ld');
  assert.equal(body.data.jsonLdRecipes.length, 1);
  assert.equal(body.data.jsonLdRecipes[0].prepTimeMinutes, 30);
  assert.equal(body.data.jsonLdRecipes[0].cookTimeMinutes, 180);
  assert.equal(body.data.candidateImages[0].url, 'https://cdn.example.com/pho-1.jpg');

  assert.equal(body.extraction.status, 'single_recipe');
  assert.equal(body.extraction.recipe.vietnameseName, 'Phở Bò Hà Nội');
  assert.equal(body.extraction.recipe.mainCategory, 'food');
  assert.equal(body.extraction.recipe.yieldValue, 4);
  assert.equal(body.extraction.recipe.totalTime, 210);
  assert.equal(body.extraction.recipe.ingredients[0].quantity, '500');
  assert.equal(body.extraction.recipe.ingredients[0].unit, 'g');
  assert.equal(body.extraction.recipe.ingredients[0].nameVi, 'thịt bò thăn');
  assert.equal(body.extraction.recipe.steps.length, 2);
});

test('POST /api/recipe/import extracts ordinary public HTML recipe page for frontend AI structuring', async () => {
  const html = `<!doctype html>
  <html lang="vi">
    <head>
      <title>Trà Đào Cam Sả - Công thức pha chế</title>
      <meta property="og:image" content="https://blog.example.com/images/tra-dao.jpg" />
    </head>
    <body>
      <nav>Trang chủ | Liên hệ</nav>
      <main>
        <h1>Trà Đào Cam Sả</h1>
        <p>Nguyên liệu:</p>
        <ul>
          <li>200 ml trà đen ủ lạnh</li>
          <li>30 ml siro đào</li>
          <li>2 cây sả đập dập</li>
          <li>3 lát cam vàng</li>
        </ul>
        <p>Cách làm:</p>
        <p>1. Đun sôi nước với sả trong 5 phút rồi hãm trà túi lọc.</p>
        <p>2. Pha nước trà với siro đào, thêm đá và lát cam thưởng thức.</p>
      </main>
    </body>
  </html>`;

  const worker = createWorkerHandler({
    checkRobots: false,
    fetchImpl: async () => makeJsonResponse(html),
  });

  const res = await worker.fetch(makeImportRequest({ url: 'https://blog.example.com/tra-dao' }), {});
  assert.equal(res.status, 200);
  const body = (await res.json()) as {
    success: boolean;
    needsAiStructuring: boolean;
    extraction: unknown;
    data: {
      mainText: string;
      extractionDiagnostics: { method: string; ingredientsFound: boolean; instructionsFound: boolean };
    };
  };

  assert.equal(body.success, true);
  assert.equal(body.needsAiStructuring, true);
  assert.equal(body.extraction, null);
  assert.equal(body.data.extractionDiagnostics.method, 'article_html');
  assert.equal(body.data.extractionDiagnostics.ingredientsFound, true);
  assert.equal(body.data.extractionDiagnostics.instructionsFound, true);
  assert.match(body.data.mainText, /200 ml trà đen/);
  assert.doesNotMatch(body.data.mainText, /Trang chủ \| Liên hệ/);
});

test('POST /api/recipe/import handles accessible public Facebook post and rejects login-gated Facebook post', async () => {
  const publicFbHtml = `<!doctype html>
  <html lang="vi">
    <head>
      <title>Bánh Mì Chảo | Facebook</title>
      <meta property="og:title" content="Bánh Mì Chảo" />
      <meta property="og:image" content="https://scontent.fbcdn.net/photo-123.jpg" />
    </head>
    <body>
      <div data-testid="post_message">
        Cách làm Bánh Mì Chảo tại nhà siêu đơn giản:
        Nguyên liệu: 200 g thịt bò, 2 quả trứng gà, 50 g pate gan, 2 ổ bánh mì.
        Cách làm: 1. Ướp thịt bò với tỏi băm và dầu hào 15 phút. 2. Áp chảo bò, chiên trứng và làm nóng pate.
      </div>
    </body>
  </html>`;

  const worker = createWorkerHandler({
    checkRobots: false,
    fetchImpl: async (url) => {
      if (url.includes('restricted')) {
        return makeJsonResponse(
          '<html><body><form><input type="password" />You must log in to continue.</form></body></html>'
        );
      }
      return makeJsonResponse(publicFbHtml);
    },
  });

  const okRes = await worker.fetch(
    makeImportRequest({ url: 'https://www.facebook.com/bepnha/posts/123456789' }),
    {}
  );
  assert.equal(okRes.status, 200);
  const okBody = (await okRes.json()) as {
    success: boolean;
    data: { mainText: string; extractionDiagnostics: { method: string } };
  };
  assert.equal(okBody.success, true);
  assert.equal(okBody.data.extractionDiagnostics.method, 'facebook_dom');
  assert.match(okBody.data.mainText, /Bánh Mì Chảo/);

  const gatedRes = await worker.fetch(
    makeImportRequest({ url: 'https://www.facebook.com/groups/private/posts/restricted' }),
    {}
  );
  assert.equal(gatedRes.status, 403);
  const gatedBody = (await gatedRes.json()) as { success: boolean; errorCode: string };
  assert.equal(gatedBody.success, false);
  assert.equal(gatedBody.errorCode, 'FACEBOOK_POST_ACCESS_RESTRICTED');
});

test('POST /api/recipe/import respects robots.txt, CAPTCHA, paywall, non-HTML content-type, and 2MB size limit', async () => {
  const robotsTxt = `User-agent: *\nDisallow: /private-recipes/\nAllow: /public-recipes/`;
  assert.equal(isPathAllowedByRobotsTxt(robotsTxt, '/private-recipes/pho'), false);
  assert.equal(isPathAllowedByRobotsTxt(robotsTxt, '/public-recipes/pho'), true);

  const workerRobots = createWorkerHandler({
    checkRobots: true,
    fetchImpl: async (url) => {
      if (url.endsWith('/robots.txt')) {
        return new Response(robotsTxt, {
          status: 200,
          headers: { 'Content-Type': 'text/plain' },
        });
      }
      return makeJsonResponse('<html><body>Should never be fetched</body></html>');
    },
  });
  const robotsBlocked = await workerRobots.fetch(
    makeImportRequest({ url: 'https://example.com/private-recipes/pho' }),
    {}
  );
  assert.equal(robotsBlocked.status, 403);

  const workerGuards = createWorkerHandler({
    checkRobots: false,
    fetchImpl: async (url) => {
      if (url.includes('captcha')) {
        return makeJsonResponse('<html><body><div class="cf-turnstile">Verify you are human</div></body></html>');
      }
      if (url.includes('paywall')) {
        return makeJsonResponse(
          '<html><head><script type="application/ld+json">{"@type":"Recipe","name":"Secret","isAccessibleForFree":false}</script></head><body><p>Subscribe to read</p></body></html>'
        );
      }
      if (url.includes('pdf')) {
        return new Response('%PDF-1.4', {
          status: 200,
          headers: { 'Content-Type': 'application/pdf' },
        });
      }
      if (url.includes('huge')) {
        return new Response('x', {
          status: 200,
          headers: {
            'Content-Type': 'text/html',
            'Content-Length': String(20 * 1024 * 1024),
          },
        });
      }
      return makeJsonResponse('<html></html>');
    },
  });

  const captchaRes = await workerGuards.fetch(makeImportRequest({ url: 'https://example.com/captcha' }), {});
  assert.equal(captchaRes.status, 403);

  const paywallRes = await workerGuards.fetch(makeImportRequest({ url: 'https://example.com/paywall' }), {});
  assert.equal(paywallRes.status, 403);

  const pdfRes = await workerGuards.fetch(makeImportRequest({ url: 'https://example.com/pdf' }), {});
  assert.equal(pdfRes.status, 415);

  const hugeRes = await workerGuards.fetch(makeImportRequest({ url: 'https://example.com/huge' }), {});
  assert.equal(hugeRes.status, 413);
});

test('POST /api/recipe/import enforces sliding-window per-IP rate limiting with 429 and Retry-After', async () => {
  const limiter = new SlidingWindowRateLimiter();
  const worker = createWorkerHandler({
    rateLimiter: limiter,
    checkRobots: false,
    fetchImpl: async () =>
      makeJsonResponse(
        '<html><body><main><h1>Bún Chả</h1><p>Nguyên liệu: 300 g thịt ba chỉ, 2 tbsp nước mắm.</p><p>Cách làm: 1. Nướng thịt trên than hoa đến khi vàng thơm.</p></main></body></html>'
      ),
  });

  const env = { RATE_LIMIT_MAX_REQUESTS: '2', RATE_LIMIT_WINDOW_SECONDS: '60' };
  const r1 = await worker.fetch(makeImportRequest({ url: 'https://example.com/1' }, { ip: '198.51.100.5' }), env);
  const r2 = await worker.fetch(makeImportRequest({ url: 'https://example.com/2' }, { ip: '198.51.100.5' }), env);
  const r3 = await worker.fetch(makeImportRequest({ url: 'https://example.com/3' }, { ip: '198.51.100.5' }), env);

  assert.equal(r1.status, 200);
  assert.equal(r1.headers.get('X-RateLimit-Remaining'), '1');
  assert.equal(r2.status, 200);
  assert.equal(r2.headers.get('X-RateLimit-Remaining'), '0');
  assert.equal(r3.status, 429);
  assert.ok(Number(r3.headers.get('Retry-After')) >= 1);
  const r3Body = (await r3.json()) as { errorCode: string };
  assert.equal(r3Body.errorCode, 'RATE_LIMITED');
});

test('POST /api/recipe/import enforces login-redirect blocking, redirect hop limit, timeout, streaming size truncation, and multi-recipe JSON-LD', async () => {
  const loginRedirectWorker = createWorkerHandler({
    checkRobots: false,
    fetchImpl: async () =>
      new Response(null, {
        status: 302,
        headers: { Location: 'https://example.com/login?next=/secret-recipe' },
      }),
  });
  const loginRedirectRes = await loginRedirectWorker.fetch(
    makeImportRequest({ url: 'https://example.com/secret-recipe' }),
    {}
  );
  assert.equal(loginRedirectRes.status, 403);
  const loginRedirectBody = (await loginRedirectRes.json()) as { errorCode: string };
  assert.equal(loginRedirectBody.errorCode, 'URL_CONTENT_UNAVAILABLE');

  const loopRedirectWorker = createWorkerHandler({
    checkRobots: false,
    fetchImpl: async (url) =>
      new Response(null, {
        status: 302,
        headers: { Location: url + '?hop=1' },
      }),
  });
  const loopRes = await loopRedirectWorker.fetch(
    makeImportRequest({ url: 'https://example.com/loop' }),
    {}
  );
  assert.equal(loopRes.status, 502);
  const loopBody = (await loopRes.json()) as { errorCode: string };
  assert.equal(loopBody.errorCode, 'URL_FETCH_FAILED');

  const multiRecipeHtml = `<!doctype html><html><head>
    <script type="application/ld+json">[
      {"@type":"Recipe","name":"Bánh Cuốn","recipeIngredient":["200 g bột gạo"],"recipeInstructions":[{"@type":"HowToStep","text":"Tráng bánh mỏng."}]},
      {"@type":"Recipe","name":"Nước Chấm Chả","recipeIngredient":["3 tbsp nước mắm"],"recipeInstructions":[{"@type":"HowToStep","text":"Pha nước chấm chua ngọt."}]}
    ]</script>
  </head><body></body></html>`;
  const multiWorker = createWorkerHandler({
    checkRobots: false,
    fetchImpl: async () => makeJsonResponse(multiRecipeHtml),
  });
  const multiRes = await multiWorker.fetch(
    makeImportRequest({ url: 'https://example.com/combo' }),
    {}
  );
  assert.equal(multiRes.status, 200);
  const multiBody = (await multiRes.json()) as {
    success: boolean;
    needsAiStructuring: boolean;
    extraction: { status: string; candidates: Array<{ title: string }> };
  };
  assert.equal(multiBody.success, true);
  assert.equal(multiBody.needsAiStructuring, true);
  assert.equal(multiBody.extraction.status, 'multiple_recipes');
  assert.equal(multiBody.extraction.candidates.length, 2);

  const twoMbChunk = new TextEncoder().encode('a'.repeat(1024 * 1024));
  const oversizedStreamHtml = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        new TextEncoder().encode(
          '<html><body><main><h1>Cháo Gà</h1><p>Nguyên liệu: 100 g gạo tẻ, 300 g thịt gà.</p><p>Cách làm: 1. Ninh nhừ gạo và gà trong 45 phút.</p><p>'
        )
      );
      controller.enqueue(twoMbChunk);
      controller.enqueue(twoMbChunk);
      controller.enqueue(twoMbChunk);
      controller.close();
    },
  });
  const streamWorker = createWorkerHandler({
    checkRobots: false,
    fetchImpl: async () =>
      new Response(oversizedStreamHtml, {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      }),
  });
  const streamRes = await streamWorker.fetch(
    makeImportRequest({ url: 'https://example.com/stream-huge' }),
    {}
  );
  assert.equal(streamRes.status, 200);
  const streamBody = (await streamRes.json()) as {
    success: boolean;
    data: { warnings: string[] };
  };
  assert.equal(streamBody.success, true);
  assert.ok(streamBody.data.warnings.some((w) => w.includes('2 MB')));
});

