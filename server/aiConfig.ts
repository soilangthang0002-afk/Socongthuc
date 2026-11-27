export const GEMINI_MODEL = 'gemini-4-hydrogen';
export const GROQ_MODEL = 'openai/gpt-oss-120b';
export const OPENROUTER_MODEL = 'openrouter/free';

export const PREFERRED_GEMINI_MODELS = [
  'gemini-4-hydrogen',
  'gemini-3.1-flash-lite',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
] as const;

export const PREFERRED_GROQ_MODELS = [
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'llama-3.3-70b-versatile',
  'llama-3.1-8b-instant',
] as const;

export const DEPRECATED_GROQ_MODELS = new Set([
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

export type AiProviderId = 'gemini' | 'groq' | 'openrouter';

export const AI_PROVIDER_ORDER: readonly AiProviderId[] = ['gemini', 'groq', 'openrouter'];

export const AI_LIMITS = {
  REQUEST_TIMEOUT_MS: 30_000,
  CONNECTION_TEST_TIMEOUT_MS: 12_000,
  MAX_PAYLOAD_BYTES: 180_000,
  MAX_TEXT_LENGTH: 12_000,
  MAX_IMPORT_TEXT_LENGTH: 24_000,
  MAX_INGREDIENTS: 80,
  MAX_STEPS: 60,
} as const;

export const ALLOWED_AI_OPERATIONS = [
  'recipe_cleanup',
  'ingredient_translation',
  'ingredient_normalization',
  'category_suggestion',
  'recipe_review',
  'czech_assistance',
  'recipe_extraction',
] as const;

export type AiOperation = (typeof ALLOWED_AI_OPERATIONS)[number];

export function isAllowedAiOperation(op: unknown): op is AiOperation {
  return (
    typeof op === 'string' &&
    (ALLOWED_AI_OPERATIONS as readonly string[]).includes(op)
  );
}

export function isAllowedAiProvider(id: unknown): id is AiProviderId {
  return id === 'gemini' || id === 'groq' || id === 'openrouter';
}

export function getServerGeminiApiKey(): string | null {
  const raw = process.env.GEMINI_API_KEY;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'MY_GEMINI_API_KEY') return null;
  return trimmed;
}

export function getServerGroqApiKey(): string | null {
  const raw = process.env.GROQ_API_KEY;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'MY_GROQ_API_KEY') return null;
  return trimmed;
}

export function getServerOpenRouterApiKey(): string | null {
  const raw = process.env.OPENROUTER_API_KEY;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'MY_OPENROUTER_API_KEY') return null;
  return trimmed;
}

export function isGeminiConfigured(): boolean {
  return getServerGeminiApiKey() !== null;
}

export function isGroqConfigured(): boolean {
  return getServerGroqApiKey() !== null;
}

export function isOpenRouterConfigured(): boolean {
  return getServerOpenRouterApiKey() !== null;
}

export function isAnyAiProviderConfigured(): boolean {
  return isGeminiConfigured() || isGroqConfigured() || isOpenRouterConfigured();
}

export function isOpenRouterFreeModel(modelId: string): boolean {
  const trimmed = modelId.trim().toLowerCase();
  return trimmed === 'openrouter/free' || trimmed.endsWith(':free');
}

export function isValidAiModelId(modelId: unknown): modelId is string {
  if (typeof modelId !== 'string') return false;
  const trimmed = modelId.trim();
  return /^[a-zA-Z0-9._:/-]{2,120}$/.test(trimmed);
}

export const AI_PROVIDER_DEFAULT_MODELS: Record<AiProviderId, string> = {
  gemini: GEMINI_MODEL,
  groq: GROQ_MODEL,
  openrouter: OPENROUTER_MODEL,
};

