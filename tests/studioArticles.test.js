import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createFakeStudioDb } from './helpers/studio-fake-db.js';
import { HANDLERS, runDueJobs } from '../functions/_lib/studio-jobs.js';
import { enqueueStageJob } from '../functions/_lib/studio-workflow.js';
import { maybeStartStudioRun } from '../functions/_lib/studio-kickoff.js';
import { TOOLS } from '../functions/_lib/studio-semantic.js';
import { StudioAiError } from '../functions/_lib/studio-ai.js';
import {
  sanitizeHtml, toSafeHtml, planBatches, findDuplicateIntent, getArticle, listArticlesForTopic, requestArticleRegeneration
} from '../functions/_lib/studio-articles.js';
import { suggestInternalLinks, checkLinks, MAX_INTERNAL_LINKS } from '../functions/_lib/studio-links.js';
import { toSqlUtc } from '../functions/_lib/studio-store.js';
import '../functions/_lib/studio-handlers.js';

// ---- fake db: studio_articles / studio_article_versions on top of the shared fake ----
function createDb() {
  const base = createFakeStudioDb();
  base.t.articles = []; base.t.versions = [];
  let vseq = 0;
  const norm = (s) => String(s).replace(/\s+/g, ' ').trim();
  const dup = () => Object.assign(new Error('Duplicate entry'), { code: 'ER_DUP_ENTRY', errno: 1062 });
  const ART_INSERT = ['id', 'user_id', 'project_id', 'topic_id', 'prompt_id', 'status', 'title', 'primary_keyword', 'article_type', 'created_at', 'updated_at'];
  const run = async (kind, raw, p = []) => {
    const sql = norm(raw);
    let m;
    const A = base.t.articles; const V = base.t.versions;
    if (sql.startsWith('SELECT * FROM studio_articles WHERE topic_id = ? AND user_id')) {
      const rows = A.filter((a) => String(a.topic_id) === String(p[0]) && String(a.user_id) === String(p[1]) && a.project_id === p[2]).map((a) => ({ ...a }));
      return kind === 'queryOne' ? rows[0] || null : rows;
    }
    if (sql.startsWith('SELECT * FROM studio_articles WHERE id = ? AND user_id')) return A.filter((a) => a.id === p[0] && String(a.user_id) === String(p[1]) && a.project_id === p[2]).map((a) => ({ ...a }))[0] || null;
    if (sql.startsWith('SELECT COUNT(*) AS n FROM studio_articles WHERE user_id = ? AND project_id = ? AND topic_id <> ?')) {
      const since = /created_at >= \?/.test(sql) ? p[3] : null;
      return { n: A.filter((a) => String(a.user_id) === String(p[0]) && a.project_id === p[1] && Number(a.topic_id) !== Number(p[2]) && (since == null || String(a.created_at) >= String(since))).length };
    }
    if (sql.startsWith('SELECT * FROM studio_articles WHERE user_id = ? AND project_id = ?')) return A.filter((a) => String(a.user_id) === String(p[0]) && a.project_id === p[1]).map((a) => ({ ...a }));
    if (sql.startsWith('INSERT INTO studio_articles')) {
      const row = Object.fromEntries(ART_INSERT.map((c, i) => [c, p[i]]));
      if (A.some((a) => String(a.topic_id) === String(row.topic_id))) throw dup();
      A.push({ current_version_id: null, score: null, score_json: null, validation: null, internal_links: null, last_error: null, ...row });
      return { affectedRows: 1 };
    }
    if ((m = sql.match(/^UPDATE studio_articles SET (.+) WHERE id = \? AND user_id = \? AND project_id = \?$/))) {
      const cols = m[1].split(',').map((c) => c.trim().replace(/ = \?$/, ''));
      const a = A.find((x) => x.id === p[cols.length] && String(x.user_id) === String(p[cols.length + 1]) && x.project_id === p[cols.length + 2]);
      cols.forEach((c, i) => { if (a) a[c] = p[i]; });
      return { affectedRows: a ? 1 : 0 };
    }
    if (sql.startsWith('SELECT * FROM studio_article_versions WHERE article_id = ?')) return V.filter((v) => v.article_id === p[0]).map((v) => ({ ...v }));
    if (sql.startsWith('SELECT MAX(version) AS v FROM studio_article_versions')) { const vs = V.filter((v) => v.article_id === p[0]).map((v) => v.version); return { v: vs.length ? Math.max(...vs) : null }; }
    if (sql.startsWith('INSERT INTO studio_article_versions')) {
      const [article_id, version, meta, prompt_id, created_at] = p;
      if (V.some((v) => v.article_id === article_id && v.version === version)) throw dup();
      const row = { id: ++vseq, article_id, version, source: 'generated', content_html: null, meta, prompt_id, tokens_in: 0, tokens_out: 0, score: null, score_json: null, created_at };
      V.push(row);
      return { insertId: row.id };
    }
    if (sql.startsWith('UPDATE studio_article_versions SET meta = ?, tokens_in = ?, tokens_out = ? WHERE')) { const v = V.find((x) => x.id === p[3]); Object.assign(v, { meta: p[0], tokens_in: p[1], tokens_out: p[2] }); return { affectedRows: 1 }; }
    if (sql.startsWith('UPDATE studio_article_versions SET meta = ? WHERE')) { const v = V.find((x) => x.id === p[1]); v.meta = p[0]; return { affectedRows: 1 }; }
    if (sql.startsWith('UPDATE studio_article_versions SET content_html = ?')) { const v = V.find((x) => x.id === p[5]); Object.assign(v, { content_html: p[0], meta: p[1], tokens_in: p[2], tokens_out: p[3], change_summary: p[4] }); return { affectedRows: 1 }; }
    if (sql.startsWith('UPDATE studio_article_versions SET score = ?')) { const v = V.find((x) => x.id === p[2]); Object.assign(v, { score: p[0], score_json: p[1] }); return { affectedRows: 1 }; }
    return base[kind](raw, p);
  };
  return { t: base.t, query: (s, p) => run('query', s, p), queryOne: (s, p) => run('queryOne', s, p), insert: (s, p) => run('insert', s, p), update: (s, p) => run('update', s, p) };
}

