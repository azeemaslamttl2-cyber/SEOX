// AI Integrations manager: the logic behind Settings > AI Provider (list providers, save, test, discover models,
// activate, disable). The HTTP wrapper is functions/api/settings/ai-providers.js; everything here takes injectable
// dependencies so it can be tested without a database or network.
//
// Rules this module enforces:
//  - Exactly one provider is active. "Active" is the single admin_settings row `ai_provider`, so the database itself
//    cannot hold two active providers, and two simultaneous activations just leave the last committed one.
//  - A provider only becomes active after its configuration is complete AND a live call to the provider succeeds.
//    A failed activation changes nothing: the previously active provider stays active.
//  - There is no fallback. If the active provider fails, callers get that provider's error.
//  - Requests already running keep the credentials they started with; only calls that resolve credentials after the
//    activation commits use the new provider.

import {
  AiProviderError,
  DEFAULT_MODELS,
  LLAMA_HOSTS,
  PROVIDERS,
  PROVIDER_CAPABILITIES,
  PROVIDER_LABELS,
  callAi,
  listModels,
  resolveLlamaHost,
} from './ai-client.js';
import {
  PROVIDER_SETTING_KEYS,
  getActiveProvider,
  resolveDeepSeekKeyOnly,
  validateAiProviderChange,
  validateClaudeKeyFormat,
} from './ai-provider.js';
import { getAdminSetting, getAdminSettingSource, maskSecret, saveAdminSettings } from './app-settings.js';

export const STATE_KEY = 'ai_provider_state';
const MODEL_ID = /^[A-Za-z0-9._:/-]{1,128}$/;

export class IntegrationError extends Error {
  constructor(message, status = 400, extra = {}) {
    super(message);
    this.name = 'IntegrationError';
    this.status = status;
    Object.assign(this, extra);
  }
}

function defaultDeps(env) {
  return {
    getSetting: (key) => getAdminSetting(key, env),
    getSource: (key) => getAdminSettingSource(key, env),
    saveSettings: (values, options) => saveAdminSettings(values, { env, ...options }),
    deepseekKey: (user) => resolveDeepSeekKeyOnly(user, env),
    callAi,
    listModels,
    now: () => new Date(),
  };
}

const withDefaults = (env, deps = {}) => ({ ...defaultDeps(env), ...deps });

// Activations are serialised inside the process so a test-then-switch from two admins cannot interleave.
let activationChain = Promise.resolve();
function exclusive(task) {
  const run = activationChain.then(task, task);
  activationChain = run.catch(() => {});
  return run;
}

