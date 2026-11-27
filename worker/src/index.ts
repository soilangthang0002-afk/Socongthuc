import {
  classifyFacebookUrl,
  extractFacebookPostContent,
  FACEBOOK_ACCESS_RESTRICTED_MESSAGE,
} from './facebookExtractor.ts';
import {
  buildDeterministicExtractionResult,
  detectRecipeTextSignals,
  extractWebpageContent,
} from './htmlExtractor.ts';
import { extractClientIdentifier, SlidingWindowRateLimiter } from './rateLimiter.ts';
import type {
  ExtractionDiagnostics,
  WebpageExtractionResult,
  WorkerEnv,
  WorkerExecutionContext,
} from './types.ts';
import {
  type FetchLike,
  isFacebookHostname,
  safeFetchPublicHtml,
  URL_SECURITY_LIMITS,
  UrlSecurityError,
} from './urlSecurity.ts';

const DEFAULT_ALLOWED_ORIGINS = [
  'https://soilangthang0002-afk.github.io',
  'http://localhost:3000',
  'http://localhost:5173',
];

function resolveCorsOrigin(request: Request, env: WorkerEnv): string | null {
  const reqOrigin = request.headers.get('Origin')?.trim();
  if (!reqOrigin) return null;

  const rawAllowed = env.ALLOWED_ORIGINS?.trim();
  const allowedList = rawAllowed
    ? rawAllowed
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : DEFAULT_ALLOWED_ORIGINS;

  if (allowedList.includes('*')) {
    return '*';
  }
  if (allowedList.includes(reqOrigin)) {
    return reqOrigin;
  }
  return null;
}

function buildSecurityAndCorsHeaders(
  request: Request,
  env: WorkerEnv,
  extra?: Record<string, string>
): Headers {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    ...extra,
  });

  const allowedOrigin = resolveCorsOrigin(request, env);
  if (allowedOrigin) {
    headers.set('Access-Control-Allow-Origin', allowedOrigin);
    headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    headers.set('Access-Control-Allow-Headers', 'Content-Type, Accept');
    headers.set('Access-Control-Max-Age', '86400');
    if (allowedOrigin !== '*') {
      headers.set('Vary', 'Origin');
    }
  }

  return headers;
}

function jsonResponse(
  request: Request,
  env: WorkerEnv,
  status: number,
  payload: unknown,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: buildSecurityAndCorsHeaders(request, env, extraHeaders),
  });
}

function mapUrlErrorToCanonical(code: UrlSecurityError['code']): string {
  switch (code) {
    case 'invalid_url':
    case 'unsupported_protocol':
      return 'INVALID_URL';
    case 'ssrf_blocked':
      return 'SSRF_BLOCKED';
    case 'robots_disallowed':
    case 'login_required':
    case 'captcha_or_blocked':
    case 'rate_limited':
    case 'unsupported_content_type':
    case 'page_too_large':
      return 'URL_CONTENT_UNAVAILABLE';
    case 'timeout':
      return 'AI_TIMEOUT';
    case 'website_inaccessible':
    case 'page_not_found':
    case 'upstream_server_error':
    case 'too_many_redirects':
      return 'URL_FETCH_FAILED';
  }
}

async function readBoundedJsonBody(
  request: Request,
  maxBytes: number
): Promise<
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; status: number; code: string; errorCode: string; message: string }
> {
  const contentType = (request.headers.get('Content-Type') || '').toLowerCase();
  if (!contentType.includes('application/json')) {
    return {
      ok: false,
      status: 415,
      code: 'unsupported_media_type',
      errorCode: 'INVALID_REQUEST',
      message: 'Yêu cầu phải sử dụng Content-Type: application/json.',
    };
  }

  const contentLengthHeader = request.headers.get('Content-Length');
  if (contentLengthHeader) {
    const declared = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return {
        ok: false,
        status: 413,
        code: 'payload_too_large',
        errorCode: 'PAYLOAD_TOO_LARGE',
        message: 'Kích thước dữ liệu gửi lên vượt quá giới hạn 16 KB.',
      };
    }
  }

  let rawText: string;
  try {
    if (request.body) {
      const reader = request.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => {});
            return {
              ok: false,
              status: 413,
              code: 'payload_too_large',
              errorCode: 'PAYLOAD_TOO_LARGE',
              message: 'Kích thước dữ liệu gửi lên vượt quá giới hạn 16 KB.',
            };
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      const combined = new Uint8Array(total);
      let offset = 0;
      for (const c of chunks) {
        combined.set(c, offset);
        offset += c.byteLength;
      }
      rawText = new TextDecoder('utf-8').decode(combined);
    } else {
      rawText = await request.text();
      if (new TextEncoder().encode(rawText).byteLength > maxBytes) {
        return {
          ok: false,
          status: 413,
          code: 'payload_too_large',
          errorCode: 'PAYLOAD_TOO_LARGE',
          message: 'Kích thước dữ liệu gửi lên vượt quá giới hạn 16 KB.',
        };
      }
    }
  } catch {
    return {
      ok: false,
      status: 400,
      code: 'bad_request',
      errorCode: 'INVALID_REQUEST',
      message: 'Không thể đọc nội dung yêu cầu.',
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return {
      ok: false,
      status: 400,
      code: 'bad_request',
      errorCode: 'INVALID_REQUEST',
      message: 'Dữ liệu JSON gửi lên không hợp lệ.',
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      status: 400,
      code: 'bad_request',
      errorCode: 'INVALID_REQUEST',
      message: 'Dữ liệu gửi lên phải là một đối tượng JSON hợp lệ.',
    };
  }

  return { ok: true, data: parsed as Record<string, unknown> };
}

