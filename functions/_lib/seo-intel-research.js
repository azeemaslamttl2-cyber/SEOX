// SEO intelligence for one Studio topic: runs the NLP service (spaCy + NLTK + Hugging Face) over the site's own pages and
// every fetched competitor page, stores the results (seo_* tables), and turns the stored results into a compact writing
// brief that the article-prompt step adds to its DATA.
//
// Safety contract (existing Studio behaviour must not change):
//   - best effort: runTopicSeoIntel never throws and never decides the outcome of the stage that calls it;
//   - nothing is invented: with the NLP service down the analyses are stored as 'failed' and the brief is simply absent;
//   - idempotent: analyses are keyed by content hash, so re-running only analyses new or previously failed text.
import { defaultDb as studioDb } from './studio-store.js';
import * as store from './seo-intel-store.js';
import { analyzeViaNlp } from './nlp-client.js';

export const MAX_COMPETITORS = 6;
export const SOURCE_CHARS = 30000;
export const NLP_OPTIONS = Object.freeze({ top: 120 });
const OWN_CHARS = 40000;

const clean = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const parse = (v) => { if (v && typeof v === 'object') return v; try { return JSON.parse(v); } catch { return null; } };

// ---------------------------------------------------------------- pure: brief from stored analyses

const phraseSet = (result) => {
  const set = new Set();
  for (const k of ['unigrams', 'bigrams', 'trigrams']) for (const g of result?.ngrams?.[k] || []) set.add(g.phrase);
  for (const g of result?.nounPhrases || []) set.add(g.phrase);
  return set;
};

/**
 * analyses: [{ id, source_type, source_ref, results }] (results parsed). Returns null when there is nothing usable.
 * Missing = prominent in competitors, absent from the site's own analysed pages (the target's top phrases/entities).
 */
export function buildSeoBrief(analyses, { keyword = null, competitorUrls = null } = {}) {
  const usable = (analyses || []).filter((a) => a?.results && typeof a.results === 'object');
  const target = [...usable].reverse().find((a) => a.source_type === 'target') || null;
  const seen = new Set();
  let competitors = [];
  for (const a of [...usable].reverse().filter((x) => x.source_type === 'competitor')) {
    if (seen.has(a.source_ref)) continue; // latest analysis per page
    seen.add(a.source_ref);
    competitors.push(a);
  }
  if (Array.isArray(competitorUrls) && competitorUrls.length) competitors = competitors.filter((a) => competitorUrls.includes(a.source_ref));
  if (!target && !competitors.length) return null;

  const need = competitors.length >= 2 ? 2 : 1;
  const own = target ? phraseSet(target.results) : new Set();
  const ownEntities = new Set((target?.results.entities || []).map((e) => String(e.entity).toLowerCase()));

  const phrases = new Map();
  for (const c of competitors) {
    const seenHere = new Set();
    for (const k of ['bigrams', 'trigrams']) {
      for (const g of c.results.ngrams?.[k] || []) {
        if (seenHere.has(g.phrase)) continue;
        seenHere.add(g.phrase);
        const row = phrases.get(g.phrase) || { phrase: g.phrase, pages: 0, total: 0 };
        row.pages += 1; row.total += g.count; phrases.set(g.phrase, row);
      }
    }
  }
  const common = [...phrases.values()].filter((p) => p.pages >= need && (need > 1 || p.total >= 2)).sort((a, b) => b.pages - a.pages || b.total - a.total);

  const ents = new Map();
  for (const c of competitors) {
    const seenHere = new Set();
    for (const e of c.results.entities || []) {
      const key = String(e.entity).toLowerCase();
      if (seenHere.has(key)) continue;
      seenHere.add(key);
      const row = ents.get(key) || { entity: e.entity, type: e.type, pages: 0, mentions: 0 };
      row.pages += 1; row.mentions += Number(e.mentions) || 1; ents.set(key, row);
    }
  }
  const commonEntities = [...ents.values()].filter((e) => e.pages >= need).sort((a, b) => b.pages - a.pages || b.mentions - a.mentions);

  const concepts = new Map();
  for (const c of competitors) for (const n of c.results.nounPhrases || []) {
    const row = concepts.get(n.phrase) || { phrase: n.phrase, pages: 0 }; row.pages += 1; concepts.set(n.phrase, row);
  }
  const questions = [...new Set(competitors.flatMap((c) => c.results.questions || []).map((q) => clean(q, 200)))].slice(0, 15);
  const skip = new Map();
  for (const c of competitors) for (const s of c.results.skipGrams || []) skip.set(s.phrase, (skip.get(s.phrase) || 0) + s.count);

  const t = target?.results;
  const intent = (target || competitors[0])?.results.intent || null;
  const avgWords = competitors.length ? Math.round(competitors.reduce((s, c) => s + (c.results.stats?.words || 0), 0) / competitors.length) : null;
  return {
    note: 'Derived by NLP (spaCy, NLTK, Hugging Face) from the site\'s own pages and the fetched competitor pages. Counts are real; use phrases and entities only where they fit naturally and never copy competitor wording.',
    basis: { competitorPagesAnalysed: competitors.length, ownPageAnalysed: Boolean(target), competitorAverageWords: avgWords },
    searchIntent: intent ? { label: intent.label, method: intent.method } : null,
    ownPage: t ? { words: t.stats?.words ?? null, keywordDensityPercent: t.keyword?.density ?? null, keywordOccurrences: t.keyword?.occurrences ?? null } : null,
    commonPhrases: common.slice(0, 25).map((p) => ({ phrase: p.phrase, competitorPages: p.pages })),
    missingFromOwnPages: target ? common.filter((p) => !own.has(p.phrase)).slice(0, 20).map((p) => p.phrase) : [],
    commonEntities: commonEntities.slice(0, 25).map((e) => ({ entity: e.entity, type: e.type, competitorPages: e.pages })),
    missingEntities: target ? commonEntities.filter((e) => !ownEntities.has(e.entity.toLowerCase())).slice(0, 20).map((e) => e.entity) : [],
    sharedConcepts: [...concepts.values()].filter((c) => c.pages >= need).sort((a, b) => b.pages - a.pages).slice(0, 20).map((c) => c.phrase),
    skipGramPairs: [...skip.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([phrase]) => phrase),
    questionsToAnswer: questions,
    ...(keyword ? { primaryKeyword: clean(keyword, 200) } : {})
  };
}

