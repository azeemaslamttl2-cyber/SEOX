import test from 'node:test';
import assert from 'node:assert/strict';
import { callAi, modelForProvider, AiProviderError, DEFAULT_MODELS } from '../functions/_lib/ai-client.js';

function stubFetch(responseBody, { ok = true, status = 200 } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return { ok, status, json: async () => responseBody };
  };
  return { fetchImpl, calls };
}

const deepseekOk = {
  choices: [{ message: { content: 'hello' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 5, completion_tokens: 6, total_tokens: 11 },
  model: 'deepseek-chat',
};

test('deepseek request shape', async () => {
  const { fetchImpl, calls } = stubFetch(deepseekOk);
  await callAi({ provider: 'deepseek', apiKey: 'k', system: 'sys', prompt: 'hi', fetchImpl });
  assert.equal(calls[0].url, 'https://api.deepseek.com/chat/completions');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer k');
  assert.equal(calls[0].body.model, 'deepseek-chat');
  assert.deepEqual(calls[0].body.messages[0], { role: 'system', content: 'sys' });
  assert.equal(calls[0].body.response_format, undefined);

  const json = stubFetch(deepseekOk);
  await callAi({ provider: 'deepseek', apiKey: 'k', system: 'sys', prompt: 'hi', json: true, fetchImpl: json.fetchImpl });
  assert.deepEqual(json.calls[0].body.response_format, { type: 'json_object' });
  assert.match(json.calls[0].body.messages[0].content, /valid JSON only/i);
});

test('claude request shape', async () => {
  const { fetchImpl, calls } = stubFetch({ content: [{ type: 'text', text: 'x' }], usage: { input_tokens: 1, output_tokens: 1 }, model: 'm' });
  await callAi({ provider: 'claude', apiKey: 'k', system: 'sys', prompt: 'hi', temperature: 1.7, json: true, fetchImpl });
  assert.equal(calls[0].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(calls[0].init.headers['x-api-key'], 'k');
  assert.equal(calls[0].init.headers['anthropic-version'], '2023-06-01');
  assert.match(calls[0].body.system, /^sys/);
  assert.match(calls[0].body.system, /valid JSON only/i);
  assert.equal(calls[0].body.max_tokens, 4096);
  // Current Claude models reject `temperature` (400 "temperature is deprecated for this model"), so it is never sent.
  assert.ok(!('temperature' in calls[0].body), 'temperature must not be sent to Claude');
  assert.equal(calls[0].body.response_format, undefined);
  assert.deepEqual(calls[0].body.messages, [{ role: 'user', content: 'hi' }]);
  assert.equal(calls[0].body.model, DEFAULT_MODELS.claude);
});

test('claude result normalization', async () => {
  const { fetchImpl } = stubFetch({
    content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }],
    usage: { input_tokens: 3, output_tokens: 4 },
    model: 'claude-x',
    stop_reason: 'max_tokens',
  });
  const result = await callAi({ provider: 'claude', apiKey: 'k', prompt: 'hi', fetchImpl });
  assert.equal(result.text, 'ab');
  assert.deepEqual(result.usage, { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 });
  assert.equal(result.finishReason, 'length');
  assert.equal(result.provider, 'claude');
  assert.equal(result.model, 'claude-x');
});

test('deepseek result normalization', async () => {
  const body = { ...deepseekOk, choices: [{ message: { content: 'hello' }, finish_reason: 'length' }] };
  const { fetchImpl } = stubFetch(body);
  const result = await callAi({ provider: 'deepseek', apiKey: 'k', prompt: 'hi', fetchImpl });
  assert.equal(result.text, 'hello');
  assert.equal(result.finishReason, 'length');
  assert.deepEqual(result.usage, { prompt_tokens: 5, completion_tokens: 6, total_tokens: 11 });
});

test('modelForProvider keeps matching names and swaps foreign ones', () => {
  assert.equal(modelForProvider('claude', 'deepseek-chat'), 'claude-sonnet-5-5');
  assert.equal(modelForProvider('claude', 'deepseek-chat', 'claude-opus-5-5'), 'claude-opus-5-5');
  assert.equal(modelForProvider('claude', 'claude-haiku-5-5', 'claude-opus-5-5'), 'claude-haiku-5-5');
  assert.equal(modelForProvider('deepseek', 'claude-sonnet-5-5'), 'deepseek-chat');
  assert.equal(modelForProvider('deepseek', 'deepseek-reasoner'), 'deepseek-reasoner');
  assert.equal(modelForProvider('deepseek', undefined), 'deepseek-chat');
});

test('errors: missing key, http status, empty content, timeout, redaction', async () => {
  await assert.rejects(() => callAi({ provider: 'claude', apiKey: '', prompt: 'x', fetchImpl: async () => {} }),
    (e) => e instanceof AiProviderError && e.code === 'no_key');

  const unauthorized = stubFetch({ error: { message: 'bad' } }, { ok: false, status: 401 });
  await assert.rejects(() => callAi({ provider: 'deepseek', apiKey: 'k', prompt: 'x', fetchImpl: unauthorized.fetchImpl }),
    (e) => e.code === 'upstream' && e.status === 401 && e.retryable === false);

  const limited = stubFetch({ error: { message: 'slow down' } }, { ok: false, status: 429 });
  await assert.rejects(() => callAi({ provider: 'claude', apiKey: 'k', prompt: 'x', fetchImpl: limited.fetchImpl }),
    (e) => e.retryable === true && e.status === 429);

  const empty = stubFetch({ choices: [{ message: { content: '' } }] });
  await assert.rejects(() => callAi({ provider: 'deepseek', apiKey: 'k', prompt: 'x', fetchImpl: empty.fetchImpl }),
    (e) => e.code === 'upstream');

  const aborting = async () => { const e = new Error('aborted'); e.name = 'TimeoutError'; throw e; };
  await assert.rejects(() => callAi({ provider: 'deepseek', apiKey: 'k', prompt: 'x', fetchImpl: aborting }),
    (e) => e.code === 'timeout' && e.retryable === true);

  const leaky = stubFetch({ error: { message: 'invalid key sk-ant-SECRET1234567890 / mykey123' } }, { ok: false, status: 400 });
  await assert.rejects(() => callAi({ provider: 'claude', apiKey: 'mykey123', prompt: 'x', fetchImpl: leaky.fetchImpl }),
    (e) => !e.message.includes('mykey123') && !e.message.includes('SECRET1234567890'));
});

test('claude json mode returns bare JSON even when the reply is fenced or has a preamble', async () => {
  const reply = (text) => stubFetch({ content: [{ type: 'text', text }], usage: {}, stop_reason: 'end_turn' }).fetchImpl;
  const run = (text, json = true) => callAi({ provider: 'claude', apiKey: 'k', prompt: 'x', json, fetchImpl: reply(text) });

  assert.equal((await run('```json\n{"a":1}\n```')).text, '{"a":1}');
  assert.equal((await run('Here is the JSON you asked for:\n{"a":{"b":[1,2]}}\nHope that helps!')).text, '{"a":{"b":[1,2]}}');
  assert.equal((await run('Sure: [1,2,3]')).text, '[1,2,3]');
  assert.equal((await run('{"a":"has } brace"}')).text, '{"a":"has } brace"}');
  // Non-JSON mode and unparseable text are left untouched.
  assert.equal((await run('```json\n{"a":1}\n```', false)).text, '```json\n{"a":1}\n```');
  assert.equal((await run('no json here')).text, 'no json here');
});

test('deepseek json mode text is not rewritten', async () => {
  const { fetchImpl } = stubFetch({ choices: [{ message: { content: '```json\n{"a":1}\n```' } }] });
  const result = await callAi({ provider: 'deepseek', apiKey: 'k', prompt: 'x', json: true, fetchImpl });
  assert.equal(result.text, '```json\n{"a":1}\n```');
});