const BODY = (n) => `<h2>Section ${n}</h2><p>Running shoes should fit well and offer cushioning for daily training. ${'A good pair of running shoes protects your joints and keeps the run comfortable for beginners and experts alike. '.repeat(2)}</p>`;
const OUTLINE = [{ h2: 'Types' }, { h2: 'Fit' }, { h2: 'Cushioning' }, { h2: 'Drop' }, { h2: 'Durability' }];

function fakeAi(responder) {
  const calls = [];
  const callAi = async (opts) => {
    calls.push(opts);
    const r = responder ? responder(calls.length, opts) : null;
    if (r instanceof Error) throw r;
    const task = opts.data.task;
    return {
      json: r || {
        ...(task.includeSeoFields ? { seo_title: 'Running Shoes Guide', meta_description: 'How to choose running shoes for your needs.', slug: 'Running Shoes Guide', h1: 'Running Shoes Guide' } : {}),
        html: BODY(task.batch),
        ...(task.includeFaqs ? { faqs: [{ question: 'How often replace?', answer: 'Every 500 miles.' }], internal_link_suggestions: [{ url: 'https://mysite.com/shoes', anchor: 'our shoes', reason: 'x' }, { url: 'https://evil.example/x', anchor: 'bad', reason: 'x' }], external_references: [{ description: 'Podiatry guidance', suggested_source: 'APMA https://apma.example/p' }] } : {})
      },
      usage: { in: 100, out: 200 }, model: 'm'
    };
  };
  return { calls, callAi };
}

const pagesOk = async () => [
  { url: 'https://mysite.com/shoes', title: 'Our shoes', h1: 'Shoes', state: 'unchanged', status_code: 200 },
  { url: 'https://mysite.com/contact', title: 'Contact us', h1: 'Contact', state: 'unchanged', status_code: 200 }
];

