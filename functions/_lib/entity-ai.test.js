import test from 'node:test';
import assert from 'node:assert/strict';
import { askAiForPage } from './entity-ai.js';
import { runExtraction } from './entity-extraction.js';
import { parseEntityPage } from './entity-page.js';

const HTML = `<html><head><title>Rival</title></head><body>
<header><img src="/img/rival-logo.png" alt="Rival Energy"><a href="https://facebook.com/rival">Facebook</a></header>
<main><p>Rival Energy installs the SunMax inverter across Lahore for homes. Written by Sara Khan, Lead Engineer.</p></main></body></html>`;
const page = () => parseEntityPage(HTML, 'https://rival.test/a');
const credentials = async () => ({ provider: 'deepseek', apiKey: 'k', model: 'm' });
const answer = {
  entities: [{ name: 'SunMax inverter', type: 'Product' }, { name: 'Lahore', type: 'Location' }, { name: 'Made Up Corp', type: 'Organization' }, { name: 'Rival Energy', type: 'Spaceship' }],
  form: { entityAuthorName: 'Sara Khan', entityAuthorJobTitle: 'Lead Engineer', entityLogoUrl: 'https://rival.test/img/rival-logo.png', entitySocialLinks: ['https://facebook.com/rival', 'https://invented.test/x'], articleImage: 'https://invented.test/i.png', entityDatePublished: '2026-01-01' },
};
const ai = async () => ({ text: JSON.stringify(answer), provider: 'deepseek', model: 'm' });

test('only names and links that are really on the page are accepted from the AI', async () => {
  const out = await askAiForPage({ page: page(), env: {}, deps: { credentials, callAi: ai } });
  assert.equal(out.status, 'ok');
  assert.equal(out.provider, 'DeepSeek');
  assert.deepEqual(out.entities.map((e) => `${e.name}|${e.type}`), ['SunMax inverter|Product', 'Lahore|Location', 'Rival Energy|Named Entity']);
  assert.equal(out.form.entityAuthorName, 'Sara Khan');
  assert.equal(out.form.entityLogoUrl, 'https://rival.test/img/rival-logo.png');
  assert.equal(out.form.entitySocialLinks, 'https://facebook.com/rival');
  assert.equal(out.form.articleImage, undefined);
  assert.equal(out.form.entityDatePublished, undefined, 'a date the page does not show is not accepted');
});

test("the provider's own error message comes back", async () => {
  const failing = async () => { throw new Error('DeepSeek API error 402: Insufficient Balance'); };
  assert.deepEqual(await askAiForPage({ page: page(), env: {}, deps: { credentials, callAi: failing } }), { status: 'error', provider: 'DeepSeek', message: 'DeepSeek API error 402: Insufficient Balance' });
  const none = await askAiForPage({ page: page(), env: {}, deps: { credentials: async () => ({ provider: 'claude', apiKey: '' }), callAi: ai } });
  assert.equal(none.status, 'error');
  assert.match(none.message, /Claude.*not configured/i);
  const junk = await askAiForPage({ page: page(), env: {}, deps: { credentials, callAi: async () => ({ text: 'sorry' }) } });
  assert.match(junk.message, /could not be read/i);
});

function memoryStore() {
  let row = null;
  return { findByKey: async () => row, save: async (record) => (row = { id: 1, ...record }) };
}
const nlp = async () => ({ entities: [{ entity: 'Lahore', type: 'Location', mentions: 1, engines: ['BERT'], modelScore: 0.9 }], nounPhrases: [], entityEngine: 'hybrid', libraries: {} });
const base = (url, extra) => ({ store: memoryStore(), userId: 'u1', projectId: 'p1', url, deps: { fetchPage: async () => ({ finalUrl: url, html: HTML }), nlp, ...extra } });

test('AI is asked for a competitor page only, and adds to what the page and models gave', async () => {
  let calls = 0;
  const askAi = async (input) => { calls += 1; return askAiForPage({ ...input, deps: { credentials, callAi: ai } }); };
  const competitor = await runExtraction(base('https://rival.test/a', { askAi, projectDomain: async () => 'mine.test' }));
  assert.equal(calls, 1);
  assert.equal(competitor.form.entityAuthorName, 'Sara Khan');
  assert.deepEqual(competitor.entities.find((e) => e.name === 'Lahore').sources, ['BERT', 'AI']);
  assert.ok(competitor.entities.some((e) => e.name === 'SunMax inverter' && e.group === 'Products'));
  assert.deepEqual(competitor.pageData.ai, { status: 'ok', provider: 'DeepSeek', added: competitor.pageData.ai.added });
  const own = await runExtraction(base('https://www.rival.test/a', { askAi, projectDomain: async () => 'rival.test' }));
  assert.equal(calls, 1);
  assert.equal(own.pageData.ai, null);
});

test('an AI failure keeps the NLP result and records the message', async () => {
  const askAi = async () => ({ status: 'error', provider: 'DeepSeek', message: 'DeepSeek API error 402: Insufficient Balance' });
  const out = await runExtraction(base('https://rival.test/a', { askAi, projectDomain: async () => 'mine.test' }));
  assert.equal(out.status, 'completed');
  assert.equal(out.entityCount, 1);
  assert.equal(out.pageData.ai.message, 'DeepSeek API error 402: Insufficient Balance');
});
