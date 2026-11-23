// Persistence + orchestration for SEO research sessions and NLP analyses.
//
// Idempotency: an analysis is keyed by (session, source type, SHA-1 of the text, analysis type). Re-posting the same
// text returns the stored result and never creates duplicate rows. A row left in 'running'/'failed' (crash, NLP
// service down) is retried in place: its child rows are deleted first, so a retry cannot leave duplicates.
// Failure policy: if the NLP service is unavailable nothing is invented. The analysis row is stored as 'failed'
// with the reason, and the caller gets that status.
import { createHash } from 'node:crypto';
import * as mysql from './mysql.js';
import { ensureSeoIntelTables } from './seo-intel-schema.js';
import { toSqlUtc } from './studio-store.js';

export const defaultDb = {
  query: (sql, params) => mysql.query(sql, params),
  queryOne: (sql, params) => mysql.queryOne(sql, params),
  insert: (sql, params) => mysql.insert(sql, params),
  update: (sql, params) => mysql.update(sql, params),
};

let schemaPromise = null;
export async function ready(db) {
  if (db !== defaultDb) return;
  if (!schemaPromise) {
    schemaPromise = Promise.resolve().then(() => ensureSeoIntelTables(mysql.getPool()));
    schemaPromise.catch(() => { schemaPromise = null; });
  }
  await schemaPromise;
}

export const SOURCE_TYPES = ['target', 'competitor', 'article', 'text'];
export const NGRAM_SECTIONS = { unigrams: 'unigram', bigrams: 'bigram', trigrams: 'trigram' };
const MAX_ROWS_PER_TYPE = 200;
const now = () => toSqlUtc(new Date());
const clip = (v, n) => String(v ?? '').slice(0, n);
export const hashText = (text) => createHash('sha1').update(String(text)).digest('hex');
const json = (v) => (v === undefined ? null : JSON.stringify(v));

export async function createSession(db, { userId, projectId, keyword, url = null, topicId = null, articleId = null, config = {} }) {
  await ready(db);
  const res = await db.insert(
    `INSERT INTO seo_research_sessions (user_id, project_id, topic_id, article_id, target_keyword, target_url, status, config, started_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?, ?)`,
    [userId, projectId, topicId, articleId, clip(keyword, 255), url ? clip(url, 1000) : null, json(config), now(), now()],
  );
  return Number(res.insertId);
}

/** Session row for this user+project only: another user's id is indistinguishable from a missing one. */
export async function getSession(db, { userId, projectId, sessionId }) {
  await ready(db);
  return db.queryOne('SELECT * FROM seo_research_sessions WHERE id = ? AND user_id = ? AND project_id = ? LIMIT 1', [sessionId, userId, projectId]);
}

/** Flatten the python result into seo_ngrams rows: [type, n, phrase, count, percent, position, context]. */
export function ngramRows(result) {
  const rows = [];
  for (const [section, type] of Object.entries(NGRAM_SECTIONS)) {
    for (const g of (result.ngrams?.[section] || []).slice(0, MAX_ROWS_PER_TYPE)) rows.push([type, g.n, g.phrase, g.count, g.percent, g.position ?? null, g.context ?? null]);
  }
  for (const g of (result.uniqueNgrams || []).slice(0, MAX_ROWS_PER_TYPE)) rows.push(['unique', g.n, g.phrase, g.count, g.percent, g.position ?? null, g.context ?? null]);
  for (const g of (result.skipGrams || []).slice(0, MAX_ROWS_PER_TYPE)) rows.push(['skipgram', 2, g.phrase, g.count, g.percent, null, g.context ?? null]);
  return rows;
}

export function entityRows(result) {
  const seen = new Set();
  const rows = [];
  for (const e of (result.entities || []).slice(0, MAX_ROWS_PER_TYPE)) {
    const text = clip(e.entity, 255).trim();
    const norm = text.toLowerCase();
    const key = `${norm}|${e.type}`;
    if (!text || seen.has(key)) continue;
    seen.add(key);
    rows.push([text, norm, clip(e.type || 'Named Entity', 64), Number(e.mentions) || 1, Number(e.salience) || 0, e.confidence === undefined ? null : Number(e.confidence)]);
  }
  return rows;
}

