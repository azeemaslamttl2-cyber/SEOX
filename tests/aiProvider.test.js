import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getActiveProvider,
  resolveAiCredentials,
  resolveAiApiKey,
  aiNotConfiguredMessage,
  validateAiProviderChange,
} from '../functions/_lib/ai-provider.js';
import { SETTING_DEFINITIONS, resolveSettingValues } from '../functions/_lib/app-settings.js';

const settings = (values) => async (key) => values[key] || '';
const dbWith = (row) => async () => row;

test('unset or garbage ai_provider means deepseek', async () => {
  assert.equal(await getActiveProvider({}, { getSetting: settings({}) }), 'deepseek');
  assert.equal(await getActiveProvider({}, { getSetting: settings({ ai_provider: 'gpt' }) }), 'deepseek');
  assert.equal(await getActiveProvider({}, { getSetting: settings({ ai_provider: 'claude' }) }), 'claude');
});

test('claude credentials come from claude_api_key and the configured model', async () => {
  const deps = { getSetting: settings({ ai_provider: 'claude', claude_api_key: 'sk-ant-abc', claude_model: 'claude-opus-5-5' }) };
  assert.deepEqual(await resolveAiCredentials({ id: 'u1' }, {}, deps), {
    provider: 'claude', apiKey: 'sk-ant-abc', model: 'claude-opus-5-5',
  });
});

test('claude falls back to the default model when none is configured', async () => {
  const deps = { getSetting: settings({ ai_provider: 'claude', claude_api_key: 'k' }) };
  assert.equal((await resolveAiCredentials({ id: 'u1' }, {}, deps)).model, 'claude-sonnet-5-5');
});

test('deepseek prefers the per-user key over the env key', async () => {
  const deps = { getSetting: settings({}), queryOne: dbWith({ api_key: '  user-key ' }) };
  const creds = await resolveAiCredentials({ id: 'u1' }, { DEEPSEEK_API_KEY: 'env-key' }, deps);
  assert.deepEqual(creds, { provider: 'deepseek', apiKey: 'user-key', model: 'deepseek-chat' });
});

test('deepseek falls back to env and skips the DB for the configured-admin pseudo user', async () => {
  let queried = false;
  const deps = { getSetting: settings({}), queryOne: async () => { queried = true; return null; } };
  const creds = await resolveAiCredentials({ id: 'configured-admin' }, { DEEPSEEK_API_KEY: 'env-key' }, deps);
  assert.equal(creds.apiKey, 'env-key');
  assert.equal(queried, false);
});

test('a missing deepseek_api_settings table is tolerated', async () => {
  const deps = {
    getSetting: settings({}),
    queryOne: async () => { throw Object.assign(new Error('no table'), { code: 'ER_NO_SUCH_TABLE' }); },
  };
  assert.equal(await resolveAiApiKey({ id: 'u1' }, {}, deps), '');
});

test('active claude with no claude key resolves to an empty key (no silent switch to deepseek)', async () => {
  const deps = { getSetting: settings({ ai_provider: 'claude' }), queryOne: dbWith({ api_key: 'deepseek-user-key' }) };
  const creds = await resolveAiCredentials({ id: 'u1' }, { DEEPSEEK_API_KEY: 'env' }, deps);
  assert.equal(creds.provider, 'claude');
  assert.equal(creds.apiKey, '');
});

test('not-configured messages name the provider', () => {
  assert.equal(aiNotConfiguredMessage('deepseek'), 'DeepSeek API is not configured. Please configure it from DeepSeek Settings.');
  assert.equal(aiNotConfiguredMessage('claude'), 'Claude API is not configured. Add the key in Settings > AI Provider.');
});

test('claude key env fallback order is CLAUDE_API_KEY then ANTHROPIC_API_KEY', () => {
  const def = SETTING_DEFINITIONS.find((d) => d.key === 'claude_api_key');
  assert.equal(def.secret, true);
  assert.deepEqual(def.envKeys, ['CLAUDE_API_KEY', 'ANTHROPIC_API_KEY']);
  const onlyAnthropic = resolveSettingValues({ env: { ANTHROPIC_API_KEY: 'a' } }).get('claude_api_key');
  assert.equal(onlyAnthropic.value, 'a');
  const both = resolveSettingValues({ env: { ANTHROPIC_API_KEY: 'a', CLAUDE_API_KEY: 'c' } }).get('claude_api_key');
  assert.equal(both.value, 'c');
  assert.equal(SETTING_DEFINITIONS.find((d) => d.key === 'ai_provider').secret, false);
  assert.ok(SETTING_DEFINITIONS.find((d) => d.key === 'claude_model'));
});

test('validateAiProviderChange', () => {
  assert.match(validateAiProviderChange({ provider: 'gpt', claudeKeyAvailable: true }), /deepseek.*claude/i);
  assert.match(validateAiProviderChange({ provider: 'claude', claudeKeyAvailable: false }), /Claude API key/);
  assert.equal(validateAiProviderChange({ provider: 'claude', claudeKeyAvailable: true }), '');
  assert.equal(validateAiProviderChange({ provider: 'deepseek', claudeKeyAvailable: false }), '');
  assert.equal(validateAiProviderChange({ provider: '', claudeKeyAvailable: false }), '');
});

import { resolveDeepSeekKeyOnly } from '../functions/_lib/ai-provider.js';
import { resolveDeepSeekApiKey } from '../functions/_lib/deepseek-key.js';

test('resolveDeepSeekKeyOnly never returns the Claude key, whatever provider is active', async () => {
  const deps = { getSetting: settings({ ai_provider: 'claude', claude_api_key: 'sk-ant-SECRET' }), queryOne: dbWith({ api_key: 'ds-user-key' }) };
  assert.equal(await resolveDeepSeekKeyOnly({ id: 'u1' }, {}, deps), 'ds-user-key');
  assert.equal(await resolveDeepSeekKeyOnly({ id: 'u1' }, { DEEPSEEK_API_KEY: 'env-key' }, { ...deps, queryOne: dbWith(null) }), 'env-key');
  assert.equal(await resolveDeepSeekKeyOnly({ id: 'configured-admin' }, {}, deps), '');
});

test('the legacy resolveDeepSeekApiKey export is DeepSeek-only (unknown consumers must never get the Claude key)', async () => {
  // configured-admin skips the DB, so only the env fallback applies
  assert.equal(await resolveDeepSeekApiKey({ id: 'configured-admin' }, { DEEPSEEK_API_KEY: 'e' }), 'e');
});

import { validateClaudeKeyFormat } from '../functions/_lib/ai-provider.js';

test('validateClaudeKeyFormat accepts sk-ant- secrets and explains the key-ID mix-up', () => {
  assert.equal(validateClaudeKeyFormat('sk-ant-api03-abcdef'), '');
  assert.equal(validateClaudeKeyFormat(''), ''); // blank = leave unchanged / clear, handled elsewhere
  assert.match(validateClaudeKeyFormat('apikey_012tVNr4CETqXiqoqhQs1j23'), /key ID.*secret key.*sk-ant-/is);
  assert.match(validateClaudeKeyFormat('sk-1234567890abcdef'), /sk-ant-/);
  assert.match(validateClaudeKeyFormat('sk-ant-has space'), /spaces/i);
});