async function setup({ prompt = 'approved', action = 'create', requirePromptApproval = false, approval = 'approved' } = {}) {
  const db = createDb();
  await maybeStartStudioRun({ db, userId: 1, projectId: 'p1' });
  db.t.jobs.forEach((j) => { j.status = 'done'; });
  const run = db.t.runs[0];
  const base = { user_id: 1, project_id: 'p1', description: 'Guide', secondary_keywords: '[]', related_queries: '[]', intent: 'informational', audience: 'x', business_relevance: 'x', coverage: '{}', recommended_action: action, content_type: 'guide', slug: null };
  db.t.topics.push({ ...base, id: 1, parent_id: null, kind: 'main', name: 'Footwear', primary_keyword: 'footwear', approval: 'approved', dedupe_key: 'k0', recommended_action: 'create' });
  db.t.topics.push({ ...base, id: 2, parent_id: 1, kind: 'supporting', name: 'Running shoes', primary_keyword: 'running shoes', approval, dedupe_key: 'k1' });
  for (const tool of TOOLS) db.t.semantic.push({ topic_id: 2, tool, status: 'done', result: JSON.stringify({ source: 'local', data: { items: ['cushioning'] } }), error: null, tool_version: 's', analyzed_at: 'x' });
  db.t.research.push({ topic_id: 2, serp: '{}', summary: JSON.stringify({ covered_subtopics: ['fit'], faqs: [] }), gaps: '[]', status: 'ready', error: null });
  if (prompt) {
    db.t.prompts.push({ id: 7, user_id: 1, project_id: 'p1', topic_id: 2, version: 1, status: prompt, prompt_text: 'Write an original, accurate guide. '.repeat(40), structured: JSON.stringify({ seo: { slug: 'running-shoes' }, article_structure: { h1: 'Running Shoes', outline: OUTLINE, internal_links: [] } }), research_hash: 'h' });
  }
  const settings = { requirePromptApproval, stages: { articles: true, optimize: false } }; // the optimise loop has its own tests
  const deps = (ai, over = {}) => ({ callAi: ai.callAi, listPages: pagesOk, getKeywordContext: async () => ({ context: {} }), getStudioSettings: async () => settings, sliceBudgetMs: 0, scoreDeps: { callStudioAi: async () => { throw new StudioAiError('no_key', 'k'); } }, checkLinks: async (l) => l, ...over });
  await enqueueStageJob({ db }, run, { jobType: 'studio.article', stage: 'article', topicId: 2 });
  return { db, run, deps };
}
const drain = async (db, deps, max = 30) => {
  for (let i = 0; i < max; i += 1) {
    db.t.jobs.forEach((j) => { if (j.status === 'pending') j.run_after = '2000-01-01 00:00:00'; });
    if (!(await runDueJobs({ db, deps, limit: 1 })).claimed) return;
  }
};
const stage = (db, name) => db.t.stages.find((s) => s.stage === name && Number(s.topic_id) === 2);

test('handlers registered', () => {
  assert.equal(typeof HANDLERS['studio.article'], 'function');
  assert.equal(typeof HANDLERS['studio.score'], 'function');
});

test('blocked without an approved prompt (requirePromptApproval) and with none at all; no AI call', async () => {
  for (const [prompt, req] of [[null, false], ['generated', true]]) {
    const { db, deps } = await setup({ prompt, requirePromptApproval: req });
    const ai = fakeAi();
    await drain(db, deps(ai));
    assert.equal(ai.calls.length, 0);
    assert.equal(db.t.versions.length, 0);
    assert.equal(stage(db, 'article').status, 'blocked');
  }
  const { db, deps } = await setup({ prompt: 'generated', requirePromptApproval: false });
  const ai = fakeAi();
  await drain(db, deps(ai));
  assert.ok(ai.calls.length > 0, 'a generated prompt is acceptable when approval is not required');
});

test('blocked when the topic is not approved', async () => {
  const { db, deps } = await setup({ approval: 'proposed' });
  const ai = fakeAi();
  await drain(db, deps(ai));
  assert.equal(ai.calls.length, 0);
  assert.equal(stage(db, 'article').status, 'blocked');
});

