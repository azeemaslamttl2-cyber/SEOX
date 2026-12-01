// Content Writer research: real NLP over the competitor pages (and nothing else), stored per article.
//
// Pipeline:  competitor pages -> Python NLP service (spaCy + NLTK + Hugging Face BERT, nlp-service/) -> seo_* tables
//            -> aggregateWriterResults() -> the five Writer steps (Entities, N-Grams, NLP Keywords, Skip-Grams,
//            Auto-Suggest) -> Mega Prompt.
//
// What is and is not NLP here:
//   - Entities come from spaCy NER merged with the BERT token classifier (the service reports which engine ran).
//   - N-grams and skip-grams are counted by NLTK; noun phrases, lemmas and POS tags come from spaCy.
//   - Every frequency and coverage figure is a real count over the fetched text. Relevance is a transparent formula
//     (see relevanceScore), not a model output, and is labelled "calculated".
//   - Auto-suggest candidates come from competitor phrases/questions and from live Google Autocomplete. Search volume
//     and keyword difficulty are never produced here: there is no data source for them in this pipeline, so they stay null.
//   - If the NLP service is unavailable nothing is invented: the run is stored as failed with the reason.
//
// Persistence reuses the SEO Intelligence tables (seo_research_sessions / seo_nlp_analysis / seo_ngrams / seo_entities):
// one session per extraction run (= one version), analyses keyed by content hash so unchanged pages are never re-analysed.

import { createHash } from 'node:crypto';
import { analyzeViaNlp } from './nlp-client.js';
import * as store from './seo-intel-store.js';
import { googleFetch } from './google-fetch.js';

export const WRITER_NLP_OPTIONS = Object.freeze({ top: 120, ngram_sizes: [1, 2, 3, 4], min_count: 1, skip_distance: 2 });
export const MAX_SOURCES = 8;
export const SOURCE_CHARS = 30000;
export const STALE_RUN_MS = 15 * 60 * 1000;
export const ORIGIN = 'content-writer';

