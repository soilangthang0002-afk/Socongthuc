import {
  AiApiResponse,
  AiBackendStatus,
  AiConnectionTestResult,
  AiModelsDiscoveryResult,
  AiOperationId,
  AiProviderId,
  AiProviderStatusInfo,
} from '../../types/ai';
import { RecipeFormData, SubCategory } from '../../types/recipe';
import {
  directBrowserListModels,
  directBrowserRunOperation,
  directBrowserTestConnection,
} from './directBrowserAiClient';
import { localProviderConfigService } from './localProviderConfigService';

const CLIENT_TIMEOUT_MS = 35_000;

function isBackendUnavailableStatusOrBody(
  status: number,
  contentType: string,
  trimmedBody: string
): boolean {
  if (status === 404 || status === 405 || status === 501) return true;
  const isLikelyJson =
    contentType.includes('application/json') ||
    contentType.includes('+json') ||
    trimmedBody.startsWith('{') ||
    trimmedBody.startsWith('[');
  return !isLikelyJson && (trimmedBody.startsWith('<!doctype') || trimmedBody.startsWith('<html') || trimmedBody.startsWith('<'));
}

async function parseJsonResponseSafely<T>(res: Response): Promise<{
  ok: true;
  data: T;
} | {
  ok: false;
  code: string;
  message: string;
  backendMissing?: boolean;
}> {
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const raw = await res.text().catch(() => '');
  const trimmed = raw.trim();
  const backendMissing = isBackendUnavailableStatusOrBody(res.status, contentType, trimmed);

  if (!trimmed) {
    return {
      ok: false,
      code: res.status === 504 ? 'timeout' : res.status >= 500 ? 'server_error' : 'empty_response',
      message:
        res.status === 504
          ? 'Máy chủ xử lý AI quá thời gian phản hồi (HTTP 504). Vui lòng thử lại.'
          : res.status >= 500
            ? `Máy chủ xử lý AI gặp lỗi nội bộ (HTTP ${res.status}). Vui lòng thử lại.`
            : 'Máy chủ AI trả về phản hồi rỗng.',
      backendMissing,
    };
  }

  const isLikelyJson =
    contentType.includes('application/json') ||
    contentType.includes('+json') ||
    trimmed.startsWith('{') ||
    trimmed.startsWith('[');

  if (!isLikelyJson) {
    const safeSnippet = raw
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 180);
    if (typeof console !== 'undefined' && console.warn) {
      console.warn(
        `[geminiClient] Non-JSON response (HTTP ${res.status}, ${contentType || 'no-ct'}): ${safeSnippet}`
      );
    }
    return {
      ok: false,
      code: res.status === 504 ? 'timeout' : res.status >= 500 ? 'server_error' : 'invalid_response',
      message:
        res.status === 504
          ? 'Máy chủ xử lý AI quá thời gian phản hồi (HTTP 504). Vui lòng thử lại.'
          : res.status >= 500
            ? `Máy chủ xử lý AI gặp sự cố (HTTP ${res.status}). Vui lòng thử lại sau.`
            : 'Máy chủ trả về phản hồi không đúng định dạng dữ liệu mong đợi (không phải JSON).',
      backendMissing: backendMissing || res.status === 404,
    };
  }

  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (res.status === 404 || res.status === 405 || res.status === 501) {
      return {
        ok: false,
        code: 'backend_missing',
        message: 'Không tìm thấy máy chủ backend /api.',
        backendMissing: true,
      };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ok: false,
        code: 'invalid_response',
        message: 'Cấu trúc phản hồi từ máy chủ AI không hợp lệ.',
      };
    }
    return { ok: true, data: parsed as T };
  } catch {
    const safeSnippet = trimmed.slice(0, 180);
    if (typeof console !== 'undefined' && console.warn) {
      console.warn(
        `[geminiClient] Malformed JSON response (HTTP ${res.status}): ${safeSnippet}`
      );
    }
    return {
      ok: false,
      code: res.status === 504 ? 'timeout' : res.status >= 500 ? 'server_error' : 'invalid_response',
      message:
        res.status >= 500
          ? `Máy chủ xử lý AI gặp sự cố (HTTP ${res.status}). Vui lòng thử lại.`
          : 'Phản hồi JSON từ máy chủ bị lỗi cấu trúc. Vui lòng thử lại.',
    };
  }
}

