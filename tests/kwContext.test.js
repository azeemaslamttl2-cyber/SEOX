import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CONTEXT_VERSION, extractTerms, buildContext, contextHash, ensureContext
} from '../functions/_lib/kw-context.js';

function fakeDb(handlers = {}) {
  const calls = [];
  const mk = (kind, dflt) => async (sql, params = []) => {
    calls.push({ kind, sql: sql.replace(/\s+/g, ' ').trim(), params });
    const h = handlers[kind];
    return h ? h(sql, params, calls) : dflt;
  };
  return {
    calls,
    query: mk('query', []),
    queryOne: mk('queryOne', null),
    insert: mk('insert', { insertId: 1, affectedRows: 1 }),
    update: mk('update', { affectedRows: 1 })
  };
}

test('extractTerms drops stop-words, short tokens, digits and boilerplate', () => {
  const { terms } = extractTerms([
    'Home | Contact us about the plumbing services 2024',
    'Plumbing services and the cart login privacy'
  ]);
  assert.ok(terms.includes('plumbing'));
  assert.ok(terms.includes('services'));
  for (const bad of ['the', 'and', 'home', 'contact', 'about', 'login', 'privacy', 'cart', '2024', 'us']) {
    assert.ok(!terms.includes(bad), bad);
  }
});

test('extractTerms requires 2 distinct texts unless seeded', () => {
  const { terms, phrases } = extractTerms(['boiler repair london', 'boiler repair leeds', 'zebra']);
  assert.ok(terms.includes('boiler'));
  assert.ok(terms.includes('repair'));
  assert.ok(!terms.includes('zebra'));
  assert.ok(!terms.includes('london'));
  assert.ok(phrases.includes('boiler repair'));
  const seeded = extractTerms(['zebra'], ['Zebra Stripes']);
  assert.ok(seeded.terms.includes('zebra'));
  assert.ok(seeded.phrases.includes('zebra stripes'));
});

test('extractTerms repeated within one text does not count twice; duplicates texts collapse', () => {
  const { terms } = extractTerms(['kiwi kiwi kiwi', 'kiwi kiwi kiwi']);
  assert.ok(!terms.includes('kiwi'));
});

test('extractTerms keeps non-Latin scripts and sorts by weight, capped at 300', () => {
  const { terms } = extractTerms(['खाना पकाना रेसिपी', 'पकाना रेसिपी विधि', 'пицца доставка', 'пицца заказ']);
  assert.ok(terms.includes('पकाना'));
  assert.ok(terms.includes('пицца'));
  const many = [];
  for (let i = 0; i < 400; i++) many.push(`tok${i}abc tok${i}abc`, `tok${i}abc other`);
  assert.equal(extractTerms(many).terms.length, 300);
  const pm = [];
  for (let i = 0; i < 400; i++) pm.push(`aa${i}x bb${i}x one`, `aa${i}x bb${i}x two`);
  assert.equal(extractTerms(pm).phrases.length, 300);
  const w = extractTerms(['alpha beta', 'alpha gamma', 'alpha delta', 'beta gamma']);
  assert.equal(w.terms[0], 'alpha');
});

test('business words survive; only UI boilerplate is dropped', () => {
  const r = extractTerms(['search engine optimization guide', 'search engine optimization tips', 'content marketing home loans', 'content marketing home loans rates']);
  assert.ok(r.phrases.includes('search engine'));
  assert.ok(r.phrases.includes('engine optimization'));
  assert.ok(r.phrases.includes('content marketing'));
  assert.ok(r.phrases.includes('home loans'));
  assert.ok(r.terms.includes('search') && r.terms.includes('home') && r.terms.includes('content'));
  assert.ok(!extractTerms(['privacy cookies', 'privacy cookies']).terms.includes('privacy'));
});

test('hyphen variants, apostrophes and short whitelist tokens', () => {
  const r = extractTerms(['best e-commerce platform', 'e-commerce hosting', "don't miss ai and uk seo", "dont miss ai uk seo", 'xx yy 3d ux']);
  assert.ok(r.terms.includes('ecommerce'));
  assert.ok(r.phrases.includes('e commerce'));
  assert.ok(!r.terms.includes('dont') && !r.terms.includes('don'));
  for (const t of ['ai', 'uk', 'seo']) assert.ok(r.terms.includes(t), t);
  assert.ok(!r.terms.includes('xx'));
  const s = extractTerms(['3d ux'], ['3d ux']);
  assert.ok(s.terms.includes('3d') && s.terms.includes('ux'));
});

test('hyphenated boilerplate and phone numbers do not become phrases', () => {
  const r = extractTerms(['up-to-date step-by-step one-on-one 1-800-555-1234', 'up-to-date step-by-step one-on-one 1-800-555-1234', 'e-commerce shop', 'e-commerce store']);
  for (const bad of ['up to date', 'step by step', 'one on one', '1 800 555 1234', '800 555']) assert.ok(!r.phrases.includes(bad), bad);
  for (const bad of ['uptodate', 'stepbystep', 'oneonone']) assert.ok(!r.terms.includes(bad), bad);
  assert.ok(r.terms.includes('ecommerce'));
  assert.ok(r.phrases.includes('e commerce'));
});

