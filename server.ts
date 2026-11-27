import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  GEMINI_MODEL,
  isAllowedAiOperation,
  isAllowedAiProvider,
  isValidAiModelId,
  type AiProviderId,
} from './server/aiConfig.ts';
import {
  getProvidersSnapshot,
  sanitizeRequestProviderOverrides,
  setProviderEnabled,
} from './server/aiProviders.ts';
import { validateAndSanitizeAiInput } from './server/aiValidator.ts';
import {
  discoverAiProviderModels,
  runAiOperation,
  testAiProviderConnection,
} from './server/geminiBackend.ts';
import {
  classifyFacebookUrl,
  extractFacebookPostContent,
  FACEBOOK_ACCESS_RESTRICTED_MESSAGE,
  isFacebookUrl,
  tryMetaOembedPost,
} from './server/facebookExtractor.ts';
import {
  decodeHtmlBuffer,
  detectRecipeTextSignals,
  extractWebpageContent,
  type ExtractionDiagnostics,
  type WebpageExtractionResult,
} from './server/htmlExtractor.ts';
import { fetchVerifiedPublicImage } from './server/imageFetcher.ts';
import {
  safeFetchPublicResource,
  URL_SECURITY_LIMITS,
  UrlSecurityError,
} from './server/urlSecurity.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function createApp() {
  const app = express();

  // The AI Studio Nginx reverse proxy sets `proxy_intercept_errors on` for
  // 403, 502, 503, and 504 (replacing upstream bodies with forbidden.html or
  // warmup.html). Map those status codes on JSON API error responses to
  // proxy-safe 4xx/5xx codes while preserving `upstreamStatus` in the payload.
  const toProxySafeJsonStatus = (status: number): number => {
    if (status === 403) return 422;
    if (status === 502 || status === 503 || status === 504) return 500;
    return status;
  };

  app.disable('x-powered-by');
  app.use(express.json({ limit: '200kb' }));

  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    const startMs = Date.now();
    console.info(`[api-diag] 1. Request received: ${req.method} ${req.originalUrl}`);
    res.on('finish', () => {
      const ct = String(res.getHeader('content-type') || '');
      console.info(
        `[api-diag] 5. Response sent to frontend: ${req.method} ${req.originalUrl} status=${res.statusCode} ct=${ct} ms=${Date.now() - startMs}`
      );
    });
    next();
  });

  // Handle malformed JSON request bodies cleanly
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (
      err &&
      typeof err === 'object' &&
      'type' in err &&
      (err as { type?: string }).type === 'entity.parse.failed'
    ) {
      res.status(400).json({
        success: false,
        error: { code: 'bad_request', message: 'Dữ liệu JSON gửi lên máy chủ không hợp lệ.' },
        errors: [{ code: 'bad_request', message: 'Dữ liệu JSON gửi lên máy chủ không hợp lệ.' }],
      });
      return;
    }
    if (
      err &&
      typeof err === 'object' &&
      'type' in err &&
      (err as { type?: string }).type === 'entity.too.large'
    ) {
      res.status(413).json({
        success: false,
        error: {
          code: 'bad_request',
          message: 'Kích thước dữ liệu gửi lên vượt quá giới hạn cho phép.',
        },
        errors: [
          {
            code: 'bad_request',
            message: 'Kích thước dữ liệu gửi lên vượt quá giới hạn cho phép.',
          },
        ],
      });
      return;
    }
    next(err);
  });

  // Read-only configuration & backend health endpoint (never exposes secrets)
  app.get('/api/ai/status', (_req: Request, res: Response) => {
    const providers = getProvidersSnapshot();
    const activeProvider = providers.find((p) => p.configured && p.enabled);
    const anyConfigured = providers.some((p) => p.configured);
    const configured = Boolean(activeProvider);
    res.json({
      backendAvailable: true,
      configured,
      anyConfigured,
      state: configured ? 'ready' : 'not_configured',
      model: activeProvider?.model || GEMINI_MODEL,
      providers,
    });
  });

  // Enable / disable a provider in server runtime priority chain
  app.post('/api/ai/providers/toggle', (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown> | undefined;
    const provider = body?.provider;
    const enabled = body?.enabled;
    if (!isAllowedAiProvider(provider) || typeof enabled !== 'boolean') {
      res.status(400).json({
        success: false,
        errorCode: 'INVALID_RECIPE_DATA',
        message: 'Thiếu hoặc sai tham số provider / enabled.',
      });
      return;
    }

    setProviderEnabled(provider, enabled);
    const providers = getProvidersSnapshot();
    const activeProvider = providers.find((p) => p.configured && p.enabled);
    res.json({
      success: true,
      configured: Boolean(activeProvider),
      anyConfigured: providers.some((p) => p.configured),
      providers,
    });
  });

  // Explicit user-initiated connection verification (supports request-scoped apiKey/model without saving on server)
  app.post('/api/ai/test-connection', async (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown> | undefined;
    const requestedProvider = body?.provider;
    if (requestedProvider !== undefined && !isAllowedAiProvider(requestedProvider)) {
      res.status(400).json({
        ok: false,
        state: 'request_failed',
        model: GEMINI_MODEL,
        checkedAt: new Date().toISOString(),
        message: 'Nhà cung cấp AI không hợp lệ.',
      });
      return;
    }

    const providersBefore = getProvidersSnapshot();
    const targetProvider: AiProviderId = isAllowedAiProvider(requestedProvider)
      ? requestedProvider
      : providersBefore.find((p) => p.configured && p.enabled)?.id || 'gemini';

    const rawApiKey = typeof body?.apiKey === 'string' ? body.apiKey.trim() : '';
    const rawModel = typeof body?.model === 'string' ? body.model.trim() : '';

    if (rawApiKey && (rawApiKey.length < 8 || rawApiKey.length > 512 || /\s/.test(rawApiKey))) {
      res.status(400).json({
        ok: false,
        provider: targetProvider,
        state: 'request_failed',
        model: rawModel || GEMINI_MODEL,
        checkedAt: new Date().toISOString(),
        errorCode: 'INVALID_API_KEY',
        message: 'Định dạng API key không hợp lệ.',
      });
      return;
    }

    if (rawModel && !isValidAiModelId(rawModel)) {
      res.status(400).json({
        ok: false,
        provider: targetProvider,
        state: 'request_failed',
        model: rawModel,
        checkedAt: new Date().toISOString(),
        errorCode: 'MODEL_UNAVAILABLE',
        message: 'Tên model không hợp lệ.',
      });
      return;
    }

    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    try {
      const result = await testAiProviderConnection(targetProvider, {
        signal: controller.signal,
        override: {
          ...(rawApiKey ? { apiKey: rawApiKey } : {}),
          ...(rawModel ? { model: rawModel } : {}),
        },
      });
      const intended =
        result.ok || result.state === 'not_configured'
          ? 200
          : result.httpStatus >= 400
            ? result.httpStatus
            : 503;
      res.status(toProxySafeJsonStatus(intended)).json({
        ...result,
        providers: getProvidersSnapshot(),
        ...(intended >= 400 ? { upstreamStatus: intended } : {}),
      });
    } catch {
      if (!res.headersSent && !res.writableEnded) {
        res.status(500).json({
          ok: false,
          provider: targetProvider,
          state: 'request_failed',
          model: rawModel || GEMINI_MODEL,
          checkedAt: new Date().toISOString(),
          providers: getProvidersSnapshot(),
          message: 'Lỗi nội bộ máy chủ khi kiểm tra kết nối AI.',
        });
      }
    }
  });

  // Live model discovery endpoint (0 generation tokens; supports request-scoped apiKey without saving on server)
  app.post('/api/ai/models', async (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown> | undefined;
    const requestedProvider = body?.provider;
    if (!isAllowedAiProvider(requestedProvider)) {
      res.status(400).json({
        ok: false,
        provider: 'gemini',
        models: [],
        recommendedModel: null,
        errorCode: 'INVALID_RECIPE_DATA',
        message: 'Nhà cung cấp AI không hợp lệ.',
      });
      return;
    }

    const rawApiKey = typeof body?.apiKey === 'string' ? body.apiKey.trim() : '';
    if (rawApiKey && (rawApiKey.length < 8 || rawApiKey.length > 512 || /\s/.test(rawApiKey))) {
      res.status(400).json({
        ok: false,
        provider: requestedProvider,
        models: [],
        recommendedModel: null,
        errorCode: 'INVALID_API_KEY',
        message: 'Định dạng API key không hợp lệ.',
      });
      return;
    }

    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    try {
      const outcome = await discoverAiProviderModels(requestedProvider, {
        signal: controller.signal,
        override: rawApiKey ? { apiKey: rawApiKey } : undefined,
      });
      const intended = outcome.ok ? 200 : outcome.httpStatus >= 400 ? outcome.httpStatus : 200;
      res.status(toProxySafeJsonStatus(intended)).json({
        ok: outcome.ok,
        provider: outcome.provider,
        models: outcome.models,
        recommendedModel: outcome.recommendedModel,
        ...(outcome.errorCode ? { errorCode: outcome.errorCode } : {}),
        ...(outcome.message ? { message: outcome.message } : {}),
        ...(intended >= 400 ? { upstreamStatus: intended } : {}),
      });
    } catch {
      if (!res.headersSent && !res.writableEnded) {
        res.status(500).json({
          ok: false,
          provider: requestedProvider,
          models: [],
          recommendedModel: null,
          errorCode: 'INTERNAL_SERVER_ERROR',
          message: 'Lỗi nội bộ máy chủ khi tải danh sách model khả dụng.',
        });
      }
    }
  });

  // Allowlisted structured AI operations endpoint (blocks arbitrary prompts/models)
  app.post('/api/ai/run', async (req: Request, res: Response) => {
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    try {
      const body = req.body as Record<string, unknown> | undefined;
      const operation = body?.operation;
      console.info(`[api-diag] 2. Route handler entered: /api/ai/run op=${String(operation ?? 'none')}`);

      if (!isAllowedAiOperation(operation)) {
        const msg = 'Tác vụ AI không được hỗ trợ bởi hệ thống.';
        res.status(400).json({
          success: false,
          operation: typeof operation === 'string' ? operation : 'unknown',
          model: GEMINI_MODEL,
          result: null,
          warnings: [],
          errorCode: 'INVALID_RECIPE_DATA',
          message: msg,
          errors: [
            {
              code: 'bad_request',
              errorCode: 'INVALID_RECIPE_DATA',
              message: msg,
            },
          ],
        });
        return;
      }

      const sanitized = validateAndSanitizeAiInput(body?.input);
      if (!sanitized.ok) {
        res.status(400).json({
          success: false,
          operation,
          model: GEMINI_MODEL,
          result: null,
          warnings: [],
          errorCode: 'INVALID_RECIPE_DATA',
          message: sanitized.message,
          errors: [
            {
              code: 'bad_request',
              errorCode: 'INVALID_RECIPE_DATA',
              message: sanitized.message,
            },
          ],
        });
        return;
      }

      const parsedOverrides = sanitizeRequestProviderOverrides(body?.providerOverrides);
      if (!parsedOverrides.ok) {
        res.status(400).json({
          success: false,
          operation,
          model: GEMINI_MODEL,
          result: null,
          warnings: [],
          errorCode: 'INVALID_RECIPE_DATA',
          message: parsedOverrides.message,
          errors: [
            {
              code: 'bad_request',
              errorCode: 'INVALID_RECIPE_DATA',
              message: parsedOverrides.message,
            },
          ],
        });
        return;
      }

      const outcome = await runAiOperation(operation, sanitized.input, {
        signal: controller.signal,
        providerOverrides: parsedOverrides.overrides,
      });
      if (!res.headersSent && !res.writableEnded) {
        if (outcome.body.retryAfterSeconds) {
          res.setHeader('Retry-After', String(outcome.body.retryAfterSeconds));
        }
        const transportStatus = toProxySafeJsonStatus(outcome.httpStatus);
        res.status(transportStatus).json({
          ...outcome.body,
          ...(outcome.httpStatus >= 400 ? { upstreamStatus: outcome.httpStatus } : {}),
        });
      }
    } catch {
      if (!res.headersSent && !res.writableEnded) {
        const msg = 'Máy chủ xử lý AI gặp sự cố nội bộ. Vui lòng thử lại.';
        res.status(500).json({
          success: false,
          operation: 'unknown',
          model: GEMINI_MODEL,
          result: null,
          warnings: [],
          errorCode: 'INTERNAL_SERVER_ERROR',
          message: msg,
          errors: [
            {
              code: 'internal_error',
              errorCode: 'INTERNAL_SERVER_ERROR',
              message: msg,
            },
          ],
        });
      }
    }
  });

  // Helper to map UrlFetchErrorCode to canonical uppercase errorCode
  const mapUrlErrorToCanonical = (code: string): string => {
    switch (code) {
      case 'invalid_url':
      case 'unsupported_protocol':
        return 'INVALID_URL';
      case 'ssrf_blocked':
        return 'SSRF_BLOCKED';
      case 'login_required':
      case 'captcha_or_blocked':
      case 'rate_limited':
      case 'unsupported_content_type':
      case 'page_too_large':
        return 'URL_CONTENT_UNAVAILABLE';
      case 'empty_page':
      case 'extraction_failed':
        return 'EMPTY_CONTENT';
      case 'timeout':
        return 'AI_TIMEOUT';
      case 'website_inaccessible':
      case 'page_not_found':
      case 'upstream_server_error':
      case 'too_many_redirects':
        return 'URL_FETCH_FAILED';
      default:
        return 'INTERNAL_SERVER_ERROR';
    }
  };

  // SSRF-hardened URL fetch + layered JSON-LD & main article extraction
  app.post('/api/import/fetch-url', async (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown> | undefined;
    const rawUrl = body?.url;
    let hostLabel = 'invalid';
    if (typeof rawUrl === 'string') {
      try {
        hostLabel = new URL(rawUrl).hostname;
      } catch {
        hostLabel = 'malformed';
      }
    }
    console.info(`[api-diag] 2. Route handler entered: /api/import/fetch-url host=${hostLabel}`);

    if (!body || typeof rawUrl !== 'string') {
      const msg = 'Thiếu hoặc sai định dạng trường url trong yêu cầu.';
      res.status(400).json({
        success: false,
        errorCode: 'INVALID_URL',
        message: msg,
        error: {
          code: 'invalid_url',
          errorCode: 'INVALID_URL',
          message: msg,
        },
      });
      return;
    }

    const controller = new AbortController();
    // Use res.on('close'), NOT req.on('close'), because express.json() consumes req
    // before this handler runs and Node 22 emits req 'close' while res is still open.
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    try {
      const fetched = await safeFetchPublicResource(rawUrl, {
        accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
        maxBytes: URL_SECURITY_LIMITS.MAX_HTML_BYTES,
        allowedContentTypePrefixes: ['text/html', 'application/xhtml+xml'],
        allowHtmlPrefixOnSizeLimit: true,
        signal: controller.signal,
      });

      if (res.headersSent || res.writableEnded) return;

      const html = decodeHtmlBuffer(fetched.body, fetched.rawContentTypeHeader);
      const safeFinalHostPath = (() => {
        try {
          const u = new URL(fetched.finalUrl);
          return `${u.origin}${u.pathname}`;
        } catch {
          return hostLabel;
        }
      })();
      console.info(
        `[import-diag] Stage A URL fetch: finalUrl="${safeFinalHostPath}" httpStatus=${fetched.statusCode} contentType="${fetched.contentType}" htmlLength=${html.length} truncated=${fetched.truncatedBySizeLimit}`
      );

      if (!html.trim()) {
        if (isFacebookUrl(fetched.finalUrl)) {
          const oembedFallback = await tryMetaOembedPost(fetched.finalUrl, {
            signal: controller.signal,
          });
          if (oembedFallback.succeeded && oembedFallback.postText.trim().length >= 40) {
            const postText = oembedFallback.postText.trim();
            const signals = detectRecipeTextSignals(postText, []);
            const fbPayload: WebpageExtractionResult = {
              url: fetched.finalUrl,
              htmlLang: 'vi',
              pageTitle: oembedFallback.author ? `Bài viết của ${oembedFallback.author}` : 'Bài viết Facebook',
              author: oembedFallback.author,
              accessRestriction: null,
              restrictionReason: null,
              jsonLdRecipes: [],
              mainText: postText.slice(0, 18_000),
              mainTextTruncated: postText.length > 18_000,
              candidateImages: [],
              warnings: [],
              extractionDiagnostics: {
                method: 'facebook_oembed',
                extractedTextLength: postText.length,
                ingredientsFound: signals.ingredientsFound,
                instructionsFound: signals.instructionsFound,
                facebook: {
                  urlKind: classifyFacebookUrl(fetched.finalUrl),
                  oembedAttempted: true,
                  oembedSucceeded: true,
                  oembedReason: oembedFallback.reason,
                },
              },
            };
            res.json({ success: true, data: fbPayload });
            return;
          }
          res.status(toProxySafeJsonStatus(403)).json({
            success: false,
            upstreamStatus: 403,
            url: fetched.finalUrl,
            errorCode: 'FACEBOOK_POST_ACCESS_RESTRICTED',
            message: FACEBOOK_ACCESS_RESTRICTED_MESSAGE,
            error: {
              code: 'facebook_access_restricted',
              errorCode: 'FACEBOOK_POST_ACCESS_RESTRICTED',
              message: FACEBOOK_ACCESS_RESTRICTED_MESSAGE,
            },
          });
          return;
        }
        const msg =
          'Trang web trả về nội dung rỗng. Bạn có thể sao chép nội dung công thức và dùng mục Nhập từ văn bản.';
        res.status(422).json({
          success: false,
          url: fetched.finalUrl,
          errorCode: 'RECIPE_CONTENT_NOT_FOUND',
          message: msg,
          error: {
            code: 'recipe_content_not_found',
            errorCode: 'RECIPE_CONTENT_NOT_FOUND',
            message: msg,
          },
        });
        return;
      }

      if (isFacebookUrl(rawUrl) || isFacebookUrl(fetched.finalUrl)) {
        const fb = await extractFacebookPostContent(html, fetched.finalUrl, {
          signal: controller.signal,
        });
        const fbSignals = detectRecipeTextSignals(fb.postText, []);
        const fbMethodMap: Record<
          typeof fb.diagnostics.method,
          ExtractionDiagnostics['method']
        > = {
          embedded_story_json: 'facebook_story_json',
          mobile_or_post_dom: 'facebook_dom',
          meta_oembed: 'facebook_oembed',
          og_meta: 'og_meta',
          none: 'none',
        };
        const mappedMethod = fbMethodMap[fb.diagnostics.method];

        console.info(
          `[import-diag] Stage B Facebook extraction: kind=${fb.diagnostics.urlKind} method=${mappedMethod} textLen=${fb.diagnostics.extractedTextLength} oembedAttempted=${fb.diagnostics.oembedAttempted} oembedSucceeded=${fb.diagnostics.oembedSucceeded} oembedReason=${fb.diagnostics.oembedReason} restricted=${fb.accessRestricted}`
        );

        if (fb.accessRestricted || !fb.postText.trim()) {
          res.status(toProxySafeJsonStatus(403)).json({
            success: false,
            upstreamStatus: 403,
            url: fb.canonicalPostUrl || fetched.finalUrl,
            errorCode: 'FACEBOOK_POST_ACCESS_RESTRICTED',
            message: fb.restrictionReason || FACEBOOK_ACCESS_RESTRICTED_MESSAGE,
            error: {
              code: fb.restrictionCode || 'facebook_access_restricted',
              errorCode: 'FACEBOOK_POST_ACCESS_RESTRICTED',
              message: fb.restrictionReason || FACEBOOK_ACCESS_RESTRICTED_MESSAGE,
            },
          });
          return;
        }

        const clampedText = fb.postText.trim().slice(0, 18_000);
        const fbResult: WebpageExtractionResult = {
          url: fb.canonicalPostUrl || fetched.finalUrl,
          htmlLang:
            (html.match(/<html\b[^>]*\blang\s*=\s*["']([^"']+)["']/i)?.[1] || 'vi').trim(),
          pageTitle: fb.title,
          author: fb.author,
          accessRestriction: null,
          restrictionReason: null,
          jsonLdRecipes: [],
          mainText: clampedText,
          mainTextTruncated: fb.postText.trim().length > 18_000,
          candidateImages: fb.candidateImages.map((imgUrl, idx) => ({
            url: imgUrl,
            alt: fb.title || `Ảnh bài viết Facebook #${idx + 1}`,
            source: 'og_meta' as const,
          })),
          warnings: fetched.truncatedBySizeLimit
            ? [
                'Trang Facebook có dung lượng HTML lớn; hệ thống chỉ trích xuất nội dung bài viết chính an toàn.',
              ]
            : [],
          extractionDiagnostics: {
            method: mappedMethod,
            extractedTextLength: clampedText.length,
            ingredientsFound: fbSignals.ingredientsFound,
            instructionsFound: fbSignals.instructionsFound,
            facebook: {
              urlKind: fb.diagnostics.urlKind,
              oembedAttempted: fb.diagnostics.oembedAttempted,
              oembedSucceeded: fb.diagnostics.oembedSucceeded,
              oembedReason: fb.diagnostics.oembedReason,
            },
          },
        };

        res.json({
          success: true,
          data: fbResult,
        });
        return;
      }

      const extracted = extractWebpageContent(html, fetched.finalUrl);
      const diag = extracted.extractionDiagnostics;
      console.info(
        `[import-diag] Stage B HTML extraction: title="${extracted.pageTitle.slice(0, 80)}" method=${diag?.method || 'unknown'} textLen=${diag?.extractedTextLength ?? extracted.mainText.trim().length} jsonLdCount=${extracted.jsonLdRecipes.length} ingredientsFound=${Boolean(diag?.ingredientsFound)} instructionsFound=${Boolean(diag?.instructionsFound)}`
      );

      if (extracted.accessRestriction) {
        const msg =
          extracted.restrictionReason ||
          'Trang web hạn chế truy cập tự động. Hãy sao chép công thức và dán vào mục Nhập từ văn bản.';
        res.status(toProxySafeJsonStatus(403)).json({
          success: false,
          upstreamStatus: 403,
          url: extracted.url,
          errorCode: 'URL_CONTENT_UNAVAILABLE',
          message: msg,
          error: {
            code: extracted.accessRestriction,
            errorCode: 'URL_CONTENT_UNAVAILABLE',
            message: msg,
          },
        });
        return;
      }

      // Pre-Gemini validation: reject pages that contain neither structured recipe data nor recipe text signals
      const trimmedMainLen = extracted.mainText.trim().length;
      const hasAnyRecipeSignal = Boolean(diag?.ingredientsFound || diag?.instructionsFound);
      const unusableForRecipe =
        extracted.jsonLdRecipes.length === 0 &&
        (trimmedMainLen < 60 || (trimmedMainLen < 300 && !hasAnyRecipeSignal));

      if (unusableForRecipe) {
        if (fetched.truncatedBySizeLimit && trimmedMainLen < 60) {
          const msg =
            'Nội dung trang web vượt quá giới hạn dung lượng an toàn (2 MB) và không tìm thấy công thức ở phần đầu trang. Hãy sao chép văn bản công thức và dùng mục Nhập từ văn bản.';
          res.status(413).json({
            success: false,
            url: extracted.url,
            errorCode: 'URL_CONTENT_UNAVAILABLE',
            message: msg,
            error: {
              code: 'page_too_large',
              errorCode: 'URL_CONTENT_UNAVAILABLE',
              message: msg,
            },
          });
          return;
        }
        const msg =
          'Không tìm thấy nội dung công thức nấu ăn rõ ràng từ URL này (trang có thể chặn truy cập tự động, dựng bằng JavaScript động hoặc không phải trang công thức). Vui lòng sao chép công thức và dùng mục Nhập từ văn bản.';
        res.status(422).json({
          success: false,
          url: extracted.url,
          errorCode: 'RECIPE_CONTENT_NOT_FOUND',
          message: msg,
          error: {
            code: 'recipe_content_not_found',
            errorCode: 'RECIPE_CONTENT_NOT_FOUND',
            message: msg,
          },
        });
        return;
      }

      if (fetched.truncatedBySizeLimit) {
        extracted.warnings.unshift(
          'Trang web nguồn có dung lượng HTML lớn (vượt 2 MB); hệ thống chỉ xử lý phần nội dung an toàn đầu trang.'
        );
      }

      res.json({
        success: true,
        data: extracted,
      });
    } catch (err) {
      if (res.headersSent || res.writableEnded) return;
      if (err instanceof UrlSecurityError) {
        if (
          isFacebookUrl(rawUrl) &&
          (err.code === 'login_required' ||
            err.code === 'captcha_or_blocked' ||
            err.code === 'rate_limited')
        ) {
          const oembedFallback = await tryMetaOembedPost(rawUrl, {
            signal: controller.signal,
          });
          if (res.headersSent || res.writableEnded) return;
          if (oembedFallback.succeeded && oembedFallback.postText.trim().length >= 40) {
            const postText = oembedFallback.postText.trim().slice(0, 18_000);
            const signals = detectRecipeTextSignals(postText, []);
            const fbPayload: WebpageExtractionResult = {
              url: rawUrl,
              htmlLang: 'vi',
              pageTitle: oembedFallback.author
                ? `Bài viết của ${oembedFallback.author}`
                : 'Bài viết Facebook',
              author: oembedFallback.author,
              accessRestriction: null,
              restrictionReason: null,
              jsonLdRecipes: [],
              mainText: postText,
              mainTextTruncated: false,
              candidateImages: [],
              warnings: [],
              extractionDiagnostics: {
                method: 'facebook_oembed',
                extractedTextLength: postText.length,
                ingredientsFound: signals.ingredientsFound,
                instructionsFound: signals.instructionsFound,
                facebook: {
                  urlKind: classifyFacebookUrl(rawUrl),
                  oembedAttempted: true,
                  oembedSucceeded: true,
                  oembedReason: oembedFallback.reason,
                },
              },
            };
            res.json({ success: true, data: fbPayload });
            return;
          }

          res.status(toProxySafeJsonStatus(err.httpStatus)).json({
            success: false,
            upstreamStatus: err.httpStatus,
            errorCode: 'FACEBOOK_POST_ACCESS_RESTRICTED',
            message: FACEBOOK_ACCESS_RESTRICTED_MESSAGE,
            error: {
              code: err.code,
              errorCode: 'FACEBOOK_POST_ACCESS_RESTRICTED',
              message: FACEBOOK_ACCESS_RESTRICTED_MESSAGE,
            },
          });
          return;
        }
        const canonical = mapUrlErrorToCanonical(err.code);
        res.status(toProxySafeJsonStatus(err.httpStatus)).json({
          success: false,
          upstreamStatus: err.httpStatus,
          errorCode: canonical,
          message: err.message,
          error: {
            code: err.code,
            errorCode: canonical,
            message: err.message,
          },
        });
        return;
      }
      const msg =
        'Không thể tải trang web này. Bạn có thể sao chép nội dung và dùng mục Nhập từ văn bản.';
      res.status(toProxySafeJsonStatus(502)).json({
        success: false,
        upstreamStatus: 502,
        errorCode: 'URL_FETCH_FAILED',
        message: msg,
        error: {
          code: 'website_inaccessible',
          errorCode: 'URL_FETCH_FAILED',
          message: msg,
        },
      });
    }
  });

  // SSRF-hardened & magic-byte verified image proxy for local IndexedDB Blob storage
  app.post('/api/import/fetch-image', async (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown> | undefined;
    const rawUrl = body?.imageUrl ?? body?.url;

    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    try {
      const img = await fetchVerifiedPublicImage(typeof rawUrl === 'string' ? rawUrl : '', {
        signal: controller.signal,
      });
      if (res.headersSent || res.writableEnded) return;
      res.setHeader('Content-Type', img.mimeType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).send(img.buffer);
    } catch (err) {
      if (res.headersSent || res.writableEnded) return;
      if (err instanceof UrlSecurityError) {
        res.status(toProxySafeJsonStatus(err.httpStatus)).json({
          success: false,
          upstreamStatus: err.httpStatus,
          error: {
            code: err.code,
            message: err.message,
          },
        });
        return;
      }
      res.status(toProxySafeJsonStatus(502)).json({
        success: false,
        upstreamStatus: 502,
        error: {
          code: 'image_download_failed',
          message: 'Không thể tải ảnh từ đường dẫn này.',
        },
      });
    }
  });

  // Unknown /api/* endpoints return JSON 404 rather than HTML SPA fallback
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({
      success: false,
      error: { code: 'not_found', message: 'API endpoint không tồn tại.' },
      errors: [{ code: 'not_found', message: 'API endpoint không tồn tại.' }],
    });
  });

  // Final /api/* JSON error fallback so Express never sends HTML error pages to API callers
  app.use('/api', (_err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent || res.writableEnded) return;
    res.status(500).json({
      success: false,
      error: {
        code: 'internal_error',
        message: 'Máy chủ gặp sự cố nội bộ khi xử lý yêu cầu API.',
      },
      errors: [
        {
          code: 'internal_error',
          message: 'Máy chủ gặp sự cố nội bộ khi xử lý yêu cầu API.',
        },
      ],
    });
  });

  return app;
}

async function startServer() {
  const app = createApp();
  const port = Number(process.env.PORT) || 3000;
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req: Request, res: Response) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`So Cong Thuc server listening on http://0.0.0.0:${port}`);
  });
}

// Start HTTP server only when executed directly (allows importing createApp in tests)
const isDirectExecution =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectExecution) {
  void startServer();
}