export type TranslationDirection = 'vi_to_cs' | 'cs_to_vi' | 'bilingual';

/**
 * Extracts ONLY the minimum required fields from RecipeFormData.
 * NEVER sends personalNotes, local images, settings, shopping lists, or other recipes.
 */
export function buildMinimizedAiPayload(
  formData: RecipeFormData,
  categories: SubCategory[],
  options?: {
    includeCookingNotes?: boolean;
    direction?: TranslationDirection;
  }
) {
  return {
    mainCategory: formData.mainCategory,
    subCategoryId: formData.subCategoryId,
    vietnameseName: formData.vietnameseName,
    originalName: formData.originalName,
    description: formData.description,
    tips: formData.tips,
    ...(options?.includeCookingNotes ? { cookingNotes: formData.cookingNotes } : {}),
    yieldLabel: formData.yield?.label || '',
    preparationTime: formData.preparationTime,
    cookingTime: formData.cookingTime,
    totalTime: formData.totalTime,
    direction: options?.direction || 'vi_to_cs',
    ingredients: formData.ingredients.map((ing) => ({
      id: ing.id,
      nameVi: ing.nameVi,
      originalName: ing.originalName,
      nameCs: ing.nameCs,
      quantity: ing.quantity,
      unit: ing.unit,
      preparationNote: ing.preparationNote,
      optional: ing.optional,
    })),
    steps: formData.steps.map((st) => ({
      id: st.id,
      title: st.title,
      description: st.description,
      duration: st.duration,
      temperature: st.temperature,
      temperatureUnit: st.temperatureUnit,
      note: st.note,
      order: st.order,
    })),
    availableSubCategories: categories
      .filter((c) => !c.isHidden)
      .map((c) => ({
        id: c.id,
        mainCategory: c.mainCategory,
        name: c.name,
      })),
  };
}

function createCombinedSignal(externalSignal?: AbortSignal): {
  signal: AbortSignal;
  cleanup: () => void;
  wasTimedOut: () => boolean;
} {
  const controller = new AbortController();
  let timedOut = false;

  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, CLIENT_TIMEOUT_MS);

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
      window.clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    },
  };
}

