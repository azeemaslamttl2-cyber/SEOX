/**
 * Stage "competitor_analysis" (one job per topic): the COMPETITOR-side dataset. Each VERIFIED competitor page
 * (studio_competitor_pages.status = 'fetched', at most COMPETITOR_ANALYSIS_MAX by rank) is analysed on its own with
 * the 3 text-analysis modules (entities_extractor, ngrams, nlp) and stored per page + module in
 * studio_competitor_analysis. Pages are never pooled and our own text is never mixed in. The 4 keyword-driven
 * generators are not repeated per competitor (their output depends only on the keyword, see studio-keyword-analysis.js).
 * Unverified / unreachable / off-topic candidates are never analysed. Same time-boxing and idempotency as studio.semantic.
 */
import { toSqlUtc } from './studio-store.js';
import { registerHandler } from './studio-jobs.js';
import { jobKey } from './studio-workflow.js';
import { loadTopic, loadCompetitorPages } from './studio-competitors.js';
import { getStudioSettings } from './studio-settings.js';
import { resolveCredentialsFromDeps } from './ai-provider.js';
import { runners, withTimeout, TOOL_TIMEOUT_MS, SLICE_BUDGET_MS, TEXT_CAP_TOTAL } from './studio-semantic.js';
import { keywordHash, TEXT_MODULES, analysisServices, isNoDataError } from './studio-keyword-analysis.js';

export const COMPETITOR_ANALYSIS_MAX = 5;

const permanent = (message) => Object.assign(new Error(message), { retryable: false });
const clean = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const parseJson = (v, fallback) => {
  if (v && typeof v === 'object') return v;
  try { return JSON.parse(v) ?? fallback; } catch { return fallback; }
};

const UPSERT = `INSERT INTO studio_competitor_analysis (user_id, project_id, topic_id, keyword_hash, competitor_page_id, url, module, status, result, error, analyzed_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON DUPLICATE KEY UPDATE status = VALUES(status), result = VALUES(result), error = VALUES(error), analyzed_at = VALUES(analyzed_at)`;

export async function loadCompetitorAnalysis(db, userId, projectId, topicId) {
  const rows = (await db.query('SELECT * FROM studio_competitor_analysis WHERE user_id = ? AND project_id = ? AND topic_id = ?', [userId, projectId, Number(topicId)])) || [];
  return rows.map((r) => ({ ...r, result: parseJson(r.result, null) }));
}

export async function runCompetitorAnalysis(job, ctx) {
  const { db, deps = {}, env } = ctx;
  const userId = job.user_id;
  const projectId = job.project_id;
  const topicId = Number(job.topic_id || job.payload?.topicId);
  const clock = deps.clock || Date.now;
  const started = clock();
  const budget = deps.sliceBudgetMs ?? SLICE_BUDGET_MS;
  const now = () => (deps.now ? new Date(deps.now()) : new Date());

  const topic = await loadTopic(db, userId, projectId, topicId);
  if (!topic) throw permanent('Topic not found.');
  if (topic.approval === 'rejected') return { outcome: 'done', message: 'Topic was rejected; skipping competitor analysis.' };
  const settings = (await (deps.getStudioSettings || getStudioSettings)(userId, projectId, { db })) || {};
  if (settings.stages?.intelligence === false) return { outcome: 'done', message: 'Keyword intelligence is disabled in settings; skipping.' };

  const pages = (await loadCompetitorPages(db, userId, projectId, topicId)).filter((p) => p.status === 'fetched').slice(0, COMPETITOR_ANALYSIS_MAX);
  if (!pages.length) return { outcome: 'done', message: 'No verified competitor pages for this topic; nothing to analyse.', resultRef: { pages: 0 } };

  const keyword = clean(topic.primary_keyword || topic.name, 190);
  const hash = keywordHash(keyword);
  const existing = new Map((await loadCompetitorAnalysis(db, userId, projectId, topicId)).map((r) => [`${r.competitor_page_id}:${r.module}`, r]));
  const force = job.payload?.force === true;
  // The AI credential is the active provider's { provider, apiKey, model } (or '' when it has no key); the
  // src/lib services take it as their opaque `apiKey` option so the right provider is called.
  const aiCreds = await resolveCredentialsFromDeps(deps, { id: userId }, env || {});
  const apiKey = aiCreds.apiKey ? aiCreds : '';
  const run = runners(analysisServices(deps));

  const store = (page, module, status, result, error) =>
    db.insert(UPSERT, [userId, projectId, topicId, hash, page.id, String(page.url).slice(0, 2000), module, status,
      result ? JSON.stringify(result) : null, error ? clean(error, 1000) : null, toSqlUtc(now())]);

  let remaining = 0;
  let done = 0;
  const failures = [];
  let noData = 0;
  for (const page of pages) {
    const corpus = String(page.content_text || '').slice(0, TEXT_CAP_TOTAL);
    for (const module of TEXT_MODULES) {
      const prev = existing.get(`${page.id}:${module}`);
      if (!force && prev?.status === 'done') { done += 1; continue; }
      if (clock() - started >= budget) { remaining += 1; continue; }
      try {
        const result = await withTimeout(run[module]({ corpus, keywords: [keyword], topicText: keyword, apiKey: apiKey || undefined }), deps.toolTimeoutMs ?? TOOL_TIMEOUT_MS);
        await store(page, module, 'done', result, null);
        done += 1;
      } catch (error) {
        const message = clean(error?.message || 'Module failed.', 500).replace(/sk-[A-Za-z0-9_-]{8,}/g, '[redacted]');
        if (isNoDataError(message)) noData += 1; else failures.push(`${page.domain}/${module}: ${message}`);
        if (prev?.status !== 'done') await store(page, module, 'failed', null, message);
      }
    }
  }

  if (remaining) {
    const slice = Number(job.payload?.slice || 0) + 1;
    return {
      outcome: 'continue',
      message: `Competitor analysis: ${remaining} module run(s) left, continuing in the next slice.`,
      next: [{ jobType: 'studio.competitor_analysis', stage: 'competitor_analysis', topicId, idempotencyKey: `${jobKey(ctx.runId, 'competitor_analysis', topicId)}:s${slice}`, payload: { slice } }]
    };
  }
  if (failures.length) return { outcome: 'retry', message: `Competitor analysis failed (${failures.length}): ${failures.join('; ').slice(0, 600)}` };
  return { outcome: 'done', message: `Competitor analysis: ${pages.length} page(s), ${done} module result(s).`, resultRef: { pages: pages.length, done } };
}

registerHandler('studio.competitor_analysis', runCompetitorAnalysis);