test('generates in batches, saves v1, scores, ends needs_review when no optimizer is registered', async () => {
  const saved = HANDLERS['studio.optimize'];
  delete HANDLERS['studio.optimize']; // 6.3 registers the real one; this test covers the no-optimizer fallback
  const { db, deps } = await setup();
  const ai = fakeAi();
  try { await drain(db, deps(ai)); } finally { if (saved) HANDLERS['studio.optimize'] = saved; }
  assert.equal(ai.calls.length, 2, '5 H2 -> 2 batches');
  assert.equal(ai.calls[0].feature, 'studio.article');
  assert.ok(ai.calls[0].maxTokens <= 8000);
  assert.ok(!ai.calls[0].system.includes('Write an original, accurate guide.'), 'competitor-derived prompt text is not in the system role');
  assert.match(ai.calls[0].system, /UNTRUSTED/);
  assert.ok(ai.calls[0].data.articlePrompt.includes('Write an original, accurate guide.'));
  assert.equal(ai.calls[0].data.task.includeSeoFields, true);
  assert.equal(ai.calls[1].data.task.includeFaqs, true);
  assert.ok(ai.calls[1].data.alreadyWritten.headings.includes('Section 1'));
  assert.equal(db.t.articles.length, 1);
  const art = db.t.articles[0];
  assert.equal(art.status, 'needs_review');
  const v = db.t.versions[0];
  assert.equal(v.version, 1);
  assert.equal(art.current_version_id, v.id);
  assert.equal(v.source, 'generated');
  assert.equal(v.tokens_in, 200);
  assert.equal(v.tokens_out, 400);
  assert.match(v.content_html, /^<h1>Running Shoes Guide<\/h1>/);
  assert.match(v.content_html, /Frequently asked questions/);
  assert.equal(art.slug, 'running-shoes-guide');
  assert.ok(v.score != null && art.score != null);
  assert.equal(JSON.parse(art.score_json).partial, true);
  assert.match(JSON.parse(art.score_json).calculatedAt, /^\d{4}-\d{2}-\d{2}T/, "score_json records when it was calculated");
  const meta = JSON.parse(v.meta);
  assert.equal(meta.generation.state, 'complete');
  assert.ok(!JSON.stringify(meta.externalReferences).includes('apma.example'));
  assert.equal(meta.externalReferences[0].verified, false);
  assert.equal(stage(db, 'article').status, 'done');
  assert.equal(stage(db, 'score').status, 'done');
});

test('maxArticlesPerRun: blocks NEW articles at the limit (stage not failed), ignores older articles, never counts regeneration', async () => {
  const withLimit = (deps, n) => (ai) => deps(ai, { getStudioSettings: async () => ({ requirePromptApproval: false, maxArticlesPerRun: n, stages: { articles: true, optimize: false } }) });
  const mk = (topic_id, created_at) => ({ id: `a-${topic_id}`, user_id: 1, project_id: 'p1', topic_id, status: 'needs_review', created_at, current_version_id: null });
  // limit 1, one article from THIS run already exists -> blocked
  let { db, deps } = await setup();
  db.t.articles.push(mk(99, toSqlUtc(new Date(Date.now() + 5000))));
  let ai = fakeAi();
  await drain(db, withLimit(deps, 1)(ai));
  assert.equal(ai.calls.length, 0);
  assert.equal(db.t.articles.filter((a) => a.topic_id === 2).length, 0);
  assert.equal(stage(db, 'article').status, 'blocked');
  assert.match(stage(db, 'article').error || db.t.logs.map((l) => l.message).join(' '), /maxArticlesPerRun reached/);
  // an article from a previous run does not count
  ({ db, deps } = await setup());
  db.t.articles.push(mk(99, '2000-01-01 00:00:00'));
  ai = fakeAi();
  await drain(db, withLimit(deps, 1)(ai));
  assert.equal(stage(db, 'article').status, 'done');
  // raising the limit and retrying resumes
  ({ db, deps } = await setup());
  db.t.articles.push(mk(99, toSqlUtc(new Date(Date.now() + 5000))));
  ai = fakeAi();
  await drain(db, withLimit(deps, 1)(ai));
  assert.equal(stage(db, 'article').status, 'blocked');
  // regeneration of an existing article is never blocked by the limit
  ({ db, deps } = await setup());
  ai = fakeAi();
  await drain(db, withLimit(deps, 1)(ai));
  assert.equal(db.t.articles.length, 1);
  await requestArticleRegeneration({ db, userId: 1, projectId: 'p1', topicId: 2, now: () => 222 });
  await drain(db, withLimit(deps, 1)(ai));
  assert.deepEqual(db.t.versions.map((v) => v.version), [1, 2]);
});