async function insertBatch(db, sql, rows, width) {
  for (let i = 0; i < rows.length; i += 100) {
    const chunk = rows.slice(i, i + 100);
    await db.insert(`${sql} VALUES ${chunk.map(() => `(${new Array(width).fill('?').join(',')})`).join(',')}`, chunk.flat());
  }
}

function summarize(result) {
  return {
    words: result.stats?.words ?? 0,
    sentences: result.stats?.sentences ?? 0,
    unigrams: result.ngrams?.unigrams?.length ?? 0,
    bigrams: result.ngrams?.bigrams?.length ?? 0,
    trigrams: result.ngrams?.trigrams?.length ?? 0,
    uniqueNgrams: result.uniqueNgrams?.length ?? 0,
    skipGrams: result.skipGrams?.length ?? 0,
    entities: result.entities?.length ?? 0,
    questions: result.questions?.length ?? 0,
  };
}

/**
 * Analyse `text` with `nlp(text, {keyword, options, entities})` (the NLP service client) and persist everything.
 * Returns { analysisId, status, reused, summary, error }.
 */
export async function analyzeAndStore(db, { userId, projectId, sessionId, sourceType = 'text', sourceRef = null, text, keyword = null, options = {}, nlp }) {
  await ready(db);
  if (!SOURCE_TYPES.includes(sourceType)) throw Object.assign(new Error('Unknown sourceType'), { status: 400 });
  const body = String(text ?? '').trim();
  if (!body) throw Object.assign(new Error('text is empty'), { status: 400 });
  const hash = hashText(body);
  const analysisType = 'unified';

  let row = await db.queryOne(
    'SELECT id, status, results FROM seo_nlp_analysis WHERE session_id = ? AND source_type = ? AND content_hash = ? AND analysis_type = ? LIMIT 1',
    [sessionId, sourceType, hash, analysisType],
  );
  if (row?.status === 'completed') {
    const stored = typeof row.results === 'string' ? JSON.parse(row.results) : row.results;
    return { analysisId: Number(row.id), status: 'completed', reused: true, summary: summarize(stored || {}) };
  }
  let analysisId;
  if (row) {
    analysisId = Number(row.id);
    await db.update('DELETE FROM seo_ngrams WHERE analysis_id = ?', [analysisId]);
    await db.update('DELETE FROM seo_entities WHERE analysis_id = ?', [analysisId]);
    await db.update("UPDATE seo_nlp_analysis SET status = 'running', error = NULL WHERE id = ?", [analysisId]);
  } else {
    const res = await db.insert(
      `INSERT INTO seo_nlp_analysis (session_id, user_id, project_id, source_type, source_ref, content_hash, word_count, library, analysis_type, config, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'spacy+nltk+transformers', ?, ?, 'running', ?)`,
      [sessionId, userId, projectId, sourceType, sourceRef ? clip(sourceRef, 500) : null, hash, body.split(/\s+/).length, analysisType, json(options), now()],
    );
    analysisId = Number(res.insertId);
  }

  try {
    const result = await nlp(body, { keyword, options, entities: true });
    if (!result || typeof result !== 'object') throw new Error('NLP service unavailable');
    await insertBatch(db, 'INSERT INTO seo_ngrams (session_id, analysis_id, ngram_type, n_size, phrase, frequency, percentage, position_char, context)',
      ngramRows(result).map(([t, n, p, c, pct, pos, ctx]) => [sessionId, analysisId, t, n, clip(p, 255), c, pct, pos, ctx ? clip(ctx, 500) : null]), 9);
    await insertBatch(db, 'INSERT INTO seo_entities (session_id, analysis_id, entity_text, normalized_entity, category, frequency, importance, confidence)',
      entityRows(result).map((r) => [sessionId, analysisId, ...r]), 8);
    const libs = result.libraries || {};
    await db.update(
      "UPDATE seo_nlp_analysis SET status = 'completed', results = ?, model = ?, model_version = ?, config = ?, duration_ms = ?, error = NULL WHERE id = ?",
      [JSON.stringify(result), clip([libs.spacy_model, libs.transformers_model].filter(Boolean).join(' + ') || null, 255),
        clip(`spacy ${libs.spacy ?? '?'}; nltk ${libs.nltk ?? '?'}`, 255), JSON.stringify(result.config || options), result.ms ?? null, analysisId],
    );
    return { analysisId, status: 'completed', reused: false, summary: summarize(result) };
  } catch (error) {
    const message = clip(error?.message || 'analysis failed', 500);
    await db.update("UPDATE seo_nlp_analysis SET status = 'failed', error = ? WHERE id = ?", [message, analysisId]);
    return { analysisId, status: 'failed', reused: false, error: message };
  }
}

