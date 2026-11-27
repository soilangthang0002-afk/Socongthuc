import type {
  AiConnectionTestResult,
  AiProviderConnectionStatus,
  AiProviderId,
  AttemptedProviderInfo,
  LocalAiProviderEntry,
  LocalAiProviderSummary,
} from '../../types/ai';

export const LOCAL_AI_PROVIDERS_STORAGE_KEY = 'sct_manual_ai_providers_v1';

export const DEFAULT_PROVIDER_MODELS: Record<AiProviderId, string> = {
  gemini: 'gemini-4-hydrogen',
  groq: 'openai/gpt-oss-120b',
  openrouter: 'openrouter/free',
};

export const DEPRECATED_GROQ_MODELS_CLIENT = new Set([
  'llama3-70b-8192',
  'llama3-8b-8192',
  'llama-3.1-70b-versatile',
  'llama-3.2-1b-preview',
  'llama-3.2-3b-preview',
  'llama-3.2-11b-vision-preview',
  'llama-3.2-90b-vision-preview',
  'llama3-groq-70b-8192-tool-use-preview',
  'llama3-groq-8b-8192-tool-use-preview',
  'mixtral-8x7b-32768',
  'gemma2-9b-it',
  'gemma-7b-it',
  'qwen-qwq-32b',
  'qwen/qwen3-32b',
  'groq/compound',
  'groq/compound-mini',
]);

export const PROVIDER_MODEL_PRESETS: Record<
  AiProviderId,
  Array<{ id: string; label: string }>
> = {
  gemini: [
    { id: 'gemini-4-hydrogen', label: 'gemini-4-hydrogen (Mặc định AI Studio)' },
    { id: 'gemini-3.1-flash-lite', label: 'gemini-3.1-flash-lite (Nhanh, nhẹ)' },
    { id: 'gemini-2.5-flash', label: 'gemini-2.5-flash (Ổn định trên free-tier cá nhân)' },
    { id: 'gemini-2.5-flash-lite', label: 'gemini-2.5-flash-lite (Nhẹ, tiết kiệm quota)' },
  ],
  groq: [
    { id: 'openai/gpt-oss-120b', label: 'openai/gpt-oss-120b (Mặc định Groq, hỗ trợ JSON)' },
    { id: 'openai/gpt-oss-20b', label: 'openai/gpt-oss-20b (Nhanh, nhẹ)' },
    { id: 'llama-3.3-70b-versatile', label: 'llama-3.3-70b-versatile (Llama 3.3 70B)' },
    { id: 'llama-3.1-8b-instant', label: 'llama-3.1-8b-instant (Nhanh, giới hạn cao)' },
  ],
  openrouter: [
    { id: 'openrouter/free', label: 'openrouter/free (Router tự chọn model miễn phí)' },
    {
      id: 'meta-llama/llama-3.3-70b-instruct:free',
      label: 'meta-llama/llama-3.3-70b-instruct:free (Miễn phí)',
    },
    { id: 'google/gemma-3-27b-it:free', label: 'google/gemma-3-27b-it:free (Miễn phí)' },
  ],
};

type StoreMap = Record<AiProviderId, LocalAiProviderEntry>;

// Ephemeral fallback ONLY when browser localStorage is unavailable (e.g. Node unit tests)
let memoryFallbackStore: StoreMap | null = null;

function createDefaultStore(): StoreMap {
  return {
    gemini: {
      apiKey: '',
      model: DEFAULT_PROVIDER_MODELS.gemini,
      enabled: true,
      updatedAt: '',
      lastStatus: 'not_configured',
      lastError: null,
      lastCheckedAt: null,
      lastSuccessAt: null,
    },
    groq: {
      apiKey: '',
      model: DEFAULT_PROVIDER_MODELS.groq,
      enabled: true,
      updatedAt: '',
      lastStatus: 'not_configured',
      lastError: null,
      lastCheckedAt: null,
      lastSuccessAt: null,
    },
    openrouter: {
      apiKey: '',
      model: DEFAULT_PROVIDER_MODELS.openrouter,
      enabled: true,
      updatedAt: '',
      lastStatus: 'not_configured',
      lastError: null,
      lastCheckedAt: null,
      lastSuccessAt: null,
    },
  };
}

