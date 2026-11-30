// Seeds a Studio project with generated articles for the optimise / validate tests.
import { createArticleDb } from './studio-article-db.js';
import { maybeStartStudioRun } from '../../functions/_lib/studio-kickoff.js';
import { enqueueStageJob } from '../../functions/_lib/studio-workflow.js';
import { runDueJobs } from '../../functions/_lib/studio-jobs.js';
import { StudioAiError } from '../../functions/_lib/studio-ai.js';

const WORDS = ('shoe runner cushion midsole stride pronation gait terrain trail road marathon mileage durability breathable mesh upper heel toe drop weight '
  + 'fit width arch support insole outsole rubber grip traction wet dry surface training recovery injury knee ankle tendon joint impact absorb rebound foam '
  + 'carbon plate stiffness speed tempo interval easy long beginner expert coach store size measure evening swelling sock lace tongue collar stability neutral '
  + 'review budget premium price discount warranty replace rotate pair season winter summer humid cold rain light bright reflective safety night').split(' ');

/** Deterministic pseudo-prose; different `seed` values give different 5-word sequences. */
export function prose(seed, words) {
  let x = seed * 9301 + 49297;
  const out = [];
  for (let i = 0; i < words; i += 1) {
    x = (x * 1103515245 + 12345) % 2147483648;
    out.push(WORDS[x % WORDS.length]);
    if (i % 14 === 13) out[out.length - 1] += '.';
  }
  return `${out.join(' ')}.`.replace(/\.\./g, '.');
}

export const articleHtml = (seed = 1, extra = '') => `<h1>Running Shoes Guide</h1><p>${prose(seed, 90)}</p><h2>Types of shoes</h2><p>${prose(seed + 1, 110)}</p><h2>Fit and sizing</h2><p>${prose(seed + 2, 110)}</p><h2>Cushioning</h2><p>${prose(seed + 3, 110)}</p>${extra}`;

export const SETTINGS = { targetScore: 95, maxIterations: 3, minImprovement: 1, requireArticleApproval: true, requirePromptApproval: false, stages: { articles: true, optimize: true } };

export function scoreObj(overall, over = {}) {
  return {
    overall, partial: false, breakdown: { searchIntent: 80, entityCoverage: 60 }, dimensions: { intent: 80, entities: 80, semantic: 80, supporting: 80, completeness: 80, structure: 80, grammar: 80, keywords: 80, onpage: 80 },
    missingEntities: ['arch support'], missingConcepts: ['pronation'], missingNgrams: [], recommendations: ['Add a practical example'],
    aiAssessment: { searchIntent: 85, topicRelevance: 90, completeness: 80, factualRisks: [], missingSections: [], recommendations: [] },
    methodology: { fleschProxy: 60, wordCount: 400 }, ...over
  };
}

/**
 * topics: array of { id, score (null = unscored), html, status, meta, partial }. Returns the project fixture.
 * `scores` (array of numbers or score objects) feeds the fake scoring engine in call order.
 */