test('seed terms cannot fill the whole cap', () => {
  const seed = Array.from({ length: 400 }, (_, i) => `seed${i}abc`).join(' ');
  const many = [];
  for (let i = 0; i < 400; i++) many.push(`tok${i}abc tok${i}abc`, `tok${i}abc zzz${i}`);
  const r = extractTerms(many, [seed]);
  assert.equal(r.terms.length, 300);
  assert.equal(r.terms.filter((x) => x.startsWith('seed')).length, 150);
});

test('description cap is by code point and hash uses the capped text', () => {
  const c = buildContext({ project: { domain: 'a.com' }, description: '😀'.repeat(2500), pages: [] });
  assert.equal(Array.from(c.description).length, 2000);
  assert.equal(contextHash({ description: 'x'.repeat(2000) }), contextHash({ description: 'x'.repeat(3000) }));
});

test('seeds are force-included before the cap', () => {
  const many = [];
  for (let i = 0; i < 400; i++) many.push(`tok${i}abc tok${i}abc`, `tok${i}abc zzz${i}`);
  const r = extractTerms(many, ['uniqueseedterm']);
  assert.equal(r.terms.length, 300);
  assert.ok(r.terms.includes('uniqueseedterm'));
});

test('buildContext caps description at 2000 chars', () => {
  const c = buildContext({ project: { domain: 'a.com' }, description: 'x'.repeat(5000), pages: [] });
  assert.equal(c.description.length, 2000);
});

const project = { user_id: 1, project_id: 'p1', domain: 'my-shop.example.com', full_url: 'https://my-shop.example.com', project_name: 'Acme Widgets' };

test('buildContext: brand terms from domain stem and name, topics, thin flag', () => {
  const c = buildContext({ project, description: null, pages: [] });
  assert.equal(c.thin, true);
  assert.equal(c.name, 'Acme Widgets');
  assert.ok(c.brandTerms.includes('my-shop'));
  assert.ok(c.brandTerms.includes('myshop'));
  assert.ok(c.brandTerms.includes('my shop'));
  assert.ok(c.brandTerms.includes('acme widgets'));
  assert.ok(c.brandTerms.includes('acme'));
  assert.ok(c.topics.length <= 12);

  const pages = Array.from({ length: 5 }, (_, i) => ({ title: `Blue widgets model ${i} sale`, h1: 'Widgets', meta_description: null }));
  const c2 = buildContext({ project, description: null, pages });
  assert.equal(c2.thin, false);
  const c3 = buildContext({ project, description: 'We sell widgets', pages: [] });
  assert.equal(c3.thin, false);
  assert.ok(c3.terms.includes('widgets'));
});

test('buildContext strips www and protocol from domain', () => {
  const c = buildContext({ project: { ...project, domain: 'https://www.acme.com/x', project_name: null }, description: null, pages: [] });
  assert.ok(c.brandTerms.includes('acme'));
});

test('contextHash stable under reordering and sensitive to changes', () => {
  const a = { name: 'n', domain: 'd.com', description: 'x', brandVariations: ['b', 'a'], pages: [{ title: 'one', h1: 'h' }, { title: 'two' }] };
  const b = { ...a, brandVariations: ['a', 'b'], pages: [{ title: 'two' }, { title: 'one', h1: 'h' }] };
  assert.equal(contextHash(a), contextHash(b));
  assert.match(contextHash(a), /^[0-9a-f]{64}$/);
  assert.notEqual(contextHash(a), contextHash({ ...a, description: 'y' }));
  assert.notEqual(contextHash(a), contextHash({ ...a, brandVariations: ['a'] }));
  assert.notEqual(contextHash(a), contextHash({ ...a, pages: [{ title: 'one', h1: 'h' }] }));
});

function ensureDb({ stored = null, pages = [], settings = {}, owned = true } = {}) {
  return fakeDb({
    queryOne: (sql) => {
      if (/FROM project_business_context/.test(sql)) return stored;
      if (/FROM project_keyword_settings/.test(sql)) return { brand_variations: JSON.stringify(settings.brandVariations || []), description: settings.description ?? null };
      if (/FROM user_projects/.test(sql)) return owned ? project : null;
      return null;
    },
    query: (sql) => {
      if (!/FROM project_crawl_pages/.test(sql)) return [];
      const off = Number((/OFFSET (\d+)/.exec(sql) || [])[1] || 0);
      const lim = Number((/LIMIT (\d+)/.exec(sql) || [])[1] || 50);
      return pages.slice(off, off + lim);
    }
  });
}
const crawl = [
  { title: 'Widgets for sale', h1: 'Widgets', meta_description: 'Buy widgets', status_code: 200, state: 'new' },
  { title: 'Gone', status_code: 404, state: 'new' },
  { title: 'Removed page', status_code: 200, state: 'removed' }
];

