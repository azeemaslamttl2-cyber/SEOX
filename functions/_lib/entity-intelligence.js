// Entity Intelligence: one deduplicated, categorised entity dataset from the NLP service the app already runs
// (nlp-service: spaCy NER + noun chunks + lemmas/POS, NLTK sentence/word processing and n-grams, Hugging Face
// dslim/bert-base-NER token classification). This module does not call a model itself: it asks the service through
// analyzeViaNlp() and merges what comes back. Nothing is invented: when the service (or one library in it) is not
// available the result says so and is marked partial.
//
// Sources recorded per entity: "Hugging Face" (BERT NER), "spaCy" (NER), "spaCy noun chunk" (concepts), "AI" (added later
// by the page, never here). Relevance is calculated from named signals and returned with those signals.

import { analyzeViaNlp } from './nlp-client.js';

export const MAX_SOURCES = 6;
export const MAX_CHARS_PER_SOURCE = 60000;
export const CATEGORIES = ['Person', 'Organization', 'Location', 'Product', 'Event', 'Creative Work', 'Other Named Entity', 'Service', 'Technical', 'Industry', 'Concept', 'Related Semantic'];

const NER_CATEGORY = {
  Person: 'Person', Organization: 'Organization', Location: 'Location', Product: 'Product', Event: 'Event', Work: 'Creative Work',
  Group: 'Other Named Entity', Date: 'Other Named Entity', Money: 'Other Named Entity', Number: 'Other Named Entity', Law: 'Other Named Entity',
  Language: 'Other Named Entity', 'Named Entity': 'Other Named Entity',
};

// Cue words for concept phrases (spaCy noun chunks). These are labelled cues, not model output.
const SERVICE_CUES = new Set(['service', 'services', 'installation', 'repair', 'maintenance', 'consulting', 'consultation', 'support', 'training', 'delivery', 'management', 'setup', 'inspection']);
const TECH_CUES = new Set(['system', 'systems', 'technology', 'technologies', 'efficiency', 'voltage', 'current', 'capacity', 'output', 'protocol', 'algorithm', 'software', 'hardware', 'api', 'frequency', 'wavelength', 'temperature', 'power', 'energy', 'cell', 'cells', 'module', 'modules', 'sensor', 'network', 'data', 'code', 'engine', 'model']);
const PRODUCT_CUES = new Set(['panel', 'panels', 'inverter', 'inverters', 'battery', 'batteries', 'charger', 'kit', 'kits', 'device', 'devices', 'tool', 'tools', 'equipment', 'machine', 'machines', 'controller', 'generator']);
const INDUSTRY_CUES = new Set(['industry', 'industries', 'sector', 'market', 'markets', 'business', 'businesses', 'commerce', 'agriculture', 'manufacturing']);
const TECH_PATTERN = /\d\s?(?:kw|kwh|mw|w|v|a|hz|gb|mb|%|mah)\b/i;

const STOP_SINGLE = new Set(['thing', 'things', 'way', 'ways', 'time', 'times', 'lot', 'people', 'person', 'year', 'years', 'day', 'days', 'one', 'part', 'case', 'point', 'kind', 'type', 'types', 'number', 'example', 'examples', 'something', 'anything', 'everything']);

const tokensOf = (value) => String(value || '').toLowerCase().match(/[a-z0-9]+/g) || [];
const singular = (word) => (word.length > 3 && word.endsWith('ies') ? `${word.slice(0, -3)}y` : word.length > 3 && /[^su]s$/.test(word) && !word.endsWith('ss') ? word.slice(0, -1) : word);

