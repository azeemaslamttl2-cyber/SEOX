import test from 'node:test';
import assert from 'node:assert/strict';
import { readAiError } from './aiRequest.js';

const res = (status, body, { json = true } = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  clone() { return this; },
  json: async () => { if (!json) throw new SyntaxError('not json'); return body; },
});

test('a successful answer has no error', async () => {
  assert.equal(await readAiError(res(200, { text: 'ok' })), null);
  assert.equal(await readAiError(null), null);
});

test('the provider\'s own reason is passed through, tidied and bounded', async () => {
  const quota = 'Claude API error 400: Your credit balance is too low to access the Anthropic API.\n Please go to Plans & Billing.';
  assert.equal(await readAiError(res(400, { error: quota })), 'Claude API error 400: Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing.');
  assert.equal(await readAiError(res(502, { message: 'upstream down' })), 'upstream down');
  assert.equal((await readAiError(res(500, { error: 'x'.repeat(2000) }))).length, 400);
});

test('an unreadable failure still says something useful', async () => {
  assert.equal(await readAiError(res(502, null, { json: false })), 'The AI request failed (HTTP 502).');
  assert.equal(await readAiError(res(401, {})), 'The AI request failed (HTTP 401).');
});

test('the response stays readable for the caller (it is cloned, not consumed)', async () => {
  let consumed = false;
  const r = { ok: false, status: 400, clone() { return { json: async () => ({ error: 'e' }) }; }, json: async () => { consumed = true; return {}; } };
  await readAiError(r);
  assert.equal(consumed, false);
});
