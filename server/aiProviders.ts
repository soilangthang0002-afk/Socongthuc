import { GoogleGenAI, ThinkingLevel, type GenerateContentResponse } from '@google/genai';
import {
  AI_LIMITS,
  AI_PROVIDER_DEFAULT_MODELS,
  AI_PROVIDER_ORDER,
  type AiOperation,
  type AiProviderId,
  DEPRECATED_GROQ_MODELS,
  GEMINI_MODEL,
  GROQ_MODEL,
  OPENROUTER_MODEL,
  PREFERRED_GEMINI_MODELS,
  PREFERRED_GROQ_MODELS,
  getServerGeminiApiKey,
  getServerGroqApiKey,
  getServerOpenRouterApiKey,
  isAllowedAiProvider,
  isOpenRouterFreeModel,
  isValidAiModelId,
} from './aiConfig.ts';
import {
  type CanonicalAiErrorCode,
  type Quota429Cause,
  normalizeProviderError,
  scrubSensitiveDetails,
} from './aiErrorHandler.ts';
import { AI_RESPONSE_SCHEMAS } from './aiSchemas.ts';
import { extractJsonObjectText } from './aiValidator.ts';

export const GEMINI_MODELS_LIST_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
export const GROQ_MODELS_LIST_URL = 'https://api.groq.com/openai/v1/models';
export const GROQ_CHAT_COMPLETIONS_URL = 'https://api.groq.com/openai/v1/chat/completions';
export const OPENROUTER_MODELS_LIST_URL = 'https://openrouter.ai/api/v1/models';
export const OPENROUTER_CHAT_COMPLETIONS_URL = 'https://openrouter.ai/api/v1/chat/completions';

export type ProviderConnectionStatus =
  | 'not_configured'
  | 'ready'
  | 'disabled'
  | 'connected'
  | 'quota_exceeded'
  | 'invalid_api_key'
  | 'model_unavailable'
  | 'temporarily_unavailable'
  | 'request_failed';

export interface ProviderRuntimeStatus {
  id: AiProviderId;
  name: string;
  priority: number;
  model: string;
  configured: boolean;
  enabled: boolean;
  freeOnly: boolean;
  connectionStatus: ProviderConnectionStatus;
  lastError: string | null;
  lastErrorCode: string | null;
  lastSuccessAt: string | null;
  lastCheckedAt: string | null;
}

export interface RequestProviderOverride {
  apiKey?: string;
  model?: string;
  enabled?: boolean;
}

export type RequestProviderOverridesMap = Partial<Record<AiProviderId, RequestProviderOverride>>;

export interface AttemptedProviderSummary {
  provider: AiProviderId;
  name: string;
  model: string;
  ok: boolean;
  httpStatus?: number;
  errorCode?: string;
  message?: string;
}

export interface ProviderInvokeParams {
  operation: AiOperation;
  contents: string;
  systemInstruction: string;
  responseSchema: Record<string, unknown>;
  signal?: AbortSignal;
  timeoutMs: number;
  apiKeyOverride?: string;
  modelOverride?: string;
}

export interface ProviderInvokeSuccess {
  ok: true;
  rawText: string;
  modelUsed: string;
}

export interface ProviderInvokeFailure {
  ok: false;
  httpStatus: number;
  code: string;
  errorCode: CanonicalAiErrorCode;
  quotaReason?: Quota429Cause;
  message: string;
  retryable: boolean;
  retryAfterSeconds?: number;
}

export type ProviderInvokeResult = ProviderInvokeSuccess | ProviderInvokeFailure;

export interface ProviderConnectionTestOutcome {
  ok: boolean;
  provider: AiProviderId;
  state:
    | 'not_configured'
    | 'connected'
    | 'request_failed'
    | 'quota_exceeded'
    | 'temporarily_unavailable';
  model: string;
  checkedAt: string;
  message: string;
  httpStatus: number;
  errorCode?: CanonicalAiErrorCode;
  quotaReason?: Quota429Cause;
  retryAfterSeconds?: number;
  availableModels?: string[];
  modelAutoResolved?: boolean;
}

export interface ProviderModelsDiscoveryOutcome {
  ok: boolean;
  provider: AiProviderId;
  models: string[];
  recommendedModel: string | null;
  httpStatus: number;
  errorCode?: CanonicalAiErrorCode;
  message?: string;
}

export interface AiProviderAdapter {
  id: AiProviderId;
  name: string;
  model: string;
  freeOnly: boolean;
  isConfigured: (override?: RequestProviderOverride) => boolean;
  invoke: (params: ProviderInvokeParams) => Promise<ProviderInvokeResult>;
  testConnection: (
    signal?: AbortSignal,
    override?: RequestProviderOverride
  ) => Promise<ProviderConnectionTestOutcome>;
}

interface MutableProviderTelemetry {
  enabled: boolean;
  lastResultStatus: Exclude<ProviderConnectionStatus, 'not_configured' | 'ready' | 'disabled'> | null;
  lastError: string | null;
  lastErrorCode: string | null;
  lastSuccessAt: string | null;
  lastCheckedAt: string | null;
}

const PROVIDER_META: Record<
  AiProviderId,
  { name: string; defaultModel: string; freeOnly: boolean; priority: number }
> = {
  gemini: {
    name: 'Google Gemini',
    defaultModel: GEMINI_MODEL,
    freeOnly: true,
    priority: 1,
  },
  groq: {
    name: 'Groq',
    defaultModel: GROQ_MODEL,
    freeOnly: true,
    priority: 2,
  },
  openrouter: {
    name: 'OpenRouter (Free Only)',
    defaultModel: OPENROUTER_MODEL,
    freeOnly: true,
    priority: 3,
  },
};

const providerTelemetry: Record<AiProviderId, MutableProviderTelemetry> = {
  gemini: {
    enabled: true,
    lastResultStatus: null,
    lastError: null,
    lastErrorCode: null,
    lastSuccessAt: null,
    lastCheckedAt: null,
  },
  groq: {
    enabled: true,
    lastResultStatus: null,
    lastError: null,
    lastErrorCode: null,
    lastSuccessAt: null,
    lastCheckedAt: null,
  },
  openrouter: {
    enabled: true,
    lastResultStatus: null,
    lastError: null,
    lastErrorCode: null,
    lastSuccessAt: null,
    lastCheckedAt: null,
  },
};

