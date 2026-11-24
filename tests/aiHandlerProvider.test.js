import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../functions/_handlers/deepseek.js';

function run(body, deps) {
  const res = {
    headers: {}, statusCode: 200, payload: undefined,
    setHeader(k, v) { this.headers[k] = v; },
    status(code) { this.statusCode = code; return this; },
    json(p) { this.payload = p; return this; },
    end() { return this; },
  };
  return handler({ method: 'POST', body, headers: {} }, res, { requireAuthenticatedUser: async () => ({ uid: 'u1' }), ...deps }).then(() => res);
}
const recorder = (response) => {
  const calls = [];
  return { calls, fetchImpl: async (url, init) => { calls.push({ url, headers: init.headers, body: JSON.parse(init.body) }); return response; } };
};
const claude = (text) => ({ ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text }], usage: { input_tokens: 2, output_tokens: 3 }, model: 'claude-sonnet-5-5', stop_reason: 'end_turn' }) });
const deepseek = (text) => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: text } }], usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 }, model: 'deepseek-chat' }) });

test('/api/deepseek serves the request with Claude when Claude is active, same response shape', async () => {
  const { calls, fetchImpl } = recorder(claude('Hello from Claude'));
  const res = await run(
    { prompt: 'hi', action: 'contentTool', systemInstruction: 'SYS', model: 'deepseek-chat' },
    { resolveAiCredentials: async () => ({ provider: 'claude', apiKey: 'k', model: 'claude-sonnet-5-5' }), fetchImpl }
  );
  assert.equal(res.statusCode, 200);
  assert.equal(calls[0].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(calls[0].body.model, 'claude-sonnet-5-5'); // the frontend's deepseek model name is not sent to Claude
  assert.equal(calls[0].body.system, 'SYS');
  assert.deepEqual(Object.keys(res.payload).sort(), ['action', 'model', 'text', 'usage']);
  assert.equal(res.payload.text, 'Hello from Claude');
  assert.equal(res.payload.usage.total_tokens, 5);
});

test('/api/deepseek still uses DeepSeek when it is active', async () => {
  const { calls, fetchImpl } = recorder(deepseek('ok'));
  const res = await run(
    { prompt: 'hi', responseMimeType: 'application/json' },
    { resolveAiCredentials: async () => ({ provider: 'deepseek', apiKey: 'k', model: 'deepseek-chat' }), fetchImpl }
  );
  assert.equal(res.statusCode, 200);
  assert.equal(calls[0].url, 'https://api.deepseek.com/chat/completions');
  assert.deepEqual(calls[0].body.response_format, { type: 'json_object' });
});

test('/api/deepseek names the active provider when its key is missing', async () => {
  const res = await run({ prompt: 'hi' }, { resolveAiCredentials: async () => ({ provider: 'claude', apiKey: '', model: 'm' }) });
  assert.equal(res.statusCode, 500);
  assert.match(res.payload.error, /Claude API is not configured/);
});

test('backlink title analysis works on Claude and keeps its { results, success } shape', async () => {
  const { fetchImpl } = recorder(claude('```json\n{"results":[{"id":1,"flags":["spam"],"spamScore":80}]}\n```'));
  const res = await run(
    { action: 'analyzeBacklinkTitles', titles: [{ id: 1, domain: 'a.com', title: 'casino' }] },
    { resolveAiCredentials: async () => ({ provider: 'claude', apiKey: 'k', model: 'claude-sonnet-5-5' }), fetchImpl }
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.success, true);
  assert.equal(res.payload.results[0].spamScore, 80);
});

test('upstream errors keep their HTTP status', async () => {
  const { fetchImpl } = recorder({ ok: false, status: 429, json: async () => ({ error: { message: 'slow' } }) });
  const res = await run({ prompt: 'hi' }, { resolveAiCredentials: async () => ({ provider: 'claude', apiKey: 'k', model: 'm' }), fetchImpl });
  assert.equal(res.statusCode, 429);
  assert.match(res.payload.error, /429/);
});

// --- /api/openai: provider 'deepseek' / 'claude' are the system AI ----------------------------------------------
import openaiHandler from '../functions/_handlers/openai.js';

function runOpenai(body, deps) {
  const res = { headers: {}, statusCode: 200, payload: undefined, setHeader() {}, status(c) { this.statusCode = c; return this; }, json(p) { this.payload = p; return this; }, end() { return this; } };
  return openaiHandler({ method: 'POST', body, headers: {} }, res, { requireAuthenticatedUser: async () => ({ uid: 'u1' }), ...deps }).then(() => res);
}

test('/api/openai provider "deepseek" is served by Claude when Claude is active, ignoring the body key', async () => {
  const { calls, fetchImpl } = recorder(claude('written by claude'));
  const res = await runOpenai(
    { prompt: 'p', provider: 'deepseek', apiKey: 'browser-key', model: 'deepseek-chat' },
    { resolveAiCredentials: async () => ({ provider: 'claude', apiKey: 'server-claude-key', model: 'claude-sonnet-5-5' }), fetchImpl }
  );
  assert.equal(res.statusCode, 200);
  assert.equal(calls[0].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(calls[0].headers['x-api-key'], 'server-claude-key');
  assert.equal(res.payload.text, 'written by claude');
  assert.equal(res.payload.provider, 'claude');
});

test('/api/openai provider "claude" works without a browser key when DeepSeek is active', async () => {
  const { calls, fetchImpl } = recorder(deepseek('written by deepseek'));
  const res = await runOpenai(
    { prompt: 'p', provider: 'claude', model: 'claude-sonnet-4-20250514' },
    { resolveAiCredentials: async () => ({ provider: 'deepseek', apiKey: 'server-ds-key', model: 'deepseek-chat' }), fetchImpl }
  );
  assert.equal(res.statusCode, 200);
  assert.equal(calls[0].url, 'https://api.deepseek.com/chat/completions');
  assert.equal(calls[0].body.model, 'deepseek-chat');
});

test('/api/openai still requires a prompt', async () => {
  const res = await runOpenai({ provider: 'openai' }, {});
  assert.equal(res.statusCode, 400);
});

test('/api/openai serves every provider value (even openrouter or one it never heard of) with the single active provider and ignores browser keys', async () => {
  for (const provider of ['openai', 'gemini', 'openrouter', 'claude', 'deepseek', 'something-else']) {
    const { calls, fetchImpl } = recorder(deepseek('from the active provider'));
    const res = await runOpenai(
      { prompt: 'p', provider, apiKey: 'browser-key', model: 'gpt-4o' },
      { resolveAiCredentials: async () => ({ provider: 'deepseek', apiKey: 'server-ds-key', model: 'deepseek-chat' }), fetchImpl }
    );
    assert.equal(res.statusCode, 200);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.deepseek.com/chat/completions');
    assert.equal(calls[0].headers.Authorization, 'Bearer server-ds-key');
    assert.equal(res.payload.provider, 'deepseek');
  }
});