test('ensureContext returns null for a project not owned', async () => {
  assert.equal(await ensureContext(1, 'zz', { db: ensureDb({ owned: false }) }), null);
});

test('ensureContext builds, upserts and uses only crawled 200 pages', async () => {
  const db = ensureDb({ pages: crawl, settings: { brandVariations: ['Acme Co'], description: 'Widget shop' } });
  const r = await ensureContext(1, 'p1', { db, now: new Date('2026-01-01T00:00:00Z') });
  assert.equal(r.changed, true);
  assert.ok(r.context.brandTerms.includes('acme co'));
  assert.equal(r.context.description, 'Widget shop');
  const ins = db.calls.find((c) => c.kind === 'insert');
  assert.match(ins.sql, /INSERT INTO project_business_context/);
  assert.match(ins.sql, /ON DUPLICATE KEY UPDATE/);
  assert.equal(ins.params[0], 1);
  assert.equal(ins.params[1], 'p1');
  assert.equal(ins.params.includes(CONTEXT_VERSION), true);
  assert.ok(!JSON.stringify(r.context).includes('Removed page'));
});

test('ensureContext does not rewrite when hash and version match, unless forced', async () => {
  const db1 = ensureDb({ pages: crawl, settings: { description: 'd' } });
  const first = await ensureContext(1, 'p1', { db: db1 });
  const hash = db1.calls.find((c) => c.kind === 'insert').params.find((p) => typeof p === 'string' && /^[0-9a-f]{64}$/.test(p));
  const stored = { context: JSON.stringify(first.context), content_hash: hash, version: CONTEXT_VERSION };
  const db2 = ensureDb({ stored, pages: crawl, settings: { description: 'd' } });
  const r = await ensureContext(1, 'p1', { db: db2 });
  assert.equal(r.changed, false);
  assert.deepEqual(r.context, first.context);
  assert.equal(db2.calls.filter((c) => c.kind === 'insert').length, 0);
  const rf = await ensureContext(1, 'p1', { db: db2, force: true });
  assert.equal(rf.changed, true);
  assert.equal(db2.calls.filter((c) => c.kind === 'insert').length, 1);
  const db3 = ensureDb({ stored: { ...stored, version: CONTEXT_VERSION - 1 }, pages: crawl, settings: { description: 'd' } });
  assert.equal((await ensureContext(1, 'p1', { db: db3 })).changed, true);
  const db4 = ensureDb({ stored, pages: crawl, settings: { description: 'changed' } });
  assert.equal((await ensureContext(1, 'p1', { db: db4 })).changed, true);
});

test('ensureContext (cut by id order, newest first) paginates past error/removed rows', async () => {
  const bad = Array.from({ length: 150 }, (_, i) => ({ title: `err ${i}`, status_code: 404, state: 'new' }));
  const good = Array.from({ length: 120 }, (_, i) => ({ title: `good page ${i}`, status_code: 200, state: 'unchanged' }));
  const db = ensureDb({ pages: [...bad, ...good] });
  const r = await ensureContext(1, 'p1', { db });
  assert.equal(r.context.thin, false);
  assert.ok(db.calls.filter((c) => /FROM project_crawl_pages/.test(c.sql)).length >= 2);
  assert.ok(r.context.terms.includes('good'));
  assert.ok(!r.context.terms.includes('err'));
});

test('ensureContext accepts object-typed stored JSON and falls back to rebuild on garbage', async () => {
  const first = await ensureContext(1, 'p1', { db: ensureDb({ pages: crawl }) });
  const db0 = ensureDb({ pages: crawl });
  await ensureContext(1, 'p1', { db: db0 });
  const hash = db0.calls.find((c) => c.kind === 'insert').params.find((p) => typeof p === 'string' && /^[0-9a-f]{64}$/.test(p));
  const objDb = ensureDb({ stored: { context: first.context, content_hash: hash, version: CONTEXT_VERSION }, pages: crawl });
  const r = await ensureContext(1, 'p1', { db: objDb });
  assert.equal(r.changed, false);
  assert.deepEqual(r.context, first.context);
  const badDb = ensureDb({ stored: { context: '{not json', content_hash: hash, version: CONTEXT_VERSION }, pages: crawl });
  assert.equal((await ensureContext(1, 'p1', { db: badDb })).changed, true);
});

test('kw-context never fetches over HTTP and never compares string columns across tables', () => {
  const src = readFileSync(new URL('../functions/_lib/kw-context.js', import.meta.url), 'utf8');
  assert.ok(!/\bfetch\s*\(|https?\.get|axios|googleFetch/.test(src));
  assert.ok(!/\bJOIN\s+\w+\s+(\w+\s+)?ON\b/i.test(src));
});
