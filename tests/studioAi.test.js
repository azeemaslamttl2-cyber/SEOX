import test from 'node:test';
import assert from 'node:assert/strict';
import { callStudioAi, validate, StudioAiError } from '../functions/_lib/studio-ai.js';

const KEY = 'sk-secret-key-123';
const schema = {
  type: 'object',
  required: ['title', 'tags'],
  properties: {
    title: { type: 'string' },
    kind: { type: 'string', enum: ['a', 'b'] },
    tags: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 3 },
  },
};

const reply = (content, usage = { prompt_tokens: 100, completion_tokens: 50 }) => ({
  ok: true,
  status: 200,
  json: async () => ({ choices: [{ message: { content } }], usage }),
});
const fail = (status) => ({ ok: false, status, json: async () => ({ error: { message: `err ${status} ${KEY}` } }) });

function setup(responses, { key = KEY, dbFail = false } = {}) {
  const calls = [];
  const sleeps = [];
  const rows = [];
  const queue = [...responses];
  const deps = {
    fetch: async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body), headers: init.headers });
      const next = queue.shift();
      if (next instanceof Error) throw next;
      return next;
    },
    sleep: async (ms) => { sleeps.push(ms); },
    resolveKey: async () => key,
    db: { insert: async (sql, params) => { if (dbFail) throw new Error('db down'); rows.push({ sql, params }); } },
  };
  const args = { db: deps.db, env: {}, user: { id: 7 }, projectId: 'p1', feature: 'studio.test', system: 'SYS', data: { a: 1 }, schema, deps };
  return { calls, sleeps, rows, args };
}

const good = JSON.stringify({ title: 't', tags: ['x'] });

test('success builds messages and writes ledger', async () => {
  const { calls, rows, args } = setup([reply(good)]);
  const out = await callStudioAi(args);
  assert.deepEqual(out.json, { title: 't', tags: ['x'] });
  assert.equal(out.usage.in, 100);
  assert.equal(out.usage.out, 50);
  const body = calls[0].body;
  assert.deepEqual(body.response_format, { type: 'json_object' });
  assert.equal(body.messages[0].role, 'system');
  assert.ok(body.messages[0].content.startsWith('SYS'));
  assert.equal(body.messages[1].content, 'DATA:\n{"a":1}');
  assert.equal(rows.length, 1);
  assert.match(rows[0].sql, /usage_ledger/);
  assert.ok(rows[0].params.includes('studio.test'));
  assert.ok(rows[0].params.includes(150));
  assert.ok(rows[0].params.includes('deepseek'));
});

test('429 retries with backoff then succeeds', async () => {
  const { sleeps, args } = setup([fail(429), fail(503), reply(good)]);
  const out = await callStudioAi(args);
  assert.deepEqual(sleeps, [2000, 6000]);
  assert.equal(out.json.title, 't');
});

test('exhausted upstream retries throw upstream retryable', async () => {
  const { args } = setup([fail(500), fail(500), fail(500)]);
  await assert.rejects(callStudioAi(args), (e) => e instanceof StudioAiError && e.code === 'upstream' && e.retryable === true);
});

test('invalid JSON is repaired once with errors appended', async () => {
  const { calls, args } = setup([reply('not json'), reply(good)]);
  const out = await callStudioAi(args);
  assert.equal(out.json.title, 't');
  assert.equal(calls.length, 2);
  const msgs = calls[1].body.messages;
  assert.equal(msgs.length, 4);
  assert.equal(msgs[2].role, 'assistant');
  assert.match(msgs[3].content, /JSON/i);
});

test('schema failure twice -> invalid_output', async () => {
  const bad = JSON.stringify({ title: 5 });
  const { calls, args } = setup([reply(bad), reply(bad)]);
  await assert.rejects(callStudioAi(args), (e) => e.code === 'invalid_output' && e.retryable === false);
  assert.equal(calls.length, 2);
});

test('no key -> no_key without fetching', async () => {
  const { calls, args } = setup([], { key: '' });
  await assert.rejects(callStudioAi(args), (e) => e.code === 'no_key' && e.retryable === false);
  assert.equal(calls.length, 0);
});

test('key never appears in error text', async () => {
  const { args } = setup([fail(401)]);
  await assert.rejects(callStudioAi(args), (e) => {
    assert.ok(!String(e.message).includes(KEY));
    assert.ok(!JSON.stringify({ ...e, message: e.message }).includes(KEY));
    return e.code === 'upstream' && e.retryable === false;
  });
});

test('timeout maps to timeout code', async () => {
  const err = Object.assign(new Error('aborted'), { name: 'TimeoutError' });
  const { args } = setup([err]);
  await assert.rejects(callStudioAi(args), (e) => e.code === 'timeout');
});

test('ledger failure does not fail the call', async () => {
  const { args } = setup([reply(good)], { dbFail: true });
  const out = await callStudioAi(args);
  assert.equal(out.json.title, 't');
});

test('validate: types, required, enum, array limits', () => {
  assert.equal(validate(schema, { title: 't', tags: ['a'] }).ok, true);
  assert.equal(validate(schema, { tags: ['a'] }).ok, false);
  assert.equal(validate(schema, { title: 't', tags: [] }).ok, false);
  assert.equal(validate(schema, { title: 't', tags: ['1', '2', '3', '4'] }).ok, false);
  assert.equal(validate(schema, { title: 't', tags: ['a'], kind: 'z' }).ok, false);
  assert.equal(validate(schema, { title: 't', tags: [1] }).ok, false);
  assert.equal(validate({ type: 'object' }, []).ok, false);
  assert.equal(validate({ type: 'number' }, 'x').ok, false);
});

