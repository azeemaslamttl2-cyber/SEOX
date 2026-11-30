/**
 * Stage "keyword_sources" (one job per topic): enriches the topic's keyword set from two more sources BEFORE any
 * writing starts, then finalizes one deduplicated collection that the prompt (and so the article) is built from.
 *
 *   1. existing keywords      Search Console rows relevant to the topic ('project') + the topic's own keywords ('topic')
 *   2. Ubersuggest            the app's Ubersuggest method: modifier expansions (questions / prepositions / comparisons)
 *   3. Google Autocomplete    the seed, the first secondary keywords and an A-Z expansion
 *   4. combine + 5. dedupe    order-insensitive, lightly stemmed key; every original string and its source data is kept
 *   6. finalize               studio_topic_keywords + a 'finalized' marker row (the gate in studio-keyword-gate.js)
 *   7. hand over              the prompt job is enqueued only once the collection is final
 *
 * Both fetched sources go through the app's existing /api/autocomplete handler (no new integration). A source that
 * cannot be reached degrades gracefully: it is recorded as 'unavailable' with the reason and the collection is still
 * finalized from the other sources, so a flaky third party can never stall the pipeline. Raw suggestions are stored
 * per source with a freshness stamp and reused (7 days), so slices, retries and re-runs never repeat requests.
 */
import { toSqlUtc, isoFromSql } from './studio-store.js';
import { registerHandler, HANDLERS } from './studio-jobs.js';
import { jobKey } from './studio-workflow.js';
import { loadTopic } from './studio-competitors.js';
import { getStudioSettings } from './studio-settings.js';
import { getKeywordContext } from './studio-keywords.js';
import { getProfile } from './studio-profile.js';
import { relevantGsc, promptBlockReason } from './studio-prompts.js';
import { keywordTokens } from './studio-topics.js';
import { FINALIZED_SOURCE } from './studio-keyword-gate.js';
import { onRequest as autocompleteOnRequest } from '../api/autocomplete.js';
import { UBERSUGGEST_CATEGORIES, AUTOCOMPLETE_REGIONS, ALPHABET } from '../../src/lib/keywordTools.js';

export const SOURCES = Object.freeze(['project', 'topic', 'ubersuggest', 'autocomplete']); // priority order
export const FETCHED_SOURCES = Object.freeze(['ubersuggest', 'autocomplete']);
export const SOURCE_LABELS = Object.freeze({ project: 'Search Console', topic: 'Topic', ubersuggest: 'Ubersuggest', autocomplete: 'Google Autocomplete' });
export const SOURCE_TTL_MS = 7 * 24 * 3600 * 1000;
export const SLICE_BUDGET_MS = 60000;
export const REQUEST_TIMEOUT_MS = 8000;
export const CONCURRENCY = 3;
export const BATCH_PAUSE_MS = 120;
export const MAX_SUGGESTIONS_PER_SOURCE = 300;
export const MAX_KEYWORDS_PER_TOPIC = 400;
export const MAX_WORDS = 12;
export const PROJECT_KEYWORDS_PER_TOPIC = 30;
export const SECONDARY_SEEDS = 2;
export const FAILURE_COOLDOWN_MS = 10 * 60 * 1000; // a source that just failed is not hit again by the next slice / retry

const permanent = (message) => Object.assign(new Error(message), { retryable: false });
const clean = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const parseJson = (v, fallback) => {
  if (v && typeof v === 'object') return v;
  try { return JSON.parse(v) ?? fallback; } catch { return fallback; }
};
const asList = (v) => (Array.isArray(v) ? v : parseJson(v, []));

// ---------------------------------------------------------------- pure helpers

/** Order-insensitive, lightly stemmed key: "solar panel price" and "Solar panels price!" collide; "how to X" and "X" do not. */
export const keywordKey = (keyword) => keywordTokens(keyword).sort().join(' ').slice(0, 190);