// ---------------------------------------------------------------- read back (prompt step)

export async function loadTopicSeoIntel(db, { userId, projectId, topicId, keyword = null, competitorUrls = null }) {
  if (db === studioDb) await store.ready(store.defaultDb);
  const session = await db.queryOne(
    'SELECT id FROM seo_research_sessions WHERE user_id = ? AND project_id = ? AND topic_id = ? ORDER BY id DESC LIMIT 1', [userId, projectId, topicId]);
  if (!session) return null;
  const rows = await db.query(
    "SELECT id, source_type, source_ref, results FROM seo_nlp_analysis WHERE session_id = ? AND user_id = ? AND project_id = ? AND status = 'completed'",
    [session.id, userId, projectId]);
  const analyses = (rows || []).map((r) => ({ ...r, id: Number(r.id), results: parse(r.results) })).sort((a, b) => a.id - b.id);
  return buildSeoBrief(analyses, { keyword, competitorUrls });
}

// ---------------------------------------------------------------- collect (semantic stage)

/**
 * Analyse + store the topic's sources. Returns { ran, completed, failed, reused, skipped } and never throws.
 * `ownTexts`: array of own-page texts; `pages`: studio_competitor_pages rows (status 'fetched' are used).
 */
export async function runTopicSeoIntel({ db, userId, projectId, topic, ownTexts = [], pages = [], nlp = null, env = process.env, budgetMs = 45000, clock = Date.now }) {
  const summary = { ran: false, completed: 0, failed: 0, reused: 0, skipped: 0 };
  try {
    if (String(env?.SEO_INTEL || '').toLowerCase() === 'off') return { ...summary, disabled: true };
    if (db === studioDb) await store.ready(store.defaultDb);
    const keyword = clean(topic.primary_keyword || topic.name, 255);
    const sources = [];
    const own = ownTexts.map((t) => String(t || '')).filter((t) => t.trim()).join('\n\n').slice(0, OWN_CHARS);
    if (own.trim()) sources.push({ sourceType: 'target', sourceRef: 'own-pages', text: own });
    for (const p of pages.filter((x) => x.status === 'fetched' && String(x.content_text || '').trim()).slice(0, MAX_COMPETITORS)) {
      sources.push({ sourceType: 'competitor', sourceRef: p.url, text: String(p.content_text).slice(0, SOURCE_CHARS) });
    }
    if (!sources.length || !keyword) return summary;

    const existing = await db.queryOne('SELECT id FROM seo_research_sessions WHERE user_id = ? AND project_id = ? AND topic_id = ? ORDER BY id DESC LIMIT 1', [userId, projectId, topic.id]);
    const sessionId = existing ? Number(existing.id) : await store.createSession(db, { userId, projectId, keyword, topicId: Number(topic.id), config: { origin: 'studio-semantic', ...NLP_OPTIONS } });
    const call = nlp || ((text, o) => analyzeViaNlp(text, { ...o, env }));
    const started = clock();
    summary.ran = true;
    for (const s of sources) {
      if (clock() - started >= budgetMs) { summary.skipped += 1; continue; }
      const r = await store.analyzeAndStore(db, { userId, projectId, sessionId, sourceType: s.sourceType, sourceRef: s.sourceRef, text: s.text, keyword, options: { ...NLP_OPTIONS }, nlp: call });
      if (r.status === 'completed') { summary[r.reused ? 'reused' : 'completed'] += 1; } else {
        summary.failed += 1;
        if (/unavailable/i.test(r.error || '')) { summary.skipped += sources.length - sources.indexOf(s) - 1; break; } // service down: do not wait on every page
      }
    }
    await store.finishSession(db, sessionId);
    return { ...summary, sessionId };
  } catch (error) {
    return { ...summary, error: clean(error?.message || 'seo intel failed', 300) };
  }
}
