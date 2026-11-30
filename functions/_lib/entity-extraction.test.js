import test from 'node:test';
import assert from 'node:assert/strict';
import { consolidateEntities } from './entity-consolidate.js';
import { runExtraction, saveFormEdits } from './entity-extraction.js';
import { onRequest } from '../api/schema/entity-extractions.js';

const NLP = {
  entities: [
    { entity: 'Rival Energy', type: 'Organization', mentions: 3, confidence: 0.98, engines: ['BERT'], modelScore: 0.98 },
    { entity: 'rival energy.', type: 'Named Entity', mentions: 1, confidence: 0.7, engines: ['spaCy'], modelScore: null },
    { entity: 'Lahore', type: 'Location', mentions: 2, confidence: 0.7, engines: ['spaCy'], modelScore: null },
    { entity: 'March 2026', type: 'Date', mentions: 1, confidence: 0.7, engines: ['spaCy'], modelScore: null },
  ],
  nounPhrases: [
    { phrase: 'solar panel installation', count: 4 }, { phrase: 'hybrid inverters', count: 2 },
    { phrase: 'our services', count: 5 }, { phrase: 'the weather', count: 9 },
  ],
  entityEngine: 'hybrid', ms: 12,
  libraries: { spacy: '3.8', nltk: '3.10', spacy_model: 'en_core_web_sm', transformers_model: 'dslim/bert-base-NER' },
};
const NODES = [{ '@type': 'Organization', name: 'Rival Energy' }, { '@type': 'Brand', name: 'SunMax' }, { '@type': 'WebSite', name: 'Rival site' }];

test('one entity per name, with the type, evidence and engines behind it', () => {
  const list = consolidateEntities({ nlp: NLP, schemaNodes: NODES, text: 'We sell in Lahore. SunMax panels from Rival Energy.' });
  const by = Object.fromEntries(list.map((e) => [e.name, e]));
  assert.equal(list.filter((e) => /rival energy/i.test(e.name)).length, 1);
  assert.equal(by['Rival Energy'].type, 'Organization');
  assert.equal(by['Rival Energy'].mentions, 4);
  assert.deepEqual(by['Rival Energy'].sources, ['Page schema', 'BERT', 'spaCy']);
  assert.equal(by['Rival Energy'].confidence, 0.98);
  assert.equal(by.Lahore.confidence, null, 'spaCy gives no score, so none is shown');
  assert.equal(by.Lahore.context, 'We sell in Lahore.');
  assert.equal(by.SunMax.type, 'Brand');
  assert.equal(by['solar panel installation'].type, 'Service');
  assert.deepEqual(by['solar panel installation'].sources, ['Rule']);
  assert.equal(by['hybrid inverters'].type, 'Technology');
  assert.equal(by['March 2026'].group, 'Other');
  assert.equal(by['our services'], undefined);
  assert.equal(by['the weather'], undefined);
  assert.equal(by['Rival site'], undefined);
});

function memoryStore() {
  const rows = [];
  let id = 0;
  return {
    rows,
    findByKey: async (u, p, key) => rows.find((r) => r.userId === u && r.projectId === p && r.sourceKey === key) || null,
    get: async (u, p, rowId) => rows.find((r) => r.userId === u && r.projectId === p && r.id === Number(rowId)) || null,
    save: async (record) => {
      const old = rows.find((r) => r.userId === record.userId && r.projectId === record.projectId && r.sourceKey === record.sourceKey);
      if (old) { Object.assign(old, record); return old; }
      const row = { id: (id += 1), ...record };
      rows.push(row);
      return row;
    },
    list: async (u, p) => ({ items: rows.filter((r) => r.userId === u && r.projectId === p), total: rows.length }),
    remove: async (u, p, rowId) => { const i = rows.findIndex((r) => r.userId === u && r.projectId === p && r.id === Number(rowId)); if (i < 0) return false; rows.splice(i, 1); return true; },
  };
}
const page = (description) => async () => ({ finalUrl: 'https://rival.test/a', html: `<html><head><title>A</title><meta name="description" content="${description}"></head><body><main><p>Rival Energy works in Lahore and installs solar panels there.</p></main></body></html>` });
const nlp = async () => NLP;