function readRawStore(): StoreMap {
  const defaults = createDefaultStore();
  if (typeof window === 'undefined' || !window.localStorage) {
    return memoryFallbackStore ? structuredClone(memoryFallbackStore) : defaults;
  }

  try {
    const raw = window.localStorage.getItem(LOCAL_AI_PROVIDERS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<Record<AiProviderId, Partial<LocalAiProviderEntry>>>;
    if (!parsed || typeof parsed !== 'object') return defaults;

    (['gemini', 'groq', 'openrouter'] as AiProviderId[]).forEach((id) => {
      const entry = parsed[id];
      if (!entry || typeof entry !== 'object') return;
      const apiKey = typeof entry.apiKey === 'string' ? entry.apiKey.trim() : '';
      const rawModel = typeof entry.model === 'string' ? entry.model.trim() : '';
      let model = rawModel || DEFAULT_PROVIDER_MODELS[id];
      if (id === 'openrouter' && !isOpenRouterFreeModelClient(model)) {
        model = DEFAULT_PROVIDER_MODELS.openrouter;
      } else if (id === 'groq' && DEPRECATED_GROQ_MODELS_CLIENT.has(model)) {
        model = DEFAULT_PROVIDER_MODELS.groq;
      }
      const availableModels = Array.isArray(entry.availableModels)
        ? Array.from(
            new Set(
              entry.availableModels.filter(
                (m): m is string => typeof m === 'string' && isValidClientModelId(m)
              )
            )
          )
        : undefined;

      defaults[id] = {
        apiKey,
        model,
        enabled: typeof entry.enabled === 'boolean' ? entry.enabled : true,
        updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : '',
        lastStatus: apiKey
          ? entry.lastStatus && entry.lastStatus !== 'not_configured'
            ? entry.lastStatus
            : 'configured'
          : 'not_configured',
        lastError: typeof entry.lastError === 'string' ? entry.lastError : null,
        lastCheckedAt: typeof entry.lastCheckedAt === 'string' ? entry.lastCheckedAt : null,
        lastSuccessAt: typeof entry.lastSuccessAt === 'string' ? entry.lastSuccessAt : null,
        ...(availableModels && availableModels.length > 0 ? { availableModels } : {}),
      };
    });
    return defaults;
  } catch {
    return defaults;
  }
}

function writeRawStore(store: StoreMap): void {
  if (typeof window === 'undefined' || !window.localStorage) {
    memoryFallbackStore = structuredClone(store);
    return;
  }
  window.localStorage.setItem(LOCAL_AI_PROVIDERS_STORAGE_KEY, JSON.stringify(store));
}

export function isOpenRouterFreeModelClient(modelId: string): boolean {
  const trimmed = modelId.trim().toLowerCase();
  return trimmed === 'openrouter/free' || trimmed.endsWith(':free');
}

export function isValidClientModelId(modelId: string): boolean {
  return /^[a-zA-Z0-9._:/-]{2,120}$/.test(modelId.trim());
}

export function maskApiKeyPreview(rawKey: string): string | null {
  const trimmed = rawKey.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 4) return '••••';
  return `••••••••${trimmed.slice(-4)}`;
}

export function validateManualApiKeyFormat(
  rawKey: string
): { valid: true; key: string } | { valid: false; message: string } {
  const trimmed = rawKey.trim();
  if (!trimmed) {
    return { valid: false, message: 'Vui lòng nhập API key trước khi lưu.' };
  }
  if (trimmed.length < 8) {
    return { valid: false, message: 'API key quá ngắn (cần ít nhất 8 ký tự).' };
  }
  if (trimmed.length > 512) {
    return { valid: false, message: 'API key vượt quá độ dài hợp lệ.' };
  }
  if (/\s/.test(trimmed)) {
    return { valid: false, message: 'API key không được chứa khoảng trắng hoặc xuống dòng.' };
  }
  return { valid: true, key: trimmed };
}

