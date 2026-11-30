import { resolveDeepSeekKeyOnly } from './ai-provider.js';

/**
 * Back-compat names for the DeepSeek key lookup. `resolveDeepSeekApiKey` returns the DeepSeek key ONLY (per-user
 * row, then DEEPSEEK_API_KEY), never another provider's key, so any consumer that still calls DeepSeek directly
 * cannot be handed a Claude key. Code that should follow the admin "Active AI provider" setting uses
 * ai-provider.js (resolveAiCredentials / resolveAiApiKey) and the central client instead.
 */
export const DEEPSEEK_NOT_CONFIGURED =
  'DeepSeek API is not configured. Please configure it from DeepSeek Settings.';

export const resolveDeepSeekApiKey = (user, env) => resolveDeepSeekKeyOnly(user, env);
