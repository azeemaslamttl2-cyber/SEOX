// Page-shaped results for the N-Grams, NLP Extractor, Unique N-Grams and Skip Gram pages, built from the NLP service's
// /analyze answer (NLTK n-grams / skip-grams / stopwords, spaCy POS + noun chunks + lemmas, Hugging Face NER).
// Pure mapping: nothing here estimates or invents a value. A tool with no usable analysis returns null so the page
// falls back to what it did before.

import { analyzeViaNlp } from './nlp-client.js';

export const BASIS = 'spaCy + NLTK + Hugging Face (dslim/bert-base-NER) on the NLP service';
const tokens = (v) => String(v || '').toLowerCase().match(/[a-z0-9]+/g) || [];
const stem = (w) => (w.length > 3 && /[^su]s$/.test(w) && !w.endsWith('ss') ? w.slice(0, -1) : w);
const sentimentOf = (value) => (/\b(best|growth|benefit|win|improve|trusted|safe)\b/i.test(value) ? 'Positive' : /\b(risk|problem|bad|fail|loss|penalty)\b/i.test(value) ? 'Negative' : 'Neutral');

/** N-Grams page: { unigrams, bigrams, trigrams: [{ngram,count,density,context}], unique: [phrase] } from NLTK n-grams. */
export function ngramsResult(analysis) {
  const rows = (list) => (list || []).map((r) => ({ ngram: r.phrase, count: r.count, density: `${Number(r.percent).toFixed(2)}%`, context: r.context || '' }));
  const ng = analysis?.ngrams || {};
  const out = { unigrams: rows(ng.unigrams), bigrams: rows(ng.bigrams), trigrams: rows(ng.trigrams) };
  if (!out.unigrams.length && !out.bigrams.length && !out.trigrams.length) return null;
  return { ...out, unique: (analysis.uniqueNgrams || []).map((r) => r.phrase) };
}

/** NLP Extractor page: [{keyword, relevance, type, sentiment}] from NER entities, noun chunks and spaCy lemmas (nouns). */
export function nlpKeywordsResult(analysis, limit = 30) {
  const rows = new Map();
  const add = (keyword, row) => {
    const key = tokens(keyword).map(stem).join(' ');
    if (!key || rows.has(key)) return;
    rows.set(key, { keyword, ...row, sentiment: sentimentOf(keyword) });
  };
  const entities = analysis?.entities || [];
  for (const e of entities) add(e.entity, { relevance: Math.min(100, Math.round((e.salience ?? 0) * 100) || 40), type: e.type || 'Named Entity', engines: e.engines || [] });
  const chunks = analysis?.nounPhrases || [];
  const maxChunk = Math.max(1, ...chunks.map((c) => c.count));
  for (const c of chunks) {
    const words = tokens(c.phrase);
    if (!words.length || (words.length === 1 && c.count < 2)) continue;
    add(c.phrase, { relevance: Math.max(10, Math.round((100 * c.count) / maxChunk)), type: 'Concept', engines: ['spaCy noun chunk'] });
  }
  const lemmas = (analysis?.lemmas || []).filter((l) => l.pos === 'NOUN' || l.pos === 'PROPN');
  const maxLemma = Math.max(1, ...lemmas.map((l) => l.count));
  for (const l of lemmas) add(l.lemma, { relevance: Math.max(10, Math.round((100 * l.count) / maxLemma)), type: l.pos === 'PROPN' ? 'Proper noun' : 'Keyword (noun)', engines: ['spaCy lemma'] });
  const list = [...rows.values()].sort((a, b) => b.relevance - a.relevance || a.keyword.localeCompare(b.keyword)).slice(0, limit);
  return list.length ? list : null;
}

/** Unique N-Grams page: multi-word phrases that occur exactly once in the corpus (NLTK), as plain strings. */
export function uniquePhrasesResult(analysis, limit = 60) {
  const list = (analysis?.uniqueNgrams || []).map((r) => r.phrase);
  return list.length ? [...new Set(list)].slice(0, limit) : null;
}

/** Skip Gram page: words that occur near `word` with up to the skip distance between them (NLTK skip-grams). */
export function skipGramResult(analysis, word, limit = 40) {
  const wanted = new Set(tokens(word).map(stem));
  if (!wanted.size) return null;
  const counts = new Map();
  for (const row of analysis?.skipGrams || []) {
    const [a, b] = String(row.phrase).split(' … ');
    if (!a || !b) continue;
    const hitA = wanted.has(stem(a)); const hitB = wanted.has(stem(b));
    if (hitA === hitB) continue; // both or neither: not a pair that involves the word
    const other = hitA ? b : a;
    if (wanted.has(stem(other))) continue;
    counts.set(other, (counts.get(other) || 0) + row.count);
  }
  const words = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit).map(([w]) => w);
  return words.length ? { word, words, counts: Object.fromEntries([...counts.entries()].filter(([w]) => words.includes(w))) } : null;
}

export const TOOL_OPTIONS = {
  ngrams: { ngram_sizes: [1, 2, 3], top: 50, min_count: 1 },
  nlp: { ngram_sizes: [1, 2], top: 60, min_count: 1 },
  'unique-ngrams': { ngram_sizes: [2, 3, 4], top: 80, min_count: 1, max_unique: 80 },
  'skip-gram': { ngram_sizes: [1, 2], top: 200, min_count: 1, skip_distance: 3 },
};

/** Runs the analysis for one tool and maps it. `text` is the corpus. Returns { data, libraries } or null. */
export async function runTextTool(tool, { text, word = '', env = process.env, analyze = analyzeViaNlp }) {
  const analysis = await analyze(text, { keyword: word || null, options: TOOL_OPTIONS[tool] || {}, entities: tool === 'nlp', env });
  if (!analysis) return null;
  const libraries = { spacy: analysis.libraries?.spacy || null, nltk: analysis.libraries?.nltk || null, huggingface: analysis.entityEngine === 'hybrid' ? analysis.libraries?.transformers_model || 'on' : null };
  const data = tool === 'ngrams' ? ngramsResult(analysis) : tool === 'nlp' ? nlpKeywordsResult(analysis) : tool === 'unique-ngrams' ? uniquePhrasesResult(analysis) : tool === 'skip-gram' ? skipGramResult(analysis, word) : null;
  return data ? { data, libraries, basis: BASIS, words: analysis.stats?.words ?? null } : null;
}