export function sanitizeRequestProviderOverrides(raw: unknown):
  | { ok: true; overrides: RequestProviderOverridesMap }
  | { ok: false; message: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, overrides: {} };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, message: 'Cấu hình providerOverrides không hợp lệ.' };
  }

  const out: RequestProviderOverridesMap = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!isAllowedAiProvider(key) || !val || typeof val !== 'object' || Array.isArray(val)) {
      continue;
    }

    const entry = val as Record<string, unknown>;
    const normalized: RequestProviderOverride = {};

    if (typeof entry.apiKey === 'string') {
      const trimmedKey = entry.apiKey.trim();
      if (trimmedKey.length > 0) {
        if (trimmedKey.length < 8 || trimmedKey.length > 512 || /\s/.test(trimmedKey)) {
          return {
            ok: false,
            message: `Định dạng API key cho ${PROVIDER_META[key].name} không hợp lệ.`,
          };
        }
        normalized.apiKey = trimmedKey;
      }
    }

    if (typeof entry.model === 'string' && entry.model.trim().length > 0) {
      const trimmedModel = entry.model.trim();
      if (!isValidAiModelId(trimmedModel)) {
        return {
          ok: false,
          message: `Tên model cho ${PROVIDER_META[key].name} không hợp lệ.`,
        };
      }
      normalized.model = trimmedModel;
    }

    if (typeof entry.enabled === 'boolean') {
      normalized.enabled = entry.enabled;
    }

    out[key] = normalized;
  }

  return { ok: true, overrides: out };
}

export function getServerEnvKeyForProvider(id: AiProviderId): string | null {
  switch (id) {
    case 'gemini':
      return getServerGeminiApiKey();
    case 'groq':
      return getServerGroqApiKey();
    case 'openrouter':
      return getServerOpenRouterApiKey();
  }
}

export function resolveEffectiveApiKey(
  id: AiProviderId,
  override?: RequestProviderOverride
): string | null {
  // User-entered request-scoped key takes priority; falls back to server-side Secret if omitted
  const manualKey = typeof override?.apiKey === 'string' ? override.apiKey.trim() : '';
  if (manualKey) return manualKey;
  return getServerEnvKeyForProvider(id);
}

export function resolveEffectiveModel(
  id: AiProviderId,
  override?: RequestProviderOverride
): string {
  const manualModel = typeof override?.model === 'string' ? override.model.trim() : '';
  if (manualModel && isValidAiModelId(manualModel)) return manualModel;
  return AI_PROVIDER_DEFAULT_MODELS[id];
}

export function isProviderConfigured(
  id: AiProviderId,
  override?: RequestProviderOverride
): boolean {
  return resolveEffectiveApiKey(id, override) !== null;
}

export function isProviderEnabled(id: AiProviderId): boolean {
  return providerTelemetry[id].enabled;
}

export function setProviderEnabled(id: AiProviderId, enabled: boolean): void {
  providerTelemetry[id].enabled = enabled;
}

export function recordProviderSuccess(id: AiProviderId): void {
  const now = new Date().toISOString();
  providerTelemetry[id].lastResultStatus = 'connected';
  providerTelemetry[id].lastError = null;
  providerTelemetry[id].lastErrorCode = null;
  providerTelemetry[id].lastSuccessAt = now;
  providerTelemetry[id].lastCheckedAt = now;
}

export function recordProviderFailure(
  id: AiProviderId,
  code: string,
  errorCode: string,
  message: string
): void {
  const now = new Date().toISOString();
  let status: MutableProviderTelemetry['lastResultStatus'] = 'request_failed';
  if (code === 'quota_exceeded' || code === 'rate_limited' || errorCode === 'API_QUOTA_EXCEEDED') {
    status = 'quota_exceeded';
  } else if (code === 'invalid_api_key' || errorCode === 'INVALID_API_KEY') {
    status = 'invalid_api_key';
  } else if (code === 'model_unavailable' || errorCode === 'MODEL_UNAVAILABLE') {
    status = 'model_unavailable';
  } else if (
    code === 'unavailable' ||
    code === 'timeout' ||
    errorCode === 'AI_SERVICE_UNAVAILABLE' ||
    errorCode === 'AI_TIMEOUT'
  ) {
    status = 'temporarily_unavailable';
  }

  providerTelemetry[id].lastResultStatus = status;
  providerTelemetry[id].lastError = scrubSensitiveDetails(message).slice(0, 320);
  providerTelemetry[id].lastErrorCode = errorCode;
  providerTelemetry[id].lastCheckedAt = now;
}

export function resetProviderRuntimeState(): void {
  for (const id of AI_PROVIDER_ORDER) {
    providerTelemetry[id] = {
      enabled: true,
      lastResultStatus: null,
      lastError: null,
      lastErrorCode: null,
      lastSuccessAt: null,
      lastCheckedAt: null,
    };
  }
}

export function getProvidersSnapshot(): ProviderRuntimeStatus[] {
  return AI_PROVIDER_ORDER.map((id) => {
    const meta = PROVIDER_META[id];
    const configured = isProviderConfigured(id);
    const t = providerTelemetry[id];

    let connectionStatus: ProviderConnectionStatus;
    if (!configured) {
      connectionStatus = 'not_configured';
    } else if (!t.enabled) {
      connectionStatus = 'disabled';
    } else if (t.lastResultStatus) {
      connectionStatus = t.lastResultStatus;
    } else {
      connectionStatus = 'ready';
    }

    return {
      id,
      name: meta.name,
      priority: meta.priority,
      model: meta.defaultModel,
      configured,
      enabled: t.enabled,
      freeOnly: meta.freeOnly,
      connectionStatus,
      lastError: t.lastError,
      lastErrorCode: t.lastErrorCode,
      lastSuccessAt: t.lastSuccessAt,
      lastCheckedAt: t.lastCheckedAt,
    };
  });
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        if (signal?.aborted) {
          reject(new Error('Request aborted'));
          return;
        }
        onAbort = () => reject(new Error('Request aborted'));
        signal?.addEventListener('abort', onAbort, { once: true });
        timer = setTimeout(() => {
          reject(new Error('Request timeout exceeded'));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    if (onAbort) signal?.removeEventListener('abort', onAbort);
  }
}

function convertGenAiSchemaToJsonSchema(node: unknown): unknown {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map(convertGenAiSchemaToJsonSchema);

  const rec = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};

  for (const [k, v] of Object.entries(rec)) {
    if (k === 'nullable') continue;
    if (k === 'type' && typeof v === 'string') {
      const lowerType = v.toLowerCase();
      if (rec.nullable === true) {
        out.type = [lowerType, 'null'];
      } else {
        out.type = lowerType;
      }
      continue;
    }
    if (k === 'properties' && v && typeof v === 'object') {
      const propsOut: Record<string, unknown> = {};
      for (const [pk, pv] of Object.entries(v as Record<string, unknown>)) {
        propsOut[pk] = convertGenAiSchemaToJsonSchema(pv);
      }
      out.properties = propsOut;
      continue;
    }
    if (k === 'items') {
      out.items = convertGenAiSchemaToJsonSchema(v);
      continue;
    }
    out[k] = convertGenAiSchemaToJsonSchema(v);
  }

  return out;
}

