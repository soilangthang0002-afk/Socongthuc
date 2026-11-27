import { RecipeExtractionResult } from '../../types/ai';
import { WebpageExtractionResult } from '../../types/import';

export const DEFAULT_RECIPE_WORKER_URL =
  'https://socongthuc.soilangthang0002-c8f.workers.dev';

const WORKER_REQUEST_TIMEOUT_MS = 25_000;
const WORKER_HEALTH_TIMEOUT_MS = 10_000;
const MAX_URL_LENGTH = 2048;

export interface WorkerHealthCheckResult {
  ok: boolean;
  status: string;
  service: string;
  stateless: boolean;
  aiKeysConfiguredInWorker: boolean;
  httpStatus?: number;
  message?: string;
}

export interface WorkerImportApiError {
  code: string;
  errorCode?: string;
  httpStatus?: number;
  retryAfterSeconds?: number;
  message: string;
}

export interface WorkerImportApiResponse {
  success: boolean;
  data?: WebpageExtractionResult;
  extraction?: RecipeExtractionResult | null;
  needsAiStructuring?: boolean;
  error?: WorkerImportApiError;
}

export interface WorkerClientRequestOptions {
  fetchImpl?: typeof fetch;
  workerBaseUrl?: string;
  timeoutMs?: number;
}

function readConfiguredWorkerEnvUrl(): string {
  try {
    const meta = import.meta as unknown as { env?: Record<string, string | undefined> };
    return meta?.env?.VITE_RECIPE_WORKER_URL?.trim() || '';
  } catch {
    return '';
  }
}

export function getWorkerBaseUrl(overrideBaseUrl?: string): string {
  const candidate =
    overrideBaseUrl?.trim() || readConfiguredWorkerEnvUrl() || DEFAULT_RECIPE_WORKER_URL;
  try {
    const parsed = new URL(candidate);
    if (
      (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      !parsed.username &&
      !parsed.password
    ) {
      return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
    }
  } catch {
    // Fall back to verified production Worker URL
  }
  return DEFAULT_RECIPE_WORKER_URL;
}

function validateUrlForWorker(rawInput: string): {
  valid: boolean;
  normalizedUrl: string;
  error?: string;
} {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { valid: false, normalizedUrl: '', error: 'Vui lòng nhập đường dẫn URL công thức.' };
  }
  if (trimmed.length > MAX_URL_LENGTH) {
    return { valid: false, normalizedUrl: '', error: 'Đường dẫn URL vượt quá giới hạn độ dài cho phép.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      normalizedUrl: '',
      error: 'URL không hợp lệ (cần đúng định dạng bắt đầu bằng https:// hoặc http://).',
    };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      valid: false,
      normalizedUrl: '',
      error: 'Ứng dụng chỉ hỗ trợ đường dẫn http:// hoặc https:// công khai.',
    };
  }
  if (parsed.username || parsed.password) {
    return {
      valid: false,
      normalizedUrl: '',
      error: 'URL không được chứa thông tin đăng nhập (username/password).',
    };
  }
  parsed.hash = '';
  return { valid: true, normalizedUrl: parsed.toString() };
}

function isValidWebpageExtractionResult(raw: unknown): raw is WebpageExtractionResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;
  return (
    typeof obj.url === 'string' &&
    typeof obj.mainText === 'string' &&
    Array.isArray(obj.jsonLdRecipes) &&
    Array.isArray(obj.candidateImages) &&
    Array.isArray(obj.warnings)
  );
}

