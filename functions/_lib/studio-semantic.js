/**
 * Stage "semantic" (one job per topic): runs the seven existing semantic tools (src/lib services, called
 * directly - no HTTP) and stores each result in studio_semantic_results (UNIQUE topic_id + tool) as soon as
 * it finishes. A failed tool never erases a sibling; a re-run only runs tools that are not `done` (or the
 * tools forced through payload.tools). Nothing is fabricated: an empty / malformed result is `failed`.
 *
 * result = { source: 'deepseek' | 'local', data }. `local` means the service used its built-in heuristic
 * (extraction tools are heuristic by design; a generator-tool local fallback is rejected as failed). Tools that
 * REQUIRE an AI key (entities_generator, grammar, unique_ngrams, skip_gram) are not run without one: the row
 * stays `pending` with the config message (shown as awaiting_config) and the stage is `awaiting`.
 */
import { defaultDb, ready, toSqlUtc, isoFromSql } from './studio-store.js';
import { registerHandler, HANDLERS } from './studio-jobs.js';
import { jobKey, setStageStatus, enqueueStageJob } from './studio-workflow.js';
import { loadTopic, loadCompetitorPages } from './studio-competitors.js';
import { keywordCollectionPending } from './studio-keyword-gate.js';
import { resolveCredentialsFromDeps } from './ai-provider.js';
import { extractContentEntities } from '../../src/lib/entitiesExtractorService.js';
import { extractEntitiesViaNlp } from './nlp-client.js';
import { generateEntityGroups } from '../../src/lib/entitiesGeneratorService.js';
import { extractContentNgrams } from '../../src/lib/ngramsService.js';
import { extractContentNlpKeywords } from '../../src/lib/nlpService.js';
import { generateGrammarRelationships } from '../../src/lib/grammarService.js';
import { generateUniqueNgramPhrases } from '../../src/lib/uniqueNgramsService.js';
import { generateSkipGramDominantWords } from '../../src/lib/skipGramService.js';
import { runTopicSeoIntel } from './seo-intel-research.js';

export const TOOL_VERSION = 'sem-1';
export const TOOLS = ['entities_extractor', 'entities_generator', 'ngrams', 'nlp', 'grammar', 'unique_ngrams', 'skip_gram'];
export const AI_REQUIRED = new Set(['entities_generator', 'grammar', 'unique_ngrams', 'skip_gram']);
export const TEXT_CAP_TOTAL = 80000;
export const SLICE_BUDGET_MS = 60000;
const TEXT_TOOLS = new Set(['entities_extractor', 'ngrams', 'nlp']);
export const NO_TEXT_MESSAGE = 'No competitor or own page text is available to analyse.';
export const NO_KEY_MESSAGE = 'AI API key is not configured for the active AI provider. Add it in Settings (AI Provider / DeepSeek), then retry the semantic tools.';