/** The autocomplete region for the project: matches the Studio geo / profile geo text, defaults to the first (US) like the tools. */
const REGION_ALIASES = [[/\b(uk|u\.k\.|britain|england|scotland|wales)\b/, 'GB'], [/\b(usa|u\.s\.a?\.?|america)\b/, 'US']];
export function regionFor(geoText) {
  const g = String(geoText || '').toLowerCase();
  if (g) {
    for (const r of AUTOCOMPLETE_REGIONS) {
      if (g.includes(r.name.toLowerCase()) || new RegExp(`\\b${r.gl.toLowerCase()}\\b`).test(g)) return r;
    }
    for (const [pattern, gl] of REGION_ALIASES) if (pattern.test(g)) return AUTOCOMPLETE_REGIONS.find((r) => r.gl === gl) || AUTOCOMPLETE_REGIONS[0];
  }
  return AUTOCOMPLETE_REGIONS[0];
}

/** Ubersuggest method: modifier expansions of the seed, grouped by category (same definitions as the Ubersuggest tool). */
export function ubersuggestQueries(seed) {
  const out = [];
  for (const [category, def] of Object.entries(UBERSUGGEST_CATEGORIES)) {
    for (const modifier of def.modifiers) {
      out.push({ category, modifier, query: def.buildQuery(seed, modifier) });
      for (const sub of def.subModifiers?.[modifier] || []) out.push({ category, modifier: sub, query: def.buildQuery(seed, sub) });
    }
  }
  return out;
}

/** Google Autocomplete method: the seed, the first secondary keywords, and the A-Z expansion of the seed. */
export function autocompleteQueries(seed, secondary = []) {
  const out = [{ query: seed, kind: 'seed' }];
  const seen = new Set([keywordKey(seed)]);
  for (const s of secondary) {
    const q = clean(s, 190);
    if (!q || seen.has(keywordKey(q)) || out.length > SECONDARY_SEEDS) continue;
    seen.add(keywordKey(q));
    out.push({ query: q, kind: 'secondary' });
  }
  for (const letter of ALPHABET) out.push({ query: `${seed} ${letter}`, kind: 'letter' });
  return out;
}

/** Google's suggest response: [query, [suggestions...]] (entries may be arrays). Anything else yields []. */
export function parseSuggestions(value) {
  const data = Array.isArray(value) ? value : null;
  if (!data || !Array.isArray(data[1])) return [];
  return data[1].map((item) => (typeof item === 'string' ? item : Array.isArray(item) && typeof item[0] === 'string' ? item[0] : '')).filter(Boolean);
}

/**
 * Combine the groups in priority order and remove duplicates. Pure.
 * groups: [{ source, items: [{ keyword, ...meta }] }]. Every original string and its meta is preserved under `sources`;
 * the displayed keyword is the first (highest-priority) original. Returns { keywords, stats }.
 */
export function combineKeywords(groups, { max = MAX_KEYWORDS_PER_TOPIC } = {}) {
  const byKey = new Map();
  const perSource = Object.fromEntries(SOURCES.map((s) => [s, { retrieved: 0, unique: 0, shared: 0 }]));
  let retrieved = 0;
  for (const group of groups) {
    const source = group.source;
    if (!perSource[source]) continue;
    const seenInSource = new Set();
    for (const item of group.items || []) {
      const original = clean(item?.keyword, 300);
      if (!original || original.length < 2 || original.split(' ').length > MAX_WORDS) continue;
      const key = keywordKey(original);
      if (!key) continue;
      const sourceKey = `${key}|${original.toLowerCase()}`;
      if (seenInSource.has(sourceKey)) continue; // the same string twice in one source is not a second hit
      seenInSource.add(sourceKey);
      perSource[source].retrieved += 1;
      retrieved += 1;
      const { keyword: _k, ...meta } = item;
      const entry = byKey.get(key);
      if (entry) {
        entry.sources.push({ source, original, ...meta });
      } else if (byKey.size < max) {
        byKey.set(key, { keyword: original, key, primarySource: source, sources: [{ source, original, ...meta }] });
      }
    }
  }
  const keywords = [...byKey.values()];
  for (const k of keywords) {
    const names = new Set(k.sources.map((s) => s.source));
    for (const name of names) {
      perSource[name].unique += 1;
      if (names.size > 1) perSource[name].shared += 1;
    }
  }
  return { keywords, stats: { total: keywords.length, retrieved, duplicatesRemoved: Math.max(0, retrieved - keywords.length), perSource } };
}

