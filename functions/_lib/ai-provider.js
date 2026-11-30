import { configureMysqlConnection, queryOne } from './mysql.js';
import { getAdminSetting } from './app-settings.js';
import { DEFAULT_MODELS, PROVIDERS, PROVIDER_LABELS, resolveLlamaHost, setServerLlamaHost } from './ai-client.js';
// Importing this registers the per-call usage recorder with ai-client (server side only; best effort).
import './ai-usage.js';

/**
 * admin_settings keys for each provider that has its own credentials row. DeepSeek is special: its key is
 * per user (deepseek_api_settings) with a server-wide env fallback, so it has no admin_settings key.
 */
export const PROVIDER_SETTING_KEYS = {
  openai: { apiKey: 'openai_api_key', model: 'openai_model' },
  gemini: { apiKey: 'gemini_api_key', model: 'gemini_model' },
  llama: { apiKey: 'llama_api_key', model: 'llama_model', host: 'llama_host' },
  grok: { apiKey: 'grok_api_key', model: 'grok_model' },
  claude: { apiKey: 'claude_api_key', model: 'claude_model' },
};

/**
 * Which AI provider is active, and the credentials to call it with.
 *
 * The active provider is the single admin setting `ai_provider` (admin_settings). Exactly one provider is
 * active at a time; anything other than "claude" (including unset) means DeepSeek, so existing installs keep
 * working. There is deliberately no fallback between providers: if the active one has no key, callers get an
 * empty key and an error that names that provider.
 *
 * Every function takes an optional `deps` ({ getSetting, queryOne }) so tests can run without a database.
 */

export function aiNotConfiguredMessage(provider) {
  if (!provider || provider === 'deepseek') {
    return 'DeepSeek API is not configured. Please configure it from DeepSeek Settings.';
  }
  const label = PROVIDER_LABELS[provider] || provider;
  return `${label} API is not configured. Add the key in Settings > AI Provider.`;
}

export async function getActiveProvider(env = process.env, deps = {}) {
  const getSetting = deps.getSetting || getAdminSetting;
  const value = String((await getSetting('ai_provider', env)) || '').trim().toLowerCase();
  return PROVIDERS.includes(value) ? value : 'deepseek';
}

/** The DeepSeek key only (per-user row, then DEEPSEEK_API_KEY), regardless of which provider is active. */
export async function resolveDeepSeekKeyOnly(user, env = process.env, deps = {}) {
  const run = deps.queryOne || queryOne;
  if (user?.id && user.id !== 'configured-admin') {
    try {
      if (!deps.queryOne) configureMysqlConnection(env);
      const row = await run(
        'SELECT api_key FROM deepseek_api_settings WHERE user_id = ? ORDER BY id DESC LIMIT 1',
        [user.id]
      );
      const apiKey = typeof row?.api_key === 'string' ? row.api_key.trim() : '';
      if (apiKey) return apiKey;
    } catch (error) {
      if (error?.code !== 'ER_NO_SUCH_TABLE') throw error;
    }
  }
  return String(env?.DEEPSEEK_API_KEY || '').trim();
}

export async function resolveAiCredentials(user, env = process.env, deps = {}) {
  const getSetting = deps.getSetting || getAdminSetting;
  const provider = await getActiveProvider(env, deps);

  const keys = PROVIDER_SETTING_KEYS[provider];
  if (keys) {
    const apiKey = String((await getSetting(keys.apiKey, env)) || '').trim();
    const model = String((await getSetting(keys.model, env)) || '').trim() || DEFAULT_MODELS[provider];
    const credentials = { provider, apiKey, model };
    if (keys.host) {
      credentials.host = resolveLlamaHost(await getSetting(keys.host, env));
      setServerLlamaHost(credentials.host);
    }
    return credentials;
  }
  return { provider, apiKey: await resolveDeepSeekKeyOnly(user, env, deps), model: DEFAULT_MODELS.deepseek };
}

/** The key for whichever provider is active; '' when it is not configured. */
export async function resolveAiApiKey(user, env = process.env, deps = {}) {
  return (await resolveAiCredentials(user, env, deps)).apiKey;
}

/**
 * Settings-save rule: the value must be a known provider, and every provider except DeepSeek needs a key before
 * it can be activated. `keyAvailable` is whether the chosen provider has a key; `claudeKeyAvailable` is the
 * older spelling of the same thing for Claude and still works.
 */
export function validateAiProviderChange({ provider, claudeKeyAvailable, keyAvailable }) {
  const value = String(provider || '').trim();
  if (!value) return '';
  if (!PROVIDERS.includes(value)) {
    return `Active AI provider must be one of: ${PROVIDERS.join(', ')}.`;
  }
  if (value === 'deepseek') return '';
  const available = value === 'claude' && keyAvailable === undefined ? claudeKeyAvailable : keyAvailable;
  if (!available) {
    const label = PROVIDER_LABELS[value] || value;
    return `Add a ${label} API key before activating ${label}.`;
  }
  return '';
}

const LEGACY_KEY_RESOLVERS = ['resolveDeepSeekApiKey', 'resolveApiKey', 'resolveKey'];

/**
 * Credentials for an entry point that supports dependency injection. Production passes no overrides and gets
 * the active provider + key. A test (or older caller) that injects a key-only resolver
 * (resolveDeepSeekApiKey / resolveApiKey / resolveKey, returning a string) is treated as the DeepSeek provider
 * unless it also sets `deps.provider`.
 */
export async function resolveCredentialsFromDeps(deps, user, env) {
  const legacy = LEGACY_KEY_RESOLVERS.find((name) => typeof deps?.[name] === 'function');
  if (legacy) {
    return { provider: deps.provider || 'deepseek', apiKey: (await deps[legacy](user, env)) || '', model: '' };
  }
  return (deps?.resolveAiCredentials || resolveAiCredentials)(user, env);
}

/**
 * For the content tools: `credential` is the opaque `apiKey` value to hand to src/lib services (a
 * { provider, apiKey, model } object, or undefined when the active provider has no key), and `notConfigured`
 * is the message naming the active provider for the "AI not applied" reason.
 */
export async function resolveContentAi(user, env, deps = {}) {
  const creds = await resolveCredentialsFromDeps(deps, user, env);
  return {
    credential: creds.apiKey ? creds : undefined,
    notConfigured: aiNotConfiguredMessage(creds.provider),
  };
}

/** Catches the common paste mistake: the console shows an API key ID (apikey_...) next to the secret (sk-ant-...). */
export function validateClaudeKeyFormat(value) {
  const key = String(value || '').trim();
  if (!key) return '';
  if (/^apikey_/i.test(key)) {
    return 'That is the API key ID, not the secret key. Paste the secret key that starts with sk-ant- (shown only once when the key is created; create a new key if you did not save it).';
  }
  if (/\s/.test(key)) return 'The Claude API key must not contain spaces or line breaks.';
  if (!key.startsWith('sk-ant-')) return 'A Claude API key starts with sk-ant-.';
  return '';
}