export function mapTestResultToProviderStatus(
  res: Pick<AiConnectionTestResult, 'ok' | 'state' | 'errorCode' | 'upstreamStatus'>
): AiProviderConnectionStatus {
  if (res.ok || res.state === 'connected') return 'connected';
  if (res.errorCode === 'INVALID_API_KEY' || res.upstreamStatus === 401 || res.upstreamStatus === 403) {
    return 'invalid_api_key';
  }
  if (res.errorCode === 'API_QUOTA_EXCEEDED' || res.state === 'quota_exceeded' || res.upstreamStatus === 429) {
    return 'quota_exceeded';
  }
  if (res.errorCode === 'MODEL_UNAVAILABLE' || res.upstreamStatus === 404 || res.upstreamStatus === 502) {
    return 'model_unavailable';
  }
  if (res.state === 'not_configured') return 'not_configured';
  if (res.state === 'temporarily_unavailable') return 'temporarily_unavailable';
  return 'request_failed';
}

export const localProviderConfigService = {
  getAllSummaries(): Record<AiProviderId, LocalAiProviderSummary> {
    const store = readRawStore();
    return {
      gemini: toSummary('gemini', store.gemini),
      groq: toSummary('groq', store.groq),
      openrouter: toSummary('openrouter', store.openrouter),
    };
  },

  getRawEntry(id: AiProviderId): LocalAiProviderEntry {
    return readRawStore()[id];
  },

  saveApiKey(
    id: AiProviderId,
    rawKey: string,
    rawModel?: string
  ): { ok: true; summary: LocalAiProviderSummary } | { ok: false; message: string } {
    const check = validateManualApiKeyFormat(rawKey);
    if (!check.valid) return { ok: false, message: check.message };

    const store = readRawStore();
    const nextModel = (rawModel ?? store[id].model).trim() || DEFAULT_PROVIDER_MODELS[id];
    if (!isValidClientModelId(nextModel)) {
      return { ok: false, message: 'Tên model không hợp lệ.' };
    }
    if (id === 'openrouter' && !isOpenRouterFreeModelClient(nextModel)) {
      return {
        ok: false,
        message: 'OpenRouter chỉ hỗ trợ model miễn phí (openrouter/free hoặc kết thúc bằng :free).',
      };
    }

    store[id] = {
      ...store[id],
      apiKey: check.key,
      model: nextModel,
      enabled: true,
      updatedAt: new Date().toISOString(),
      lastStatus: 'configured',
      lastError: null,
    };
    writeRawStore(store);
    return { ok: true, summary: toSummary(id, store[id]) };
  },

  saveModel(
    id: AiProviderId,
    rawModel: string
  ): { ok: true; summary: LocalAiProviderSummary } | { ok: false; message: string } {
    const trimmed = rawModel.trim() || DEFAULT_PROVIDER_MODELS[id];
    if (!isValidClientModelId(trimmed)) {
      return { ok: false, message: 'Tên model chỉ được chứa chữ, số và ký tự ., _, :, /, -.' };
    }
    if (id === 'openrouter' && !isOpenRouterFreeModelClient(trimmed)) {
      return {
        ok: false,
        message: 'OpenRouter chỉ cho phép model miễn phí (openrouter/free hoặc kết thúc bằng :free).',
      };
    }

    const store = readRawStore();
    store[id] = {
      ...store[id],
      model: trimmed,
      updatedAt: new Date().toISOString(),
    };
    writeRawStore(store);
    return { ok: true, summary: toSummary(id, store[id]) };
  },

  setEnabled(id: AiProviderId, enabled: boolean): LocalAiProviderSummary {
    const store = readRawStore();
    store[id] = {
      ...store[id],
      enabled,
      updatedAt: new Date().toISOString(),
    };
    writeRawStore(store);
    return toSummary(id, store[id]);
  },

  saveAvailableModels(
    id: AiProviderId,
    models: string[],
    recommendedModel?: string | null
  ): LocalAiProviderSummary {
    const store = readRawStore();
    const cleaned = Array.from(
      new Set(
        models
          .map((m) => m.trim())
          .filter((m) => isValidClientModelId(m))
          .filter((m) => (id === 'openrouter' ? isOpenRouterFreeModelClient(m) : true))
      )
    );
    const entry = store[id];
    let nextModel = entry.model || DEFAULT_PROVIDER_MODELS[id];
    if (
      recommendedModel &&
      isValidClientModelId(recommendedModel) &&
      (id !== 'openrouter' || isOpenRouterFreeModelClient(recommendedModel)) &&
      (!nextModel ||
        (id === 'groq' && DEPRECATED_GROQ_MODELS_CLIENT.has(nextModel)) ||
        (cleaned.length > 0 && !cleaned.includes(nextModel) && nextModel === DEFAULT_PROVIDER_MODELS[id]))
    ) {
      nextModel = recommendedModel;
    }

    store[id] = {
      ...entry,
      model: nextModel,
      ...(cleaned.length > 0 ? { availableModels: cleaned } : {}),
    };
    writeRawStore(store);
    return toSummary(id, store[id]);
  },

  recordTestOutcome(
    id: AiProviderId,
    result: AiConnectionTestResult,
    usedTemporaryInputKey = false
  ): LocalAiProviderSummary {
    const store = readRawStore();
    const entry = store[id];
    if (usedTemporaryInputKey || !entry.apiKey) {
      // Do not falsely mark a non-saved provider as saved or overwrite stored key status
      return toSummary(id, entry);
    }

    const mapped = mapTestResultToProviderStatus(result);
    const validAvailable = Array.isArray(result.availableModels)
      ? Array.from(
          new Set(
            result.availableModels
              .map((m) => m.trim())
              .filter((m) => isValidClientModelId(m))
              .filter((m) => (id === 'openrouter' ? isOpenRouterFreeModelClient(m) : true))
          )
        )
      : undefined;
    const shouldSyncModel =
      Boolean(result.model && isValidClientModelId(result.model)) &&
      (id !== 'openrouter' || isOpenRouterFreeModelClient(result.model)) &&
      (Boolean(result.modelAutoResolved) || (result.ok && !entry.model.trim()));

    store[id] = {
      ...entry,
      ...(shouldSyncModel ? { model: result.model.trim() } : {}),
      ...(validAvailable && validAvailable.length > 0 ? { availableModels: validAvailable } : {}),
      lastStatus: mapped,
      lastError: result.ok ? null : result.message,
      lastCheckedAt: result.checkedAt,
      lastSuccessAt: result.ok ? result.checkedAt : entry.lastSuccessAt,
    };
    writeRawStore(store);
    return toSummary(id, store[id]);
  },

  recordRunAttempts(attemptedProviders?: AttemptedProviderInfo[]): void {
    if (!Array.isArray(attemptedProviders) || attemptedProviders.length === 0) return;
    const store = readRawStore();
    let changed = false;
    const now = new Date().toISOString();

    for (const attempt of attemptedProviders) {
      const entry = store[attempt.provider];
      if (!entry || !entry.apiKey.trim()) continue;
      changed = true;
      if (attempt.ok) {
        const nextModel =
          attempt.model &&
          isValidClientModelId(attempt.model) &&
          (attempt.provider !== 'openrouter' || isOpenRouterFreeModelClient(attempt.model)) &&
          entry.model === DEFAULT_PROVIDER_MODELS[attempt.provider]
            ? attempt.model.trim()
            : entry.model;
        store[attempt.provider] = {
          ...entry,
          model: nextModel,
          lastStatus: 'connected',
          lastError: null,
          lastCheckedAt: now,
          lastSuccessAt: now,
        };
      } else {
        const mapped = mapTestResultToProviderStatus({
          ok: false,
          state:
            attempt.errorCode === 'API_QUOTA_EXCEEDED'
              ? 'quota_exceeded'
              : attempt.errorCode === 'AI_TIMEOUT' || attempt.errorCode === 'AI_SERVICE_UNAVAILABLE'
                ? 'temporarily_unavailable'
                : 'request_failed',
          errorCode: attempt.errorCode,
          upstreamStatus: attempt.httpStatus,
        });
        store[attempt.provider] = {
          ...entry,
          lastStatus: mapped,
          lastError: attempt.message || entry.lastError,
          lastCheckedAt: now,
        };
      }
    }

    if (changed) {
      writeRawStore(store);
    }
  },

  deleteApiKey(id: AiProviderId): LocalAiProviderSummary {
    const store = readRawStore();
    store[id] = {
      apiKey: '',
      model: store[id].model || DEFAULT_PROVIDER_MODELS[id],
      enabled: true,
      updatedAt: new Date().toISOString(),
      lastStatus: 'not_configured',
      lastError: null,
      lastCheckedAt: null,
      lastSuccessAt: null,
    };
    writeRawStore(store);
    return toSummary(id, store[id]);
  },

  /**
   * Builds request-scoped provider overrides for HTTPS POST bodies to `/api/ai/*` ONLY.
   * Never persisted to IndexedDB, ZIP backups, logs, or URLs.
   */
  buildRequestOverrides(): Partial<
    Record<AiProviderId, { apiKey?: string; model?: string; enabled?: boolean }>
  > {
    const store = readRawStore();
    const out: Partial<
      Record<AiProviderId, { apiKey?: string; model?: string; enabled?: boolean }>
    > = {};

    (['gemini', 'groq', 'openrouter'] as AiProviderId[]).forEach((id) => {
      const entry = store[id];
      const override: { apiKey?: string; model?: string; enabled?: boolean } = {};
      if (entry.apiKey.trim()) {
        override.apiKey = entry.apiKey.trim();
      }
      if (entry.model.trim() && entry.model.trim() !== DEFAULT_PROVIDER_MODELS[id]) {
        override.model = entry.model.trim();
      }
      if (!entry.enabled) {
        override.enabled = false;
      }
      if (Object.keys(override).length > 0) {
        out[id] = override;
      }
    });

    return out;
  },

  hasAnyLocalKey(): boolean {
    const store = readRawStore();
    return Boolean(
      store.gemini.apiKey.trim() ||
        store.groq.apiKey.trim() ||
        store.openrouter.apiKey.trim()
    );
  },

  clearAllForTesting(): void {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(LOCAL_AI_PROVIDERS_STORAGE_KEY);
    }
    memoryFallbackStore = null;
  },
};

function toSummary(id: AiProviderId, entry: LocalAiProviderEntry): LocalAiProviderSummary {
  const hasLocalKey = Boolean(entry.apiKey.trim());
  return {
    id,
    hasLocalKey,
    maskedKey: hasLocalKey ? maskApiKeyPreview(entry.apiKey) : null,
    model: entry.model?.trim() || DEFAULT_PROVIDER_MODELS[id],
    enabled: entry.enabled,
    updatedAt: entry.updatedAt || null,
    lastStatus: hasLocalKey
      ? entry.lastStatus === 'not_configured'
        ? 'configured'
        : entry.lastStatus
      : 'not_configured',
    lastError: hasLocalKey ? entry.lastError : null,
    lastCheckedAt: hasLocalKey ? entry.lastCheckedAt : null,
    lastSuccessAt: hasLocalKey ? entry.lastSuccessAt : null,
    ...(entry.availableModels && entry.availableModels.length > 0
      ? { availableModels: entry.availableModels }
      : {}),
  };
}