test('ledger written with ok=false on invalid_output', async () => {
  const bad = JSON.stringify({ title: 5 });
  const { rows, args } = setup([reply(bad), reply(bad)]);
  await assert.rejects(callStudioAi(args), (e) => e.code === 'invalid_output');
  assert.equal(rows.length, 1);
  assert.equal(JSON.parse(rows[0].params[7]).ok, false);
  assert.ok(rows[0].params.includes(300));
});

test('ledger failure on error path does not mask the real error', async () => {
  const bad = JSON.stringify({ title: 5 });
  const { args } = setup([reply(bad), reply(bad)], { dbFail: true });
  await assert.rejects(callStudioAi(args), (e) => e.code === 'invalid_output');
});

test('total deadline: remaining < 5s throws retryable timeout', async () => {
  const { calls, args } = setup([reply('not json'), reply(good)]);
  let t = 0;
  args.deps.now = () => t;
  const orig = args.deps.fetch;
  args.deps.fetch = async (...a) => { t += 98000; return orig(...a); };
  await assert.rejects(callStudioAi({ ...args, totalTimeoutMs: 100000 }), (e) => e.code === 'timeout' && e.retryable === true);
  assert.equal(calls.length, 1);
});

test('HTTP 200 with unparseable body -> upstream, no repair consumed', async () => {
  const { calls, args } = setup([{ ok: true, status: 200, json: async () => { throw new Error('bad'); } }]);
  await assert.rejects(callStudioAi(args), (e) => e.code === 'upstream' && e.retryable === true);
  assert.equal(calls.length, 1);
});

test('HTTP 200 with empty content -> upstream, no repair consumed', async () => {
  const { calls, args } = setup([reply('')]);
  await assert.rejects(callStudioAi(args), (e) => e.code === 'upstream' && e.retryable === true);
  assert.equal(calls.length, 1);
});

test('a reply cut off by the token limit asks for a much shorter answer instead of just "not valid JSON"', async () => {
  const cut = { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{"title":"x","tags":["a"' }, finish_reason: 'length' }], usage: { prompt_tokens: 100, completion_tokens: 8000 } }) };
  const { calls, args } = setup([cut, reply(JSON.stringify({ title: 'T', tags: ['a'] }))]);
  const out = await callStudioAi(args);
  assert.equal(out.json.title, 'T');
  assert.equal(calls.length, 2);
  const feedback = calls[1].body.messages.at(-1).content;
  assert.match(feedback, /cut off/i);
  assert.match(feedback, /shorter/i);
});

test('a reply that is still cut off on the second try fails with a clear truncation message', async () => {
  const cut = () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{"title":"x"' }, finish_reason: 'length' }], usage: { prompt_tokens: 1, completion_tokens: 8000 } }) });
  const { args } = setup([cut(), cut()]);
  await assert.rejects(() => callStudioAi(args), (e) => e instanceof StudioAiError && e.code === 'invalid_output' && /cut off/i.test(e.message));
});

// --- provider switch: Claude active ---------------------------------------------------------------------------
const claudeReply = (text, extra = {}) => ({
  ok: true,
  status: 200,
  json: async () => ({ content: [{ type: 'text', text }], usage: { input_tokens: 100, output_tokens: 50 }, model: 'claude-sonnet-5-5', stop_reason: 'end_turn', ...extra }),
});

function setupClaude(responses) {
  const ctx = setup(responses);
  ctx.args.deps.resolveCredentials = async () => ({ provider: 'claude', apiKey: KEY, model: 'claude-sonnet-5-5' });
  delete ctx.args.deps.resolveKey;
  return ctx;
}

test('claude active: request goes to Anthropic with the same prompt, ledger records claude', async () => {
  const { calls, rows, args } = setupClaude([claudeReply(good)]);
  const out = await callStudioAi(args);
  assert.deepEqual(out.json, { title: 't', tags: ['x'] });
  assert.deepEqual(out.usage, { in: 100, out: 50 });
  assert.equal(calls[0].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(calls[0].headers['x-api-key'], KEY);
  assert.ok(calls[0].body.system.startsWith('SYS'));
  assert.equal(calls[0].body.messages[0].content, 'DATA:\n{"a":1}');
  assert.equal(calls[0].body.model, 'claude-sonnet-5-5'); // default 'deepseek-chat' is swapped for the provider's model
  assert.ok(rows[0].params.includes('claude'));
  assert.ok(!rows[0].params.includes('deepseek'));
});

test('claude active: max_tokens stop triggers the shorter-reply repair message', async () => {
  const { calls, args } = setupClaude([claudeReply('{"title":"cut', { stop_reason: 'max_tokens' }), claudeReply(good)]);
  const out = await callStudioAi(args);
  assert.equal(out.json.title, 't');
  assert.match(calls[1].body.messages[2].content, /cut off|too long/i);
});

test('claude active: missing key -> no_key naming Claude', async () => {
  const { calls, args } = setupClaude([]);
  args.deps.resolveCredentials = async () => ({ provider: 'claude', apiKey: '', model: 'claude-sonnet-5-5' });
  await assert.rejects(callStudioAi(args), (e) => e.code === 'no_key' && /Claude/.test(e.message));
  assert.equal(calls.length, 0);
});
