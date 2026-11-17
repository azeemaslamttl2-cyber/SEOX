/**
 * Stage "keyword_analysis" (one job per topic): the WEBSITE-side dataset. For each of the topic's relevant keywords
 * (primary first, at most KEYWORDS_PER_TOPIC) it runs the existing semantic services (studio-semantic.js `runners`,
 * reused unchanged) over OUR OWN crawled page text only, never competitor text, and stores one row per keyword and
 * module in studio_keyword_analysis.
 *
 * Tiers: every keyword gets the 3 text-analysis modules; the 4 keyword-driven DeepSeek generators run for the
 * primary keyword plus the top (AI_KEYWORDS_PER_TOPIC - 1) others by GSC impressions. Nothing is fabricated: a keyword
 * with no own page text gets `failed` text rows with that reason; generators without a DeepSeek key stay `awaiting`.
 * A failed re-run never overwrites a `done` row. Time-boxed with `continue` slices like studio.semantic.
 */
import { createHash } from 'node:crypto';
import { defaultDb, ready, toSqlUtc } from './studio-store.js';
import { registerHandler } from './studio-jobs.js';
import { jobKey } from './studio-workflow.js';
import { loadTopic } from './studio-competitors.js';
import { getStudioSettings } from './studio-settings.js';
import { getKeywordContext } from './studio-keywords.js';
import { relevantGsc } from './studio-prompts.js';
import { resolveCredentialsFromDeps } from './ai-provider.js';
import { runners, DEFAULT_SERVICES, loadSnapshotRows, pickOwnTexts, withTimeout, TOOL_TIMEOUT_MS, NO_KEY_MESSAGE, SLICE_BUDGET_MS, TEXT_CAP_TOTAL } from './studio-semantic.js';

export const KEYWORDS_PER_TOPIC = 8;
export const AI_KEYWORDS_PER_TOPIC = 3;
export const TEXT_MODULES = Object.freeze(['entities_extractor', 'ngrams', 'nlp']);
export const GENERATOR_MODULES = Object.freeze(['entities_generator', 'grammar', 'unique_ngrams', 'skip_gram']);
export const NO_OWN_TEXT = 'No own page text for this keyword';

const permanent = (message) => Object.assign(new Error(message), { retryable: false });
const clean = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const parseJson = (v, fallback) => {
  if (v && typeof v === 'object') return v;
  try { return JSON.parse(v) ?? fallback; } catch { return fallback; }
};

export const keywordHash = (keyword) => createHash('sha256').update(String(keyword ?? '').toLowerCase().replace(/\s+/g, ' ').trim()).digest('hex');

/** Pure. Keywords to analyse for one topic: primary first, then secondary, then GSC rows by impressions; deduped, capped. */
export function selectTopicKeywords({ topic, gscRows = [] } = {}) {
  const gsc = new Map();
  for (const row of Array.isArray(gscRows) ? gscRows : []) {
    const kw = clean(row?.keyword, 190);
    if (!kw) continue;
    const hash = keywordHash(kw);
    const prev = gsc.get(hash);
    if (!prev || (Number(row.impressions) || 0) > (Number(prev.impressions) || 0)) gsc.set(hash, row);
  }
  const seen = new Set();
  const out = [];
  const add = (raw, primary) => {
    const keyword = clean(raw, 190);
    if (!keyword) return;
    const hash = keywordHash(keyword);
    if (seen.has(hash)) return;
    seen.add(hash);
    const g = gsc.get(hash);
    out.push({
      keyword, keywordHash: hash, source: g ? 'gsc' : 'topic', landingPage: g ? (g.topPage || g.page || null) : null,
      impressions: Number(g?.impressions) || 0, primary, generators: false
    });
  };
  add(topic?.primary_keyword || topic?.name, true);
  for (const secondary of Array.isArray(topic?.secondary_keywords) ? topic.secondary_keywords : []) add(secondary, false);
  for (const row of [...(Array.isArray(gscRows) ? gscRows : [])].sort((a, b) => (Number(b.impressions) || 0) - (Number(a.impressions) || 0))) add(row?.keyword, false);

  const capped = out.slice(0, KEYWORDS_PER_TOPIC);
  const others = capped.filter((k) => !k.primary).map((k, i) => ({ k, i })).sort((a, b) => b.k.impressions - a.k.impressions || a.i - b.i);
  const top = new Set(others.slice(0, Math.max(0, AI_KEYWORDS_PER_TOPIC - 1)).map((o) => o.k.keywordHash));
  return capped.map((k) => ({ ...k, generators: k.primary || top.has(k.keywordHash) }));
}