/** Normalised identity: case, possessive and a plural final word are ignored ("Solar Panels" == "solar panel"). */
export function normalizeEntity(value) {
  const words = tokensOf(String(value || '').replace(/['’]s\b/g, ''));
  if (!words.length) return '';
  words[words.length - 1] = singular(words[words.length - 1]);
  return words.join(' ');
}

export function conceptCategory(phrase) {
  const words = tokensOf(phrase);
  const last = words[words.length - 1] || '';
  if (SERVICE_CUES.has(last)) return 'Service';
  if (TECH_PATTERN.test(phrase) || words.some((w) => TECH_CUES.has(w))) return 'Technical';
  if (PRODUCT_CUES.has(last)) return 'Product';
  if (words.some((w) => INDUSTRY_CUES.has(w))) return 'Industry';
  return 'Concept';
}

function sentenceAround(text, index, length) {
  const before = text.lastIndexOf('. ', index);
  const lineBefore = text.lastIndexOf('\n', index);
  const start = Math.max(before >= 0 ? before + 2 : 0, lineBefore >= 0 ? lineBefore + 1 : 0);
  const afterDot = text.indexOf('. ', index + length);
  const afterLine = text.indexOf('\n', index + length);
  const ends = [afterDot >= 0 ? afterDot + 1 : text.length, afterLine >= 0 ? afterLine : text.length];
  return text.slice(start, Math.min(...ends, start + 300)).trim();
}

/** First occurrence of the entity text in the page (original casing kept): { start, end, context } or null. */
export function locate(text, entity) {
  if (!entity) return null;
  const index = text.toLowerCase().indexOf(String(entity).toLowerCase());
  if (index < 0) return null;
  return { start: index, end: index + entity.length, context: sentenceAround(text, index, entity.length) };
}

/**
 * Relevance 0-100 from named signals (only the signals that exist for this run take part, weights are re-scaled):
 *   topical   40%  share of the entity's words that are also in the topic/keyword (1 if the topic contains the phrase)
 *   coverage  25%  share of the analysed pages that mention it (needs 2+ pages)
 *   frequency 20%  log-scaled mentions relative to the most mentioned entity
 *   heading   15%  appears in a supplied heading (only when headings were supplied)
 */
export function relevanceFor({ normalized, frequency, maxFrequency, pages, totalPages, topicStems, topicText, headingText }) {
  const signals = {};
  const words = normalized.split(' ').filter(Boolean);
  if (topicStems.size) {
    const overlap = words.filter((w) => topicStems.has(w)).length / (words.length || 1);
    signals.topical = topicText.includes(normalized) ? 1 : overlap;
  }
  if (totalPages > 1) signals.coverage = pages / totalPages;
  signals.frequency = maxFrequency > 1 ? Math.log(1 + frequency) / Math.log(1 + maxFrequency) : 1;
  if (headingText) signals.heading = headingText.includes(normalized) ? 1 : 0;
  const weights = { topical: 0.4, coverage: 0.25, frequency: 0.2, heading: 0.15 };
  let total = 0, used = 0;
  for (const [key, value] of Object.entries(signals)) { total += weights[key] * value; used += weights[key]; }
  return { score: used ? Math.round((100 * total) / used) : 0, signals: Object.fromEntries(Object.entries(signals).map(([k, v]) => [k, Math.round(v * 100) / 100])) };
}

/** One analysed page -> candidate rows keyed by normalised entity. */
export function entitiesFromAnalysis(analysis, text) {
  const rows = new Map();
  rows.merged = 0; // candidates folded into an existing entity (same normalised name)
  const add = (display, row) => {
    const key = normalizeEntity(display);
    if (!key) return;
    const existing = rows.get(key);
    if (existing) rows.merged += 1;
    if (!existing) { rows.set(key, { key, display, ...row, variants: [display], sources: [...row.sources] }); return; }
    existing.frequency = Math.max(existing.frequency, row.frequency);
    for (const s of row.sources) if (!existing.sources.includes(s)) existing.sources.push(s);
    if (!existing.variants.includes(display)) existing.variants.push(display);
    if (row.nerType && !existing.nerType) { existing.nerType = row.nerType; existing.kind = 'named'; existing.category = row.category; }
    if (row.confidence != null) existing.confidence = Math.max(existing.confidence ?? 0, row.confidence);
  };

  for (const item of analysis?.entities || []) {
    const engines = Array.isArray(item.engines) ? item.engines : [];
    const sources = engines.map((e) => (e === 'BERT' ? 'Hugging Face' : e)).filter(Boolean);
    add(item.entity, {
      kind: 'named', nerType: item.type, category: NER_CATEGORY[item.type] || 'Other Named Entity',
      frequency: Number(item.mentions) || 1, confidence: item.modelScore ?? null, sources: sources.length ? sources : ['spaCy'],
    });
  }
  for (const chunk of analysis?.nounPhrases || []) {
    const words = tokensOf(chunk.phrase);
    if (!words.length || words.every((w) => /^\d+$/.test(w))) continue;
    const count = Number(chunk.count) || 1;
    if (words.length === 1 && (count < 3 || STOP_SINGLE.has(words[0]) || words[0].length < 4)) continue;
    add(chunk.phrase, { kind: 'concept', nerType: null, category: conceptCategory(chunk.phrase), frequency: count, confidence: null, sources: ['spaCy noun chunk'] });
  }
  for (const row of rows.values()) {
    const where = locate(text, row.display);
    row.position = where ? { start: where.start, end: where.end } : null;
    row.context = where?.context || '';
  }
  return rows;
}

const libraryStatus = (analysis) => {
  const libs = analysis?.libraries || {};
  const engine = analysis?.entityEngine || null;
  return {
    spacy: libs.spacy ? { status: 'ok', version: libs.spacy, model: libs.spacy_model || null } : { status: 'unavailable' },
    nltk: libs.nltk ? { status: 'ok', version: libs.nltk } : { status: 'unavailable' },
    huggingface: engine === 'hybrid' ? { status: 'ok', model: libs.transformers_model || null } : { status: 'unavailable', reason: 'The Hugging Face NER model is not loaded; spaCy entities are used instead.' },
  };
};

/**
 * sources: [{ ref, kind: 'current'|'competitor', text }]. Returns the unified dataset described above.
 */
export async function buildEntityIntelligence({ sources, topic = '', headings = [], limit = 80, env = process.env, analyze = analyzeViaNlp }) {
  const usable = (sources || []).filter((s) => s && String(s.text || '').trim()).slice(0, MAX_SOURCES);
  const topicText = normalizeEntity(topic);
  const topicStems = new Set(tokensOf(topic).map(singular));
  const headingText = (headings || []).map((h) => tokensOf(h).map(singular).join(' ')).join(' | ');

  const pages = [];
  for (const source of usable) {
    const text = String(source.text).slice(0, MAX_CHARS_PER_SOURCE);
    const analysis = await analyze(text, { keyword: topic || null, options: { top: 80, ngram_sizes: [1, 2, 3] }, entities: true, env });
    pages.push({ ref: source.ref, kind: source.kind, chars: text.length, text, analysis, ok: Boolean(analysis) });
  }
  const okPages = pages.filter((p) => p.ok);
  const status = {
    nlpService: okPages.length ? 'ok' : 'unavailable',
    pagesAnalysed: okPages.length, pagesRequested: pages.length,
    libraries: libraryStatus(okPages[0]?.analysis),
  };
  const partial = Boolean(okPages.length) && (okPages.length < pages.length || Object.values(status.libraries).some((l) => l.status !== 'ok'));
  if (!okPages.length) return { status, partial: false, error: 'The NLP service did not answer, so no entities were extracted.', entities: [], pages: pages.map(({ text, analysis, ...p }) => p), overview: null, comparison: null };

  // per page rows, then a consolidated table
  const perPage = okPages.map((p) => ({ page: p, rows: entitiesFromAnalysis(p.analysis, p.text) }));
  const table = new Map();
  for (const { page, rows } of perPage) {
    for (const row of rows.values()) {
      const t = table.get(row.key) || { key: row.key, display: row.display, kind: row.kind, category: row.category, nerType: row.nerType, confidence: row.confidence, sources: [], variants: [], frequency: 0, currentFrequency: 0, competitorPages: 0, inCurrent: false, position: null, context: '', pageRefs: [] };
      t.frequency += row.frequency;
      if (page.kind === 'current') { t.inCurrent = true; t.currentFrequency += row.frequency; if (!t.position && row.position) { t.position = row.position; t.context = row.context; t.display = row.display; } }
      else t.competitorPages += 1;
      if (!t.context && row.context) t.context = row.context;
      if (row.kind === 'named' && t.kind !== 'named') { t.kind = 'named'; t.nerType = row.nerType; t.category = row.category; }
      if (row.confidence != null) t.confidence = Math.max(t.confidence ?? 0, row.confidence);
      for (const s of row.sources) if (!t.sources.includes(s)) t.sources.push(s);
      for (const v of row.variants) if (!t.variants.includes(v)) t.variants.push(v);
      t.pageRefs.push(page.ref);
      table.set(row.key, t);
    }
  }
  const all = [...table.values()];
  const maxFrequency = Math.max(1, ...all.map((e) => e.frequency));
  const totalPages = okPages.length;
  const scored = all.map((e) => {
    const rel = relevanceFor({ normalized: e.key, frequency: e.frequency, maxFrequency, pages: new Set(e.pageRefs).size, totalPages, topicStems, topicText, headingText });
    const review = rel.score < 25 || (e.kind === 'named' && e.confidence != null && e.confidence < 0.8) || e.category === 'Other Named Entity';
    return { ...e, relevance: rel.score, relevanceSignals: rel.signals, needsReview: review };
  }).sort((a, b) => b.relevance - a.relevance || b.frequency - a.frequency || a.display.localeCompare(b.display)).slice(0, Math.max(1, Math.min(200, limit)));

  const hasCompetitors = okPages.some((p) => p.kind === 'competitor');
  let comparison = null;
  if (hasCompetitors && okPages.some((p) => p.kind === 'current')) {
    const competitorCount = okPages.filter((p) => p.kind === 'competitor').length;
    const keys = (fn) => scored.filter(fn).map((e) => e.key);
    comparison = {
      competitorPages: competitorCount,
      common: keys((e) => e.inCurrent && e.competitorPages > 0),
      currentOnly: keys((e) => e.inCurrent && e.competitorPages === 0),
      missing: keys((e) => !e.inCurrent && e.competitorPages > 0),
      // recommended: missing, covered by 2+ competitors (or the only competitor) and relevant to the topic
      recommended: keys((e) => !e.inCurrent && e.competitorPages >= Math.min(2, competitorCount) && e.relevance >= 40),
    };
  }
  const named = scored.filter((e) => e.kind === 'named').length;
  const rawTotal = perPage.reduce((n, { rows }) => n + rows.size, 0);
  return {
    status, partial,
    entities: scored.map((e) => ({ ...e, coverage: { current: e.inCurrent, competitors: e.competitorPages } })),
    pages: pages.map(({ text, analysis, ...p }) => ({ ...p, entities: analysis ? (analysis.entities || []).length : 0 })),
    overview: {
      total: scored.length, unique: scored.length, named, concepts: scored.length - named,
      duplicatesRemoved: perPage.reduce((n, { rows }) => n + rows.merged, 0) + Math.max(0, rawTotal - all.length), needsReview: scored.filter((e) => e.needsReview).length,
    },
    comparison,
    topic, extractedAt: new Date().toISOString(),
  };
}