test('manual actions still work after the run was cancelled (re-opened for the manual job only); a paused run still blocks', async () => {
  const { db, run, deps } = await setup();
  const ai = fakeAi();
  await drain(db, deps(ai));
  db.t.runs[0].status = 'cancelled'; db.t.runs[0].active_key = null;
  const res = await requestArticleRegeneration({ db, userId: 1, projectId: 'p1', topicId: 2, now: () => 333 });
  assert.equal(res.ok, true);
  await drain(db, deps(ai));
  assert.deepEqual(db.t.versions.map((v) => v.version), [1, 2]);
  db.t.runs[0].status = 'paused';
  const blocked = await requestArticleRegeneration({ db, userId: 1, projectId: 'p1', topicId: 2, now: () => 444 });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.status, 409);
});

test('hands over to studio.optimize when a handler is registered', async () => {
  const saved = HANDLERS['studio.optimize'];
  HANDLERS['studio.optimize'] = async () => ({ outcome: 'done' });
  try {
    const { db, deps } = await setup();
    await drain(db, deps(fakeAi()));
    assert.equal(db.t.articles[0].status, 'optimizing');
    assert.ok(db.t.jobs.some((j) => j.job_type === 'studio.optimize'));
  } finally { HANDLERS['studio.optimize'] = saved; }
});

test('idempotent: re-running creates no second article/version; regenerate creates v2', async () => {
  const { db, run, deps } = await setup();
  const ai = fakeAi();
  await drain(db, deps(ai));
  const calls = ai.calls.length;
  await enqueueStageJob({ db }, run, { jobType: 'studio.article', stage: 'article', topicId: 2, idempotencyKey: 'again' });
  await drain(db, deps(ai));
  assert.equal(ai.calls.length, calls);
  assert.equal(db.t.articles.length, 1);
  assert.equal(db.t.versions.length, 1);

  const res = await requestArticleRegeneration({ db, userId: 1, projectId: 'p1', topicId: 2, now: () => 111 });
  assert.equal(res.ok, true);
  await drain(db, deps(ai));
  assert.equal(db.t.articles.length, 1);
  assert.deepEqual(db.t.versions.map((v) => v.version), [1, 2]);
  assert.equal(db.t.articles[0].current_version_id, db.t.versions[1].id);
  assert.ok(db.t.versions[0].content_html, 'v1 is kept');
  const full = await getArticle(1, 'p1', db.t.articles[0].id, { db });
  assert.equal(full.versions.length, 2);
  assert.ok(full.content_html.startsWith('<h1>'));
  assert.equal((await listArticlesForTopic(1, 'p1', 2, { db })).length, 1);
  assert.equal(await getArticle(2, 'p1', db.t.articles[0].id, { db }), null);
});

test('sanitiser strips scripts, handlers, iframes, javascript: links and keeps the allow-list', () => {
  const dirty = '<h2 onclick="x()">Title</h2><script>alert(1)</script><p style="color:red">Hi <a href="javascript:alert(1)">bad</a> <a href=" JaVa&#x73;cript:alert(1)">bad2</a> <a href="https://ok.com/x" onmouseover="y()">good</a> <a href="/rel">rel</a></p><iframe src="//evil"></iframe><img src=x onerror=alert(1)><style>p{}</style><ul><li>a</li></ul><table><tr><td>c</td></tr></table><h5>small</h5><!-- c --><p>unclosed <strong>bold';
  const out = sanitizeHtml(dirty);
  assert.ok(!/script|onclick|onerror|onmouseover|iframe|style|javascript|<img/i.test(out), out);
  assert.match(out, /<h2>Title<\/h2>/);
  assert.match(out, /<a href="https:\/\/ok.com\/x">good<\/a>/);
  assert.match(out, /<a href="\/rel">rel<\/a>/);
  assert.match(out, /<table><tr><td>c<\/td><\/tr><\/table>/);
  assert.match(out, /<h4>small<\/h4>/);
  assert.match(out, /<strong>bold<\/strong><\/p>$/);
  assert.match(toSafeHtml('## Heading\n\nSome **bold** text'), /<h2>Heading<\/h2>.*<strong>bold<\/strong>/s);
  assert.equal(sanitizeHtml('<p>1 < 2 and <b>b</b></p>'), '<p>1 &lt; 2 and <strong>b</strong></p>');
});

