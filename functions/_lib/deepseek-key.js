import { resolveAiApiKey } from './ai-provider.js';

/**
 * Back-compat names for the AI key lookup. The key is now resolved for whichever provider is active
 * (see ai-provider.js), so every existing caller follows the admin "Active AI provider" setting without
 * changing. Returns '' rather than throwing, so callers can degrade exactly like the pages do when the
 * provider is unavailable. The key is never logged.
 */
export const DEEPSEEK_NOT_CONFIGURED =
  'DeepSeek API is not configured. Please configure it from DeepSeek Settings.';

export const resolveDeepSeekApiKey = resolveAiApiKey;