/** Mark the session completed (or failed when no analysis completed) with a roll-up summary. */
export async function finishSession(db, sessionId) {
  const rows = await db.query('SELECT status FROM seo_nlp_analysis WHERE session_id = ?', [sessionId]);
  const done = rows.filter((r) => r.status === 'completed').length;
  const status = rows.length && done === rows.length ? 'completed' : done ? 'partial' : 'failed';
  await db.update('UPDATE seo_research_sessions SET status = ?, summary = ?, completed_at = ? WHERE id = ?',
    [status, JSON.stringify({ analyses: rows.length, completed: done }), now(), sessionId]);
  return status;
}

export async function listAnalyses(db, { userId, projectId, sessionId }) {
  await ready(db);
  return db.query(
    'SELECT id, source_type, source_ref, word_count, model, model_version, status, error, duration_ms, created_at FROM seo_nlp_analysis WHERE session_id = ? AND user_id = ? AND project_id = ? ORDER BY id',
    [sessionId, userId, projectId],
  );
}

const NGRAM_TYPES = new Set(['unigram', 'bigram', 'trigram', 'unique', 'skipgram']);
export async function listNgrams(db, { sessionId, analysisId = null, type = null, limit = 100, offset = 0 }) {
  await ready(db);
  const where = ['session_id = ?']; const params = [sessionId];
  if (analysisId) { where.push('analysis_id = ?'); params.push(analysisId); }
  if (type && NGRAM_TYPES.has(type)) { where.push('ngram_type = ?'); params.push(type); }
  const lim = Math.min(Math.max(Number(limit) || 100, 1), 200);
  const off = Math.max(Number(offset) || 0, 0);
  return db.query(
    `SELECT analysis_id, ngram_type, n_size, phrase, frequency, percentage, position_char, context FROM seo_ngrams WHERE ${where.join(' AND ')} ORDER BY frequency DESC, id LIMIT ${lim} OFFSET ${off}`,
    params,
  );
}

export async function listEntities(db, { sessionId, analysisId = null, limit = 100, offset = 0 }) {
  await ready(db);
  const where = ['session_id = ?']; const params = [sessionId];
  if (analysisId) { where.push('analysis_id = ?'); params.push(analysisId); }
  const lim = Math.min(Math.max(Number(limit) || 100, 1), 200);
  const off = Math.max(Number(offset) || 0, 0);
  return db.query(
    `SELECT analysis_id, entity_text, normalized_entity, category, frequency, importance, confidence FROM seo_entities WHERE ${where.join(' AND ')} ORDER BY frequency DESC, id LIMIT ${lim} OFFSET ${off}`,
    params,
  );
}

export async function getAnalysisResults(db, { userId, projectId, analysisId }) {
  await ready(db);
  const row = await db.queryOne('SELECT id, session_id, source_type, source_ref, status, results FROM seo_nlp_analysis WHERE id = ? AND user_id = ? AND project_id = ? LIMIT 1', [analysisId, userId, projectId]);
  if (!row) return null;
  return { ...row, results: typeof row.results === 'string' ? JSON.parse(row.results) : row.results };
}