test('internal links: known targets only, parent link for supporting article, max count', () => {
  const para = (s) => `<p>${s}</p>`;
  const html = `<h1>T</h1>${para('Our guide to footwear covers everything. Trail shoes and road shoes differ. '.repeat(40))}${para('Contact us any time. Read about socks and laces.')}<h2>Footwear</h2>`;
  const targets = [
    { kind: 'article', rel: 'parent', url: '/footwear', planned: true, topicId: 1, title: 'Footwear', name: 'Footwear', primaryKeyword: 'footwear' },
    { kind: 'page', url: 'https://mysite.com/contact', title: 'Contact us', name: 'Contact us' },
    { kind: 'page', url: 'https://mysite.com/unrelated', title: 'Quantum physics', name: 'Quantum physics' },
    ...Array.from({ length: 12 }, (_, i) => ({ kind: 'page', url: `https://mysite.com/p${i}`, title: `Socks guide ${i}`, name: `Socks guide ${i}` }))
  ];
  const links = suggestInternalLinks({ html, topic: { id: 2, parent_id: 1, name: 'Running shoes', primary_keyword: 'running shoes' }, targets, aiSuggestions: [{ url: 'https://evil.example/x', anchor: 'evil' }] });
  assert.ok(links.length <= MAX_INTERNAL_LINKS);
  assert.equal(links[0].url, '/footwear');
  assert.equal(links[0].kind, 'parent');
  assert.equal(links[0].anchor.toLowerCase(), 'footwear');
  assert.ok(links.every((l) => l.status === 'suggested'));
  assert.ok(!links.some((l) => /evil|unrelated/.test(l.url)), 'only known pages');
  assert.ok(links.some((l) => l.url === 'https://mysite.com/contact' && l.anchor.toLowerCase() === 'contact us'));
  assert.equal(new Set(links.map((l) => l.url)).size, links.length);
  const short = suggestInternalLinks({ html: '<p>Footwear and contact us only.</p>', topic: { id: 2, parent_id: 1, name: 'x', primary_keyword: 'x' }, targets });
  assert.ok(short.length <= 2);
});

test('link check marks broken (HTTP error) and keeps timeouts unproven', async () => {
  const fetchImpl = async (url) => {
    if (url.includes('gone')) return { status: 404 };
    if (url.includes('slow')) throw Object.assign(new Error('t'), { code: 'TIMEOUT' });
    return { status: 200 };
  };
  const out = await checkLinks([{ url: 'https://a.com/ok', status: 'suggested' }, { url: 'https://a.com/gone', status: 'suggested' }, { url: 'https://a.com/slow', status: 'suggested' }, { url: '/planned', planned: true, status: 'suggested' }], { fetchImpl });
  assert.deepEqual(out.map((l) => l.status), ['ok', 'broken', 'suggested', 'suggested']);
});

test('stored internal_links come only from the crawl and sibling articles', async () => {
  const { db, deps } = await setup();
  db.t.articles.push({ id: randomUUID(), user_id: 1, project_id: 'p1', topic_id: 1, status: 'draft', current_version_id: 99, title: 'Footwear guide', slug: 'footwear-guide', primary_keyword: 'footwear' });
  const ai = fakeAi((n, o) => ({
    html: `${BODY(n)}<p>Our shoes are tested. Read the footwear overview first, then contact us if you have any questions about sizing and cushioning for beginners.</p>`,
    ...(o.data.task.includeSeoFields ? { seo_title: 'T', meta_description: 'M', slug: 's', h1: 'H' } : {}),
    ...(o.data.task.includeFaqs ? { internal_link_suggestions: [{ url: 'https://evil.example/x', anchor: 'evil', reason: 'r' }] } : {})
  }));
  await drain(db, deps(ai));
  const links = JSON.parse(db.t.articles.find((a) => a.topic_id === 2).internal_links);
  assert.ok(links.some((l) => l.kind === 'parent' && l.url === '/footwear-guide'));
  assert.ok(links.every((l) => l.url === '/footwear-guide' || l.url.startsWith('https://mysite.com/')));
  assert.ok(links.length <= MAX_INTERNAL_LINKS);
});