// The unique key is (user, project, keyword_hash, module): a keyword shared by several topics has ONE row. A non-done
// write never replaces a done row, and topic_id (the topic that first analysed it) is never reassigned. MySQL applies
// the assignments left to right, so status (which the guard reads) must be assigned LAST.
const KEEP_DONE = "status = 'done' AND VALUES(status) <> 'done'";
export const KEYWORD_UPSERT_SQL = `INSERT INTO studio_keyword_analysis (user_id, project_id, topic_id, keyword, keyword_hash, source, landing_page_url, module, status, result, error, analyzed_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON DUPLICATE KEY UPDATE
    result = IF(${KEEP_DONE}, result, VALUES(result)),
    error = IF(${KEEP_DONE}, error, VALUES(error)),
    analyzed_at = IF(${KEEP_DONE}, analyzed_at, VALUES(analyzed_at)),
    status = IF(${KEEP_DONE}, status, VALUES(status))`;

export async function loadKeywordAnalysis(db, userId, projectId, topicId) {
  const rows = (await db.query('SELECT * FROM studio_keyword_analysis WHERE user_id = ? AND project_id = ? AND topic_id = ?', [userId, projectId, Number(topicId)])) || [];
  return rows.map((r) => ({ ...r, result: parseJson(r.result, null) }));
}

/** Rows for a set of keywords regardless of which topic analysed them (a keyword can belong to several topics). */
export async function loadKeywordAnalysisForKeywords(db, userId, projectId, keywordHashes) {
  const hashes = [...new Set(keywordHashes)];
  if (!hashes.length) return [];
  const rows = (await db.query(`SELECT * FROM studio_keyword_analysis WHERE user_id = ? AND project_id = ? AND keyword_hash IN (${hashes.map(() => '?').join(', ')})`, [userId, projectId, ...hashes])) || [];
  return rows.map((r) => ({ ...r, result: parseJson(r.result, null) }));
}

// An empty result is a property of the input (thin page, nothing to extract), not a transient failure: store it, do not retry.
export const isNoDataError = (message) => /returned no |came back empty|No competitor or own page text/i.test(String(message || ''));

/**
 * Services for the two analysis stages. The ngrams service's optional "unique phrases" step sends the full raw text
 * into an unframed DeepSeek prompt and is unmetered; it is switched off here (the unique_ngrams generator covers the
 * keyword level), so website and competitor page text never reach DeepSeek through these stages.
 */
export function analysisServices(deps = {}) {
  const services = { ...DEFAULT_SERVICES, ...(deps.semanticServices || {}) };
  const ngrams = services.extractContentNgrams;
  return { ...services, extractContentNgrams: (arg) => ngrams({ ...arg, includeUnique: false }) };
}

