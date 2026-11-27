export type NormalizedAiErrorCode =
  | 'not_configured'
  | 'invalid_api_key'
  | 'quota_exceeded'
  | 'rate_limited'
  | 'model_unavailable'
  | 'timeout'
  | 'bad_request'
  | 'invalid_ai_response'
  | 'ai_blocked'
  | 'unavailable';

export type CanonicalAiErrorCode =
  | 'AI_SERVICE_UNAVAILABLE'
  | 'API_QUOTA_EXCEEDED'
  | 'AI_TIMEOUT'
  | 'INVALID_API_KEY'
  | 'MODEL_UNAVAILABLE'
  | 'AI_INVALID_RESPONSE'
  | 'INVALID_RECIPE_DATA'
  | 'ALL_AI_PROVIDERS_UNAVAILABLE'
  | 'INTERNAL_SERVER_ERROR';

export type Quota429Cause =
  | 'quota_limit_zero'
  | 'quota_exhausted'
  | 'rate_limited'
  | 'overloaded'
  | 'unknown';

export function classify429Cause(rawText: string): Quota429Cause {
  const lower = rawText.toLowerCase();
  // Google Gemini returns limit: 0 or limit=0 when free-tier is disabled / billing unlinked for a model/project
  if (
    /\blimit\s*[:=]\s*0\b/i.test(rawText) ||
    /"limit"\s*:\s*"?0"?/i.test(rawText) ||
    lower.includes('free_tier_requests') && lower.includes('limit: 0') ||
    lower.includes('does not have access to free tier')
  ) {
    return 'quota_limit_zero';
  }
  if (
    lower.includes('overloaded') ||
    lower.includes('high demand') ||
    lower.includes('temporarily overloaded') ||
    lower.includes('try again later')
  ) {
    return 'overloaded';
  }
  if (
    lower.includes('per_day') ||
    lower.includes('perday') ||
    lower.includes('daily') ||
    lower.includes('requestsperday') ||
    lower.includes('tokensperday') ||
    lower.includes('exceeded your current quota') ||
    lower.includes('insufficient_quota')
  ) {
    return 'quota_exhausted';
  }
  if (
    lower.includes('per_minute') ||
    lower.includes('perminute') ||
    lower.includes('requestsperminute') ||
    lower.includes('tokensperminute') ||
    lower.includes('rate_limit') ||
    lower.includes('rate limit') ||
    lower.includes('too many requests') ||
    lower.includes('rpm') ||
    lower.includes('tpm')
  ) {
    return 'rate_limited';
  }
  if (lower.includes('quota') || lower.includes('resource_exhausted')) {
    return 'quota_exhausted';
  }
  return 'unknown';
}

export interface NormalizedAiError {
  httpStatus: number;
  code: NormalizedAiErrorCode;
  errorCode: CanonicalAiErrorCode;
  quotaReason?: Quota429Cause;
  message: string;
  retryable: boolean;
  retryAfterSeconds?: number;
}

export function extractRetryAfterSeconds(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const obj = err as {
    headers?: { get?: (name: string) => string | null; [key: string]: unknown };
    response?: { headers?: { get?: (name: string) => string | null; [key: string]: unknown } };
    message?: string;
  };

  const readHeader = (
    headers: { get?: (name: string) => string | null; [key: string]: unknown } | undefined,
    name: string
  ): string | null => {
    if (!headers) return null;
    if (typeof headers.get === 'function') {
      return headers.get(name);
    }
    const val = headers[name] ?? headers[name.toLowerCase()];
    return typeof val === 'string' ? val : null;
  };

  const rawHeader =
    readHeader(obj.headers, 'retry-after') ?? readHeader(obj.response?.headers, 'retry-after');
  if (rawHeader) {
    const trimmed = rawHeader.trim();
    if (/^\d+$/.test(trimmed)) {
      const secs = Number.parseInt(trimmed, 10);
      if (secs > 0 && secs <= 300) return secs;
    }
    const parsedDate = Date.parse(trimmed);
    if (Number.isFinite(parsedDate)) {
      const diffSecs = Math.ceil((parsedDate - Date.now()) / 1000);
      if (diffSecs > 0 && diffSecs <= 300) return diffSecs;
    }
  }

  const msg = typeof obj.message === 'string' ? obj.message : '';
  const rpcDelayMatch =
    msg.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i) ||
    msg.match(/retry\s+in\s+(\d+(?:\.\d+)?)s/i);
  if (rpcDelayMatch) {
    const secs = Math.ceil(Number.parseFloat(rpcDelayMatch[1]));
    if (Number.isFinite(secs) && secs > 0 && secs <= 300) return secs;
  }

  return undefined;
}

