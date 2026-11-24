import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MODELS,
  LLAMA_HOSTS,
  PROVIDERS,
  AiProviderError,
  callAi,
  classifyAiFailure,
  listModels,
  modelForProvider,
  resolveLlamaHost,
  setAiUsageRecorder,
  setServerLlamaHost,
} from '../functions/_lib/ai-client.js';
import { isSealedSecret, openSecret, resetSecretEnvCache, sealSecret, sealingKeyAvailable } from '../functions/_lib/ai-secrets.js';
import { recordAiUsage } from '../functions/_lib/ai-usage.js';
import {
  IntegrationError,
  activateProvider,
  clearProviderKey,
  configurationProblem,
  describeProviders,
  saveProvider,
  setProviderDisabled,
  testProvider,
} from '../functions/_lib/ai-integrations.js';
import { PROVIDER_SETTING_KEYS, resolveAiCredentials } from '../functions/_lib/ai-provider.js';

// ---------------------------------------------------------------- transport

function stub(body, { ok = true, status = 200 } = {}) {
  const calls = [];
  return {
    calls,
    fetchImpl: async (url, init) => {
      calls.push({ url, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
      return { ok, status, json: async () => body };
    },
  };
}
const openAiBody = (text = 'OK') => ({
  choices: [{ message: { content: text }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
  model: 'm',
});

test('six providers, in the order the settings page shows them', () => {
  assert.deepEqual(PROVIDERS, ['openai', 'gemini', 'llama', 'grok', 'deepseek', 'claude']);
  for (const provider of PROVIDERS) assert.ok(DEFAULT_MODELS[provider], `${provider} has a suggested model`);
});

test('OpenAI request: bearer key, max_completion_tokens, no temperature, JSON mode native', async () => {
  const { calls, fetchImpl } = stub(openAiBody('{"a":1}'));
  const result = await callAi({
    provider: 'openai', apiKey: 'sk-test', model: 'gpt-4.1', system: 'SYS', prompt: 'hi', json: true, temperature: 0.2, maxTokens: 100, fetchImpl,
  });
  assert.equal(calls[0].url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(calls[0].headers.Authorization, 'Bearer sk-test');
  assert.equal(calls[0].body.model, 'gpt-4.1');
  assert.equal(calls[0].body.max_completion_tokens, 100);
  assert.ok(!('max_tokens' in calls[0].body));
  assert.ok(!('temperature' in calls[0].body), 'newer OpenAI models reject a custom temperature');
  assert.deepEqual(calls[0].body.response_format, { type: 'json_object' });
  assert.equal(calls[0].body.messages[0].role, 'system');
  assert.equal(result.provider, 'openai');
  assert.deepEqual(result.usage, { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 });
});

test('Grok request goes to api.x.ai with the same dialect', async () => {
  const { calls, fetchImpl } = stub(openAiBody());
  await callAi({ provider: 'grok', apiKey: 'xai-key', model: 'grok-4', prompt: 'hi', fetchImpl });
  assert.equal(calls[0].url, 'https://api.x.ai/v1/chat/completions');
  assert.equal(calls[0].headers.Authorization, 'Bearer xai-key');
  assert.equal(calls[0].body.max_completion_tokens, 4096);
});

test('Gemini request: key in a header (never the URL), model in the path, roles and system mapped', async () => {
  const { calls, fetchImpl } = stub({
    candidates: [{ content: { parts: [{ text: '{"ok":true}' }] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 3, totalTokenCount: 10 },
    modelVersion: 'gemini-2.5-flash',
  });
  const result = await callAi({
    provider: 'gemini', apiKey: 'AIzaSECRET', model: 'gemini-2.5-flash', system: 'SYS', json: true,
    messages: [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, { role: 'user', content: 'c' }], fetchImpl,
  });
  assert.equal(calls[0].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent');
  assert.ok(!calls[0].url.includes('AIzaSECRET'), 'the key must not appear in the URL');
  assert.equal(calls[0].headers['x-goog-api-key'], 'AIzaSECRET');
  assert.deepEqual(calls[0].body.contents.map((c) => c.role), ['user', 'model', 'user']);
  assert.match(calls[0].body.systemInstruction.parts[0].text, /SYS/);
  assert.equal(calls[0].body.generationConfig.responseMimeType, 'application/json');
  assert.equal(result.text, '{"ok":true}');
  assert.deepEqual(result.usage, { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 });
});

test('Gemini: MAX_TOKENS is reported as length, thought parts are not returned as text', async () => {
  const { fetchImpl } = stub({
    candidates: [{ content: { parts: [{ text: 'thinking', thought: true }, { text: 'answer' }] }, finishReason: 'MAX_TOKENS' }],
  });
  const result = await callAi({ provider: 'gemini', apiKey: 'k', model: 'gemini-x', prompt: 'p', fetchImpl });
  assert.equal(result.text, 'answer');
  assert.equal(result.finishReason, 'length');
});

test('Gemini: a blocked prompt says so instead of failing as a bare empty response', async () => {
  const { fetchImpl } = stub({ promptFeedback: { blockReason: 'SAFETY' }, candidates: [] });
  await assert.rejects(
    () => callAi({ provider: 'gemini', apiKey: 'k', model: 'gemini-x', prompt: 'p', fetchImpl }),
    (error) => error instanceof AiProviderError && /blocked: SAFETY/.test(error.message) && error.retryable === false
  );
});

test('Llama goes to the chosen host only; unknown hosts fall back to Meta, never to an arbitrary URL', async () => {
  for (const [host, expected] of [
    ['meta', 'https://api.llama.com/compat/v1/chat/completions'],
    ['groq', 'https://api.groq.com/openai/v1/chat/completions'],
    ['together', 'https://api.together.xyz/v1/chat/completions'],
    ['https://evil.example/v1', 'https://api.llama.com/compat/v1/chat/completions'],
  ]) {
    const { calls, fetchImpl } = stub(openAiBody());
    await callAi({ provider: 'llama', apiKey: 'k', model: 'llama-3.3-70b', host, prompt: 'p', fetchImpl });
    assert.equal(calls[0].url, expected);
  }
  assert.equal(resolveLlamaHost('GROQ'), 'groq');
  assert.ok(Object.values(LLAMA_HOSTS).every((entry) => entry.base.startsWith('https://')));
});

test('Llama uses the server-wide host when the caller passes none', async () => {
  setServerLlamaHost('groq');
  try {
    const { calls, fetchImpl } = stub(openAiBody());
    await callAi({ provider: 'llama', apiKey: 'k', model: 'llama-3.3-70b', prompt: 'p', fetchImpl });
    assert.match(calls[0].url, /api\.groq\.com/);
  } finally {
    setServerLlamaHost('meta');
  }
});

test('Llama JSON mode is requested in the prompt and cleaned of code fences', async () => {
  const { calls, fetchImpl } = stub(openAiBody('Sure!\n```json\n{"a": 1}\n```'));
  const result = await callAi({ provider: 'llama', apiKey: 'k', model: 'llama-x', prompt: 'p', json: true, fetchImpl });
  assert.ok(!('response_format' in calls[0].body));
  assert.match(calls[0].body.messages[0].content, /valid JSON only/i);
  assert.equal(result.text, '{"a": 1}');
});

test('modelForProvider: a foreign model name is replaced by the provider\'s configured or default model', () => {
  assert.equal(modelForProvider('openai', 'deepseek-chat', 'gpt-4.1-mini'), 'gpt-4.1-mini');
  assert.equal(modelForProvider('openai', 'gpt-5', 'gpt-4.1-mini'), 'gpt-5');
  assert.equal(modelForProvider('gemini', 'claude-sonnet-5-5'), DEFAULT_MODELS.gemini);
  assert.equal(modelForProvider('gemini', 'gemini-2.5-pro'), 'gemini-2.5-pro');
  assert.equal(modelForProvider('grok', 'gpt-4o', 'grok-3'), 'grok-3');
  assert.equal(modelForProvider('llama', 'meta-llama/Llama-3.3-70B-Instruct-Turbo'), 'meta-llama/Llama-3.3-70B-Instruct-Turbo');
  assert.equal(modelForProvider('llama', 'gpt-4o'), DEFAULT_MODELS.llama);
});

test('failures are classified so the UI can explain them', async () => {
  assert.equal(classifyAiFailure(401, 'Incorrect API key provided'), 'auth');
  assert.equal(classifyAiFailure(403, 'permission denied'), 'auth');
  assert.equal(classifyAiFailure(429, 'rate limit reached'), 'rate_limit');
  assert.equal(classifyAiFailure(429, 'You exceeded your current quota, please check your plan and billing'), 'quota');
  assert.equal(classifyAiFailure(402, ''), 'quota');
  assert.equal(classifyAiFailure(404, 'The model `gpt-9` does not exist'), 'model');
  assert.equal(classifyAiFailure(400, "This model's maximum context length is 8192 tokens"), 'context');
  assert.equal(classifyAiFailure(503, ''), 'unavailable');

  const quota = stub({ error: { message: 'You exceeded your current quota' } }, { ok: false, status: 429 });
  await assert.rejects(
    () => callAi({ provider: 'openai', apiKey: 'sk-abcdef123456', model: 'gpt-4.1', prompt: 'p', fetchImpl: quota.fetchImpl }),
    (error) => error.kind === 'quota' && error.retryable === false && error.status === 429
  );
});

test('provider error text never leaks the key, whichever format it has', async () => {
  const leaks = [
    ['openai', 'sk-proj-abcdefghijklmnop'],
    ['gemini', 'AIzaSyD-abcdefghijklmnopqrstuvwxyz0123'],
    ['grok', 'xai-abcdefghijklmnop'],
  ];
  for (const [provider, key] of leaks) {
    const { fetchImpl } = stub({ error: { message: `Bad key ${key}` } }, { ok: false, status: 401 });
    await assert.rejects(
      () => callAi({ provider, apiKey: key, model: 'm', prompt: 'p', fetchImpl }),
      (error) => !error.message.includes(key) && error.kind === 'auth'
    );
  }
});

test('missing key and missing model fail before any network call', async () => {
  let called = false;
  const fetchImpl = async () => { called = true; };
  await assert.rejects(() => callAi({ provider: 'gemini', apiKey: '', prompt: 'p', fetchImpl }), (e) => e.code === 'no_key');
  assert.equal(called, false);
});

test('every callAi outcome is reported to the usage recorder, and recorder failures never break the call', async () => {
  const seen = [];
  setAiUsageRecorder((entry) => { seen.push(entry); throw new Error('db down'); });
  try {
    const ok = stub(openAiBody());
    await callAi({ provider: 'openai', apiKey: 'k', model: 'gpt-4.1', prompt: 'p', module: 'unit', fetchImpl: ok.fetchImpl });
    const bad = stub({ error: { message: 'nope' } }, { ok: false, status: 500 });
    await assert.rejects(() => callAi({ provider: 'openai', apiKey: 'k', model: 'gpt-4.1', prompt: 'p', fetchImpl: bad.fetchImpl }));
    assert.equal(seen.length, 2);
    assert.equal(seen[0].status, 'ok');
    assert.equal(seen[0].module, 'unit');
    assert.equal(seen[0].usageReported, true);
    assert.equal(seen[1].status, 'error');
    assert.equal(seen[1].errorKind, 'unavailable');
  } finally {
    setAiUsageRecorder(null);
  }
});

test('listModels reads each provider\'s own list and drops non-chat models', async () => {
  const openai = stub({ data: [{ id: 'gpt-4.1' }, { id: 'text-embedding-3-small' }, { id: 'whisper-1' }, { id: 'o3' }] });
  assert.deepEqual((await listModels({ provider: 'openai', apiKey: 'k', fetchImpl: openai.fetchImpl })).map((m) => m.id), ['gpt-4.1', 'o3']);
  assert.equal(openai.calls[0].url, 'https://api.openai.com/v1/models');

  const gemini = stub({
    models: [
      { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
    ],
  });
  assert.deepEqual((await listModels({ provider: 'gemini', apiKey: 'k', fetchImpl: gemini.fetchImpl })).map((m) => m.id), ['gemini-2.5-flash']);
  assert.equal(gemini.calls[0].headers['x-goog-api-key'], 'k');
  assert.ok(!gemini.calls[0].url.includes('key='));

  const llama = stub({ data: [{ id: 'Llama-4-Maverick' }] });
  await listModels({ provider: 'llama', apiKey: 'k', host: 'together', fetchImpl: llama.fetchImpl });
  assert.equal(llama.calls[0].url, 'https://api.together.xyz/v1/models');

  await assert.rejects(() => listModels({ provider: 'grok', apiKey: '' }), (e) => e.code === 'no_key');
});

// ------------------------------------------------------------------ secrets

const KEY = Buffer.alloc(32, 7).toString('base64');
const KEY2 = Buffer.alloc(32, 9).toString('base64');

test('sealed secrets round-trip, are unreadable at rest, and plaintext legacy values pass through', async () => {
  resetSecretEnvCache();
  const env = { AI_KEY_ENCRYPTION_KEY: KEY };
  const sealed = await sealSecret('sk-live-123456', env);
  assert.ok(isSealedSecret(sealed));
  assert.ok(!sealed.includes('sk-live-123456'));
  assert.equal(await openSecret(sealed, env), 'sk-live-123456');
  assert.equal(await openSecret('plain-legacy-key', env), 'plain-legacy-key');
});

test('a value sealed with one key variable still opens after another variable is added', async () => {
  resetSecretEnvCache();
  const sealed = await sealSecret('abc123', { GBP_TOKEN_ENCRYPTION_KEY: KEY });
  assert.match(sealed, /^enc1:GBP_TOKEN_ENCRYPTION_KEY:/);
  assert.equal(await openSecret(sealed, { GBP_TOKEN_ENCRYPTION_KEY: KEY, AI_KEY_ENCRYPTION_KEY: KEY2 }), 'abc123');
  const fresh = await sealSecret('def456', { GBP_TOKEN_ENCRYPTION_KEY: KEY, AI_KEY_ENCRYPTION_KEY: KEY2 });
  assert.match(fresh, /^enc1:AI_KEY_ENCRYPTION_KEY:/, 'the dedicated key wins for new values');
});

test('sealing without any key configured is refused, never silently stored in plaintext', async () => {
  resetSecretEnvCache();
  const saved = { a: process.env.AI_KEY_ENCRYPTION_KEY, b: process.env.GBP_TOKEN_ENCRYPTION_KEY, cwd: process.cwd() };
  delete process.env.AI_KEY_ENCRYPTION_KEY;
  delete process.env.GBP_TOKEN_ENCRYPTION_KEY;
  const dir = await import('node:fs').then((fs) => fs.mkdtempSync(`${process.env.TEMP || '/tmp'}/aikey-`));
  process.chdir(dir);
  resetSecretEnvCache();
  try {
    assert.equal(sealingKeyAvailable({}), false);
    await assert.rejects(() => sealSecret('x', {}), /No encryption key is configured/);
  } finally {
    process.chdir(saved.cwd);
    if (saved.a !== undefined) process.env.AI_KEY_ENCRYPTION_KEY = saved.a;
    if (saved.b !== undefined) process.env.GBP_TOKEN_ENCRYPTION_KEY = saved.b;
    resetSecretEnvCache();
  }
});

// -------------------------------------------------------------------- usage

test('usage rows store token counts only when the provider reported them, and never invent a cost', async () => {
  const rows = [];
  const query = async (sql, params) => { rows.push({ sql, params }); };
  await recordAiUsage({ provider: 'openai', model: 'gpt-4.1', module: 'x', requestType: 'text', status: 'ok', durationMs: 12, usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 }, usageReported: true }, { query });
  await recordAiUsage({ provider: 'llama', model: 'm', module: 'x', requestType: 'text', status: 'ok', durationMs: 3, usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }, usageReported: false }, { query });
  assert.deepEqual(rows[0].params.slice(7, 11), [4, 2, 6, 1]);
  assert.deepEqual(rows[1].params.slice(7, 11), [null, null, null, 0]);
  assert.ok(!/estimated_cost|actual_cost/.test(rows[0].sql), 'cost columns are left NULL');
});

// ------------------------------------------------------ credentials / state

const settingsStore = (initial = {}) => {
  const values = { ...initial };
  return {
    values,
    deps: {
      getSetting: async (key) => values[key] || '',
      getSource: async (key) => (values[key] ? 'admin_settings' : 'unset'),
      saveSettings: async (patch) => { Object.assign(values, patch); return Object.keys(patch).length; },
      deepseekKey: async () => values.__deepseek || '',
      now: () => new Date('2026-11-24T10:00:00Z'),
    },
  };
};
const okAi = (calls = []) => async (args) => { calls.push(args); return { text: 'OK', model: args.model, provider: args.provider }; };
const failAi = (message = 'Incorrect API key provided', kind = 'auth') => async () => {
  throw new AiProviderError('upstream', message, { status: 401, kind });
};

test('resolveAiCredentials returns each new provider\'s own key, model and (for Llama) host', async () => {
  const getSetting = (values) => async (key) => values[key] || '';
  const openai = await resolveAiCredentials({}, {}, { getSetting: getSetting({ ai_provider: 'openai', openai_api_key: ' sk-1 ', openai_model: 'gpt-5' }) });
  assert.deepEqual(openai, { provider: 'openai', apiKey: 'sk-1', model: 'gpt-5' });
  const llama = await resolveAiCredentials({}, {}, { getSetting: getSetting({ ai_provider: 'llama', llama_api_key: 'k', llama_host: 'groq' }) });
  assert.deepEqual(llama, { provider: 'llama', apiKey: 'k', model: DEFAULT_MODELS.llama, host: 'groq' });
  setServerLlamaHost('meta');
  const gemini = await resolveAiCredentials({}, {}, { getSetting: getSetting({ ai_provider: 'gemini' }) });
  assert.equal(gemini.provider, 'gemini');
  assert.equal(gemini.apiKey, '');
  assert.equal(PROVIDER_SETTING_KEYS.claude.apiKey, 'claude_api_key');
});

test('a new provider cannot be activated without a key or without a saved model', () => {
  assert.match(configurationProblem('openai', { apiKey: '', storedModel: '' }), /API key/);
  assert.match(configurationProblem('openai', { apiKey: 'k', storedModel: '' }), /model/);
  assert.equal(configurationProblem('openai', { apiKey: 'k', storedModel: 'gpt-4.1' }), '');
  assert.equal(configurationProblem('claude', { apiKey: 'k', storedModel: '' }), '', 'Claude keeps its built-in default');
});

test('activation tests the connection first and switches the single active provider only on success', async () => {
  const { values, deps } = settingsStore({ ai_provider: 'deepseek', openai_api_key: 'sk-1', openai_model: 'gpt-4.1' });
  const calls = [];
  const result = await activateProvider({}, { uid: 'admin' }, { provider: 'openai' }, { ...deps, callAi: okAi(calls) });
  assert.equal(result.active, 'openai');
  assert.equal(values.ai_provider, 'openai');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].requestType, 'connection-test');
  const state = JSON.parse(values.ai_provider_state);
  assert.equal(state.openai.lastTest.ok, true);
  assert.equal(state.openai.lastSuccessAt, '2026-11-24T10:00:00.000Z');
});

test('a failed connection test leaves the previous provider active and records why', async () => {
  const { values, deps } = settingsStore({ ai_provider: 'claude', claude_api_key: 'sk-ant-x', gemini_api_key: 'AIza1', gemini_model: 'gemini-2.5-flash' });
  await assert.rejects(
    () => activateProvider({}, { uid: 'admin' }, { provider: 'gemini' }, { ...deps, callAi: failAi('API key not valid') }),
    (error) => error instanceof IntegrationError && /not activated/.test(error.message) && error.kind === 'auth'
  );
  assert.equal(values.ai_provider, 'claude');
  const state = JSON.parse(values.ai_provider_state);
  assert.equal(state.gemini.lastTest.ok, false);
  assert.match(state.gemini.lastTest.message, /API key not valid/);
});

test('activating an unconfigured, model-less or disabled provider is refused without any network call', async () => {
  const { values, deps } = settingsStore({ ai_provider: 'deepseek', grok_api_key: 'xai-1' });
  const calls = [];
  const withAi = { ...deps, callAi: okAi(calls) };
  await assert.rejects(() => activateProvider({}, {}, { provider: 'openai' }, withAi), /API key/);
  await assert.rejects(() => activateProvider({}, {}, { provider: 'grok' }, withAi), /model/);
  values.grok_model = 'grok-4';
  await setProviderDisabled({}, {}, { provider: 'grok', disabled: true }, withAi);
  await assert.rejects(() => activateProvider({}, {}, { provider: 'grok' }, withAi), /disabled/);
  await assert.rejects(() => activateProvider({}, {}, { provider: 'nope' }, withAi), /Unknown AI provider/);
  assert.equal(calls.length, 0);
  assert.equal(values.ai_provider, 'deepseek');
});

test('two simultaneous activations leave exactly one active provider', async () => {
  const { values, deps } = settingsStore({
    ai_provider: 'deepseek', openai_api_key: 'sk-1', openai_model: 'gpt-4.1', grok_api_key: 'xai-1', grok_model: 'grok-4',
  });
  const slowAi = async (args) => { await new Promise((resolve) => setTimeout(resolve, args.provider === 'openai' ? 30 : 5)); return { text: 'OK', model: args.model }; };
  const results = await Promise.allSettled([
    activateProvider({}, {}, { provider: 'openai' }, { ...deps, callAi: slowAi }),
    activateProvider({}, {}, { provider: 'grok' }, { ...deps, callAi: slowAi }),
  ]);
  assert.ok(results.every((r) => r.status === 'fulfilled'));
  assert.ok(['openai', 'grok'].includes(values.ai_provider));
  assert.equal(values.ai_provider, 'grok', 'serialised in arrival order: the later request commits last');
});

test('the active provider cannot be disabled or have its key removed', async () => {
  const { deps } = settingsStore({ ai_provider: 'openai', openai_api_key: 'sk-1', openai_model: 'gpt-4.1' });
  await assert.rejects(() => setProviderDisabled({}, {}, { provider: 'openai', disabled: true }, deps), (e) => e.status === 409);
  await assert.rejects(() => clearProviderKey({}, {}, { provider: 'openai' }, deps), (e) => e.status === 409);
});

test('saving validates input, stores only what was sent, and clears the stale test result', async () => {
  const { values, deps } = settingsStore({ ai_provider_state: JSON.stringify({ openai: { lastTest: { ok: true, signature: 'x' } } }) });
  await assert.rejects(() => saveProvider({}, {}, { provider: 'openai', apiKey: 'has space' }, deps), (e) => Boolean(e.errors?.apiKey));
  await assert.rejects(() => saveProvider({}, {}, { provider: 'openai', model: 'bad model!' }, deps), (e) => Boolean(e.errors?.model));
  await assert.rejects(() => saveProvider({}, {}, { provider: 'llama', host: 'https://evil.example' }, deps), (e) => Boolean(e.errors?.host));
  await assert.rejects(() => saveProvider({}, {}, { provider: 'deepseek', model: 'x' }, deps), /DeepSeek Settings/);
  await assert.rejects(() => saveProvider({}, {}, { provider: 'openai' }, deps), /Nothing to save/);

  await saveProvider({}, { uid: 'a' }, { provider: 'openai', apiKey: 'sk-new', model: 'gpt-4.1' }, deps);
  assert.equal(values.openai_api_key, 'sk-new');
  assert.equal(values.openai_model, 'gpt-4.1');
  assert.equal(JSON.parse(values.ai_provider_state).openai.lastTest, null);

  await saveProvider({}, {}, { provider: 'llama', host: 'together' }, deps);
  assert.equal(values.llama_host, 'together');
  assert.ok(!('llama_api_key' in values), 'an unsent key is left untouched');
});

test('describeProviders reports all six, one active, statuses, and never a full key', async () => {
  const { deps } = settingsStore({
    ai_provider: 'openai',
    openai_api_key: 'sk-secret-1234', openai_model: 'gpt-4.1',
    gemini_api_key: 'AIza-secret-5678',
    grok_api_key: 'xai-1', grok_model: 'grok-4',
    llama_api_key: 'll-1', llama_model: 'llama-x', llama_host: 'groq',
    claude_api_key: 'sk-ant-9999',
    ai_provider_state: JSON.stringify({ grok: { disabled: true } }),
  });
  await testProvider({}, {}, { provider: 'llama' }, { ...deps, callAi: failAi('upstream down', 'unavailable') });
  const out = await describeProviders({}, {}, deps);
  assert.deepEqual(out.providers.map((p) => p.id), PROVIDERS);
  assert.equal(out.active, 'openai');
  assert.equal(out.providers.filter((p) => p.isActive).length, 1);
  const byId = Object.fromEntries(out.providers.map((p) => [p.id, p]));
  assert.equal(byId.openai.status, 'Active');
  assert.equal(byId.gemini.status, 'Configured');
  assert.equal(byId.grok.status, 'Disabled');
  assert.equal(byId.llama.status, 'Connection Failed');
  assert.equal(byId.llama.lastErrorKind, 'unavailable');
  assert.equal(byId.llama.connectionType, 'Third-party hosted Llama API');
  assert.equal(byId.deepseek.status, 'Not Configured');
  assert.equal(byId.claude.status, 'Configured');
  assert.match(byId.openai.keyPreview, /^••••1234$/);
  const text = JSON.stringify(out);
  for (const secret of ['sk-secret-1234', 'AIza-secret-5678', 'xai-1', 'sk-ant-9999']) {
    assert.ok(!text.includes(secret), `${secret} must not be in the response`);
  }
});

test('changing the model after a passing test drops the status back to Configured (it must be re-tested)', async () => {
  const { values, deps } = settingsStore({ ai_provider: 'deepseek', openai_api_key: 'sk-1', openai_model: 'gpt-4.1' });
  await testProvider({}, {}, { provider: 'openai' }, { ...deps, callAi: okAi() });
  assert.equal((await describeProviders({}, {}, deps)).providers.find((p) => p.id === 'openai').status, 'Connected');
  values.openai_model = 'gpt-4.1-mini';
  assert.equal((await describeProviders({}, {}, deps)).providers.find((p) => p.id === 'openai').status, 'Configured');
});
