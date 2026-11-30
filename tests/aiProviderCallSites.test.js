import test from 'node:test';
import assert from 'node:assert/strict';
import { callDeepSeekJson } from '../functions/_lib/keyword-ai/deepseek.js';
import { generateKeywordsWithDeepSeek } from '../functions/_lib/deepseek-keywords.js';
import { onRequest as aiResearch } from '../functions/api/keywords/ai-research.js';

const claudeOk = (text) => ({ ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text }], usage: { input_tokens: 1, output_tokens: 1 }, stop_reason: 'end_turn' }) });
const deepseekOk = (text) => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: text } }], usage: {} }) });

function recorder(response) {
  const calls = [];
  return { calls, fetchImpl: async (url, init) => { calls.push({ url, headers: init.headers, body: JSON.parse(init.body) }); return response; } };
}

test('keyword AI JSON call follows the provider: claude -> Anthropic, default -> DeepSeek', async () => {
  const claude = recorder(claudeOk('{"a":1}'));
  assert.equal(await callDeepSeekJson({ apiKey: 'k', provider: 'claude', user: 'u' }, claude.fetchImpl), '{"a":1}');
  assert.equal(claude.calls[0].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(claude.calls[0].headers['x-api-key'], 'k');
  assert.match(claude.calls[0].body.system, /senior SEO strategist/);

  const ds = recorder(deepseekOk('{"a":1}'));
  await callDeepSeekJson({ apiKey: 'k', user: 'u' }, ds.fetchImpl);
  assert.equal(ds.calls[0].url, 'https://api.deepseek.com/chat/completions');
});

test('keyword generation follows the provider', async () => {
  const json = JSON.stringify({ keywords: [{ keyword: 'seo tools', search_volume: 10, cpc: 1, competition: 'LOW', competition_index: 5 }] });
  const claude = recorder(claudeOk(json));
  const realFetch = globalThis.fetch;
  globalThis.fetch = claude.fetchImpl;
  try {
    const out = await generateKeywordsWithDeepSeek({ apiKey: 'k', provider: 'claude', mode: 'seed', query: 'seo', countryName: 'US', languageCode: 'en' });
    assert.equal(out[0].keyword, 'seo tools');
    assert.equal(claude.calls[0].url, 'https://api.anthropic.com/v1/messages');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('ai-research passes the active provider and model through; missing Claude key names Claude', async () => {
  const call = (deps) => aiResearch(
    { request: new Request('http://x/api/keywords/ai-research', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'analyze', seed: 'seo', keywords: ['a b'] }) }), env: {} },
    { requireUser: async () => ({ uid: 'u1' }), ...deps }
  );

  const missing = await call({ resolveAiCredentials: async () => ({ provider: 'claude', apiKey: '', model: 'claude-sonnet-5-5' }) });
  assert.equal(missing.status, 503);
  const missingBody = await missing.json();
  assert.equal(missingBody.code, 'DEEPSEEK_NOT_CONFIGURED'); // code is unchanged for the frontend
  assert.match(missingBody.error, /Claude/);

  let seen;
  const ok = await call({
    resolveAiCredentials: async () => ({ provider: 'claude', apiKey: 'k', model: 'claude-opus-5-5' }),
    analyseBatch: async (args) => { seen = args; return []; },
  });
  assert.equal(ok.status, 200);
  assert.equal(seen.provider, 'claude');
  assert.equal(seen.model, 'claude-opus-5-5');
  assert.equal(seen.apiKey, 'k');
});

// --- content tools (src/lib/deepseekContent.js): the opaque apiKey option can carry the active provider ---------
import { callDeepSeekContent } from '../src/lib/deepseekContent.js';
import { normalizeAiCredentials } from '../functions/_lib/ai-client.js';

test('content tools call Claude when handed Claude credentials, and DeepSeek for a plain key string', async () => {
  const realFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return url.includes('anthropic')
      ? new Response(JSON.stringify({ content: [{ type: 'text', text: 'c' }], usage: { input_tokens: 1, output_tokens: 1 }, model: 'claude-sonnet-5-5' }), { status: 200 })
      : new Response(JSON.stringify({ choices: [{ message: { content: 'd' } }], usage: {}, model: 'deepseek-chat' }), { status: 200 });
  };
  try {
    const c = await callDeepSeekContent({ prompt: 'p', responseMimeType: 'application/json', apiKey: { provider: 'claude', apiKey: 'ck', model: 'claude-sonnet-5-5' } });
    assert.equal(c.text, 'c');
    assert.equal(seen[0].url, 'https://api.anthropic.com/v1/messages');
    assert.match(seen[0].body.system, /expert semantic SEO content assistant/);
    assert.match(seen[0].body.system, /valid JSON only/i);
    assert.ok(!/DeepSeek/.test(seen[0].body.system), 'persona line must not name DeepSeek');

    const d = await callDeepSeekContent({ prompt: 'p', apiKey: 'plain-key' });
    assert.equal(d.text, 'd');
    assert.equal(seen[1].url, 'https://api.deepseek.com/chat/completions');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('content tools: a claude credential with no key says Claude is not configured', async () => {
  await assert.rejects(
    () => callDeepSeekContent({ prompt: 'p', apiKey: { provider: 'claude', apiKey: '' } }),
    /Claude API is not configured/
  );
});

test('network failures are not marked safe to display (no leaking runtime error text)', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('connect ECONNREFUSED 10.0.0.5:3306 password=hunter2'); };
  try {
    await assert.rejects(
      () => callDeepSeekContent({ prompt: 'p', apiKey: 'k' }),
      (e) => !/hunter2|ECONNREFUSED/.test(e.message) && !e.safeMessage
    );
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('normalizeAiCredentials accepts strings, objects and nothing', () => {
  assert.deepEqual(normalizeAiCredentials(' k '), { provider: 'deepseek', apiKey: 'k', model: '' });
  assert.deepEqual(normalizeAiCredentials({ provider: 'claude', apiKey: 'x', model: 'm' }), { provider: 'claude', apiKey: 'x', model: 'm' });
  assert.deepEqual(normalizeAiCredentials({ provider: 'bogus', apiKey: 'x' }), { provider: 'deepseek', apiKey: 'x', model: '' });
  assert.deepEqual(normalizeAiCredentials(undefined), { provider: 'deepseek', apiKey: '', model: '' });
});