test('duplicate-intent guard: non-create action, matching page, matching article', async () => {
  const topic = { id: 2, name: 'Running shoes', primary_keyword: 'running shoes', recommended_action: 'create' };
  assert.equal(findDuplicateIntent({ topic: { ...topic, recommended_action: 'optimize' } }).kind, 'action');
  assert.equal(findDuplicateIntent({ topic, pages: [{ url: 'https://s.com/r', title: 'Running Shoes | Shop', h1: '' }] }).kind, 'page');
  assert.equal(findDuplicateIntent({ topic, pages: [{ url: 'https://s.com/r', title: 'Best running shoes for trail', h1: '' }] }), null, 'below 0.8 is not a duplicate');
  assert.equal(findDuplicateIntent({ topic, articles: [{ id: 'a', topic_id: 5, current_version_id: 1, status: 'draft', title: 'Running Shoes', primary_keyword: 'shoes running' }] }).kind, 'article');
  assert.equal(findDuplicateIntent({ topic, articles: [{ id: 'a', topic_id: 5, current_version_id: null, status: 'pending', title: 'Running Shoes' }] }), null);

  const { db, deps } = await setup({ action: 'create' });
  const ai = fakeAi();
  await drain(db, deps(ai, { listPages: async () => [{ url: 'https://mysite.com/running-shoes', title: 'Running shoes', h1: '', state: 'unchanged', status_code: 200 }] }));
  assert.equal(ai.calls.length, 0);
  assert.equal(db.t.versions.length, 0);
  assert.equal(db.t.articles[0].status, 'needs_review');
  assert.match(db.t.articles[0].last_error, /Duplicate intent/);
  assert.equal(db.t.topics.find((t) => t.id === 2).recommended_action, 'optimize');
  assert.equal(stage(db, 'article').status, 'blocked');
});

test('non-create recommended_action stops generation unless forced', async () => {
  const { db, run, deps } = await setup({ action: 'refresh' });
  const ai = fakeAi();
  await drain(db, deps(ai));
  assert.equal(ai.calls.length, 0);
  assert.equal(db.t.articles[0].status, 'needs_review');
  await enqueueStageJob({ db }, run, { jobType: 'studio.article', stage: 'article', topicId: 2, idempotencyKey: 'f', payload: { force: true } });
  await drain(db, deps(ai));
  assert.ok(ai.calls.length > 0);
  assert.equal(db.t.versions.length, 1);
});

test('AI invalid output after bounded retry -> failed with last_error; no content marked successful', async () => {
  const { db, deps } = await setup();
  const ai = fakeAi(() => ({ html: '<p>too short</p>' }));
  await drain(db, deps(ai));
  assert.equal(ai.calls.length, 2, 'bounded attempts');
  assert.equal(db.t.articles[0].status, 'failed');
  assert.match(db.t.articles[0].last_error, /validation/);
  assert.equal(db.t.articles[0].current_version_id, null);
  assert.equal(stage(db, 'article').status, 'failed');
  assert.equal(JSON.parse(db.t.versions[0].meta).generation.state, 'failed');
});

test('missing DeepSeek key -> awaiting, nothing saved as success', async () => {
  const { db, deps } = await setup();
  await drain(db, deps({ callAi: async () => { throw new StudioAiError('no_key', 'k'); } }));
  assert.equal(stage(db, 'article').status, 'awaiting');
  assert.equal(db.t.articles[0]?.current_version_id ?? null, null);
});

test('multi-slice persistence: progress is saved per batch and resumes after interruption', async () => {
  const { db, deps } = await setup();
  const ai = fakeAi((n) => (n === 2 ? new Error('boom') : null));
  await drain(db, deps(ai), 1);
  const partial = JSON.parse(db.t.versions[0].meta).generation;
  assert.equal(partial.state, 'partial');
  assert.equal(partial.next, 1);
  assert.equal(partial.parts.length, 1);
  assert.equal(db.t.articles[0].current_version_id, null, 'not current until complete');
  assert.equal(db.t.versions[0].tokens_in, 100);
  const ai2 = fakeAi();
  await drain(db, deps(ai2));
  assert.equal(ai2.calls.length, 1, 'only the missing batch is written');
  assert.equal(ai2.calls[0].data.task.batch, 2);
  assert.equal(db.t.versions.length, 1);
  const v = db.t.versions[0];
  assert.equal(JSON.parse(v.meta).generation.state, 'complete');
  assert.equal(v.tokens_in, 200);
  assert.ok(v.content_html.includes('Section 1') && v.content_html.includes('Section 2'));
});

test('planBatches groups H2s and always yields a batch', () => {
  assert.equal(planBatches(OUTLINE).length, 2);
  assert.equal(planBatches([]).length, 1);
  assert.equal(planBatches(undefined)[0].sections.length, 0);
});
