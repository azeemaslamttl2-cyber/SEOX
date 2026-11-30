import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { askSchemaAi, parseAiJson, schemaErrorMessage } from './schemaAi.js';

const reply = (status, body) => async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
const failsWith = (fetchImpl, pattern) => assert.rejects(askSchemaAi({ prompt: 'p' }, fetchImpl), (error) => {
  assert.match(schemaErrorMessage(error), pattern);
  return true;
});

test('a good answer is returned', async () => {
  assert.equal((await askSchemaAi({ prompt: 'p' }, reply(200, { text: '{"a":1}' }))).text, '{"a":1}');
});

test("the provider's own message is shown, with what to do about it", async () => {
  await failsWith(reply(400, { error: 'Claude API error 400: Your credit balance is too low to access the Anthropic API.' }), /credit balance is too low.*Settings → AI Integrations/);
  await failsWith(reply(401, { error: 'DeepSeek API error 401: Authentication Fails' }), /Authentication Fails.*API key/);
  await failsWith(reply(429, { error: 'OpenAI API error 429: Rate limit reached' }), /Rate limit reached.*wait/i);
  await failsWith(reply(500, { error: 'Claude API is not configured. Add the key in Settings > AI Provider.' }), /not configured/);
});

test('server, network and empty answers are explained too', async () => {
  await failsWith(reply(502, '<html>Bad gateway</html>'), /AI request failed \(HTTP 502\)/);
  await failsWith(async () => { throw new TypeError('Failed to fetch'); }, /Could not reach the server/);
  await failsWith(reply(200, { text: '  ' }), /returned no answer/);
});

test('an unreadable answer is explained; a coding error is not shown raw', () => {
  assert.deepEqual(parseAiJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.throws(() => parseAiJson('Sorry, I cannot'), /not in a readable format/);
  assert.match(schemaErrorMessage(new TypeError("Cannot read properties of undefined (reading 'id')")), /Could not build the schema from the AI answer/);
});

test('every AI call in the Schema pages goes through the helper, with no vague popups', () => {
  for (const file of ['../semanticsx/components/SchemaGenerator.jsx', '../semanticsx/components/CompetitorSchemaChecker.jsx']) {
    const source = fs.readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /fetch\('\/api\/deepseek'/, file);
    assert.doesNotMatch(source, /alert\([^)]*(try again|Failed|failed)/, file);
    assert.match(source, /askSchemaAi\(/, file);
  }
});