// ---------------------------------------------------------------- fetching

/** The app's existing Google Autocomplete handler, called in-process (no new integration, no extra network hop). */
async function defaultFetchSuggestions(query, region) {
  const url = new URL('http://internal.invalid/api/autocomplete');
  url.searchParams.set('q', query);
  url.searchParams.set('hl', region.hl || 'en');
  url.searchParams.set('gl', region.gl || 'US');
  const response = await autocompleteOnRequest({ request: new Request(url, { method: 'GET' }) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data?.error || `Google autocomplete returned HTTP ${response.status}`), { status: response.status });
  return Array.isArray(data.suggestions) ? data.suggestions.filter((s) => typeof s === 'string') : [];
}

const withTimeout = (promise, ms) => {
  let timer;
  const t = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Request timed out after ${Math.round(ms / 1000)}s`)), ms); });
  return Promise.race([promise, t]).finally(() => clearTimeout(timer));
};

/**
 * Runs one source's queries in small concurrent batches with a pause between batches. If the very first batches all
 * fail the source is treated as unreachable and no further requests are made.
 */
export async function runSourceQueries(queries, region, deps = {}) {
  const fetchOne = deps.fetchSuggestions || defaultFetchSuggestions;
  const sleep = deps.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const found = [];
  let ok = 0;
  let failed = 0;
  let lastError = null;
  let badBatches = 0;
  for (let i = 0; i < queries.length; i += CONCURRENCY) {
    const batch = queries.slice(i, i + CONCURRENCY);
    const settled = await Promise.allSettled(batch.map((q) => withTimeout(Promise.resolve(fetchOne(q.query, region)), REQUEST_TIMEOUT_MS + 2000)));
    let batchOk = 0;
    settled.forEach((s, idx) => {
      if (s.status === 'fulfilled') {
        ok += 1; batchOk += 1;
        const { query, category, modifier } = batch[idx];
        for (const keyword of s.value || []) found.push({ keyword, query, ...(category ? { category, modifier } : {}) });
      } else {
        failed += 1; lastError = s.reason;
      }
    });
    badBatches = batchOk === 0 ? badBatches + 1 : 0;
    if (ok === 0 && badBatches >= 2) break;
    if (i + CONCURRENCY < queries.length) await sleep(BATCH_PAUSE_MS);
  }
  return { suggestions: found, ok, failed, attempted: ok + failed, lastError };
}

const redact = (message) => clean(message, 300).replace(/(key|token|password)=[^&\s]+/gi, '$1=[redacted]');

// ---------------------------------------------------------------- storage

const SOURCE_UPSERT = `INSERT INTO studio_keyword_sources (user_id, project_id, topic_id, source, seed, region, status, found, suggestions, error, fetched_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON DUPLICATE KEY UPDATE seed = VALUES(seed), region = VALUES(region), status = VALUES(status), found = VALUES(found),
    suggestions = VALUES(suggestions), error = VALUES(error), fetched_at = VALUES(fetched_at)`;

const KEYWORD_INSERT_COLS = '(user_id, project_id, topic_id, keyword, keyword_key, primary_source, in_project, in_topic, in_ubersuggest, in_autocomplete, sources, created_at)';

export async function loadSourceRows(db, topicId) {
  const rows = (await db.query('SELECT * FROM studio_keyword_sources WHERE topic_id = ?', [Number(topicId)])) || [];
  return new Map(rows.map((r) => [r.source, { ...r, suggestions: parseJson(r.suggestions, []) }]));
}

async function replaceTopicKeywords(db, { userId, projectId, topicId, keywords, now }) {
  await db.update('DELETE FROM studio_topic_keywords WHERE topic_id = ?', [Number(topicId)]);
  const at = toSqlUtc(now);
  for (let i = 0; i < keywords.length; i += 100) {
    const chunk = keywords.slice(i, i + 100);
    const params = [];
    for (const k of chunk) {
      const has = (s) => (k.sources.some((x) => x.source === s) ? 1 : 0);
      params.push(userId, projectId, Number(topicId), clean(k.keyword, 300), k.key, k.primarySource, has('project'), has('topic'), has('ubersuggest'), has('autocomplete'), JSON.stringify(k.sources), at);
    }
    await db.insert(`INSERT INTO studio_topic_keywords ${KEYWORD_INSERT_COLS} VALUES ${chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}`, params);
  }
}

// ---------------------------------------------------------------- handler

export async function runKeywordSources(job, ctx) {
  const { db, deps = {} } = ctx;
  const userId = job.user_id;
  const projectId = job.project_id;
  const topicId = Number(job.topic_id || job.payload?.topicId);
  const clock = deps.clock || Date.now;
  const started = clock();
  const budget = deps.sliceBudgetMs ?? SLICE_BUDGET_MS;
  const now = () => (deps.now ? new Date(deps.now()) : new Date());

  const topic = await loadTopic(db, userId, projectId, topicId);
  if (!topic) throw permanent('Topic not found.');
  if (topic.approval === 'rejected') return { outcome: 'done', message: 'Topic was rejected; skipping keyword sources.' };

  const settings = (await (deps.getStudioSettings || getStudioSettings)(userId, projectId, { db })) || {};
  const seed = clean(topic.primary_keyword || topic.name, 190);
  const secondary = asList(topic.secondary_keywords).map((k) => clean(k, 190)).filter(Boolean);
  const related = asList(topic.related_queries).map((k) => clean(k, 190)).filter(Boolean);

  const finalize = async ({ keywords, stats, region, notes }) => {
    await replaceTopicKeywords(db, { userId, projectId, topicId, keywords, now: now() });
    // The marker goes in BEFORE the job reports done: the prompt gate opens exactly when the collection is final.
    await db.insert(SOURCE_UPSERT, [userId, projectId, topicId, FINALIZED_SOURCE, seed, region, 'done', stats.total, JSON.stringify({ ...stats, notes }), null, toSqlUtc(now())]);
  };
  const handOver = async () => {
    if (typeof HANDLERS['studio.prompt'] !== 'function') return [];
    return (await promptBlockReason(db, topic)) ? [] : [{ jobType: 'studio.prompt', stage: 'prompt', topicId }];
  };

  if (settings.stages?.intelligence === false || !seed) {
    const why = !seed ? 'The topic has no primary keyword' : 'Keyword intelligence is disabled in settings';
    await finalize({ keywords: [], stats: { total: 0, retrieved: 0, duplicatesRemoved: 0, perSource: {} }, region: 'US', notes: [`${why}; no extra keyword sources were collected.`] });
    return { outcome: 'done', message: `${why}; skipping keyword sources.`, resultRef: { total: 0, skipped: true }, next: await handOver() };
  }

  const profile = (await (deps.getProfile || getProfile)(userId, projectId, { db }))?.profile || null;
  const region = regionFor(settings.geo || profile?.geo_targeting);

  // 1. existing keywords: Search Console rows relevant to the topic + the topic's own keywords
  const kwContext = await (deps.getKeywordContext || getKeywordContext)(userId, projectId, { db });
  const projectItems = (relevantGsc(kwContext?.context, topic).rows || []).slice(0, PROJECT_KEYWORDS_PER_TOPIC)
    .map((r) => ({ keyword: r.keyword, data: { clicks: r.clicks ?? 0, impressions: r.impressions ?? 0, position: r.position ?? null, ctr: r.ctr ?? null } }));
  const topicItems = [
    { keyword: seed, role: 'primary' },
    ...secondary.map((keyword) => ({ keyword, role: 'secondary' })),
    ...related.map((keyword) => ({ keyword, role: 'related' })),
  ];

  // 2-3. fetched sources: reuse fresh stored results, otherwise fetch (time-boxed, one unit per source)
  const stored = await loadSourceRows(db, topicId);
  const force = job.payload?.force === true;
  const plan = {
    ubersuggest: () => ubersuggestQueries(seed),
    autocomplete: () => autocompleteQueries(seed, secondary),
  };
  const outcome = {};
  const suggestionsBy = {};
  let remaining = 0;
  for (const source of FETCHED_SOURCES) {
    const prev = stored.get(source);
    const ageMs = (() => { const iso = prev ? isoFromSql(prev.fetched_at) : null; return iso ? now().getTime() - Date.parse(iso) : Infinity; })();
    const sameSeed = prev && prev.seed === seed && prev.region === region.gl;
    const fresh = sameSeed && prev.status === 'done' && ageMs < SOURCE_TTL_MS;
    if (sameSeed && prev.status === 'unavailable' && ageMs < FAILURE_COOLDOWN_MS && !force) {
      outcome[source] = { state: 'unavailable', error: prev.error || 'The source did not respond.' };
      suggestionsBy[source] = [];
      continue;
    }
    if (fresh && !force) {
      outcome[source] = { state: 'reused', found: prev.found };
      suggestionsBy[source] = prev.suggestions;
      continue;
    }
    if (clock() - started >= budget) { remaining += 1; continue; }
    const run = await runSourceQueries(plan[source](), region, deps);
    if (run.ok === 0) {
      const reason = redact(run.lastError?.message || 'The source did not respond.');
      await db.insert(SOURCE_UPSERT, [userId, projectId, topicId, source, seed, region.gl, 'unavailable', 0, null, reason, toSqlUtc(now())]);
      outcome[source] = { state: 'unavailable', error: reason };
      suggestionsBy[source] = [];
      continue;
    }
    const unique = [];
    const seen = new Set();
    for (const s of run.suggestions) {
      const k = clean(s.keyword, 300).toLowerCase();
      if (!k || seen.has(k)) continue;
      seen.add(k);
      unique.push(s);
      if (unique.length >= MAX_SUGGESTIONS_PER_SOURCE) break;
    }
    const partial = run.failed ? `${run.failed} of ${run.attempted} requests failed` : null;
    await db.insert(SOURCE_UPSERT, [userId, projectId, topicId, source, seed, region.gl, 'done', unique.length, JSON.stringify(unique), partial, toSqlUtc(now())]);
    outcome[source] = { state: 'fetched', found: unique.length, ...(partial ? { partial } : {}) };
    suggestionsBy[source] = unique;
  }

  if (remaining) {
    const slice = Number(job.payload?.slice || 0) + 1;
    return {
      outcome: 'continue',
      message: `Keyword sources: ${remaining} source(s) left, continuing in the next slice.`,
      next: [{ jobType: 'studio.keyword_sources', stage: 'keyword_sources', topicId, idempotencyKey: `${jobKey(ctx.runId, 'keyword_sources', topicId)}:s${slice}`, payload: { slice } }],
    };
  }

  // 4-6. combine, deduplicate, finalize
  const { keywords, stats } = combineKeywords([
    { source: 'project', items: projectItems },
    { source: 'topic', items: topicItems },
    { source: 'ubersuggest', items: suggestionsBy.ubersuggest || [] },
    { source: 'autocomplete', items: suggestionsBy.autocomplete || [] },
  ]);
  const unavailable = FETCHED_SOURCES.filter((s) => outcome[s]?.state === 'unavailable');
  const notes = unavailable.map((s) => `${SOURCE_LABELS[s]} unavailable: ${outcome[s].error}`);
  await finalize({ keywords, stats, region: region.gl, notes });

  const per = stats.perSource;
  const message = `Keyword collection for "${seed}": ${stats.total} unique keywords (${SOURCE_LABELS.project} ${per.project.retrieved}, topic ${per.topic.retrieved}, ${SOURCE_LABELS.ubersuggest} ${per.ubersuggest.retrieved}, ${SOURCE_LABELS.autocomplete} ${per.autocomplete.retrieved}; ${stats.duplicatesRemoved} duplicate(s) merged)${unavailable.length ? `; ${unavailable.map((s) => SOURCE_LABELS[s]).join(' and ')} unavailable, continued without ${unavailable.length > 1 ? 'them' : 'it'}` : ''}.`;
  // 7. hand the finalized collection over: the prompt job (the writing step) is only enqueued from here, or from the
  // semantic stage if it finishes later, once the gate is open.
  return {
    outcome: 'done',
    message,
    resultRef: { total: stats.total, duplicatesRemoved: stats.duplicatesRemoved, sources: Object.fromEntries(Object.entries(outcome).map(([k, v]) => [k, v.state])) },
    next: await handOver(),
  };
}

registerHandler('studio.keyword_sources', runKeywordSources);
