import test from 'node:test';
import assert from 'node:assert/strict';
import { handleSemanticCompetitors } from '../functions/api/semantic-competitors.js';
import { collectCompetitors } from '../src/lib/semanticCompetitors.js';
import { StudioAiError } from '../functions/_lib/studio-ai.js';

const request = (body) => new Request('http://x/api/semantic-competitors', { method: 'POST', body: JSON.stringify(body) });
const base = {
  verifyAccessToken: async () => ({ uid: 7 }),
  getOwnedProject: async () => ({ domain: 'mine.pk' }),
  providerName: async () => 'DeepSeek',
};
const call = async (deps, body = { projectId: 'p', keyword: 'solar', country: 'Pakistan' }) => {
  const res = await handleSemanticCompetitors({ request: request(body), env: {} }, { ...base, ...deps });
  return [res.status, await res.json()];
};

test('AI suggestions are returned as URLs, with the provider named', async () => {
  const [status, json] = await call({ suggest: async () => ({ candidates: [{ domain: 'a.com', url: 'https://a.com/post' }, { domain: 'b.com', url: null }] }) });
  assert.equal(status, 200);
  assert.equal(json.provider, 'DeepSeek');
  assert.deepEqual(json.urls, ['https://a.com/post', 'https://b.com/']);
});

test('every way the AI can fail is explained', async () => {
  const reason = async (suggest) => (await call({ suggest }))[1].error;
  assert.match(await reason(async () => ({ candidates: [], unavailable: 'no_key' })), /no API key/i);
  assert.match(await reason(async () => { throw new StudioAiError('upstream', 'x', { kind: 'quota' }); }), /out of credit/i);
  assert.match(await reason(async () => { throw new StudioAiError('upstream', 'x', { kind: 'auth' }); }), /rejected the API key/i);
  assert.match(await reason(async () => ({ candidates: [] })), /did not name any/i);
});

test('another user\'s project is refused', async () => {
  const [status] = await call({ getOwnedProject: async () => null, suggest: async () => { throw new Error('must not run'); } });
  assert.equal(status, 404);
});

test('Google is used first; AI only when Google fails; both reasons when both fail', async () => {
  const google = async () => [{ url: 'https://a.com/', rank: 1 }];
  const ai = async () => ({ provider: 'Claude', urls: ['https://b.com/'] });
  const fail = (m) => async () => { throw new Error(m); };

  const viaGoogle = await collectCompetitors({ ownUrl: 'https://mine.pk', searchGoogle: google, askAi: fail('not used') });
  assert.equal(viaGoogle.source, 'google');
  assert.equal(viaGoogle.competitors[0].position, 1);

  const viaAi = await collectCompetitors({ ownUrl: 'https://mine.pk', searchGoogle: fail('balance too low'), askAi: ai });
  assert.deepEqual([viaAi.source, viaAi.provider, viaAi.googleError], ['ai', 'Claude', 'balance too low']);
  assert.equal(viaAi.competitors[0].position, null);

  await assert.rejects(
    collectCompetitors({ ownUrl: 'https://mine.pk', searchGoogle: fail('balance too low'), askAi: fail('out of credit') }),
    (err) => { assert.deepEqual(err.reasons, [['Google search (DataForSEO)', 'balance too low'], ['AI', 'out of credit']]); return true; },
  );
});