export function mapAiErrorCodeToCanonical(code: string): CanonicalAiErrorCode {
  switch (code) {
    case 'quota_exceeded':
    case 'rate_limited':
      return 'API_QUOTA_EXCEEDED';
    case 'timeout':
      return 'AI_TIMEOUT';
    case 'invalid_api_key':
      return 'INVALID_API_KEY';
    case 'model_unavailable':
      return 'MODEL_UNAVAILABLE';
    case 'invalid_ai_response':
    case 'ai_blocked':
      return 'AI_INVALID_RESPONSE';
    case 'bad_request':
      return 'INVALID_RECIPE_DATA';
    case 'not_configured':
    case 'unavailable':
      return 'AI_SERVICE_UNAVAILABLE';
    default:
      return 'INTERNAL_SERVER_ERROR';
  }
}

export function scrubSensitiveDetails(text: string): string {
  // Never echo API keys or Authorization tokens in logs or error payloads
  return text
    .replace(/AIza[0-9A-Za-z\-_]{20,}/g, '[REDACTED]')
    .replace(/gsk_[0-9A-Za-z\-_]{16,}/g, '[REDACTED]')
    .replace(/sk-or-v1-[0-9A-Za-z\-_]{16,}/g, '[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]');
}

export function normalizeProviderError(
  err: unknown,
  providerLabel = 'AI',
  overrideStatus?: number
): NormalizedAiError {
  const rawMessage =
    err instanceof Error ? scrubSensitiveDetails(err.message) : scrubSensitiveDetails(String(err ?? ''));
  const lower = rawMessage.toLowerCase();
  const retryAfterSeconds = extractRetryAfterSeconds(err);

  const rawStatus =
    overrideStatus ??
    (typeof err === 'object' && err !== null && 'status' in err
      ? Number((err as { status?: unknown }).status)
      : NaN);
  const status = Number.isFinite(rawStatus) ? rawStatus : NaN;

  if (lower.includes('timeout') || lower.includes('timed out') || lower.includes('aborted')) {
    return {
      httpStatus: 504,
      code: 'timeout',
      errorCode: 'AI_TIMEOUT',
      message: `Yêu cầu tới ${providerLabel} bị quá thời gian phản hồi. Vui lòng thử lại.`,
      retryable: true,
    };
  }

  if (
    status === 401 ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('invalid api key') ||
    lower.includes('invalid_api_key') ||
    lower.includes('unauthorized') ||
    lower.includes('invalid authentication')
  ) {
    return {
      httpStatus: 401,
      code: 'invalid_api_key',
      errorCode: 'INVALID_API_KEY',
      message: `Xác thực thất bại với ${providerLabel} (HTTP 401): API key không hợp lệ.`,
      retryable: false,
    };
  }

  if (status === 403 || lower.includes('permission_denied') || lower.includes('forbidden')) {
    return {
      httpStatus: 403,
      code: 'invalid_api_key',
      errorCode: 'INVALID_API_KEY',
      message: `Bị từ chối quyền truy cập từ ${providerLabel} (HTTP 403): API key không đủ quyền hoặc bị hạn chế với model này.`,
      retryable: false,
    };
  }

  if (
    status === 429 ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota') ||
    lower.includes('rate_limit') ||
    lower.includes('rate limit')
  ) {
    const cause = classify429Cause(rawMessage);
    const waitHint = retryAfterSeconds ? ` (thử lại sau khoảng ${retryAfterSeconds} giây)` : '';
    if (cause === 'quota_limit_zero') {
      return {
        httpStatus: 429,
        code: 'quota_exceeded',
        errorCode: 'API_QUOTA_EXCEEDED',
        quotaReason: 'quota_limit_zero',
        message: `Dự án/API key ${providerLabel} hiện có hạn mức bằng 0 (limit: 0) cho model này (HTTP 429). Hãy kiểm tra Billing/Quota trên Google AI Studio hoặc chọn model khả dụng khác.`,
        retryable: false,
        ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
      };
    }
    if (cause === 'overloaded') {
      return {
        httpStatus: 429,
        code: 'rate_limited',
        errorCode: 'API_QUOTA_EXCEEDED',
        quotaReason: 'overloaded',
        message: `Máy chủ ${providerLabel} đang quá tải tạm thời (HTTP 429)${waitHint}.`,
        retryable: false,
        ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
      };
    }
    if (cause === 'rate_limited') {
      return {
        httpStatus: 429,
        code: 'rate_limited',
        errorCode: 'API_QUOTA_EXCEEDED',
        quotaReason: 'rate_limited',
        message: `Đang vượt giới hạn tốc độ gửi yêu cầu (RPM/TPM) tới ${providerLabel} (HTTP 429)${waitHint}.`,
        retryable: false,
        ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
      };
    }
    return {
      httpStatus: 429,
      code: 'quota_exceeded',
      errorCode: 'API_QUOTA_EXCEEDED',
      quotaReason: cause === 'unknown' ? 'quota_exhausted' : cause,
      message: `Đã vượt quá hạn mức sử dụng (quota) của ${providerLabel} (HTTP 429)${waitHint}.`,
      retryable: false,
      ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
    };
  }

  if (
    status === 404 ||
    lower.includes('not_found') ||
    lower.includes('model_not_found') ||
    lower.includes('model_decommissioned') ||
    lower.includes('decommissioned') ||
    lower.includes('no endpoints found') ||
    lower.includes('does not exist') ||
    lower.includes('you do not have access to it') ||
    (lower.includes('model') &&
      (lower.includes('not found') ||
        lower.includes('not supported') ||
        lower.includes('is not supported') ||
        lower.includes('unknown model') ||
        lower.includes('unavailable')))
  ) {
    return {
      httpStatus: 502,
      code: 'model_unavailable',
      errorCode: 'MODEL_UNAVAILABLE',
      message: `Mô hình của ${providerLabel} hiện không khả dụng, đã ngừng hỗ trợ hoặc không nằm trong quyền truy cập của key này.`,
      retryable: false,
    };
  }

  if (
    status === 502 ||
    status === 503 ||
    status === 504 ||
    lower.includes('"status":"unavailable"') ||
    lower.includes('high demand') ||
    lower.includes('unavailable') ||
    lower.includes('overloaded') ||
    lower.includes('bad gateway') ||
    lower.includes('fetch failed') ||
    lower.includes('econnreset') ||
    lower.includes('econnrefused') ||
    lower.includes('enotfound')
  ) {
    const waitHint = retryAfterSeconds
      ? ` Vui lòng thử lại sau khoảng ${retryAfterSeconds} giây.`
      : ' Vui lòng thử lại sau ít phút.';
    return {
      httpStatus: 503,
      code: 'unavailable',
      errorCode: 'AI_SERVICE_UNAVAILABLE',
      message: `Dịch vụ ${providerLabel} tạm thời quá tải hoặc không khả dụng (HTTP ${Number.isFinite(status) ? status : 503}).${waitHint}`,
      retryable: true,
      ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
    };
  }

  if (status === 400 || lower.includes('invalid argument')) {
    return {
      httpStatus: 400,
      code: 'bad_request',
      errorCode: 'INVALID_RECIPE_DATA',
      message: `Dữ liệu gửi lên ${providerLabel} không hợp lệ.`,
      retryable: false,
    };
  }

  if (lower.includes('json') || lower.includes('schema') || lower.includes('empty response')) {
    return {
      httpStatus: 502,
      code: 'invalid_ai_response',
      errorCode: 'AI_INVALID_RESPONSE',
      message: `Phản hồi từ ${providerLabel} không đúng định dạng cấu trúc mong đợi. Vui lòng thử lại.`,
      retryable: true,
    };
  }

  return {
    httpStatus: 503,
    code: 'unavailable',
    errorCode: 'AI_SERVICE_UNAVAILABLE',
    message: `Không thể kết nối tới dịch vụ ${providerLabel} lúc này. Dữ liệu cục bộ của bạn vẫn an toàn.`,
    retryable: true,
  };
}

export function normalizeGeminiError(err: unknown): NormalizedAiError {
  return normalizeProviderError(err, 'Gemini AI');
}