function normalizeWorkerHttpError(
  httpStatus: number,
  payload: {
    errorCode?: unknown;
    message?: unknown;
    error?: { code?: unknown; errorCode?: unknown; message?: unknown };
  },
  retryAfterHeader: string | null
): WorkerImportApiError {
  const innerCode =
    typeof payload.error?.code === 'string' && payload.error.code.trim()
      ? payload.error.code.trim()
      : '';
  const canonicalCode =
    (typeof payload.error?.errorCode === 'string' && payload.error.errorCode.trim()) ||
    (typeof payload.errorCode === 'string' && payload.errorCode.trim()) ||
    '';
  const serverMsg =
    (typeof payload.error?.message === 'string' && payload.error.message.trim()) ||
    (typeof payload.message === 'string' && payload.message.trim()) ||
    '';

  const parsedRetryAfter = retryAfterHeader ? Number.parseInt(retryAfterHeader, 10) : NaN;
  const retryAfterSeconds =
    Number.isFinite(parsedRetryAfter) && parsedRetryAfter > 0 ? parsedRetryAfter : undefined;

  if (canonicalCode === 'FACEBOOK_POST_ACCESS_RESTRICTED' || innerCode === 'facebook_access_restricted') {
    return {
      code: innerCode || 'facebook_access_restricted',
      errorCode: 'FACEBOOK_POST_ACCESS_RESTRICTED',
      httpStatus,
      message:
        serverMsg ||
        'Không thể tự động đọc bài viết Facebook này (có thể yêu cầu đăng nhập, giới hạn quyền riêng tư hoặc chặn truy cập tự động). Hãy sao chép nội dung bài viết và dán vào tab "Từ văn bản".',
    };
  }

  if (httpStatus === 429 || canonicalCode === 'RATE_LIMITED' || innerCode === 'rate_limited') {
    return {
      code: 'rate_limited',
      errorCode: 'RATE_LIMITED',
      httpStatus,
      retryAfterSeconds,
      message:
        serverMsg ||
        `Hệ thống hoặc trang web đích đang giới hạn tần suất truy cập (HTTP 429).${retryAfterSeconds ? ` Vui lòng thử lại sau ${retryAfterSeconds} giây.` : ' Vui lòng đợi một lát hoặc dán nội dung vào tab "Từ văn bản".'}`,
    };
  }

  if (innerCode === 'robots_disallowed') {
    return {
      code: 'robots_disallowed',
      errorCode: 'URL_CONTENT_UNAVAILABLE',
      httpStatus,
      message:
        serverMsg ||
        'Trang web này cấu hình robots.txt không cho phép trích xuất tự động. Hãy sao chép công thức và dán vào tab "Từ văn bản".',
    };
  }

  if (innerCode === 'login_required') {
    return {
      code: 'login_required',
      errorCode: 'URL_CONTENT_UNAVAILABLE',
      httpStatus,
      message:
        serverMsg ||
        'Trang web yêu cầu đăng nhập hoặc gói trả phí để xem công thức. Hãy sao chép nội dung và dán vào tab "Từ văn bản".',
    };
  }

  if (innerCode === 'captcha_or_blocked' || httpStatus === 403) {
    return {
      code: innerCode || 'access_denied',
      errorCode: canonicalCode || 'URL_CONTENT_UNAVAILABLE',
      httpStatus,
      message:
        serverMsg ||
        'Trang web từ chối truy cập tự động hoặc yêu cầu xác minh CAPTCHA (HTTP 403). Hãy sao chép công thức và dán vào tab "Từ văn bản".',
    };
  }

  if (httpStatus === 404 || innerCode === 'page_not_found') {
    return {
      code: 'page_not_found',
      errorCode: canonicalCode || 'URL_FETCH_FAILED',
      httpStatus,
      message: serverMsg || 'Không tìm thấy trang công thức tại đường dẫn này (HTTP 404).',
    };
  }

  if (httpStatus === 504 || innerCode === 'timeout' || canonicalCode === 'AI_TIMEOUT') {
    return {
      code: 'timeout',
      errorCode: 'WORKER_TIMEOUT',
      httpStatus,
      message:
        serverMsg ||
        'Worker xử lý trang web quá thời gian chờ (HTTP 504). Vui lòng thử lại hoặc dùng tab "Từ văn bản".',
    };
  }

  if (httpStatus >= 500) {
    return {
      code: innerCode || 'server_error',
      errorCode: canonicalCode || 'WORKER_SERVER_ERROR',
      httpStatus,
      message:
        serverMsg ||
        `Máy chủ Worker hoặc trang web đích gặp sự cố (HTTP ${httpStatus}). Vui lòng thử lại sau hoặc dùng tab "Từ văn bản".`,
    };
  }

  if (httpStatus === 422 || canonicalCode === 'RECIPE_CONTENT_NOT_FOUND') {
    return {
      code: innerCode || 'recipe_content_not_found',
      errorCode: 'RECIPE_CONTENT_NOT_FOUND',
      httpStatus,
      message:
        serverMsg ||
        'Không tìm thấy nội dung công thức rõ ràng từ URL này. Bạn có thể sao chép nội dung và dán vào tab "Từ văn bản".',
    };
  }

  return {
    code: innerCode || 'fetch_failed',
    errorCode: canonicalCode || 'URL_FETCH_FAILED',
    httpStatus,
    message:
      serverMsg ||
      `Không thể tải trang web từ URL này (HTTP ${httpStatus}). Bạn có thể dùng tab "Từ văn bản".`,
  };
}

function createWorkerTimeoutSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal
): {
  signal: AbortSignal;
  wasTimedOut: () => boolean;
  cleanup: () => void;
} {
  const controller = new AbortController();
  let timedOut = false;

  const timer = globalThis.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    wasTimedOut: () => timedOut,
    cleanup: () => {
      globalThis.clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    },
  };
}

export async function checkWorkerHealth(
  signal?: AbortSignal,
  options?: WorkerClientRequestOptions
): Promise<WorkerHealthCheckResult> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      ok: false,
      status: 'offline',
      service: 'so-cong-thuc-recipe-importer',
      stateless: true,
      aiKeysConfiguredInWorker: false,
      message: 'Thiết bị đang ngoại tuyến.',
    };
  }

  const baseUrl = getWorkerBaseUrl(options?.workerBaseUrl);
  const fetchFn = options?.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const { signal: reqSignal, wasTimedOut, cleanup } = createWorkerTimeoutSignal(
    options?.timeoutMs ?? WORKER_HEALTH_TIMEOUT_MS,
    signal
  );

  try {
    const res = await fetchFn(`${baseUrl}/health`, {
      method: 'GET',
      credentials: 'omit',
      headers: { Accept: 'application/json' },
      signal: reqSignal,
    });
    const text = await res.text().catch(() => '');
    const parsed = JSON.parse(text) as Record<string, unknown>;
    return {
      ok: res.ok && parsed.ok === true,
      status: typeof parsed.status === 'string' ? parsed.status : res.ok ? 'healthy' : 'unhealthy',
      service:
        typeof parsed.service === 'string' ? parsed.service : 'so-cong-thuc-recipe-importer',
      stateless: parsed.stateless === true,
      aiKeysConfiguredInWorker: parsed.aiKeysConfiguredInWorker === true,
      httpStatus: res.status,
    };
  } catch {
    return {
      ok: false,
      status: wasTimedOut() ? 'timeout' : 'unreachable',
      service: 'so-cong-thuc-recipe-importer',
      stateless: true,
      aiKeysConfiguredInWorker: false,
      message: wasTimedOut()
        ? 'Kiểm tra kết nối Cloudflare Worker bị quá thời gian.'
        : 'Không thể kết nối tới Cloudflare Worker.',
    };
  } finally {
    cleanup();
  }
}