export async function setupProject({ topics = [{ id: 2 }], settings = {}, scores = [] } = {}) {
  const db = createArticleDb();
  await maybeStartStudioRun({ db, userId: 1, projectId: 'p1' });
  db.t.jobs.forEach((j) => { j.status = 'done'; });
  const run = db.t.runs[0];
  const base = { user_id: 1, project_id: 'p1', description: 'Guide', secondary_keywords: '[]', related_queries: '[]', intent: 'informational', audience: 'x', business_relevance: 'x', coverage: '{}', recommended_action: 'create', content_type: 'guide', slug: null };
  db.t.topics.push({ ...base, id: 1, parent_id: null, kind: 'main', name: 'Footwear', primary_keyword: 'footwear', approval: 'approved', dedupe_key: 'k0' });
  let vid = 0;
  for (const t of topics) {
    db.t.topics.push({ ...base, id: t.id, parent_id: 1, kind: 'supporting', name: `Running shoes ${t.id}`, primary_keyword: `running shoes ${t.id}`, approval: 'approved', dedupe_key: `k${t.id}` });
    db.t.prompts.push({ id: 100 + t.id, user_id: 1, project_id: 'p1', topic_id: t.id, version: 1, status: 'approved', prompt_text: `ORIGINAL PROMPT for ${t.id}. Write an original, accurate guide.`, structured: '{}', research_hash: 'h' });
    const html = t.html ?? articleHtml(t.id * 10);
    const articleId = `00000000-0000-0000-0000-00000000000${t.id}`;
    const versionId = ++vid;
    const sj = t.score == null ? null : JSON.stringify(scoreObj(t.score, t.partial ? { partial: true } : {}));
    db.t.articles.push({
      id: articleId, user_id: 1, project_id: 'p1', topic_id: t.id, prompt_id: 100 + t.id, status: t.status || 'optimizing', current_version_id: versionId,
      title: 'Running Shoes Guide', seo_title: t.seo_title ?? 'Running Shoes Guide: How To Choose', meta_description: t.meta_description ?? 'Learn how to choose running shoes that fit your feet, your training and your budget with this guide.',
      slug: t.slug ?? `running-shoes-${t.id}`, h1: 'Running Shoes Guide', primary_keyword: `running shoes ${t.id}`, score: t.score ?? null, score_json: sj,
      validation: t.validation ?? null, internal_links: t.internal_links ?? '[]', last_error: null
    });
    db.t.versions.push({
      id: versionId, article_id: articleId, version: 1, source: 'generated', content_html: html, meta: JSON.stringify(t.meta ?? { generation: { state: 'complete' }, externalReferences: [] }),
      score: t.score ?? null, score_json: sj, change_summary: null, tokens_in: 10, tokens_out: 20, created_at: 'x'
    });
  }
  const queue = [...scores];
  const calls = { score: 0 };
  const deps = (over = {}) => ({
    getStudioSettings: async () => ({ ...SETTINGS, ...settings, stages: { ...SETTINGS.stages, ...(settings.stages || {}) } }),
    listPages: async () => [{ url: 'https://mysite.com/shoes', title: 'Our shoes', h1: 'Shoes', state: 'unchanged', status_code: 200 }],
    checkLinks: async (l) => l,
    scoreArticle: async ({ html }) => {
      calls.score += 1;
      if (/POISON/.test(html)) throw new Error('scoring exploded');
      const n = queue.shift();
      return n && typeof n === 'object' ? n : scoreObj(n ?? 50);
    },
    ...over
  });
  const start = async (topicId, stage = 'optimize', payload = { versionId: 1 }) => enqueueStageJob({ db }, run, { jobType: `studio.${stage}`, stage, topicId, payload });
  const drain = async (d, max = 40) => {
    for (let i = 0; i < max; i += 1) {
      db.t.jobs.forEach((j) => { if (j.status === 'pending') j.run_after = '2000-01-01 00:00:00'; });
      if (!(await runDueJobs({ db, deps: d, limit: 1 })).claimed) return;
    }
  };
  const stage = (name, id = 2) => db.t.stages.find((s) => s.stage === name && Number(s.topic_id) === id);
  const article = (id = 2) => db.t.articles.find((a) => a.topic_id === id);
  return { db, run, deps, start, drain, stage, article, calls, versions: (id = 2) => db.t.versions.filter((v) => v.article_id === article(id).id) };
}

/** Fake DeepSeek for studio.optimize: appends a section to the article it is given. */
export function fakeOptimizeAi(responder) {
  const calls = [];
  const callAi = async (opts) => {
    calls.push(opts);
    const r = responder ? responder(calls.length, opts) : null;
    if (r instanceof Error) throw r;
    const n = calls.length;
    return {
      json: r || { html: `${opts.data.article.html}<h2>Extra section ${n}</h2><p>${prose(900 + n, 60)}</p>`, change_summary: `Added section ${n}`, addressed: ['missing entities'] },
      usage: { in: 100, out: 200 }, model: 'm'
    };
  };
  return { calls, callAi };
}
export { StudioAiError };