test('extracting the same URL again updates one record and keeps what the user typed', async () => {
  const store = memoryStore();
  const base = { store, userId: 'u1', projectId: 'p1', url: 'https://rival.test/a' };
  const one = await runExtraction({ ...base, deps: { fetchPage: page('First'), nlp } });
  assert.equal(one.status, 'completed');
  assert.equal(one.form.articleDescription, 'First');
  assert.ok(one.entities.length >= 3);
  await saveFormEdits({ store, userId: 'u1', projectId: 'p1', id: one.id, form: { ...one.form, entityAuthorName: 'Typed by me', unknown: 'x' } });
  const two = await runExtraction({ ...base, deps: { fetchPage: page('Second'), nlp } });
  assert.equal(store.rows.length, 1);
  assert.equal(two.form.articleDescription, 'Second', 'untouched fields follow the page');
  assert.equal(two.form.entityAuthorName, 'Typed by me');
  assert.equal(two.form.unknown, undefined);
});

test('a failed re-extraction keeps the earlier results; no NLP means nothing is invented', async () => {
  const store = memoryStore();
  const base = { store, userId: 'u1', projectId: 'p1', url: 'https://rival.test/a' };
  const good = await runExtraction({ ...base, deps: { fetchPage: page('First'), nlp } });
  await assert.rejects(runExtraction({ ...base, deps: { fetchPage: async () => { throw Object.assign(new Error('HTTP 500'), { status: 502 }); }, nlp } }), /HTTP 500/);
  assert.equal(store.rows[0].entities.length, good.entities.length);
  await assert.rejects(runExtraction({ ...base, url: 'https://rival.test/b', deps: { fetchPage: page('B'), nlp: async () => null } }), /NLP service/);
  assert.equal(store.rows.length, 1);
});

test('separate lines reach the models as separate sentences, and praise words are not services', async () => {
  let sent = '';
  await runExtraction({ store: memoryStore(), userId: 'u1', projectId: 'p1', text: 'Book Your Free Survey\nAdvancing solar solutions for every home.\nMore details:', deps: { nlp: async (input) => { sent = input; return NLP; } } });
  assert.equal(sent, 'Book Your Free Survey.\nAdvancing solar solutions for every home.\nMore details:');
  const list = consolidateEntities({ nlp: { entities: [], nounPhrases: [{ phrase: 'excellent services', count: 1 }, { phrase: 'successful installation', count: 1 }, { phrase: 'innovative solar technologies', count: 1 }] } });
  assert.deepEqual(list.map((e) => e.name), ['solar technologies']);
});

test('pasted text is analysed without fetching anything', async () => {
  const store = memoryStore();
  const out = await runExtraction({ store, userId: 'u1', projectId: 'p1', text: 'Rival Energy works in Lahore. '.repeat(3), deps: { nlp, fetchPage: async () => { throw new Error('must not fetch'); } } });
  assert.equal(out.sourceUrl, '');
  assert.match(out.form.entityArticle, /Rival Energy/);
  assert.equal(out.form.articleUrl, '');
});

test('the API needs a signed-in user and only touches their own website', async () => {
  const store = memoryStore();
  const deps = {
    store,
    requireUser: async (request) => (request.headers.get('x-user') ? { uid: request.headers.get('x-user'), admin: request.headers.get('x-user') === 'u1' && !deps.notAdmin } : null),
    assertProjectAccess: async (db, userId, projectId) => { if (userId !== 'u1' || projectId !== 'p1') throw Object.assign(new Error('Project not found.'), { status: 404 }); },
    run: { fetchPage: page('First'), nlp, projectDomain: async () => 'rival.test' },
  };
  const call = async (method, query, body, user = 'u1') => {
    const response = await onRequest({ env: {}, request: new Request(`http://x/api/schema/entity-extractions${query}`, { method, headers: user ? { 'x-user': user, 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }) }, deps);
    return [response.status, await response.json()];
  };
  assert.equal((await call('GET', '?projectId=p1', null, null))[0], 401);
  assert.equal((await call('GET', '?projectId=p1', null, 'u2'))[0], 404);
  const [status, created] = await call('POST', '', { action: 'extract', projectId: 'p1', url: 'https://rival.test/a' });
  assert.equal(status, 200);
  assert.equal((await call('GET', '?projectId=p1'))[1].total, 1);
  assert.equal((await call('GET', `?projectId=p1&id=${created.extraction.id}`))[1].extraction.pageTitle, 'A');
  assert.equal((await call('POST', '', { action: 'save', projectId: 'p1', id: created.extraction.id, form: { articleImage: 'https://me.test/i.png' } }))[1].extraction.form.articleImage, 'https://me.test/i.png');
  deps.notAdmin = true;
  assert.equal((await call('DELETE', `?projectId=p1&id=${created.extraction.id}`))[0], 403, 'only an admin may delete');
  deps.notAdmin = false;
  assert.equal((await call('DELETE', `?projectId=p1&id=${created.extraction.id}`))[0], 200);
  assert.equal((await call('DELETE', `?projectId=p1&id=${created.extraction.id}`))[0], 404);
});