export function buildCompactJsonSchemaInstruction(operation: AiOperation): string {
  const jsonSchema = convertGenAiSchemaToJsonSchema(AI_RESPONSE_SCHEMAS[operation]);
  return (
    '\n\nĐỊNH DẠNG ĐẦU RA BẮT BUỘC: Chỉ trả về DUY NHẤT một đối tượng JSON hợp lệ (không markdown, không ```json, không văn bản ngoài JSON) tuân thủ chính xác JSON Schema sau:\n' +
    JSON.stringify(jsonSchema)
  );
}

export function supportsGeminiThinkingLevel(modelId: string): boolean {
  return /^gemini-(3|4)/i.test(modelId.trim());
}

function createGeminiClientWithKey(apiKey: string | null): GoogleGenAI | null {
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function inspectGeminiGenerateResponse(
  response: Pick<GenerateContentResponse, 'text' | 'candidates' | 'promptFeedback'>
):
  | { ok: true; text: string }
  | {
      ok: false;
      httpStatus: number;
      code: 'ai_blocked' | 'invalid_ai_response';
      errorCode: 'AI_INVALID_RESPONSE';
      message: string;
      retryable: boolean;
    } {
  const blockReason = response.promptFeedback?.blockReason;
  if (blockReason) {
    return {
      ok: false,
      httpStatus: 502,
      code: 'ai_blocked',
      errorCode: 'AI_INVALID_RESPONSE',
      message: `Yêu cầu bị bộ lọc an toàn của Gemini AI từ chối (${String(blockReason)}). Bạn có thể chỉnh sửa bớt nội dung thừa hoặc nhập thủ công.`,
      retryable: false,
    };
  }

  const candidates = Array.isArray(response.candidates) ? response.candidates : [];
  const primaryCandidate = candidates[0];
  const finishReason = primaryCandidate?.finishReason
    ? String(primaryCandidate.finishReason).toUpperCase()
    : '';

  if (
    finishReason === 'SAFETY' ||
    finishReason === 'RECITATION' ||
    finishReason === 'PROHIBITED_CONTENT' ||
    finishReason === 'BLOCKLIST' ||
    finishReason === 'SPII'
  ) {
    return {
      ok: false,
      httpStatus: 502,
      code: 'ai_blocked',
      errorCode: 'AI_INVALID_RESPONSE',
      message: `Nội dung phản hồi bị Gemini AI chặn (${finishReason}). Hãy thử rút gọn văn bản chỉ giữ phần công thức hoặc nhập thủ công.`,
      retryable: false,
    };
  }

  let extractedText = typeof response.text === 'string' ? response.text : '';
  if (!extractedText.trim() && primaryCandidate?.content?.parts) {
    extractedText = primaryCandidate.content.parts
      .map((p) => (typeof p?.text === 'string' ? p.text : ''))
      .join('');
  }

  if (!extractedText.trim()) {
    return {
      ok: false,
      httpStatus: 502,
      code: 'invalid_ai_response',
      errorCode: 'AI_INVALID_RESPONSE',
      message:
        finishReason === 'MAX_TOKENS'
          ? 'Phản hồi từ Gemini AI bị ngắt vì quá dài (MAX_TOKENS). Hãy thử thu gọn nội dung công thức.'
          : 'Gemini AI trả về phản hồi trống. Vui lòng thử lại.',
      retryable: finishReason !== 'MAX_TOKENS',
    };
  }

  return { ok: true, text: extractedText };
}

function isGroqGptOssModel(modelId: string): boolean {
  return /^openai\/gpt-oss-/i.test(modelId.trim());
}

export async function fetchAvailableGeminiModels(
  apiKey: string,
  signal?: AbortSignal
): Promise<ProviderModelsDiscoveryOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AI_LIMITS.CONNECTION_TEST_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    const res = await fetch(`${GEMINI_MODELS_LIST_URL}?pageSize=100`, {
      method: 'GET',
      redirect: 'error',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'x-goog-api-key': apiKey,
      },
    });
    const rawBody = await res.text().catch(() => '');
    if (!res.ok) {
      const normalized = normalizeProviderError(
        Object.assign(new Error(scrubSensitiveDetails(rawBody) || `HTTP ${res.status}`), {
          status: res.status,
          headers: res.headers,
        }),
        PROVIDER_META.gemini.name,
        res.status
      );
      return {
        ok: false,
        provider: 'gemini',
        models: [],
        recommendedModel: null,
        httpStatus: normalized.httpStatus,
        errorCode: normalized.errorCode,
        message: normalized.message,
      };
    }

    const parsed = JSON.parse(rawBody) as {
      models?: Array<{
        name?: unknown;
        supportedGenerationMethods?: unknown;
      }>;
    };
    const rawModels = Array.isArray(parsed.models) ? parsed.models : [];
    const usable = rawModels
      .filter((m) => {
        const methods = Array.isArray(m.supportedGenerationMethods)
          ? m.supportedGenerationMethods
          : [];
        return methods.includes('generateContent');
      })
      .map((m) => (typeof m.name === 'string' ? m.name.replace(/^models\//, '').trim() : ''))
      .filter(
        (id) =>
          id.length > 0 &&
          /^gemini-/i.test(id) &&
          !/(embedding|imagen|veo|tts|aqa|robotics|native-audio|live|computer-use|deep-research)/i.test(
            id
          )
      );

    const uniqueModels = Array.from(new Set(usable));
    const preferred =
      PREFERRED_GEMINI_MODELS.find((cand) => uniqueModels.includes(cand)) ??
      uniqueModels.find((id) => /flash/i.test(id)) ??
      uniqueModels[0] ??
      null;

    return {
      ok: true,
      provider: 'gemini',
      models: uniqueModels,
      recommendedModel: preferred,
      httpStatus: 200,
    };
  } catch (err) {
    const normalized = normalizeProviderError(err, PROVIDER_META.gemini.name);
    return {
      ok: false,
      provider: 'gemini',
      models: [],
      recommendedModel: null,
      httpStatus: normalized.httpStatus,
      errorCode: normalized.errorCode,
      message: normalized.message,
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export async function fetchAvailableGroqModels(
  apiKey: string,
  signal?: AbortSignal
): Promise<ProviderModelsDiscoveryOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AI_LIMITS.CONNECTION_TEST_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    const res = await fetch(GROQ_MODELS_LIST_URL, {
      method: 'GET',
      redirect: 'error',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
    });
    const rawBody = await res.text().catch(() => '');
    if (!res.ok) {
      let msg = scrubSensitiveDetails(rawBody) || `HTTP ${res.status}`;
      try {
        const parsedErr = JSON.parse(rawBody) as { error?: { message?: unknown } };
        if (typeof parsedErr?.error?.message === 'string') {
          msg = parsedErr.error.message;
        }
      } catch {
        // ignore
      }
      const normalized = normalizeProviderError(
        Object.assign(new Error(scrubSensitiveDetails(msg)), {
          status: res.status,
          headers: res.headers,
        }),
        PROVIDER_META.groq.name,
        res.status
      );
      return {
        ok: false,
        provider: 'groq',
        models: [],
        recommendedModel: null,
        httpStatus: normalized.httpStatus,
        errorCode: normalized.errorCode,
        message: normalized.message,
      };
    }

    const parsed = JSON.parse(rawBody) as {
      data?: Array<{ id?: unknown; active?: unknown }>;
    };
    const items = Array.isArray(parsed.data) ? parsed.data : [];
    const usable = items
      .filter((m) => m.active !== false)
      .map((m) => (typeof m.id === 'string' ? m.id.trim() : ''))
      .filter(
        (id) =>
          id.length > 0 &&
          !DEPRECATED_GROQ_MODELS.has(id) &&
          !/(whisper|tts|playai|guard|safeguard|canary|orpheus|allam)/i.test(id)
      );

    const uniqueModels = Array.from(new Set(usable));
    const preferred =
      PREFERRED_GROQ_MODELS.find((cand) => uniqueModels.includes(cand)) ??
      uniqueModels[0] ??
      null;

    return {
      ok: true,
      provider: 'groq',
      models: uniqueModels,
      recommendedModel: preferred,
      httpStatus: 200,
    };
  } catch (err) {
    const normalized = normalizeProviderError(err, PROVIDER_META.groq.name);
    return {
      ok: false,
      provider: 'groq',
      models: [],
      recommendedModel: null,
      httpStatus: normalized.httpStatus,
      errorCode: normalized.errorCode,
      message: normalized.message,
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export async function fetchAvailableOpenRouterFreeModels(
  apiKey?: string | null,
  signal?: AbortSignal
): Promise<ProviderModelsDiscoveryOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AI_LIMITS.CONNECTION_TEST_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    const res = await fetch(OPENROUTER_MODELS_LIST_URL, {
      method: 'GET',
      redirect: 'error',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
    });
    const rawBody = await res.text().catch(() => '');
    if (!res.ok) {
      const normalized = normalizeProviderError(
        Object.assign(new Error(scrubSensitiveDetails(rawBody) || `HTTP ${res.status}`), {
          status: res.status,
          headers: res.headers,
        }),
        PROVIDER_META.openrouter.name,
        res.status
      );
      return {
        ok: false,
        provider: 'openrouter',
        models: ['openrouter/free'],
        recommendedModel: 'openrouter/free',
        httpStatus: normalized.httpStatus,
        errorCode: normalized.errorCode,
        message: normalized.message,
      };
    }

    const parsed = JSON.parse(rawBody) as {
      data?: Array<{ id?: unknown }>;
    };
    const items = Array.isArray(parsed.data) ? parsed.data : [];
    const freeIds = items
      .map((m) => (typeof m.id === 'string' ? m.id.trim() : ''))
      .filter((id) => id.length > 0 && isOpenRouterFreeModel(id));

    const uniqueModels = Array.from(new Set(['openrouter/free', ...freeIds])).slice(0, 40);
    return {
      ok: true,
      provider: 'openrouter',
      models: uniqueModels,
      recommendedModel: 'openrouter/free',
      httpStatus: 200,
    };
  } catch (err) {
    const normalized = normalizeProviderError(err, PROVIDER_META.openrouter.name);
    return {
      ok: false,
      provider: 'openrouter',
      models: ['openrouter/free'],
      recommendedModel: 'openrouter/free',
      httpStatus: normalized.httpStatus,
      errorCode: normalized.errorCode,
      message: normalized.message,
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

interface OpenAiCompatEndpointConfig {
  providerId: AiProviderId;
  providerLabel: string;
  endpointUrl: string;
  apiKey: string | null;
  model: string;
  extraHeaders?: Record<string, string>;
}

async function invokeOpenAiCompatibleEndpoint(
  config: OpenAiCompatEndpointConfig,
  params: {
    systemInstruction?: string;
    userContent: string;
    timeoutMs: number;
    signal?: AbortSignal;
    maxTokens?: number;
    useJsonObjectFormat: boolean;
  }
): Promise<ProviderInvokeResult> {
  if (!config.apiKey) {
    const msg = `${config.providerLabel} chưa được cấu hình API key.`;
    return {
      ok: false,
      httpStatus: 503,
      code: 'not_configured',
      errorCode: 'AI_SERVICE_UNAVAILABLE',
      message: msg,
      retryable: false,
    };
  }

  if (config.providerId === 'openrouter' && !isOpenRouterFreeModel(config.model)) {
    const msg =
      'Chỉ cho phép dùng model miễn phí trên OpenRouter (openrouter/free hoặc *:free).';
    return {
      ok: false,
      httpStatus: 502,
      code: 'model_unavailable',
      errorCode: 'MODEL_UNAVAILABLE',
      message: msg,
      retryable: false,
    };
  }

  const executeSingleRequest = async (withJsonFormat: boolean, withReasoningEffort: boolean) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), params.timeoutMs);
    const onExternalAbort = () => controller.abort();
    if (params.signal) {
      if (params.signal.aborted) {
        controller.abort();
      } else {
        params.signal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    try {
      const messages = params.systemInstruction
        ? [
            { role: 'system', content: params.systemInstruction },
            { role: 'user', content: params.userContent },
          ]
        : [{ role: 'user', content: params.userContent }];

      const useReasoningParam =
        withReasoningEffort && config.providerId === 'groq' && isGroqGptOssModel(config.model);

      const response = await fetch(config.endpointUrl, {
        method: 'POST',
        redirect: 'error',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${config.apiKey}`,
          ...(config.extraHeaders || {}),
        },
        body: JSON.stringify({
          model: config.model,
          temperature: 0.2,
          ...(params.maxTokens ? { max_tokens: params.maxTokens } : {}),
          ...(useReasoningParam ? { reasoning_effort: 'low' } : {}),
          ...(withJsonFormat ? { response_format: { type: 'json_object' } } : {}),
          messages,
        }),
      });

      const rawBody = await response.text().catch(() => '');
      return { response, rawBody, timedOut: false };
    } catch (err) {
      if (params.signal?.aborted) {
        return { aborted: true as const };
      }
      const isAbortTimeout =
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError');
      return { error: err, timedOut: isAbortTimeout };
    } finally {
      clearTimeout(timer);
      params.signal?.removeEventListener('abort', onExternalAbort);
    }
  };

  let withJson = params.useJsonObjectFormat;
  let withReasoning = config.providerId === 'groq' && isGroqGptOssModel(config.model);
  let attemptResult = await executeSingleRequest(withJson, withReasoning);

  // Safe HTTP 400 parameter-compatibility fallback (never retry 429)
  if ('response' in attemptResult && attemptResult.response && attemptResult.response.status === 400) {
    if (
      withReasoning &&
      /reasoning_effort|reasoning/i.test(attemptResult.rawBody)
    ) {
      withReasoning = false;
      attemptResult = await executeSingleRequest(withJson, withReasoning);
    }
    if (
      withJson &&
      'response' in attemptResult &&
      attemptResult.response &&
      attemptResult.response.status === 400 &&
      /response_format|json_object|json mode|json_validate_failed|failed_generation|failed to generate json/i.test(
        attemptResult.rawBody
      )
    ) {
      withJson = false;
      attemptResult = await executeSingleRequest(withJson, withReasoning);
    }
  }

  if ('aborted' in attemptResult && attemptResult.aborted) {
    return {
      ok: false,
      httpStatus: 504,
      code: 'timeout',
      errorCode: 'AI_TIMEOUT',
      message: 'Yêu cầu xử lý AI đã bị hủy.',
      retryable: false,
    };
  }

  if ('error' in attemptResult) {
    const normalized = attemptResult.timedOut
      ? normalizeProviderError(new Error('Request timeout exceeded'), config.providerLabel, 504)
      : normalizeProviderError(attemptResult.error, config.providerLabel);
    return {
      ok: false,
      httpStatus: normalized.httpStatus,
      code: normalized.code,
      errorCode: normalized.errorCode,
      ...(normalized.quotaReason ? { quotaReason: normalized.quotaReason } : {}),
      message: normalized.message,
      retryable: normalized.retryable,
      ...(normalized.retryAfterSeconds
        ? { retryAfterSeconds: normalized.retryAfterSeconds }
        : {}),
    };
  }

  const { response, rawBody } = attemptResult;
  const safeBodySnippet = scrubSensitiveDetails(rawBody).slice(0, 1200);

  if (!response.ok) {
    let upstreamMsg = safeBodySnippet || `HTTP ${response.status}`;
    try {
      const parsedErr = JSON.parse(rawBody) as {
        error?: { message?: unknown; code?: unknown };
        message?: unknown;
      };
      const msgCandidate = parsedErr?.error?.message ?? parsedErr?.message;
      const codeCandidate = parsedErr?.error?.code;
      if (typeof msgCandidate === 'string' && msgCandidate.trim()) {
        upstreamMsg = `${codeCandidate ? `${String(codeCandidate)}: ` : ''}${msgCandidate}`;
      }
    } catch {
      // keep safeBodySnippet
    }

    const syntheticErr = Object.assign(new Error(scrubSensitiveDetails(upstreamMsg)), {
      status: response.status,
      headers: response.headers,
    });
    const normalized = normalizeProviderError(
      syntheticErr,
      config.providerLabel,
      response.status
    );
    const enrichedMessage =
      normalized.errorCode === 'MODEL_UNAVAILABLE'
        ? `${normalized.message} (Model: ${config.model})`
        : normalized.message;
    return {
      ok: false,
      httpStatus: normalized.httpStatus,
      code: normalized.code,
      errorCode: normalized.errorCode,
      ...(normalized.quotaReason ? { quotaReason: normalized.quotaReason } : {}),
      message: enrichedMessage,
      retryable: normalized.retryable,
      ...(normalized.retryAfterSeconds
        ? { retryAfterSeconds: normalized.retryAfterSeconds }
        : {}),
    };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    return {
      ok: false,
      httpStatus: 502,
      code: 'invalid_ai_response',
      errorCode: 'AI_INVALID_RESPONSE',
      message: `${config.providerLabel} trả về phản hồi không phải JSON hợp lệ.`,
      retryable: true,
    };
  }

  const payload = parsedJson as {
    model?: unknown;
    choices?: Array<{
      finish_reason?: unknown;
      message?: {
        content?: unknown;
      };
    }>;
  };

  const firstChoice = Array.isArray(payload.choices) ? payload.choices[0] : undefined;
  const finishReason =
    typeof firstChoice?.finish_reason === 'string'
      ? firstChoice.finish_reason.toLowerCase()
      : '';

  if (finishReason === 'content_filter') {
    return {
      ok: false,
      httpStatus: 502,
      code: 'ai_blocked',
      errorCode: 'AI_INVALID_RESPONSE',
      message: `Nội dung phản hồi bị bộ lọc an toàn của ${config.providerLabel} chặn.`,
      retryable: false,
    };
  }

  const rawContent = firstChoice?.message?.content;
  let textContent = '';
  if (typeof rawContent === 'string') {
    textContent = rawContent;
  } else if (Array.isArray(rawContent)) {
    textContent = rawContent
      .map((part) =>
        part && typeof part === 'object' && 'text' in part && typeof part.text === 'string'
          ? part.text
          : ''
      )
      .join('');
  }

  if (!textContent.trim()) {
    return {
      ok: false,
      httpStatus: 502,
      code: 'invalid_ai_response',
      errorCode: 'AI_INVALID_RESPONSE',
      message:
        finishReason === 'length'
          ? `Phản hồi từ ${config.providerLabel} bị ngắt vì quá dài.`
          : `${config.providerLabel} trả về nội dung trống.`,
      retryable: finishReason !== 'length',
    };
  }

  if (
    params.useJsonObjectFormat &&
    finishReason === 'length' &&
    !extractJsonObjectText(textContent)
  ) {
    return {
      ok: false,
      httpStatus: 502,
      code: 'invalid_ai_response',
      errorCode: 'AI_INVALID_RESPONSE',
      message: `Phản hồi JSON từ ${config.providerLabel} bị cắt giữa chừng do vượt giới hạn output (length).`,
      retryable: false,
    };
  }

  const returnedModel =
    typeof payload.model === 'string' && payload.model.trim()
      ? payload.model.trim()
      : config.model;

  return {
    ok: true,
    rawText: textContent,
    modelUsed: returnedModel,
  };
}

export const geminiAdapter: AiProviderAdapter = {
  id: 'gemini',
  name: PROVIDER_META.gemini.name,
  model: GEMINI_MODEL,
  freeOnly: true,
  isConfigured: (override) => isProviderConfigured('gemini', override),
  async invoke(params) {
    const apiKey = resolveEffectiveApiKey('gemini', { apiKey: params.apiKeyOverride });
    const model = resolveEffectiveModel('gemini', { model: params.modelOverride });
    const ai = createGeminiClientWithKey(apiKey);
    if (!ai) {
      return {
        ok: false,
        httpStatus: 503,
        code: 'not_configured',
        errorCode: 'AI_SERVICE_UNAVAILABLE',
        message: 'Google Gemini chưa được cấu hình API key.',
        retryable: false,
      };
    }

    const callGemini = async (withThinking: boolean) =>
      withTimeout(
        ai.models.generateContent({
          model,
          contents: params.contents,
          config: {
            systemInstruction: params.systemInstruction,
            temperature: 0.2,
            maxOutputTokens: 4096,
            responseMimeType: 'application/json',
            responseSchema: params.responseSchema,
            ...(withThinking && supportsGeminiThinkingLevel(model)
              ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
              : {}),
          },
        }),
        params.timeoutMs,
        params.signal
      );

    try {
      let response: GenerateContentResponse;
      try {
        response = await callGemini(true);
      } catch (firstErr) {
        const msgLower = (firstErr instanceof Error ? firstErr.message : String(firstErr ?? '')).toLowerCase();
        const statusCode =
          typeof firstErr === 'object' && firstErr !== null && 'status' in firstErr
            ? Number((firstErr as { status?: unknown }).status)
            : NaN;
        if (
          statusCode === 400 &&
          supportsGeminiThinkingLevel(model) &&
          msgLower.includes('thinking')
        ) {
          response = await callGemini(false);
        } else {
          throw firstErr;
        }
      }

      const inspected = inspectGeminiGenerateResponse(response);
      if (!inspected.ok) {
        return {
          ok: false,
          httpStatus: inspected.httpStatus,
          code: inspected.code,
          errorCode: inspected.errorCode,
          message: inspected.message,
          retryable: inspected.retryable,
        };
      }

      return {
        ok: true,
        rawText: inspected.text,
        modelUsed: model,
      };
    } catch (err) {
      const normalized = normalizeProviderError(err, PROVIDER_META.gemini.name);
      return {
        ok: false,
        httpStatus: normalized.httpStatus,
        code: normalized.code,
        errorCode: normalized.errorCode,
        ...(normalized.quotaReason ? { quotaReason: normalized.quotaReason } : {}),
        message: normalized.message,
        retryable: normalized.retryable,
        ...(normalized.retryAfterSeconds
          ? { retryAfterSeconds: normalized.retryAfterSeconds }
          : {}),
      };
    }
  },
  async testConnection(signal, override) {
    const checkedAt = new Date().toISOString();
    const isManualKey = Boolean(override?.apiKey?.trim());
    const apiKey = resolveEffectiveApiKey('gemini', override);
    const configuredModel = resolveEffectiveModel('gemini', override);
    const explicitModelRequested = Boolean(
      override?.model?.trim() && override.model.trim() !== GEMINI_MODEL
    );
    const ai = createGeminiClientWithKey(apiKey);
    if (!ai || !apiKey) {
      return {
        ok: false,
        provider: 'gemini',
        state: 'not_configured',
        model: configuredModel,
        checkedAt,
        httpStatus: 200,
        message: 'Chưa cấu hình API key cho Google Gemini.',
      };
    }

    // Step 1 (0 generation tokens): verify accessible models on this API key
    const discovery = await fetchAvailableGeminiModels(apiKey, signal);
    if (!discovery.ok && discovery.errorCode === 'INVALID_API_KEY') {
      if (!isManualKey) {
        recordProviderFailure('gemini', 'invalid_api_key', 'INVALID_API_KEY', discovery.message || '');
      }
      return {
        ok: false,
        provider: 'gemini',
        state: 'request_failed',
        model: configuredModel,
        checkedAt,
        httpStatus: discovery.httpStatus,
        errorCode: 'INVALID_API_KEY',
        message: discovery.message || 'API key của Google Gemini không hợp lệ.',
      };
    }

    const availableModels = discovery.ok ? discovery.models : [];
    let targetModel = configuredModel;
    let modelAutoResolved = false;

    if (availableModels.length > 0 && !availableModels.includes(configuredModel)) {
      if (!explicitModelRequested && discovery.recommendedModel) {
        targetModel = discovery.recommendedModel;
        modelAutoResolved = true;
      } else if (explicitModelRequested) {
        const preview = availableModels.slice(0, 5).join(', ');
        const msg = `Model "${configuredModel}" không khả dụng với API key Gemini này. Các model khả dụng: ${preview}.`;
        if (!isManualKey) {
          recordProviderFailure('gemini', 'model_unavailable', 'MODEL_UNAVAILABLE', msg);
        }
        return {
          ok: false,
          provider: 'gemini',
          state: 'request_failed',
          model: configuredModel,
          checkedAt,
          httpStatus: 502,
          errorCode: 'MODEL_UNAVAILABLE',
          availableModels,
          message: msg,
        };
      }
    }

    const callCheck = async (withThinking: boolean) =>
      withTimeout(
        ai.models.generateContent({
          model: targetModel,
          contents: 'Reply with a single word: OK',
          config: {
            maxOutputTokens: 16,
            ...(withThinking && supportsGeminiThinkingLevel(targetModel)
              ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
              : {}),
          },
        }),
        AI_LIMITS.CONNECTION_TEST_TIMEOUT_MS,
        signal
      );

    try {
      let response: GenerateContentResponse;
      try {
        response = await callCheck(true);
      } catch (firstErr) {
        const msgLower = (firstErr instanceof Error ? firstErr.message : String(firstErr ?? '')).toLowerCase();
        const statusCode =
          typeof firstErr === 'object' && firstErr !== null && 'status' in firstErr
            ? Number((firstErr as { status?: unknown }).status)
            : NaN;
        if (
          statusCode === 400 &&
          supportsGeminiThinkingLevel(targetModel) &&
          msgLower.includes('thinking')
        ) {
          response = await callCheck(false);
        } else {
          throw firstErr;
        }
      }

      const reply = (response.text ?? '').trim();
      if (!reply) {
        const msg = 'Máy chủ Gemini trả về phản hồi trống khi kiểm tra kết nối.';
        if (!isManualKey) {
          recordProviderFailure('gemini', 'invalid_ai_response', 'AI_INVALID_RESPONSE', msg);
        }
        return {
          ok: false,
          provider: 'gemini',
          state: 'request_failed',
          model: targetModel,
          checkedAt,
          httpStatus: 502,
          errorCode: 'AI_INVALID_RESPONSE',
          ...(availableModels.length > 0 ? { availableModels } : {}),
          ...(modelAutoResolved ? { modelAutoResolved } : {}),
          message: msg,
        };
      }

      if (!isManualKey) recordProviderSuccess('gemini');
      return {
        ok: true,
        provider: 'gemini',
        state: 'connected',
        model: targetModel,
        checkedAt,
        httpStatus: 200,
        ...(availableModels.length > 0 ? { availableModels } : {}),
        ...(modelAutoResolved ? { modelAutoResolved } : {}),
        message: modelAutoResolved
          ? `Kết nối thành công tới Google Gemini (${targetModel} — tự chọn từ danh sách model khả dụng).`
          : `Kết nối thành công tới Google Gemini (${targetModel}).`,
      };
    } catch (err) {
      const normalized = normalizeProviderError(err, PROVIDER_META.gemini.name);
      if (!isManualKey) {
        recordProviderFailure('gemini', normalized.code, normalized.errorCode, normalized.message);
      }
      const state =
        normalized.code === 'quota_exceeded' || normalized.code === 'rate_limited'
          ? 'quota_exceeded'
          : normalized.code === 'unavailable' || normalized.code === 'timeout'
            ? 'temporarily_unavailable'
            : 'request_failed';

      const altHints = availableModels.filter((m) => m !== targetModel).slice(0, 3);
      const extraHint =
        normalized.quotaReason === 'quota_limit_zero' && altHints.length > 0
          ? ` Gợi ý thử model khả dụng trên key này: ${altHints.join(', ')}.`
          : '';

      return {
        ok: false,
        provider: 'gemini',
        state,
        model: targetModel,
        checkedAt,
        httpStatus: normalized.httpStatus,
        errorCode: normalized.errorCode,
        ...(normalized.quotaReason ? { quotaReason: normalized.quotaReason } : {}),
        ...(normalized.retryAfterSeconds
          ? { retryAfterSeconds: normalized.retryAfterSeconds }
          : {}),
        ...(availableModels.length > 0 ? { availableModels } : {}),
        ...(modelAutoResolved ? { modelAutoResolved } : {}),
        message: `${normalized.message}${extraHint}`,
      };
    }
  },
};

export const groqAdapter: AiProviderAdapter = {
  id: 'groq',
  name: PROVIDER_META.groq.name,
  model: GROQ_MODEL,
  freeOnly: true,
  isConfigured: (override) => isProviderConfigured('groq', override),
  async invoke(params) {
    const apiKey = resolveEffectiveApiKey('groq', { apiKey: params.apiKeyOverride });
    const model = resolveEffectiveModel('groq', { model: params.modelOverride });
    const schemaGuide = buildCompactJsonSchemaInstruction(params.operation);
    return invokeOpenAiCompatibleEndpoint(
      {
        providerId: 'groq',
        providerLabel: PROVIDER_META.groq.name,
        endpointUrl: GROQ_CHAT_COMPLETIONS_URL,
        apiKey,
        model,
      },
      {
        systemInstruction: params.systemInstruction + schemaGuide,
        userContent: params.contents,
        timeoutMs: params.timeoutMs,
        signal: params.signal,
        maxTokens: 4096,
        useJsonObjectFormat: true,
      }
    );
  },
  async testConnection(signal, override) {
    const checkedAt = new Date().toISOString();
    const isManualKey = Boolean(override?.apiKey?.trim());
    const apiKey = resolveEffectiveApiKey('groq', override);
    const configuredModel = resolveEffectiveModel('groq', override);
    const explicitModelRequested = Boolean(
      override?.model?.trim() &&
        override.model.trim() !== GROQ_MODEL &&
        !DEPRECATED_GROQ_MODELS.has(override.model.trim())
    );
    if (!apiKey) {
      return {
        ok: false,
        provider: 'groq',
        state: 'not_configured',
        model: configuredModel,
        checkedAt,
        httpStatus: 200,
        message: 'Chưa cấu hình API key cho Groq.',
      };
    }

    // Step 1 (0 tokens): query live Groq /models list to verify active, accessible models
    const discovery = await fetchAvailableGroqModels(apiKey, signal);
    if (!discovery.ok && discovery.errorCode === 'INVALID_API_KEY') {
      if (!isManualKey) {
        recordProviderFailure('groq', 'invalid_api_key', 'INVALID_API_KEY', discovery.message || '');
      }
      return {
        ok: false,
        provider: 'groq',
        state: 'request_failed',
        model: configuredModel,
        checkedAt,
        httpStatus: discovery.httpStatus,
        errorCode: 'INVALID_API_KEY',
        message: discovery.message || 'API key của Groq không hợp lệ.',
      };
    }

    const availableModels = discovery.ok ? discovery.models : [];
    let targetModel = configuredModel;
    let modelAutoResolved = false;

    if (availableModels.length > 0 && !availableModels.includes(configuredModel)) {
      if ((!explicitModelRequested || DEPRECATED_GROQ_MODELS.has(configuredModel)) && discovery.recommendedModel) {
        targetModel = discovery.recommendedModel;
        modelAutoResolved = true;
      } else {
        const preview = availableModels.slice(0, 5).join(', ');
        const msg = `Model Groq "${configuredModel}" không khả dụng hoặc không nằm trong quyền truy cập của key này. Model khả dụng: ${preview}.`;
        if (!isManualKey) {
          recordProviderFailure('groq', 'model_unavailable', 'MODEL_UNAVAILABLE', msg);
        }
        return {
          ok: false,
          provider: 'groq',
          state: 'request_failed',
          model: configuredModel,
          checkedAt,
          httpStatus: 502,
          errorCode: 'MODEL_UNAVAILABLE',
          availableModels,
          message: msg,
        };
      }
    }

    const res = await invokeOpenAiCompatibleEndpoint(
      {
        providerId: 'groq',
        providerLabel: PROVIDER_META.groq.name,
        endpointUrl: GROQ_CHAT_COMPLETIONS_URL,
        apiKey,
        model: targetModel,
      },
      {
        userContent: 'Reply with a single word: OK',
        timeoutMs: AI_LIMITS.CONNECTION_TEST_TIMEOUT_MS,
        signal,
        // openai/gpt-oss-* models emit reasoning tokens before final content even with reasoning_effort='low'
        maxTokens: 128,
        useJsonObjectFormat: false,
      }
    );

    if (res.ok) {
      const verifiedModel = res.modelUsed || targetModel;
      if (!isManualKey) recordProviderSuccess('groq');
      return {
        ok: true,
        provider: 'groq',
        state: 'connected',
        model: verifiedModel,
        checkedAt,
        httpStatus: 200,
        ...(availableModels.length > 0 ? { availableModels } : {}),
        ...(modelAutoResolved ? { modelAutoResolved } : {}),
        message: modelAutoResolved
          ? `Kết nối thành công tới Groq (${verifiedModel} — tự chuyển sang model khả dụng).`
          : `Kết nối thành công tới Groq (${verifiedModel}).`,
      };
    }

    if (!isManualKey) recordProviderFailure('groq', res.code, res.errorCode, res.message);
    const state =
      res.code === 'quota_exceeded' || res.code === 'rate_limited'
        ? 'quota_exceeded'
        : res.code === 'unavailable' || res.code === 'timeout'
          ? 'temporarily_unavailable'
          : 'request_failed';

    return {
      ok: false,
      provider: 'groq',
      state,
      model: targetModel,
      checkedAt,
      httpStatus: res.httpStatus,
      errorCode: res.errorCode,
      ...(res.quotaReason ? { quotaReason: res.quotaReason } : {}),
      ...(res.retryAfterSeconds ? { retryAfterSeconds: res.retryAfterSeconds } : {}),
      ...(availableModels.length > 0 ? { availableModels } : {}),
      ...(modelAutoResolved ? { modelAutoResolved } : {}),
      message: res.message,
    };
  },
};

export const openrouterAdapter: AiProviderAdapter = {
  id: 'openrouter',
  name: PROVIDER_META.openrouter.name,
  model: OPENROUTER_MODEL,
  freeOnly: true,
  isConfigured: (override) => isProviderConfigured('openrouter', override),
  async invoke(params) {
    const apiKey = resolveEffectiveApiKey('openrouter', { apiKey: params.apiKeyOverride });
    const model = resolveEffectiveModel('openrouter', { model: params.modelOverride });
    const schemaGuide = buildCompactJsonSchemaInstruction(params.operation);
    return invokeOpenAiCompatibleEndpoint(
      {
        providerId: 'openrouter',
        providerLabel: PROVIDER_META.openrouter.name,
        endpointUrl: OPENROUTER_CHAT_COMPLETIONS_URL,
        apiKey,
        model,
        extraHeaders: {
          'HTTP-Referer': 'https://localhost',
          'X-Title': 'So Cong Thuc',
        },
      },
      {
        systemInstruction: params.systemInstruction + schemaGuide,
        userContent: params.contents,
        timeoutMs: params.timeoutMs,
        signal: params.signal,
        maxTokens: 4096,
        useJsonObjectFormat: true,
      }
    );
  },
  async testConnection(signal, override) {
    const checkedAt = new Date().toISOString();
    const isManualKey = Boolean(override?.apiKey?.trim());
    const apiKey = resolveEffectiveApiKey('openrouter', override);
    const model = resolveEffectiveModel('openrouter', override);
    if (!apiKey) {
      return {
        ok: false,
        provider: 'openrouter',
        state: 'not_configured',
        model,
        checkedAt,
        httpStatus: 200,
        message: 'Chưa cấu hình API key cho OpenRouter.',
      };
    }

    const res = await invokeOpenAiCompatibleEndpoint(
      {
        providerId: 'openrouter',
        providerLabel: PROVIDER_META.openrouter.name,
        endpointUrl: OPENROUTER_CHAT_COMPLETIONS_URL,
        apiKey,
        model,
        extraHeaders: {
          'HTTP-Referer': 'https://localhost',
          'X-Title': 'So Cong Thuc',
        },
      },
      {
        userContent: 'Reply with a single word: OK',
        timeoutMs: AI_LIMITS.CONNECTION_TEST_TIMEOUT_MS,
        signal,
        maxTokens: 16,
        useJsonObjectFormat: false,
      }
    );

    if (res.ok) {
      if (!isManualKey) recordProviderSuccess('openrouter');
      return {
        ok: true,
        provider: 'openrouter',
        state: 'connected',
        model: res.modelUsed || model,
        checkedAt,
        httpStatus: 200,
        message: `Kết nối thành công tới OpenRouter miễn phí (${res.modelUsed || model}).`,
      };
    }

    if (!isManualKey) recordProviderFailure('openrouter', res.code, res.errorCode, res.message);
    const state =
      res.code === 'quota_exceeded' || res.code === 'rate_limited'
        ? 'quota_exceeded'
        : res.code === 'unavailable' || res.code === 'timeout'
          ? 'temporarily_unavailable'
          : 'request_failed';

    return {
      ok: false,
      provider: 'openrouter',
      state,
      model,
      checkedAt,
      httpStatus: res.httpStatus,
      errorCode: res.errorCode,
      ...(res.quotaReason ? { quotaReason: res.quotaReason } : {}),
      ...(res.retryAfterSeconds ? { retryAfterSeconds: res.retryAfterSeconds } : {}),
      message: res.message,
    };
  },
};

export const DEFAULT_AI_PROVIDER_ADAPTERS: Record<AiProviderId, AiProviderAdapter> = {
  gemini: geminiAdapter,
  groq: groqAdapter,
  openrouter: openrouterAdapter,
};