export const geminiClient = {
  async getStatus(signal?: AbortSignal): Promise<AiBackendStatus> {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return {
        backendAvailable: false,
        configured: false,
        state: 'temporarily_unavailable',
        model: 'gemini-4-hydrogen',
      };
    }

    try {
      const res = await fetch('/api/ai/status', {
        method: 'GET',
        signal,
      });
      const parsed = await parseJsonResponseSafely<AiBackendStatus>(res);
      if (!res.ok || !parsed.ok) {
        const hasLocal = localProviderConfigService.hasAnyLocalKey();
        return {
          backendAvailable: false,
          configured: hasLocal,
          anyConfigured: hasLocal,
          state: hasLocal ? 'ready' : 'not_configured',
          model: localProviderConfigService.getRawEntry('gemini').model || 'gemini-4-hydrogen',
        };
      }
      return parsed.data;
    } catch {
      const hasLocal = localProviderConfigService.hasAnyLocalKey();
      return {
        backendAvailable: false,
        configured: hasLocal,
        anyConfigured: hasLocal,
        state: hasLocal ? 'ready' : 'not_configured',
        model: localProviderConfigService.getRawEntry('gemini').model || 'gemini-4-hydrogen',
      };
    }
  },

  async testConnection(
    signal?: AbortSignal,
    provider?: AiProviderId,
    override?: { apiKey?: string; model?: string }
  ): Promise<AiConnectionTestResult> {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return {
        ok: false,
        ...(provider ? { provider } : {}),
        state: 'temporarily_unavailable',
        model: 'gemini-4-hydrogen',
        checkedAt: new Date().toISOString(),
        message: 'Thiết bị đang ngoại tuyến. Kết nối mạng chỉ cần khi kiểm tra hoặc sử dụng trợ lý AI.',
      };
    }

    let resolvedProvider = provider;
    let resolvedApiKey = override?.apiKey?.trim() || '';
    let resolvedModel = override?.model?.trim() || '';

    if (resolvedProvider) {
      const localEntry = localProviderConfigService.getRawEntry(resolvedProvider);
      if (!resolvedApiKey && localEntry.apiKey.trim()) {
        resolvedApiKey = localEntry.apiKey.trim();
      }
      if (!resolvedModel && localEntry.model.trim()) {
        resolvedModel = localEntry.model.trim();
      }
    } else if (!resolvedApiKey) {
      const order: AiProviderId[] = ['gemini', 'groq', 'openrouter'];
      for (const id of order) {
        const entry = localProviderConfigService.getRawEntry(id);
        if (entry.enabled && entry.apiKey.trim()) {
          resolvedProvider = id;
          resolvedApiKey = entry.apiKey.trim();
          resolvedModel = entry.model.trim();
          break;
        }
      }
    }

    const requestBody: { provider?: AiProviderId; apiKey?: string; model?: string } = {};
    if (resolvedProvider) requestBody.provider = resolvedProvider;
    if (resolvedApiKey) requestBody.apiKey = resolvedApiKey;
    if (resolvedModel) requestBody.model = resolvedModel;

    const { signal: combinedSignal, cleanup, wasTimedOut } = createCombinedSignal(signal);
    try {
      const res = await fetch('/api/ai/test-connection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(requestBody),
        signal: combinedSignal,
      });
      const parsedRes = await parseJsonResponseSafely<AiConnectionTestResult>(res);
      if (!parsedRes.ok) {
        if (parsedRes.backendMissing) {
          return directBrowserTestConnection(
            resolvedProvider,
            {
              ...(resolvedApiKey ? { apiKey: resolvedApiKey } : {}),
              ...(resolvedModel ? { model: resolvedModel } : {}),
            },
            combinedSignal
          );
        }
        return {
          ok: false,
          ...(resolvedProvider ? { provider: resolvedProvider } : {}),
          state: parsedRes.code === 'timeout' ? 'temporarily_unavailable' : 'request_failed',
          model: resolvedModel || 'gemini-4-hydrogen',
          checkedAt: new Date().toISOString(),
          message: parsedRes.message,
        };
      }
      return parsedRes.data;
    } catch (err) {
      if (wasTimedOut()) {
        return {
          ok: false,
          ...(provider ? { provider } : {}),
          state: 'temporarily_unavailable',
          model: 'gemini-4-hydrogen',
          checkedAt: new Date().toISOString(),
          message: 'Kiểm tra kết nối bị quá thời gian phản hồi.',
        };
      }
      if (err instanceof DOMException && err.name === 'AbortError') {
        return {
          ok: false,
          ...(provider ? { provider } : {}),
          state: 'request_failed',
          model: 'gemini-4-hydrogen',
          checkedAt: new Date().toISOString(),
          message: 'Đã hủy kiểm tra kết nối.',
        };
      }
      return {
        ok: false,
        ...(provider ? { provider } : {}),
        state: 'temporarily_unavailable',
        model: 'gemini-4-hydrogen',
        checkedAt: new Date().toISOString(),
        message: 'Không thể liên hệ máy chủ backend của ứng dụng.',
      };
    } finally {
      cleanup();
    }
  },

  async listModels(
    provider: AiProviderId,
    overrideApiKey?: string,
    signal?: AbortSignal
  ): Promise<AiModelsDiscoveryResult> {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return {
        ok: false,
        provider,
        models: [],
        recommendedModel: null,
        errorCode: 'AI_SERVICE_UNAVAILABLE',
        message: 'Thiết bị đang ngoại tuyến (Offline).',
      };
    }

    const localEntry = localProviderConfigService.getRawEntry(provider);
    const resolvedKey = overrideApiKey?.trim() || localEntry.apiKey.trim();
    const { signal: combinedSignal, cleanup } = createCombinedSignal(signal);
    try {
      const res = await fetch('/api/ai/models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          provider,
          ...(resolvedKey ? { apiKey: resolvedKey } : {}),
        }),
        signal: combinedSignal,
      });
      const parsed = await parseJsonResponseSafely<AiModelsDiscoveryResult>(res);
      if (!parsed.ok) {
        if (parsed.backendMissing) {
          return directBrowserListModels(provider, resolvedKey, combinedSignal);
        }
        return {
          ok: false,
          provider,
          models: [],
          recommendedModel: null,
          errorCode: parsed.code,
          message: parsed.message,
        };
      }
      return parsed.data;
    } catch {
      return {
        ok: false,
        provider,
        models: [],
        recommendedModel: null,
        errorCode: 'AI_SERVICE_UNAVAILABLE',
        message: 'Không thể tải danh sách model từ máy chủ.',
      };
    } finally {
      cleanup();
    }
  },

  async toggleProvider(
    provider: AiProviderId,
    enabled: boolean,
    signal?: AbortSignal
  ): Promise<{
    success: boolean;
    configured?: boolean;
    anyConfigured?: boolean;
    providers?: AiProviderStatusInfo[];
    message?: string;
  }> {
    try {
      const res = await fetch('/api/ai/providers/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ provider, enabled }),
        signal,
      });
      const parsed = await parseJsonResponseSafely<{
        success: boolean;
        configured?: boolean;
        anyConfigured?: boolean;
        providers?: AiProviderStatusInfo[];
        message?: string;
      }>(res);
      if (!parsed.ok) {
        if (parsed.backendMissing) {
          return { success: true };
        }
        return { success: false, message: parsed.message };
      }
      return parsed.data;
    } catch {
      return { success: true };
    }
  },

  async runOperation<T extends AiOperationId>(
    operation: T,
    formData: RecipeFormData,
    categories: SubCategory[],
    options?: {
      includeCookingNotes?: boolean;
      direction?: TranslationDirection;
      signal?: AbortSignal;
    }
  ): Promise<AiApiResponse<T>> {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return {
        success: false,
        operation,
        model: 'gemini-4-hydrogen',
        result: null,
        warnings: [],
        errors: [
          {
            code: 'offline',
            message:
              'Thiết bị đang ngoại tuyến (Offline). Tính năng Gemini AI tạm thời không khả dụng; các chức năng công thức cục bộ vẫn hoạt động bình thường.',
          },
        ],
      };
    }

    const { signal: combinedSignal, cleanup, wasTimedOut } = createCombinedSignal(
      options?.signal
    );
    try {
      const payload = buildMinimizedAiPayload(formData, categories, {
        includeCookingNotes: options?.includeCookingNotes,
        direction: options?.direction,
      });
      const providerOverrides = localProviderConfigService.buildRequestOverrides();

      const res = await fetch('/api/ai/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          operation,
          input: payload,
          ...(Object.keys(providerOverrides).length > 0 ? { providerOverrides } : {}),
        }),
        signal: combinedSignal,
      });

      const parsedRes = await parseJsonResponseSafely<
        AiApiResponse<T> & { error?: { code?: string; message?: string } }
      >(res);
      if (!parsedRes.ok) {
        if (parsedRes.backendMissing) {
          return directBrowserRunOperation(operation, payload, combinedSignal);
        }
        return {
          success: false,
          operation,
          model: 'gemini-4-hydrogen',
          result: null,
          warnings: [],
          errors: [
            {
              code: parsedRes.code,
              message: parsedRes.message,
            },
          ],
        };
      }

      const data = parsedRes.data;
      if (!res.ok && data.success !== false) {
        return {
          success: false,
          operation,
          model: data.model || 'gemini-4-hydrogen',
          result: null,
          warnings: [],
          errors: [
            {
              code: data.error?.code || 'server_error',
              message:
                data.error?.message || 'Máy chủ xử lý AI gặp lỗi. Vui lòng thử lại.',
            },
          ],
        };
      }

      if (data.attemptedProviders) {
        localProviderConfigService.recordRunAttempts(data.attemptedProviders);
      }

      return data;
    } catch (err) {
      if (wasTimedOut()) {
        return {
          success: false,
          operation,
          model: 'gemini-4-hydrogen',
          result: null,
          warnings: [],
          errors: [
            {
              code: 'timeout',
              message: 'Yêu cầu tới Gemini AI quá thời gian chờ. Dữ liệu đang nhập của bạn vẫn được giữ nguyên.',
            },
          ],
        };
      }
      if (err instanceof DOMException && err.name === 'AbortError') {
        return {
          success: false,
          operation,
          model: 'gemini-4-hydrogen',
          result: null,
          warnings: [],
          errors: [
            {
              code: 'cancelled',
              message: 'Đã hủy yêu cầu AI theo lựa chọn của bạn.',
            },
          ],
        };
      }
      return {
        success: false,
        operation,
        model: 'gemini-4-hydrogen',
        result: null,
        warnings: [],
        errors: [
          {
            code: 'network_error',
            message: 'Mất kết nối mạng hoặc không thể liên hệ máy chủ AI.',
          },
        ],
      };
    } finally {
      cleanup();
    }
  },

  async extractRecipe(
    importContext: {
      sourceType: 'url' | 'text';
      sourceUrl: string;
      rawText: string;
      selectedCandidateTitle?: string;
      pageTitle?: string;
      htmlLang?: string;
      jsonLdRecipe?: unknown;
    },
    categories: SubCategory[],
    signal?: AbortSignal
  ): Promise<AiApiResponse<'recipe_extraction'>> {
    const operation = 'recipe_extraction' as const;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return {
        success: false,
        operation,
        model: 'gemini-4-hydrogen',
        result: null,
        warnings: [],
        errors: [
          {
            code: 'offline',
            message:
              'Thiết bị đang ngoại tuyến (Offline). Không thể gọi Gemini AI; bạn có thể nhập công thức thủ công hoặc dùng dữ liệu sẵn có.',
          },
        ],
      };
    }

    const { signal: combinedSignal, cleanup, wasTimedOut } = createCombinedSignal(signal);
    try {
      const payload = {
        mainCategory: 'food' as const,
        subCategoryId: '',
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
        availableSubCategories: categories
          .filter((c) => !c.isHidden)
          .map((c) => ({
            id: c.id,
            mainCategory: c.mainCategory,
            name: c.name,
          })),
        importContext: {
          sourceType: importContext.sourceType,
          sourceUrl: importContext.sourceUrl,
          rawText: importContext.rawText,
          selectedCandidateTitle: importContext.selectedCandidateTitle || '',
          pageTitle: importContext.pageTitle || '',
          htmlLang: importContext.htmlLang || '',
          jsonLdRecipe: importContext.jsonLdRecipe || undefined,
        },
      };

      const providerOverrides = localProviderConfigService.buildRequestOverrides();

      const res = await fetch('/api/ai/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          operation,
          input: payload,
          ...(Object.keys(providerOverrides).length > 0 ? { providerOverrides } : {}),
        }),
        signal: combinedSignal,
      });

      const parsedRes = await parseJsonResponseSafely<
        AiApiResponse<'recipe_extraction'> & { error?: { code?: string; message?: string } }
      >(res);
      if (!parsedRes.ok) {
        if (parsedRes.backendMissing) {
          return directBrowserRunOperation(operation, payload, combinedSignal);
        }
        return {
          success: false,
          operation,
          model: 'gemini-4-hydrogen',
          result: null,
          warnings: [],
          errors: [
            {
              code: parsedRes.code,
              message: parsedRes.message,
            },
          ],
        };
      }

      const data = parsedRes.data;
      if (!res.ok && data.success !== false) {
        return {
          success: false,
          operation,
          model: data.model || 'gemini-4-hydrogen',
          result: null,
          warnings: [],
          errors: [
            {
              code: data.error?.code || 'server_error',
              message:
                data.error?.message || 'Máy chủ trích xuất AI gặp lỗi. Vui lòng thử lại.',
            },
          ],
        };
      }

      if (data.attemptedProviders) {
        localProviderConfigService.recordRunAttempts(data.attemptedProviders);
      }

      return data;
    } catch (err) {
      if (wasTimedOut()) {
        return {
          success: false,
          operation,
          model: 'gemini-4-hydrogen',
          result: null,
          warnings: [],
          errors: [
            {
              code: 'timeout',
              message: 'Yêu cầu trích xuất công thức bị quá thời gian chờ.',
            },
          ],
        };
      }
      if (err instanceof DOMException && err.name === 'AbortError') {
        return {
          success: false,
          operation,
          model: 'gemini-4-hydrogen',
          result: null,
          warnings: [],
          errors: [
            {
              code: 'cancelled',
              message: 'Đã hủy quá trình trích xuất công thức.',
            },
          ],
        };
      }
      return {
        success: false,
        operation,
        model: 'gemini-4-hydrogen',
        result: null,
        warnings: [],
        errors: [
          {
            code: 'network_error',
            message: 'Mất kết nối mạng hoặc không thể liên hệ máy chủ AI.',
          },
        ],
      };
    } finally {
      cleanup();
    }
  },
};