export async function runKeywordAnalysis(job, ctx) {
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
  if (topic.approval === 'rejected') return { outcome: 'done', message: 'Topic was rejected; skipping website keyword analysis.' };
  const settings = (await (deps.getStudioSettings || getStudioSettings)(userId, projectId, { db })) || {};
  if (settings.stages?.intelligence === false) return { outcome: 'done', message: 'Keyword intelligence is disabled in settings; skipping.' };

  const kwContext = await (deps.getKeywordContext || getKeywordContext)(userId, projectId, { db });
  const gscRows = relevantGsc(kwContext?.context, topic).rows || [];
  const keywords = selectTopicKeywords({ topic, gscRows });
  const existing = new Map((await loadKeywordAnalysisForKeywords(db, userId, projectId, keywords.map((k) => k.keywordHash))).map((r) => [`${r.keyword_hash}:${r.module}`, r]));
  const force = job.payload?.force === true;
  // The AI credential is the active provider's { provider, apiKey, model } (or '' when it has no key); the
  // src/lib services take it as their opaque `apiKey` option so the right provider is called.
  const aiCreds = await resolveCredentialsFromDeps(deps, { id: userId }, env || {});
  const apiKey = aiCreds.apiKey ? aiCreds : '';
  const run = runners(analysisServices(deps));
  let snapshotRows = null;
  const ownCorpus = async (keyword) => {
    snapshotRows ??= await loadSnapshotRows(db, userId, projectId);
    return pickOwnTexts(snapshotRows, { name: keyword, primary_keyword: keyword, secondary_keywords: [] }).join('\n\n').slice(0, TEXT_CAP_TOTAL);
  };

  const store = (k, module, status, result, error) =>
    db.insert(KEYWORD_UPSERT_SQL, [userId, projectId, topicId, k.keyword, k.keywordHash, k.source, k.landingPage, module, status,
      result ? JSON.stringify(result) : null, error ? clean(error, 1000) : null, toSqlUtc(now())]);

  let remaining = 0;
  let awaiting = 0;
  let noText = 0;
  let noData = 0;
  let done = 0;
  const failures = [];
  for (const k of keywords) {
    const modules = [...TEXT_MODULES, ...(k.generators ? GENERATOR_MODULES : [])];
    let corpus = null;
    for (const module of modules) {
      const prev = existing.get(`${k.keywordHash}:${module}`);
      if (!force && prev?.status === 'done') { done += 1; continue; }
      if (clock() - started >= budget) { remaining += 1; continue; }
      if (GENERATOR_MODULES.includes(module) && !apiKey) {
        awaiting += 1;
        if (prev?.status !== 'done') await store(k, module, 'awaiting', null, NO_KEY_MESSAGE);
        continue;
      }
      if (TEXT_MODULES.includes(module)) {
        if (corpus === null) corpus = await ownCorpus(k.keyword);
        if (!corpus) {
          noText += 1;
          if (prev?.status !== 'done') await store(k, module, 'failed', null, NO_OWN_TEXT);
          continue;
        }
      }
      try {
        const result = await withTimeout(run[module]({ corpus: corpus || '', keywords: [k.keyword], topicText: k.keyword, apiKey: apiKey || undefined }), deps.toolTimeoutMs ?? TOOL_TIMEOUT_MS);
        await store(k, module, 'done', result, null);
        done += 1;
      } catch (error) {
        const message = clean(error?.message || 'Module failed.', 500).replace(/sk-[A-Za-z0-9_-]{8,}/g, '[redacted]');
        if (isNoDataError(message)) noData += 1; else failures.push(`${k.keyword}/${module}: ${message}`);
        if (prev?.status !== 'done') await store(k, module, 'failed', null, message);
      }
    }
  }

  if (remaining) {
    const slice = Number(job.payload?.slice || 0) + 1;
    return {
      outcome: 'continue',
      message: `Keyword analysis: ${remaining} module run(s) left, continuing in the next slice.`,
      next: [{ jobType: 'studio.keyword_analysis', stage: 'keyword_analysis', topicId, idempotencyKey: `${jobKey(ctx.runId, 'keyword_analysis', topicId)}:s${slice}`, payload: { slice } }]
    };
  }
  const resultRef = { keywords: keywords.length, done, noOwnText: noText, noData };
  if (awaiting) return { outcome: 'awaiting', message: `${NO_KEY_MESSAGE} (${done} analyses done)`, resultRef };
  if (failures.length) return { outcome: 'retry', message: `Keyword analysis failed (${failures.length}): ${failures.join('; ').slice(0, 600)}` };
  return {
    outcome: 'done',
    message: `Website analysis: ${keywords.length} keyword(s), ${done} module result(s)${noText ? `, ${noText} skipped (no own page text)` : ''}.`,
    resultRef
  };
}

registerHandler('studio.keyword_analysis', runKeywordAnalysis);