export async function importRecipeUrlFromWorker(
  rawUrl: string,
  signal?: AbortSignal,
  options?: WorkerClientRequestOptions
): Promise<WorkerImportApiResponse> {
  const validation = validateUrlForWorker(rawUrl);
  if (!validation.valid) {
    return {
      success: false,
      error: {
        code: 'invalid_url',
        errorCode: 'INVALID_URL',
        message: validation.error || 'URL không hợp lệ.',
      },
    };
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      success: false,
      error: {
        code: 'offline',
        errorCode: 'OFFLINE',
        message: 'Thiết bị đang ngoại tuyến. Không thể tải nội dung từ URL.',
      },
    };
  }

  const baseUrl = getWorkerBaseUrl(options?.workerBaseUrl);
  const endpoint = `${baseUrl}/api/recipe/import`;
  const fetchFn = options?.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const { signal: reqSignal, wasTimedOut, cleanup } = createWorkerTimeoutSignal(
    options?.timeoutMs ?? WORKER_REQUEST_TIMEOUT_MS,
    signal
  );

  try {
    // Strictly send ONLY { url } with no AI keys, cookies, or personal user data.
    // Never retry failed 403/429/rejected requests automatically.
    const res = await fetchFn(endpoint, {
      method: 'POST',
      credentials: 'omit',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ url: validation.normalizedUrl }),
      signal: reqSignal,
    });

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const rawText = await res.text().catch(() => '');
    const trimmed = rawText.trim();

    if (!trimmed) {
      return {
        success: false,
        error: normalizeWorkerHttpError(res.status, {}, res.headers.get('Retry-After')),
      };
    }

    const isLikelyJson =
      contentType.includes('application/json') ||
      contentType.includes('+json') ||
      trimmed.startsWith('{') ||
      trimmed.startsWith('[');

    if (!isLikelyJson) {
      return {
        success: false,
        error: {
          code: res.status === 504 ? 'timeout' : res.status >= 500 ? 'server_error' : 'invalid_response',
          errorCode: res.status === 504 ? 'WORKER_TIMEOUT' : 'WORKER_INVALID_RESPONSE',
          httpStatus: res.status,
          message:
            res.status === 504
              ? 'Cloudflare Worker quá thời gian phản hồi (HTTP 504). Vui lòng thử lại.'
              : res.status >= 500
                ? `Cloudflare Worker gặp sự cố (HTTP ${res.status}). Vui lòng thử lại hoặc chuyển sang tab "Từ văn bản".`
                : 'Cloudflare Worker trả về dữ liệu không đúng định dạng JSON mong đợi.',
        },
      };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return {
        success: false,
        error: {
          code: 'invalid_response',
          errorCode: 'WORKER_INVALID_RESPONSE',
          httpStatus: res.status,
          message: 'Dữ liệu JSON trả về từ Cloudflare Worker bị lỗi cấu trúc.',
        },
      };
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        success: false,
        error: {
          code: 'invalid_response',
          errorCode: 'WORKER_INVALID_RESPONSE',
          httpStatus: res.status,
          message: 'Cloudflare Worker trả về dữ liệu không đúng định dạng đối tượng JSON.',
        },
      };
    }

    const record = parsed as {
      success?: unknown;
      data?: unknown;
      extraction?: RecipeExtractionResult | null;
      needsAiStructuring?: unknown;
      errorCode?: unknown;
      message?: unknown;
      error?: { code?: unknown; errorCode?: unknown; message?: unknown };
    };

    if (!res.ok || record.success !== true) {
      return {
        success: false,
        error: normalizeWorkerHttpError(
          res.status,
          record,
          res.headers.get('Retry-After')
        ),
      };
    }

    if (!isValidWebpageExtractionResult(record.data)) {
      return {
        success: false,
        error: {
          code: 'invalid_response',
          errorCode: 'WORKER_INVALID_RESPONSE',
          httpStatus: res.status,
          message: 'Dữ liệu trích xuất từ Cloudflare Worker bị thiếu trường hoặc sai định dạng.',
        },
      };
    }

    return {
      success: true,
      data: record.data,
      extraction:
        record.extraction && typeof record.extraction === 'object' ? record.extraction : null,
      needsAiStructuring:
        typeof record.needsAiStructuring === 'boolean'
          ? record.needsAiStructuring
          : record.data.jsonLdRecipes.length === 0,
    };
  } catch (err) {
    if (signal?.aborted) {
      return {
        success: false,
        error: {
          code: 'cancelled',
          errorCode: 'CANCELLED',
          message: 'Đã hủy tải trang web theo yêu cầu của bạn.',
        },
      };
    }
    if (wasTimedOut() || (err instanceof DOMException && err.name === 'AbortError')) {
      return {
        success: false,
        error: {
          code: 'timeout',
          errorCode: 'WORKER_TIMEOUT',
          message:
            'Kết nối tới Cloudflare Worker bị quá thời gian chờ. Vui lòng thử lại hoặc dùng tab "Từ văn bản".',
        },
      };
    }
    return {
      success: false,
      error: {
        code: 'network_error',
        errorCode: 'WORKER_UNREACHABLE',
        message:
          'Không thể kết nối tới máy chủ Cloudflare Worker để tải URL. Bạn vẫn có thể sao chép nội dung công thức và dùng tab "Từ văn bản".',
      },
    };
  } finally {
    cleanup();
  }
}