async function readState(deps) {
  try {
    const parsed = JSON.parse((await deps.getSetting(STATE_KEY)) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function patchState(deps, provider, patch, user) {
  const state = await readState(deps);
  state[provider] = { ...(state[provider] || {}), ...patch };
  await deps.saveSettings({ [STATE_KEY]: JSON.stringify(state) }, { updatedBy: user });
}

function assertProvider(provider) {
  if (!PROVIDERS.includes(provider)) throw new IntegrationError(`Unknown AI provider "${provider}".`);
  return provider;
}

/** Stored credentials for `provider`, or what is missing. DeepSeek's key is per user and managed elsewhere. */
async function loadCredentials(provider, deps, user) {
  if (provider === 'deepseek') {
    const apiKey = await deps.deepseekKey({ id: user?.uid || user?.id });
    return { provider, apiKey, model: DEFAULT_MODELS.deepseek, storedModel: DEFAULT_MODELS.deepseek };
  }
  const keys = PROVIDER_SETTING_KEYS[provider];
  const apiKey = String((await deps.getSetting(keys.apiKey)) || '').trim();
  const storedModel = String((await deps.getSetting(keys.model)) || '').trim();
  const credentials = { provider, apiKey, model: storedModel || DEFAULT_MODELS[provider], storedModel };
  if (keys.host) credentials.host = resolveLlamaHost(await deps.getSetting(keys.host));
  return credentials;
}

/** Why `provider` cannot be activated yet, from configuration alone (no network). '' when complete. */
export function configurationProblem(provider, credentials) {
  const label = PROVIDER_LABELS[provider];
  if (!credentials.apiKey) {
    return provider === 'deepseek'
      ? 'DeepSeek has no API key. Add one in DeepSeek Settings (or the server key).'
      : `Add a ${label} API key first.`;
  }
  // Providers that are new to this app must have an explicit, saved model: there is no safe universal default.
  if (provider !== 'deepseek' && provider !== 'claude' && !credentials.storedModel) {
    return `Select and save a ${label} model first.`;
  }
  return '';
}

const SANITY_PROMPT = 'Reply with the single word OK.';

/**
 * A real, minimal call with the stored configuration: proves the key, the model id and the route all work together.
 * Returns { ok, ... } and never throws for provider failures.
 */
async function runConnectionTest(provider, credentials, deps) {
  const problem = configurationProblem(provider, credentials);
  if (problem) return { ok: false, kind: 'not_configured', message: problem };
  const startedAt = Date.now();
  try {
    const result = await deps.callAi({
      provider,
      apiKey: credentials.apiKey,
      model: credentials.model,
      configuredModel: credentials.model,
      host: credentials.host,
      prompt: SANITY_PROMPT,
      // Reasoning models spend part of the budget thinking; a tiny cap would make a healthy model look empty.
      maxTokens: 512,
      timeoutMs: 30000,
      module: 'ai-integrations',
      requestType: 'connection-test',
    });
    return { ok: true, model: result.model, latencyMs: Date.now() - startedAt, sample: String(result.text).trim().slice(0, 60) };
  } catch (error) {
    if (error instanceof AiProviderError) {
      return { ok: false, kind: error.kind, retryable: error.retryable, message: error.message, status: error.status };
    }
    return { ok: false, kind: 'error', message: 'The connection test failed unexpectedly.' };
  }
}

const signature = (credentials) => `${credentials.model}|${credentials.host || ''}|${String(credentials.apiKey).slice(-4)}`;

function statusOf({ provider, isActive, disabled, credentials, state }) {
  if (disabled) return 'Disabled';
  if (isActive) return 'Active';
  if (configurationProblem(provider, credentials)) return provider === 'deepseek' ? 'Not Configured' : credentials.apiKey ? 'Configured' : 'Not Configured';
  const last = state?.lastTest;
  if (last && last.signature === signature(credentials)) return last.ok ? 'Connected' : 'Connection Failed';
  return 'Configured';
}

/** Everything the settings UI needs. Secrets are reported as a masked preview only. */
export async function describeProviders(env, user, injected) {
  const deps = withDefaults(env, injected);
  const [active, state] = await Promise.all([getActiveProvider(env, { getSetting: deps.getSetting }), readState(deps)]);
  const providers = [];
  for (const provider of PROVIDERS) {
    const credentials = await loadCredentials(provider, deps, user);
    const entry = state[provider] || {};
    const keys = PROVIDER_SETTING_KEYS[provider];
    const row = {
      id: provider,
      label: PROVIDER_LABELS[provider],
      isActive: provider === active,
      disabled: Boolean(entry.disabled),
      hasKey: Boolean(credentials.apiKey),
      keyPreview: credentials.apiKey ? maskSecret(credentials.apiKey) : '',
      keySource: keys ? await deps.getSource(keys.apiKey) : credentials.apiKey ? 'deepseek-settings' : 'unset',
      keyManagedElsewhere: provider === 'deepseek',
      model: credentials.storedModel || '',
      suggestedModel: DEFAULT_MODELS[provider],
      status: statusOf({ provider, isActive: provider === active, disabled: Boolean(entry.disabled), credentials, state: entry }),
      lastTestedAt: entry.lastTest?.at || '',
      lastSuccessAt: entry.lastSuccessAt || '',
      lastError: entry.lastTest && !entry.lastTest.ok ? entry.lastTest.message : '',
      lastErrorKind: entry.lastTest && !entry.lastTest.ok ? entry.lastTest.kind : '',
      capabilities: PROVIDER_CAPABILITIES[provider],
    };
    if (provider === 'llama') {
      row.host = credentials.host;
      row.hostOptions = Object.entries(LLAMA_HOSTS).map(([id, host]) => ({ id, label: host.label, direct: host.direct }));
      row.connectionType = LLAMA_HOSTS[credentials.host].direct ? 'Direct Meta API' : 'Third-party hosted Llama API';
    }
    providers.push(row);
  }
  return { active, activeLabel: PROVIDER_LABELS[active], providers };
}

function validateSave(provider, input) {
  const label = PROVIDER_LABELS[provider];
  const problems = {};
  const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  const model = typeof input.model === 'string' ? input.model.trim() : undefined;
  if (apiKey) {
    if (apiKey.length > 1000) problems.apiKey = `${label} API key is too long.`;
    else if (/\s/.test(apiKey)) problems.apiKey = `${label} API key must not contain spaces or line breaks.`;
    else if (provider === 'claude') {
      const claudeProblem = validateClaudeKeyFormat(apiKey);
      if (claudeProblem) problems.apiKey = claudeProblem;
    }
  }
  if (model !== undefined && model !== '' && !MODEL_ID.test(model)) problems.model = 'That is not a valid model id.';
  if (input.host !== undefined && input.host !== '' && !LLAMA_HOSTS[String(input.host).toLowerCase()]) {
    problems.host = `Host must be one of: ${Object.keys(LLAMA_HOSTS).join(', ')}.`;
  }
  return { problems, apiKey, model };
}

/** Saves key / model / host for one provider. A changed key, model or host invalidates the last test result. */
export async function saveProvider(env, user, input, injected) {
  const deps = withDefaults(env, injected);
  const provider = assertProvider(input.provider);
  if (provider === 'deepseek') {
    throw new IntegrationError('DeepSeek is configured in DeepSeek Settings; there is nothing to save here.');
  }
  const keys = PROVIDER_SETTING_KEYS[provider];
  const { problems, apiKey, model } = validateSave(provider, input);
  if (Object.keys(problems).length) throw new IntegrationError('Some settings are invalid.', 400, { errors: problems });

  const values = {};
  if (apiKey) values[keys.apiKey] = apiKey;
  if (model !== undefined) values[keys.model] = model;
  if (keys.host && input.host !== undefined) values[keys.host] = input.host ? String(input.host).toLowerCase() : '';
  if (!Object.keys(values).length) throw new IntegrationError('Nothing to save.');

  // Changing the model or host of the ACTIVE provider is allowed (new requests then use it); a key can be replaced too.
  await deps.saveSettings(values, { updatedBy: user?.email || user?.uid || '' });
  await patchState(deps, provider, { lastTest: null }, user?.email || user?.uid || '');
  return { saved: Object.keys(values) };
}

/** Removes a provider's saved key. The active provider's key cannot be removed: activate another one first. */
export async function clearProviderKey(env, user, input, injected) {
  const deps = withDefaults(env, injected);
  const provider = assertProvider(input.provider);
  const keys = PROVIDER_SETTING_KEYS[provider];
  if (!keys) throw new IntegrationError('DeepSeek keys are managed in DeepSeek Settings.');
  const active = await getActiveProvider(env, { getSetting: deps.getSetting });
  if (active === provider) {
    throw new IntegrationError(`${PROVIDER_LABELS[provider]} is the active provider. Activate another provider before removing its key.`, 409);
  }
  await deps.saveSettings({ [keys.apiKey]: '' }, { updatedBy: user?.email || user?.uid || '' });
  await patchState(deps, provider, { lastTest: null }, user?.email || user?.uid || '');
  return { cleared: true };
}

export async function discoverModels(env, user, input, injected) {
  const deps = withDefaults(env, injected);
  const provider = assertProvider(input.provider);
  const credentials = await loadCredentials(provider, deps, user);
  // A key typed into the form can be used for discovery before it has been saved.
  const draftKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  const apiKey = draftKey || credentials.apiKey;
  const host = input.host ? resolveLlamaHost(input.host) : credentials.host;
  try {
    const models = await deps.listModels({ provider, apiKey, host });
    return { models, source: 'provider' };
  } catch (error) {
    if (error instanceof AiProviderError) {
      throw new IntegrationError(error.message, error.code === 'no_key' ? 400 : 502, { kind: error.kind });
    }
    throw error;
  }
}

export async function testProvider(env, user, input, injected) {
  const deps = withDefaults(env, injected);
  const provider = assertProvider(input.provider);
  const credentials = await loadCredentials(provider, deps, user);
  const result = await runConnectionTest(provider, credentials, deps);
  const at = deps.now().toISOString();
  await patchState(
    deps,
    provider,
    {
      lastTest: { ok: result.ok, at, signature: signature(credentials), message: result.ok ? '' : result.message, kind: result.ok ? '' : result.kind },
      ...(result.ok ? { lastSuccessAt: at } : {}),
    },
    user?.email || user?.uid || ''
  );
  return result;
}

export async function setProviderDisabled(env, user, input, injected) {
  const deps = withDefaults(env, injected);
  const provider = assertProvider(input.provider);
  const disabled = Boolean(input.disabled);
  if (disabled) {
    const active = await getActiveProvider(env, { getSetting: deps.getSetting });
    if (active === provider) {
      throw new IntegrationError(`${PROVIDER_LABELS[provider]} is the active provider. Activate another provider before disabling it.`, 409);
    }
  }
  await patchState(deps, provider, { disabled }, user?.email || user?.uid || '');
  return { disabled };
}

/**
 * Makes `provider` the one active provider, after checking its configuration and proving the connection.
 * On any failure nothing changes and the error says why.
 */
export function activateProvider(env, user, input, injected) {
  return exclusive(async () => {
    const deps = withDefaults(env, injected);
    const provider = assertProvider(input.provider);
    const label = PROVIDER_LABELS[provider];
    const state = await readState(deps);
    if (state[provider]?.disabled) throw new IntegrationError(`${label} is disabled. Enable it before activating.`, 409);

    const credentials = await loadCredentials(provider, deps, user);
    const problem = configurationProblem(provider, credentials);
    if (problem) throw new IntegrationError(problem, 400, { kind: 'not_configured' });
    const ruleProblem = validateAiProviderChange({ provider, keyAvailable: Boolean(credentials.apiKey) });
    if (ruleProblem) throw new IntegrationError(ruleProblem, 400, { kind: 'not_configured' });

    const result = await runConnectionTest(provider, credentials, deps);
    const at = deps.now().toISOString();
    await patchState(
      deps,
      provider,
      {
        lastTest: { ok: result.ok, at, signature: signature(credentials), message: result.ok ? '' : result.message, kind: result.ok ? '' : result.kind },
        ...(result.ok ? { lastSuccessAt: at } : {}),
      },
      user?.email || user?.uid || ''
    );
    if (!result.ok) {
      throw new IntegrationError(`${label} was not activated: ${result.message}`, 400, { kind: result.kind, test: result });
    }

    // One row, one upsert: this single statement is what makes the switch atomic for every later request.
    await deps.saveSettings({ ai_provider: provider }, { updatedBy: user?.email || user?.uid || '' });
    return { active: provider, test: result };
  });
}