const permanent = (message) => Object.assign(new Error(message), { retryable: false });
const clean = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const parseJson = (v, fallback) => {
  if (v && typeof v === 'object') return v;
  try { return JSON.parse(v) ?? fallback; } catch { return fallback; }
};
const nonEmpty = (a) => Array.isArray(a) && a.length > 0;
export const FALLBACK_REJECTED = 'AI unavailable; local fallback not accepted';
export const TOOL_TIMEOUT_MS = 60000;
// AI-required tools: the service silently falls back to heuristics when DeepSeek fails (ai.applied false). Not accepted.
const aiSource = (ai) => {
  if (!ai || ai.applied !== true) throw new Error(`${FALLBACK_REJECTED}${ai?.reason ? ` (${String(ai.reason).slice(0, 200)})` : ''}`);
  return 'deepseek';
};
export const withTimeout = (promise, ms) => {
  let timer;
  const t = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Tool timed out after ${Math.round(ms / 1000)}s`)), ms); });
  return Promise.race([promise, t]).finally(() => clearTimeout(timer));
};

// ---------------------------------------------------------------- corpus

const tokens = (s) => new Set(String(s || '').toLowerCase().match(/[a-z0-9]{3,}/g) || []);

export async function loadSnapshotRows(db, userId, projectId) {
  try { return (await db.query('SELECT url, title, h1, text FROM studio_page_snapshots WHERE user_id = ? AND project_id = ?', [userId, projectId])) || []; } catch { return []; /* table missing */ }
}

export async function ownTexts(db, userId, projectId, topic) {
  return pickOwnTexts(await loadSnapshotRows(db, userId, projectId), topic);
}

/** Pure: the (up to 3) own pages most relevant to the topic/keyword, best first. Lets a caller load snapshots once. */
export function pickOwnTexts(rows, topic) {
  const want = tokens([topic.name, topic.primary_keyword, ...(topic.secondary_keywords || [])].join(' '));
  if (!want.size) return [];
  return rows
    .map((r) => {
      const have = tokens(`${r.title || ''} ${r.h1 || ''} ${String(r.text || '').slice(0, 3000)}`);
      let hits = 0;
      for (const w of want) if (have.has(w)) hits += 1;
      return { text: String(r.text || ''), hits };
    })
    .filter((r) => r.text.trim() && r.hits >= Math.max(1, Math.ceil(want.size / 3)))
    .sort((a, b) => b.hits - a.hits)
    .slice(0, 3)
    .map((r) => r.text);
}

/** Pure: the (up to 3) longest own pages with any text, regardless of topic relevance. Last-resort corpus. */
export function anyOwnTexts(rows) {
  return rows
    .map((r) => String(r.text || ''))
    .filter((t) => t.trim().length >= 200)
    .sort((a, b) => b.length - a.length)
    .slice(0, 3);
}

/** Own relevant pages + competitor texts (fetched pages, rank order), capped at ~80k chars total. */
export async function buildCorpus(db, userId, projectId, topic, pages) {
  const snapshots = await loadSnapshotRows(db, userId, projectId);
  const texts = [
    ...pickOwnTexts(snapshots, topic),
    ...pages.filter((p) => p.status === 'fetched').map((p) => String(p.content_text || '')).filter((t) => t.trim())
  ];
  // Nothing relevant (e.g. AI-baseline research with no competitor pages, or a topic that matches no page):
  // fall back to the site's own richest pages so the extraction tools still have real text to analyse.
  if (!texts.length) texts.push(...anyOwnTexts(snapshots));
  if (!texts.length) return '';
  const per = Math.max(2000, Math.floor(TEXT_CAP_TOTAL / texts.length));
  let out = '';
  for (const t of texts) {
    const room = TEXT_CAP_TOTAL - out.length;
    if (room <= 0) break;
    out += `${out ? '\n\n' : ''}${t.slice(0, Math.min(per, room))}`;
  }
  return out.slice(0, TEXT_CAP_TOTAL);
}

// ---------------------------------------------------------------- tool runners (validate => {source, data} or throw)

const fail = (message) => { throw new Error(message); };

export function runners(svc) {
  return {
    entities_extractor: async ({ corpus }) => {
      if (!corpus) fail('No competitor or own page text is available to analyse.');
      const data = await svc.extractContentEntities({ mode: 'text', content: corpus, limit: 60, nlp: (text, limit) => extractEntitiesViaNlp(text, { limit }) });
      if (!nonEmpty(data?.entities)) fail('Entity extraction returned no entities.');
      return { source: 'local', data };
    },
    entities_generator: async ({ keywords, apiKey }) => {
      const data = await svc.generateEntityGroups({ keywords, apiKey });
      if (!nonEmpty(data?.groups) || !data.groups.some((g) => nonEmpty(g.entities))) fail('Entity generation returned no entities.');
      return { source: aiSource(data.ai), data };
    },
    ngrams: async ({ corpus, apiKey }) => {
      if (!corpus) fail('No competitor or own page text is available to analyse.');
      const data = await svc.extractContentNgrams({ mode: 'text', text: corpus, sizes: [1, 2, 3], includeUnique: true, apiKey });
      const g = data?.ngrams || {};
      if (!nonEmpty(g.unigrams) && !nonEmpty(g.bigrams) && !nonEmpty(g.trigrams)) fail('N-gram extraction returned no n-grams.');
      return { source: data.unique?.applied ? 'deepseek' : 'local', data };
    },
    nlp: async ({ corpus }) => {
      if (!corpus) fail('No competitor or own page text is available to analyse.');
      const data = await svc.extractContentNlpKeywords({ mode: 'text', text: corpus, nlp: (text, limit) => extractEntitiesViaNlp(text, { limit }) });
      if (!nonEmpty(data?.keywords)) fail('NLP keyword extraction returned no keywords.');
      return { source: 'local', data };
    },
    grammar: async ({ topicText, apiKey }) => {
      const data = await svc.generateGrammarRelationships({ topic: topicText, apiKey });
      if (!(Number(data?.totalTerms) > 0)) fail('Grammar relationships came back empty.');
      return { source: aiSource(data.ai), data };
    },
    unique_ngrams: async ({ topicText, apiKey }) => {
      const data = await svc.generateUniqueNgramPhrases({ topic: topicText, apiKey });
      if (!nonEmpty(data?.ngrams)) fail('Unique n-gram generation returned no phrases.');
      return { source: aiSource(data.ai), data };
    },
    skip_gram: async ({ topicText, apiKey }) => {
      const data = await svc.generateSkipGramDominantWords({ word: topicText, apiKey });
      if (!nonEmpty(data?.words)) fail('Skip-gram generation returned no words.');
      return { source: aiSource(data.ai), data };
    }
  };
}

export const DEFAULT_SERVICES = {
  extractContentEntities, generateEntityGroups, extractContentNgrams, extractContentNlpKeywords,
  generateGrammarRelationships, generateUniqueNgramPhrases, generateSkipGramDominantWords
};

// ---------------------------------------------------------------- storage

const UPSERT = `INSERT INTO studio_semantic_results (topic_id, tool, status, result, error, tool_version, analyzed_at)
  VALUES (?, ?, ?, ?, ?, ?, ?)
  ON DUPLICATE KEY UPDATE status = VALUES(status), result = VALUES(result), error = VALUES(error),
    tool_version = VALUES(tool_version), analyzed_at = VALUES(analyzed_at)`;

export async function loadSemanticRows(db, topicId) {
  const rows = (await db.query('SELECT * FROM studio_semantic_results WHERE topic_id = ?', [Number(topicId)])) || [];
  return new Map(rows.map((r) => [r.tool, { ...r, result: parseJson(r.result, null) }]));
}

const isoOf = isoFromSql;

/** Pure read model of one topic's seven tools (also used by the API). */
export function presentTools(rows) {
  const tools = TOOLS.map((tool) => {
    const r = rows.get(tool);
    const awaiting = r && r.status === 'pending' && r.error;
    return {
      tool,
      status: !r ? 'pending' : awaiting ? 'awaiting_config' : r.status,
      result: r?.result ? r.result.data ?? null : null,
      source: r?.result?.source || null,
      error: r?.error || null,
      toolVersion: r?.tool_version || null,
      analyzedAt: isoOf(r?.analyzed_at)
    };
  });
  const st = tools.map((t) => t.status);
  const overall = st.every((s) => s === 'done') ? 'done'
    : st.includes('awaiting_config') ? 'awaiting_config'
      : st.includes('failed') ? 'failed'
        : st.includes('done') ? 'partial' : 'pending';
  return { tools, overall };
}

// ---------------------------------------------------------------- handler

export async function runSemantic(job, ctx) {
  const { db, deps = {}, env } = ctx;
  const userId = job.user_id;
  const projectId = job.project_id;
  const topicId = Number(job.topic_id || job.payload?.topicId);
  const clock = deps.clock || Date.now;
  const started = clock();
  const now = () => (deps.now ? new Date(deps.now()) : new Date());
  const budget = deps.sliceBudgetMs ?? SLICE_BUDGET_MS;

  const topic = await loadTopic(db, userId, projectId, topicId);
  if (!topic) throw permanent('Topic not found.');
  const research = await db.queryOne('SELECT * FROM studio_topic_research WHERE topic_id = ? LIMIT 1', [topicId]);
  if (!research || research.status !== 'ready') {
    return { outcome: 'blocked', message: 'Competitor research is not finished for this topic, so the semantic tools cannot run yet.' };
  }

  const forced = Array.isArray(job.payload?.tools) ? job.payload.tools.filter((t) => TOOLS.includes(t)) : null;
  const existing = await loadSemanticRows(db, topicId);
  const todo = TOOLS.filter((t) => (forced?.length ? forced.includes(t) : existing.get(t)?.status !== 'done'));

  // The AI credential is the active provider's { provider, apiKey, model } (or '' when it has no key); the
  // src/lib services take it as their opaque `apiKey` option so the right provider is called.
  const aiCreds = await resolveCredentialsFromDeps(deps, { id: userId }, env || {});
  const apiKey = aiCreds.apiKey ? aiCreds : '';
  const pages = await loadCompetitorPages(db, userId, projectId, topicId);
  const needsText = todo.some((t) => ['entities_extractor', 'ngrams', 'nlp'].includes(t));
  const corpus = needsText ? await buildCorpus(db, userId, projectId, topic, pages) : '';
  const topicText = clean(topic.primary_keyword || topic.name, 190);
  const keywords = [...new Set([topic.primary_keyword, ...(topic.secondary_keywords || [])].map((k) => clean(k, 190)).filter(Boolean))].slice(0, 10);
  const input = { corpus, keywords: keywords.length ? keywords : [clean(topic.name, 190)], topicText, apiKey: apiKey || undefined };
  const run = runners({ ...DEFAULT_SERVICES, ...(deps.semanticServices || {}) });

  const store = (tool, status, result, error) =>
    db.insert(UPSERT, [topicId, tool, status, result ? JSON.stringify(result) : null, error ? clean(error, 1000) : null, TOOL_VERSION, toSqlUtc(now())]);

  const failures = [];
  let awaiting = 0;
  let remaining = 0;
  let noText = 0;
  for (const tool of todo) {
    if (clock() - started >= budget) { remaining += 1; continue; }
    if (AI_REQUIRED.has(tool) && !apiKey) {
      awaiting += 1;
      if (existing.get(tool)?.status !== 'done') await store(tool, 'pending', null, NO_KEY_MESSAGE);
      continue;
    }
    // Deterministic missing input: retrying cannot help. Record it (visible + retryable from the UI) and move on.
    if (TEXT_TOOLS.has(tool) && !corpus) {
      noText += 1;
      if (existing.get(tool)?.status !== 'done') await store(tool, 'failed', null, NO_TEXT_MESSAGE);
      continue;
    }
    try {
      const result = await withTimeout(run[tool](input), deps.toolTimeoutMs ?? TOOL_TIMEOUT_MS);
      await store(tool, 'done', result, null);
    } catch (error) {
      const message = clean(error?.message || 'Tool failed.', 500).replace(/sk-[A-Za-z0-9_-]{8,}/g, '[redacted]');
      failures.push(`${tool}: ${message}`);
      // a forced re-run that fails must not wipe an earlier good result
      if (existing.get(tool)?.status !== 'done') await store(tool, 'failed', null, message);
    }
  }

  if (remaining) {
    const slice = Number(job.payload?.slice || 0) + 1;
    return {
      outcome: 'continue',
      message: `Semantic tools: ${remaining} tool(s) left, continuing in the next slice.`,
      next: [{
        jobType: 'studio.semantic', stage: 'semantic', topicId,
        idempotencyKey: `${jobKey(ctx.runId, 'semantic', topicId)}:s${slice}`,
        payload: { slice, ...(forced?.length ? { tools: forced } : {}) }
      }]
    };
  }

  // SEO intelligence (spaCy + NLTK + Hugging Face over the own and competitor pages), stored in the seo_* tables and
  // added to the prompt DATA. Best effort: it never throws and never changes this stage's outcome.
  try {
    const own = await ownTexts(db, userId, projectId, topic);
    await (deps.runSeoIntel || runTopicSeoIntel)({ db, userId, projectId, topic, ownTexts: own.length ? own : anyOwnTexts(await loadSnapshotRows(db, userId, projectId)), pages, env, nlp: deps.seoIntelNlp });
  } catch { /* optional enrichment */ }

  const after = await loadSemanticRows(db, topicId);
  const doneCount = TOOLS.filter((t) => after.get(t)?.status === 'done').length;
  if (awaiting) return { outcome: 'awaiting', message: `${NO_KEY_MESSAGE} (${doneCount}/${TOOLS.length} tools done)`, resultRef: { done: doneCount, total: TOOLS.length } };
  if (failures.length) return { outcome: 'retry', message: `Semantic tools failed (${failures.length}): ${failures.join('; ').slice(0, 600)}` };

  // The prompt (the writing step) waits for the keyword collection: while it is pending, the keyword_sources stage hands over instead.
  const next = typeof HANDLERS['studio.prompt'] === 'function' && !(await keywordCollectionPending(db, topicId)) ? [{ jobType: 'studio.prompt', stage: 'prompt', topicId }] : [];
  if (noText) {
    return { outcome: 'done', message: `${NO_TEXT_MESSAGE} (${doneCount}/${TOOLS.length} tools done; retry them once the site has crawlable text)`, resultRef: { done: doneCount, total: TOOLS.length, noText }, next };
  }
  return { outcome: 'done', message: `All ${TOOLS.length} semantic tools done.`, resultRef: { done: doneCount, total: TOOLS.length }, next };
}

// ---------------------------------------------------------------- retry (API)

/** Re-open the semantic stage of the latest run and enqueue a fresh job (optionally forcing tools). */
export async function requestSemanticRetry({ db = defaultDb, userId, projectId, topicId, tools = null, now = Date.now } = {}) {
  await ready(db);
  const run = await db.queryOne('SELECT * FROM studio_runs WHERE user_id = ? AND project_id = ? ORDER BY id DESC LIMIT 1', [userId, projectId]);
  if (!run) return { ok: false, status: 409, reason: 'No Studio run exists for this project yet.' };
  if (['cancelled', 'paused'].includes(run.status)) return { ok: false, status: 409, reason: `Run is ${run.status}.` };
  const research = await db.queryOne('SELECT * FROM studio_topic_research WHERE topic_id = ? LIMIT 1', [Number(topicId)]);
  if (!research || research.status !== 'ready') return { ok: false, status: 409, reason: 'Competitor research is not finished for this topic.' };
  if (['completed', 'failed'].includes(run.status)) {
    try {
      await db.update("UPDATE studio_runs SET status = 'queued', active_key = ?, finished_at = NULL WHERE id = ?", [`${userId}:${projectId}`, run.id]);
    } catch (error) {
      if (error?.code === 'ER_DUP_ENTRY' || error?.errno === 1062) return { ok: false, status: 409, reason: 'Another run is already active for this project.' };
      throw error;
    }
  }
  await enqueueStageJob({ db }, run, {
    jobType: 'studio.semantic', stage: 'semantic', topicId,
    idempotencyKey: `${jobKey(run.id, 'semantic', topicId)}:r${now()}`,
    payload: tools?.length ? { tools } : {}
  });
  await setStageStatus({ db }, run.id, 'semantic', topicId, 'pending', { error: null });
  return { ok: true, runId: run.id };
}

registerHandler('studio.semantic', runSemantic);