export interface WorkerHandlerOptions {
  fetchImpl?: FetchLike;
  rateLimiter?: SlidingWindowRateLimiter;
  checkRobots?: boolean;
}

export function createWorkerHandler(options?: WorkerHandlerOptions) {
  const rateLimiter = options?.rateLimiter ?? new SlidingWindowRateLimiter();

  return {
    async fetch(
      request: Request,
      env: WorkerEnv = {},
      _ctx?: WorkerExecutionContext
    ): Promise<Response> {
      const url = new URL(request.url);
      const pathname = url.pathname.replace(/\/+$/, '') || '/';

      if (request.method === 'OPTIONS') {
        const headers = buildSecurityAndCorsHeaders(request, env);
        headers.delete('Content-Type');
        return new Response(null, { status: 204, headers });
      }

      if (pathname === '/health') {
        if (request.method !== 'GET') {
          return jsonResponse(request, env, 405, {
            success: false,
            errorCode: 'METHOD_NOT_ALLOWED',
            message: 'Chỉ hỗ trợ phương thức GET cho /health.',
          });
        }
        return jsonResponse(request, env, 200, {
          ok: true,
          status: 'healthy',
          service: 'so-cong-thuc-recipe-importer',
          timestamp: new Date().toISOString(),
          stateless: true,
          aiKeysConfiguredInWorker: false,
          capabilities: {
            jsonLd: true,
            html: true,
            publicFacebookBestEffort: true,
            ssrfProtection: true,
            robotsCompliance: true,
            rateLimiting: true,
          },
        });
      }

      if (pathname === '/api/recipe/import') {
        if (request.method !== 'POST') {
          return jsonResponse(request, env, 405, {
            success: false,
            errorCode: 'METHOD_NOT_ALLOWED',
            message: 'Chỉ hỗ trợ phương thức POST cho /api/recipe/import.',
            error: {
              code: 'method_not_allowed',
              errorCode: 'METHOD_NOT_ALLOWED',
              message: 'Chỉ hỗ trợ phương thức POST cho /api/recipe/import.',
            },
          });
        }

        const maxReq = Number.parseInt(env.RATE_LIMIT_MAX_REQUESTS || '20', 10);
        const windowSec = Number.parseInt(env.RATE_LIMIT_WINDOW_SECONDS || '60', 10);
        const clientIp = extractClientIdentifier(request);
        const rl = rateLimiter.check(clientIp, {
          maxRequests: Number.isFinite(maxReq) && maxReq > 0 ? maxReq : 20,
          windowMs: (Number.isFinite(windowSec) && windowSec > 0 ? windowSec : 60) * 1000,
        });

        const rlHeaders: Record<string, string> = {
          'X-RateLimit-Limit': String(rl.limit),
          'X-RateLimit-Remaining': String(rl.remaining),
          'X-RateLimit-Reset': String(rl.resetAtEpochSeconds),
        };

        if (!rl.allowed) {
          return jsonResponse(
            request,
            env,
            429,
            {
              success: false,
              errorCode: 'RATE_LIMITED',
              message: `Bạn gửi yêu cầu quá nhanh. Vui lòng thử lại sau ${rl.retryAfterSeconds} giây.`,
              error: {
                code: 'rate_limited',
                errorCode: 'RATE_LIMITED',
                message: `Bạn gửi yêu cầu quá nhanh. Vui lòng thử lại sau ${rl.retryAfterSeconds} giây.`,
              },
            },
            {
              ...rlHeaders,
              'Retry-After': String(rl.retryAfterSeconds),
            }
          );
        }

        const bodyRes = await readBoundedJsonBody(
          request,
          URL_SECURITY_LIMITS.MAX_REQUEST_BODY_BYTES
        );
        if (!bodyRes.ok) {
          return jsonResponse(
            request,
            env,
            bodyRes.status,
            {
              success: false,
              errorCode: bodyRes.errorCode,
              message: bodyRes.message,
              error: {
                code: bodyRes.code,
                errorCode: bodyRes.errorCode,
                message: bodyRes.message,
              },
            },
            rlHeaders
          );
        }

        const rawUrl = bodyRes.data.url;
        if (typeof rawUrl !== 'string') {
          const msg = 'Thiếu hoặc sai định dạng trường url trong yêu cầu.';
          return jsonResponse(
            request,
            env,
            400,
            {
              success: false,
              errorCode: 'INVALID_URL',
              message: msg,
              error: {
                code: 'invalid_url',
                errorCode: 'INVALID_URL',
                message: msg,
              },
            },
            rlHeaders
          );
        }

        try {
          const fetched = await safeFetchPublicHtml(rawUrl, {
            fetchImpl: options?.fetchImpl,
            checkRobots: options?.checkRobots ?? true,
          });

          const isFb = (() => {
            try {
              return (
                isFacebookHostname(new URL(rawUrl).hostname) ||
                isFacebookHostname(new URL(fetched.finalUrl).hostname)
              );
            } catch {
              return false;
            }
          })();

          if (!fetched.html.trim()) {
            if (isFb) {
              return jsonResponse(
                request,
                env,
                403,
                {
                  success: false,
                  url: fetched.finalUrl,
                  errorCode: 'FACEBOOK_POST_ACCESS_RESTRICTED',
                  message: FACEBOOK_ACCESS_RESTRICTED_MESSAGE,
                  error: {
                    code: 'facebook_access_restricted',
                    errorCode: 'FACEBOOK_POST_ACCESS_RESTRICTED',
                    message: FACEBOOK_ACCESS_RESTRICTED_MESSAGE,
                  },
                },
                rlHeaders
              );
            }

            const msg =
              'Trang web trả về nội dung rỗng. Bạn có thể sao chép nội dung công thức và dùng mục Nhập từ văn bản.';
            return jsonResponse(
              request,
              env,
              422,
              {
                success: false,
                url: fetched.finalUrl,
                errorCode: 'RECIPE_CONTENT_NOT_FOUND',
                message: msg,
                error: {
                  code: 'recipe_content_not_found',
                  errorCode: 'RECIPE_CONTENT_NOT_FOUND',
                  message: msg,
                },
              },
              rlHeaders
            );
          }

          if (isFb) {
            const fb = extractFacebookPostContent(fetched.html, fetched.finalUrl);
            if (fb.accessRestricted || !fb.postText.trim()) {
              return jsonResponse(
                request,
                env,
                403,
                {
                  success: false,
                  url: fb.canonicalPostUrl || fetched.finalUrl,
                  errorCode: 'FACEBOOK_POST_ACCESS_RESTRICTED',
                  message: fb.restrictionReason || FACEBOOK_ACCESS_RESTRICTED_MESSAGE,
                  error: {
                    code: fb.restrictionCode || 'facebook_access_restricted',
                    errorCode: 'FACEBOOK_POST_ACCESS_RESTRICTED',
                    message: fb.restrictionReason || FACEBOOK_ACCESS_RESTRICTED_MESSAGE,
                  },
                },
                rlHeaders
              );
            }

            const clampedText = fb.postText.trim().slice(0, 18_000);
            const fbSignals = detectRecipeTextSignals(clampedText, []);
            const fbMethodMap: Record<
              typeof fb.diagnostics.method,
              ExtractionDiagnostics['method']
            > = {
              embedded_story_json: 'facebook_story_json',
              mobile_or_post_dom: 'facebook_dom',
              og_meta: 'og_meta',
              none: 'none',
            };

            const fbData: WebpageExtractionResult = {
              url: fb.canonicalPostUrl || fetched.finalUrl,
              htmlLang:
                (
                  fetched.html.match(/<html\b[^>]*\blang\s*=\s*["']([^"']+)["']/i)?.[1] ||
                  'vi'
                ).trim(),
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
                source: 'og_meta',
              })),
              warnings: fetched.truncatedBySizeLimit
                ? [
                    'Trang Facebook có dung lượng HTML lớn; Worker chỉ trích xuất phần nội dung công khai an toàn.',
                  ]
                : [],
              extractionDiagnostics: {
                method: fbMethodMap[fb.diagnostics.method],
                extractedTextLength: clampedText.length,
                ingredientsFound: fbSignals.ingredientsFound,
                instructionsFound: fbSignals.instructionsFound,
                facebook: {
                  urlKind: classifyFacebookUrl(fetched.finalUrl),
                  oembedAttempted: false,
                  oembedSucceeded: false,
                  oembedReason: fb.diagnostics.oembedReason,
                },
              },
            };

            return jsonResponse(
              request,
              env,
              200,
              {
                success: true,
                data: fbData,
                extraction: null,
                needsAiStructuring: true,
              },
              rlHeaders
            );
          }

          const extracted = extractWebpageContent(fetched.html, fetched.finalUrl);
          if (extracted.accessRestriction) {
            const msg =
              extracted.restrictionReason ||
              'Trang web hạn chế truy cập tự động. Hãy sao chép công thức và dán vào mục Nhập từ văn bản.';
            return jsonResponse(
              request,
              env,
              403,
              {
                success: false,
                url: extracted.url,
                errorCode: 'URL_CONTENT_UNAVAILABLE',
                message: msg,
                error: {
                  code: extracted.accessRestriction,
                  errorCode: 'URL_CONTENT_UNAVAILABLE',
                  message: msg,
                },
              },
              rlHeaders
            );
          }

          const diag = extracted.extractionDiagnostics;
          const trimmedMainLen = extracted.mainText.trim().length;
          const hasAnyRecipeSignal = Boolean(
            diag?.ingredientsFound || diag?.instructionsFound
          );
          const unusableForRecipe =
            extracted.jsonLdRecipes.length === 0 &&
            (trimmedMainLen < 60 || (trimmedMainLen < 300 && !hasAnyRecipeSignal));

          if (unusableForRecipe) {
            if (fetched.truncatedBySizeLimit && trimmedMainLen < 60) {
              const msg =
                'Nội dung trang web vượt quá giới hạn dung lượng an toàn (2 MB) và không tìm thấy công thức ở phần đầu trang.';
              return jsonResponse(
                request,
                env,
                413,
                {
                  success: false,
                  url: extracted.url,
                  errorCode: 'URL_CONTENT_UNAVAILABLE',
                  message: msg,
                  error: {
                    code: 'page_too_large',
                    errorCode: 'URL_CONTENT_UNAVAILABLE',
                    message: msg,
                  },
                },
                rlHeaders
              );
            }

            const msg =
              'Không tìm thấy nội dung công thức nấu ăn rõ ràng từ URL này (trang có thể chặn truy cập tự động, dựng bằng JavaScript động hoặc không phải trang công thức). Vui lòng sao chép công thức và dùng mục Nhập từ văn bản.';
            return jsonResponse(
              request,
              env,
              422,
              {
                success: false,
                url: extracted.url,
                errorCode: 'RECIPE_CONTENT_NOT_FOUND',
                message: msg,
                error: {
                  code: 'recipe_content_not_found',
                  errorCode: 'RECIPE_CONTENT_NOT_FOUND',
                  message: msg,
                },
              },
              rlHeaders
            );
          }

          if (fetched.truncatedBySizeLimit) {
            extracted.warnings.unshift(
              'Trang web nguồn có dung lượng HTML lớn (vượt 2 MB); Worker chỉ xử lý phần nội dung an toàn đầu trang.'
            );
          }

          const deterministicExtraction = buildDeterministicExtractionResult(extracted);
          return jsonResponse(
            request,
            env,
            200,
            {
              success: true,
              data: extracted,
              extraction: deterministicExtraction,
              needsAiStructuring:
                !deterministicExtraction || deterministicExtraction.status !== 'single_recipe',
            },
            rlHeaders
          );
        } catch (err) {
          if (err instanceof UrlSecurityError) {
            const canonical = mapUrlErrorToCanonical(err.code);
            return jsonResponse(
              request,
              env,
              err.httpStatus,
              {
                success: false,
                errorCode: canonical,
                message: err.message,
                error: {
                  code: err.code,
                  errorCode: canonical,
                  message: err.message,
                },
              },
              rlHeaders
            );
          }

          const msg =
            'Không thể tải trang web này. Bạn có thể sao chép nội dung và dùng mục Nhập từ văn bản.';
          return jsonResponse(
            request,
            env,
            502,
            {
              success: false,
              errorCode: 'URL_FETCH_FAILED',
              message: msg,
              error: {
                code: 'website_inaccessible',
                errorCode: 'URL_FETCH_FAILED',
                message: msg,
              },
            },
            rlHeaders
          );
        }
      }

      return jsonResponse(request, env, 404, {
        success: false,
        errorCode: 'NOT_FOUND',
        message: 'API endpoint không tồn tại.',
        error: {
          code: 'not_found',
          errorCode: 'NOT_FOUND',
          message: 'API endpoint không tồn tại.',
        },
      });
    },
  };
}

const worker = createWorkerHandler();
export default worker;