const clean = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const parse = (v) => { if (v && typeof v === 'object') return v; try { return JSON.parse(v); } catch { return null; } };
const sha1 = (text) => createHash('sha1').update(String(text)).digest('hex');
const words = (s) => String(s).toLowerCase().match(/[a-z0-9][a-z0-9'-]*/g) || [];

// ---------------------------------------------------------------- relevance (calculated, not predicted)

/**
 * 0-100. Weighs how many of the analysed pages contain the term (55%), how often it occurs relative to the most frequent
 * term of its kind (35%), and whether it shares a word with the article's topic (10%).
 */
export function relevanceScore({ pages, totalPages, frequency, maxFrequency, topical = false }) {
  const coverage = totalPages ? Math.min(1, pages / totalPages) : 0;
  const strength = maxFrequency ? Math.min(1, frequency / maxFrequency) : 0;
  return Math.round(100 * (0.55 * coverage + 0.35 * strength + 0.1 * (topical ? 1 : 0)));
}

function contextOf(text, needle, max = 240) {
  if (!text || !needle) return null;
  const i = text.toLowerCase().indexOf(String(needle).toLowerCase());
  if (i < 0) return null;
  const previous = text.lastIndexOf('. ', i);
  const start = Math.max(previous < 0 ? 0 : previous + 2, i - 160);
  let end = text.indexOf('. ', i);
  end = end < 0 ? Math.min(text.length, i + max) : Math.min(end + 1, start + max);
  return clean(text.slice(start, end), max) || null;
}

// ---------------------------------------------------------------- pure aggregation

const NGRAM_SECTIONS = [['unigrams', 'Unigram', 1], ['bigrams', 'Bigram', 2], ['trigrams', 'Trigram', 3], ['4grams', '4-gram', 4]];
const LIMITS = { entities: 150, ngrams: 80, keywords: 80, skipGrams: 60, suggestions: 60 };
const byRelevance = (a, b) => b.relevance - a.relevance || b.frequency - a.frequency || a.phrase?.localeCompare?.(b.phrase) || 0;

/**
 * analyses: [{ ref, results }] - one per analysed competitor page, `results` being the NLP service's /analyze result.
 * texts: optional { ref: text } used only to attach a context sentence to entities and keywords.
 */
export function aggregateWriterResults(analyses, { keyword = '', texts = {} } = {}) {
  const usable = (analyses || []).filter((a) => a?.results && typeof a.results === 'object');
  const total = usable.length;
  const topicTokens = new Set(words(keyword).filter((w) => w.length > 2));
  const topical = (phrase) => words(phrase).some((w) => topicTokens.has(w));

  // ---- entities
  const entityMap = new Map();
  for (const a of usable) {
    const seen = new Set();
    const method = a.results.entityEngine === 'hybrid' ? 'spaCy + Hugging Face BERT' : 'spaCy';
    for (const e of a.results.entities || []) {
      const name = clean(e.entity, 120);
      if (!name) continue;
      const key = name.toLowerCase();
      const row = entityMap.get(key) || { entity: name, type: String(e.type || 'Named Entity'), frequency: 0, pages: 0, sources: [], confidence: null, method: new Set() };
      row.frequency += Number(e.mentions) || 1;
      if (!seen.has(key)) { seen.add(key); row.pages += 1; row.sources.push(a.ref); }
      if (e.confidence !== undefined && (row.confidence === null || e.confidence > row.confidence)) row.confidence = Number(e.confidence);
      row.method.add(method);
      entityMap.set(key, row);
    }
  }
  const entMax = Math.max(1, ...[...entityMap.values()].map((r) => r.frequency));
  const entities = [...entityMap.values()].map((r) => ({
    entity: r.entity, type: r.type, frequency: r.frequency, pages: r.pages, coverage: total ? Math.round((100 * r.pages) / total) : 0,
    sources: r.sources.slice(0, 5), confidence: r.confidence, method: [...r.method].join(' + '),
    context: contextOf(texts[r.sources[0]], r.entity),
    relevance: relevanceScore({ pages: r.pages, totalPages: total, frequency: r.frequency, maxFrequency: entMax, topical: topical(r.entity) }),
  })).sort((a, b) => b.relevance - a.relevance || b.frequency - a.frequency || a.entity.localeCompare(b.entity)).slice(0, LIMITS.entities);

  // ---- n-grams (NLTK)
  const ngramMap = new Map();
  for (const a of usable) {
    const seen = new Set();
    for (const [section, label, n] of NGRAM_SECTIONS) {
      for (const g of a.results.ngrams?.[section] || []) {
        const key = `${n}|${g.phrase}`;
        const row = ngramMap.get(key) || { phrase: g.phrase, type: label, n, frequency: 0, pages: 0, sources: [], context: g.context || null };
        row.frequency += Number(g.count) || 0;
        if (!seen.has(key)) { seen.add(key); row.pages += 1; row.sources.push(a.ref); }
        ngramMap.set(key, row);
      }
    }
  }
  const ngMax = {};
  for (const r of ngramMap.values()) ngMax[r.n] = Math.max(ngMax[r.n] || 1, r.frequency);
  const ngramsAll = [...ngramMap.values()].map((r) => ({
    phrase: r.phrase, type: r.type, n: r.n, frequency: r.frequency, pages: r.pages, coverage: total ? Math.round((100 * r.pages) / total) : 0,
    sources: r.sources.slice(0, 5), context: r.context,
    relevance: relevanceScore({ pages: r.pages, totalPages: total, frequency: r.frequency, maxFrequency: ngMax[r.n], topical: topical(r.phrase) }),
  }));
  // A repeated word or a phrase seen on one page only once is noise; keep multi-word phrases that recur or span pages.
  const worthKeeping = (r) => r.frequency >= 2 || r.pages >= 2;
  const ngrams = [];
  for (const [, label] of NGRAM_SECTIONS) {
    ngrams.push(...ngramsAll.filter((r) => r.type === label && worthKeeping(r)).sort(byRelevance).slice(0, LIMITS.ngrams));
  }

  // ---- NLP keywords (spaCy noun phrases + lemmas with POS, ranked with the same transparent score)
  const kwMap = new Map();
  const addKeyword = (term, pos, count, ref, source) => {
    const text = clean(term, 100).toLowerCase();
    if (text.length < 3 || /^[\d\s.,-]+$/.test(text) || !/[a-z]/.test(text)) return;
    const row = kwMap.get(text) || { keyword: text, pos, frequency: 0, pages: new Set(), source };
    row.frequency += Number(count) || 0;
    row.pages.add(ref);
    if (source === 'spaCy noun phrase') { row.pos = pos; row.source = source; } // a phrase label beats a bare lemma tag
    kwMap.set(text, row);
  };
  for (const a of usable) {
    for (const p of a.results.nounPhrases || []) addKeyword(p.phrase, 'NOUN PHRASE', p.count, a.ref, 'spaCy noun phrase');
    for (const l of a.results.lemmas || []) addKeyword(l.lemma, l.pos || 'TERM', l.count, a.ref, 'spaCy lemma');
  }
  const kwMax = Math.max(1, ...[...kwMap.values()].map((r) => r.frequency));
  const keywords = [...kwMap.values()].map((r) => ({
    keyword: r.keyword, pos: r.pos, frequency: r.frequency, pages: r.pages.size, coverage: total ? Math.round((100 * r.pages.size) / total) : 0,
    source: r.source, context: contextOf(texts[[...r.pages][0]], r.keyword),
    relevance: relevanceScore({ pages: r.pages.size, totalPages: total, frequency: r.frequency, maxFrequency: kwMax, topical: topical(r.keyword) }),
  })).filter((r) => r.frequency >= 2 || r.pages >= 2).sort((a, b) => b.relevance - a.relevance || b.frequency - a.frequency || a.keyword.localeCompare(b.keyword)).slice(0, LIMITS.keywords);

  // ---- skip-grams (NLTK): thresholded so long sentences do not flood the list
  const skipMap = new Map();
  for (const a of usable) {
    const seen = new Set();
    for (const s of a.results.skipGrams || []) {
      const row = skipMap.get(s.phrase) || { phrase: s.phrase, frequency: 0, pages: 0, sources: [], context: s.context || null };
      row.frequency += Number(s.count) || 0;
      if (!seen.has(s.phrase)) { seen.add(s.phrase); row.pages += 1; row.sources.push(a.ref); }
      skipMap.set(s.phrase, row);
    }
  }
  const skMax = Math.max(1, ...[...skipMap.values()].map((r) => r.frequency));
  const skipDistance = Number(usable[0]?.results.config?.skipDistance) || WRITER_NLP_OPTIONS.skip_distance;
  const skipGrams = [...skipMap.values()].filter((r) => r.frequency >= 2 || r.pages >= 2).map((r) => ({
    phrase: r.phrase, frequency: r.frequency, pages: r.pages, coverage: total ? Math.round((100 * r.pages) / total) : 0,
    sources: r.sources.slice(0, 5), context: r.context, skipDistance,
    relevance: relevanceScore({ pages: r.pages, totalPages: total, frequency: r.frequency, maxFrequency: skMax, topical: topical(r.phrase.replace(/\s*…\s*/g, ' ')) }),
  })).sort(byRelevance).slice(0, LIMITS.skipGrams);

  // ---- questions found in the competitor text (real sentences ending in "?")
  const questionMap = new Map();
  for (const a of usable) for (const q of a.results.questions || []) {
    const text = clean(q, 200);
    if (!text) continue;
    const row = questionMap.get(text.toLowerCase()) || { question: text, pages: 0 };
    row.pages += 1;
    questionMap.set(text.toLowerCase(), row);
  }
  const questions = [...questionMap.values()].sort((a, b) => b.pages - a.pages).slice(0, 25);

  // ---- auto-suggest candidates derived from the extraction (live Google suggestions are merged in by the caller)
  const candidates = new Map();
  const addCandidate = (keywordText, source, type, extra) => {
    const key = keywordText.toLowerCase();
    if (!candidates.has(key)) candidates.set(key, { keyword: keywordText, source, type, ...extra, searchVolume: null, keywordDifficulty: null });
  };
  for (const q of questions.slice(0, 12)) addCandidate(q.question.replace(/\?+$/, '').toLowerCase(), 'competitor question', 'question', { frequency: q.pages, pages: q.pages, relevance: relevanceScore({ pages: q.pages, totalPages: total, frequency: q.pages, maxFrequency: 1, topical: topical(q.question) }) });
  for (const r of ngrams.filter((g) => g.n >= 2 && g.n <= 4 && (topical(g.phrase) || g.coverage >= 50)).slice(0, 40)) {
    addCandidate(r.phrase, 'competitor n-gram', `${r.type.toLowerCase()} phrase`, { frequency: r.frequency, pages: r.pages, relevance: r.relevance });
  }
  for (const r of keywords.filter((k) => k.pos === 'NOUN PHRASE' && k.keyword.includes(' ')).slice(0, 25)) {
    addCandidate(r.keyword, 'spaCy noun phrase', 'noun phrase', { frequency: r.frequency, pages: r.pages, relevance: r.relevance });
  }
  const suggestions = [...candidates.values()].map((c) => ({ ...c, coverage: total ? Math.round((100 * (c.pages || 0)) / total) : 0 }))
    .sort((a, b) => b.relevance - a.relevance || b.frequency - a.frequency).slice(0, LIMITS.suggestions);

  const first = usable[0]?.results || {};
  return {
    meta: {
      keyword: clean(keyword, 255), pagesAnalysed: total,
      libraries: { spacy: first.libraries?.spacy ?? null, nltk: first.libraries?.nltk ?? null, spacyModel: first.libraries?.spacy_model ?? null, transformersModel: first.libraries?.transformers_model ?? null },
      entityEngine: first.entityEngine ?? null,
      intent: first.intent ? { label: first.intent.label, method: first.intent.method } : null,
      relevance: 'Calculated: 55% pages containing the term, 35% frequency vs the most frequent term of its kind, 10% topical overlap.',
      metrics: 'Search volume and keyword difficulty are not produced by NLP and are left empty unless a keyword-data provider supplies them.',
    },
    entities, ngrams, keywords, skipGrams, suggestions, questions,
  };
}

// ---------------------------------------------------------------- Google Autocomplete (real suggestions, best effort)

const AUTOSUGGEST_PREFIXES = (k) => [k, `what ${k}`, `how ${k}`, `why ${k}`, `best ${k}`, `${k} vs`, `${k} for`];

export async function fetchGoogleSuggestions(keyword, { hl = 'en', gl = 'US', fetchImpl = null, timeoutMs = 6000 } = {}) {
  const seed = clean(keyword, 120);
  if (!seed) return [];
  const doFetch = fetchImpl || ((url, init) => googleFetch(url, init, { timeoutMs, retries: 0, label: 'Google Autocomplete' }));
  const out = new Map();
  for (const q of AUTOSUGGEST_PREFIXES(seed)) {
    try {
      const params = new URLSearchParams({ q, hl, gl, client: 'chrome', xhr: 't' });
      const response = await doFetch(`https://www.google.com/complete/search?${params}`, {
        headers: { Accept: 'application/json, text/javascript, */*; q=0.01', 'Accept-Language': `${hl},en;q=0.8` },
      });
      if (!response.ok) continue;
      const data = JSON.parse(await response.text());
      for (const item of Array.isArray(data?.[1]) ? data[1] : []) {
        const text = clean(typeof item === 'string' ? item : item?.[0], 120);
        if (text && !out.has(text.toLowerCase())) out.set(text.toLowerCase(), { keyword: text, source: 'Google Autocomplete', type: 'autocomplete', query: q });
      }
    } catch { /* one prefix failing must not stop the others */ }
  }
  return [...out.values()];
}

function mergeGoogleSuggestions(aggregate, google) {
  const have = new Set(aggregate.suggestions.map((s) => s.keyword.toLowerCase()));
  const topicalOf = (text) => words(text).some((w) => words(aggregate.meta.keyword).includes(w));
  const added = google.filter((g) => !have.has(g.keyword.toLowerCase())).slice(0, 40).map((g) => ({
    keyword: g.keyword, source: g.source, type: g.type, frequency: null, pages: null, coverage: null,
    relevance: topicalOf(g.keyword) ? 60 : 40, // live suggestions for the topic itself: a flat, labelled score
    searchVolume: null, keywordDifficulty: null,
  }));
  aggregate.suggestions = [...aggregate.suggestions, ...added].sort((a, b) => b.relevance - a.relevance).slice(0, LIMITS.suggestions + 40);
  aggregate.meta.googleSuggestions = google.length;
  return aggregate;
}

// ---------------------------------------------------------------- orchestration

const sourceKey = (keyword, sources) => sha1(JSON.stringify([clean(keyword, 255).toLowerCase(), sources.map((s) => sha1(s.text)).sort()]));

/** Validate + normalise the sources a caller sends. Throws {status:400} on bad input. */
export function normaliseSources(raw) {
  if (!Array.isArray(raw) || !raw.length) throw Object.assign(new Error('sources must be a non-empty array of { url, text }'), { status: 400 });
  const out = [];
  const seen = new Set();
  for (const item of raw.slice(0, MAX_SOURCES)) {
    const text = clean(item?.text, SOURCE_CHARS);
    if (text.length < 80) continue;
    const ref = clean(item?.url || `source-${out.length + 1}`, 500);
    if (seen.has(sha1(text))) continue;
    seen.add(sha1(text));
    out.push({ ref, text });
  }
  if (!out.length) throw Object.assign(new Error('No usable text (each source needs at least 80 characters).'), { status: 400 });
  return out;
}

const sessionView = (row) => {
  if (!row) return null;
  const summary = parse(row.summary) || {};
  const config = parse(row.config) || {};
  const started = row.started_at ? new Date(`${String(row.started_at).replace(' ', 'T')}Z`).getTime() : null;
  const stale = row.status === 'running' && started && Date.now() - started > STALE_RUN_MS;
  return {
    sessionId: Number(row.id), version: Number(config.version) || 1, keyword: row.target_keyword,
    status: stale ? 'needs_refresh' : row.status === 'running' ? 'processing' : row.status,
    progress: summary.progress || null, error: row.error || summary.error || null,
    startedAt: row.started_at || null, completedAt: row.completed_at || null, sources: config.sources || [],
    results: summary.aggregate || null,
  };
};

/** Latest run (and a short history) for one article. Nothing here reads another user's or project's rows. */
export async function getWriterResults(db, { userId, projectId, articleId, history = false }) {
  await store.ready(db);
  const rows = await db.query(
    `SELECT id, status, target_keyword, config, summary, error, started_at, completed_at FROM seo_research_sessions
     WHERE user_id = ? AND project_id = ? AND article_id = ? AND topic_id IS NULL ORDER BY id DESC LIMIT 20`,
    [userId, projectId, clean(articleId, 64)],
  );
  if (!rows?.length) return { status: 'not_started', results: null, history: [] };
  const latest = sessionView(rows[0]);
  return {
    ...latest,
    history: history ? rows.map((r) => { const v = sessionView(r); return { sessionId: v.sessionId, version: v.version, keyword: v.keyword, status: v.status, startedAt: v.startedAt, completedAt: v.completedAt, sources: v.sources.length }; }) : undefined,
  };
}

/**
 * Starts (or reuses) an extraction. Returns immediately; the heavy work continues in the background and the caller polls
 * getWriterResults(). Same keyword + same page contents as the latest finished/running run returns that run unless force.
 */
// One start at a time per article: two requests arriving together must not create two jobs for the same content.
const starting = new Map();

export function startWriterExtraction(db, args) {
  const lock = JSON.stringify([args.userId, args.projectId, args.articleId]);
  const next = (starting.get(lock) || Promise.resolve()).catch(() => {}).then(() => startOne(db, args));
  starting.set(lock, next);
  next.finally(() => { if (starting.get(lock) === next) starting.delete(lock); }).catch(() => {});
  return next;
}

async function startOne(db, { userId, projectId, articleId, keyword, sources, force = false, env = process.env, deps = {} }) {
  await store.ready(db);
  const list = normaliseSources(sources);
  const kw = clean(keyword, 255);
  if (!kw) throw Object.assign(new Error('keyword is required'), { status: 400 });
  const article = clean(articleId, 64);
  if (!article) throw Object.assign(new Error('articleId is required'), { status: 400 });
  const key = sourceKey(kw, list);

  const rows = await db.query(
    `SELECT id, status, target_keyword, config, summary, error, started_at, completed_at FROM seo_research_sessions
     WHERE user_id = ? AND project_id = ? AND article_id = ? AND topic_id IS NULL ORDER BY id DESC LIMIT 20`, [userId, projectId, article]);
  const latest = rows?.[0] ? sessionView(rows[0]) : null;
  if (!force && latest && (parse(rows[0].config) || {}).sourceKey === key && ['processing', 'completed', 'partial'].includes(latest.status)) {
    return { ...latest, reused: true };
  }

  const version = (rows?.length ? Math.max(...rows.map((r) => Number((parse(r.config) || {}).version) || 0)) : 0) + 1;
  const sessionId = await store.createSession(db, {
    userId, projectId, keyword: kw, articleId: article,
    config: { origin: ORIGIN, version, sourceKey: key, sources: list.map((s) => s.ref), options: WRITER_NLP_OPTIONS },
  });

  const job = runExtraction(db, { userId, projectId, sessionId, keyword: kw, sources: list, env, deps });
  if (deps.awaitJob) await job; else job.catch(() => {}); // runExtraction never throws; this guards the unexpected
  return { sessionId, version, status: 'processing', keyword: kw, reused: false, progress: { done: 0, total: list.length } };
}

async function setProgress(db, sessionId, patch) {
  await db.update('UPDATE seo_research_sessions SET summary = ? WHERE id = ?', [JSON.stringify(patch), sessionId]);
}

async function runExtraction(db, { userId, projectId, sessionId, keyword, sources, env, deps }) {
  const texts = Object.fromEntries(sources.map((s) => [s.ref, s.text]));
  const call = deps.nlp || ((text, o) => analyzeViaNlp(text, { ...o, env, timeoutMs: 120000 }));
  // Cross-run cache: the same page text analysed earlier (any article of this user) is not sent to the service again.
  const cached = async (text, o) => {
    const hash = store.hashText(text);
    const hit = await db.queryOne(
      "SELECT results FROM seo_nlp_analysis WHERE user_id = ? AND content_hash = ? AND status = 'completed' AND analysis_type = 'unified' ORDER BY id DESC LIMIT 1", [userId, hash]);
    const stored = hit && parse(hit.results);
    return stored && stored.stats && stored.ngrams && (stored.config?.ngramSizes || []).includes(4) ? stored : call(text, o);
  };
  try {
    let done = 0;
    const failures = [];
    await setProgress(db, sessionId, { progress: { done, total: sources.length } });
    for (const s of sources) {
      const r = await store.analyzeAndStore(db, { userId, projectId, sessionId, sourceType: 'competitor', sourceRef: s.ref, text: s.text, keyword, options: { ...WRITER_NLP_OPTIONS }, nlp: cached });
      done += 1;
      if (r.status !== 'completed') failures.push({ source: s.ref, error: r.error || 'analysis failed' });
      await setProgress(db, sessionId, { progress: { done, total: sources.length } });
      if (r.status !== 'completed' && /unavailable/i.test(r.error || '')) break; // service down: do not wait on every page
    }

    const rows = await db.query("SELECT source_ref, results FROM seo_nlp_analysis WHERE session_id = ? AND user_id = ? AND status = 'completed' ORDER BY id", [sessionId, userId]);
    const analyses = (rows || []).map((r) => ({ ref: r.source_ref, results: parse(r.results) }));
    if (!analyses.length) {
      const reason = failures[0]?.error || 'The NLP service returned no results.';
      await db.update("UPDATE seo_research_sessions SET status = 'failed', error = ?, summary = ?, completed_at = ? WHERE id = ?",
        [clean(reason, 500), JSON.stringify({ progress: { done, total: sources.length }, failures }), toSql(), sessionId]);
      return;
    }
    const aggregate = aggregateWriterResults(analyses, { keyword, texts });
    try { mergeGoogleSuggestions(aggregate, await (deps.autosuggest || fetchGoogleSuggestions)(keyword)); } catch { aggregate.meta.googleSuggestions = 0; }
    const status = analyses.length === sources.length ? 'completed' : 'partial';
    await db.update('UPDATE seo_research_sessions SET status = ?, summary = ?, error = ?, completed_at = ? WHERE id = ?',
      [status, JSON.stringify({ progress: { done: sources.length, total: sources.length }, failures, aggregate }), failures.length ? clean(`${failures.length} page(s) could not be analysed`, 500) : null, toSql(), sessionId]);
  } catch (error) {
    try {
      await db.update("UPDATE seo_research_sessions SET status = 'failed', error = ?, completed_at = ? WHERE id = ?", [clean(error?.message || 'extraction failed', 500), toSql(), sessionId]);
    } catch { /* nothing more can be done */ }
  }
}

const toSql = () => new Date().toISOString().slice(0, 19).replace('T', ' ');

// ---------------------------------------------------------------- optimisation: what the article is still missing

const norm = (s) => ` ${words(s).join(' ')} `;

/**
 * Compares the article text with the stored extraction: which important entities, keywords and phrases it does not
 * mention yet. Pure string matching on normalised words, so every "missing" item is genuinely absent from the text.
 */
export function computeCoverage(results, articleText, { limit = 15, minRelevance = 30 } = {}) {
  if (!results) return null;
  const text = norm(articleText);
  const present = (term) => text.includes(norm(term));
  const split = (rows, key) => {
    const important = (rows || []).filter((r) => r.relevance >= minRelevance);
    const covered = important.filter((r) => present(r[key]));
    return { total: important.length, covered: covered.length, percent: important.length ? Math.round((100 * covered.length) / important.length) : null,
      missing: important.filter((r) => !present(r[key])).slice(0, limit).map((r) => ({ term: r[key], type: r.type || r.pos || null, relevance: r.relevance, pages: r.pages })) };
  };
  return {
    words: words(articleText).length,
    entities: split(results.entities, 'entity'),
    keywords: split(results.keywords, 'keyword'),
    ngrams: split((results.ngrams || []).filter((g) => g.n >= 2), 'phrase'),
  };
}
