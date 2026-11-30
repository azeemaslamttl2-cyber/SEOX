/**
 * AI Content Studio article scoring (spec section 10, principles section 22).
 *
 * Deterministic parts (coverage by NATURAL usage, structure, on-page, grammar proxy, keyword optimisation,
 * supporting-topic coverage) are pure functions and individually exported. Judgement parts (search intent,
 * topic relevance, completeness/usefulness, factual-risk flags) come from DeepSeek via callStudioAi; when the AI is
 * unavailable those dimensions are null, the weights renormalise over the available dimensions and the result is
 * flagged partial. The score is an internal content-quality estimate, never a Google ranking score.
 */
import { stripHtml } from '../api/content/semantic-writer/editor.js';
import { callStudioAi as defaultCallStudioAi, validate } from './studio-ai.js';
import { SCORE_WEIGHTS } from './studio-settings.js';

export const SCORING_VERSION = 'score-1';
export const LABEL = 'Internal content-quality score — not a Google ranking score';
export const FEATURE = 'studio.score';

const MIN_NATURAL_WORDS = 6;      // a term only counts inside a sentence of at least this many words
const DENSITY_BAND = [0.5, 2.5];  // primary keyword occurrences per 100 words
const MIN_FULL_SCORE_WORDS = 300; // overall is capped proportionally below this length
const MAX_TERMS = 60;

const NOTES = [
  'Internal content-quality estimate. It is not an official Google score and entity/n-gram/NLP/skip-gram counts are not Google ranking factors.',
  'Coverage counts a term only when it appears in a natural sentence of at least 6 words that is not a comma list; repeats beyond a density cap earn no extra credit and are penalised as stuffing.',
  'Terms flagged irrelevant (relevant:false or relevance < 0.3) and terms that are not part of the research are never required; their absence is not penalised.',
  'Grammar uses local proxies only (Flesch reading ease, sentence length, passive-voice and repeated-word heuristics); it is not a full grammar check.',
  'Search intent, topic relevance and completeness are judged by an AI model with a strict schema; when unavailable they are null and the remaining weights are renormalised (partial result).',
  'Overall = weighted average of available dimensions rounded to 1 decimal, capped proportionally for articles under 300 words.'
];

const round1 = (n) => Math.round(n * 10) / 10;
const clamp = (n, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, n));
const STOP = new Set('a an the and or of in on to for with by at from as is are was were be been it its this that these those your our their how what why when which who do does can into than then also about'.split(' '));

// ---------------------------------------------------------------- text parsing

const tokenize = (s) => (String(s || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).map((w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w));
const wordsOf = (s) => (String(s || '').match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || []);
const sigTokens = (s) => tokenize(s).filter((t) => !STOP.has(t));

function splitSentences(block) {
  return String(block || '').split(/(?<=[.!?])\s+(?=[A-Z0-9"'(])/).map((s) => s.trim()).filter(Boolean);
}

/** A comma/semicolon list of short fragments: mere appearance there is not natural usage. */
export function isListLike(sentence) {
  const parts = String(sentence).split(/[,;|•]/).map((p) => p.trim()).filter(Boolean);
  if (parts.length < 4) return false;
  const avg = parts.reduce((a, p) => a + wordsOf(p).length, 0) / parts.length;
  return avg <= 3.5;
}

const isNatural = (s) => wordsOf(s).length >= MIN_NATURAL_WORDS && !isListLike(s);

/** Parse article HTML into headings, sections and prose sentences (pure). */
export function parseArticle(html) {
  const src = String(html || '');
  const re = /<(h[1-6])\b[^>]*>([\s\S]*?)<\/\1>/gi;
  const headings = [];
  const segments = [{ heading: null, html: '' }];
  let last = 0;
  let m;
  while ((m = re.exec(src))) {
    segments[segments.length - 1].html += src.slice(last, m.index);
    const h = { level: Number(m[1][1]), text: stripHtml(m[2]) };
    headings.push(h);
    segments.push({ heading: h, html: '' });
    last = m.index + m[0].length;
  }
  segments[segments.length - 1].html += src.slice(last);
  const blocksOf = (h) => stripHtml(String(h).replace(/<\/(p|li|div|tr|blockquote)>/gi, '$&§§'))
    .split('§§').map((b) => b.trim()).filter(Boolean);
  for (const seg of segments) {
    seg.blocks = blocksOf(seg.html);
    seg.words = seg.blocks.reduce((a, b) => a + wordsOf(b).length, 0);
  }
  const blocks = segments.flatMap((s) => s.blocks);
  const sentences = blocks.flatMap(splitSentences);
  const words = blocks.reduce((a, b) => a + wordsOf(b).length, 0);
  return { headings, segments, blocks, sentences, words, text: blocks.join(' ') };
}

// ---------------------------------------------------------------- term handling

const NAME_KEYS = ['name', 'term', 'entity', 'phrase', 'ngram', 'text', 'keyword', 'word', 'label', 'skipGram', 'skip_gram'];
const CHILD_KEYS = ['keywords', 'items', 'entities', 'terms', 'children', 'groups', 'ngrams', 'phrases'];

function relevantObj(o) {
  if (o.relevant === false) return false;
  const r = o.relevance ?? o.relevance_score ?? o.relevanceScore;
  return !(typeof r === 'number' && r < 0.3);
}

/** Harvest term strings from any semantic-tool result shape; drops items flagged irrelevant. */
export function collectTerms(value, out = [], depth = 0) {
  if (value == null || depth > 5 || out.length >= MAX_TERMS * 2) return out;
  if (typeof value === 'string') { const t = value.trim(); if (t && t.length <= 90) out.push(t); return out; }
  if (Array.isArray(value)) { for (const v of value) collectTerms(v, out, depth + 1); return out; }
  if (typeof value === 'object') {
    if (!relevantObj(value)) return out;
    const nameKey = NAME_KEYS.find((k) => typeof value[k] === 'string' && value[k].trim());
    if (nameKey && value[nameKey].length <= 90) out.push(value[nameKey].trim());
    if (nameKey) { for (const k of CHILD_KEYS) if (Array.isArray(value[k])) collectTerms(value[k], out, depth + 1); return out; }
    for (const v of Object.values(value)) if (v && typeof v === 'object') collectTerms(v, out, depth + 1);
  }
  return out;
}

function uniqTerms(list) {
  const seen = new Set();
  const out = [];
  for (const t of collectTerms(list)) {
    const key = tokenize(t).join(' ');
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(t);
    if (out.length >= MAX_TERMS) break;
  }
  return out;
}

const unwrap = (v) => {
  if (v && typeof v === 'object' && !Array.isArray(v) && v.result !== undefined && ('source' in v || 'status' in v || 'tool' in v)) return v.result?.data ?? v.result;
  return v;
};

/** Normalise the semantic input (presentTools output, tool-keyed map, Map, or flat lists) into term groups. */
export function semanticTerms(semantic) {
  let by = {};
  if (semantic instanceof Map) for (const [k, v] of semantic) by[k] = unwrap(v);
  else if (Array.isArray(semantic?.tools)) for (const t of semantic.tools) by[t.tool] = unwrap(t.result !== undefined ? { ...t, result: t.result } : t);
  else if (semantic && typeof semantic === 'object') for (const [k, v] of Object.entries(semantic)) by[k] = unwrap(v);
  const pick = (...keys) => keys.flatMap((k) => (by[k] === undefined ? [] : [by[k]]));
  return {
    entities: uniqTerms(pick('entities_extractor', 'entities_generator', 'entities')),
    nlp: uniqTerms(pick('nlp', 'nlpTerms')),
    ngrams: uniqTerms(pick('ngrams')),
    uniqueNgrams: uniqTerms(pick('unique_ngrams', 'uniqueNgrams')),
    skipGrams: uniqTerms(pick('skip_gram', 'skipGrams'))
  };
}

function countIn(tokens, termTokens) {
  const n = termTokens.length;
  if (!n) return 0;
  let c = 0;
  for (let i = 0; i + n <= tokens.length; i++) {
    let ok = true;
    for (let j = 0; j < n; j++) if (tokens[i + j] !== termTokens[j]) { ok = false; break; }
    if (ok) { c++; i += n - 1; }
  }
  return c;
}

/**
 * Natural-usage coverage of a term list. Credit only for >=1 occurrence in a natural sentence; repeats give
 * nothing extra; over-density terms and terms appearing in comma lists are penalised as stuffing.
 * Returns {score:null} when there is nothing relevant to measure (never a default high value).
 */
export function scoreTermCoverage(article, terms) {
  const list = uniqTerms(Array.isArray(terms) ? terms : [terms]);
  if (!list.length) return { score: null, total: 0, covered: [], missing: [], stuffed: [] };
  const headingTokens = article.headings.map((h) => tokenize(h.text));
  const sentTokens = article.sentences.map((s) => ({ t: tokenize(s), natural: isNatural(s), list: isListLike(s) }));
  const allowed = Math.max(3, Math.ceil(article.words * 0.015));
  const covered = []; const missing = []; const stuffed = [];
  let listHits = 0;
  for (const term of list) {
    const tt = tokenize(term);
    let natural = 0; let total = 0; let inList = false;
    for (const s of sentTokens) {
      const c = countIn(s.t, tt);
      if (!c) continue;
      total += c;
      if (s.natural) natural += c;
      if (s.list) inList = true;
    }
    for (const h of headingTokens) total += countIn(h, tt);
    if (inList) listHits++;
    if (total > allowed) stuffed.push(term);
    if (natural > 0) covered.push(term); else missing.push(term);
  }
  const cov = covered.length / list.length;
  const penalty = Math.min(60, 50 * (stuffed.length / list.length) + 3 * Math.min(listHits, 10));
  return { score: round1(clamp(cov * 100 - penalty)), total: list.length, covered, missing, stuffed };
}

/** Skip-gram terms are relationships: covered when all their content words co-occur in one natural sentence. */
export function scoreSkipGrams(article, terms) {
  const list = uniqTerms(Array.isArray(terms) ? terms : [terms]);
  if (!list.length) return { score: null, total: 0, covered: [], missing: [] };
  const sents = article.sentences.filter(isNatural).map((s) => new Set(tokenize(s)));
  const covered = []; const missing = [];
  for (const term of list) {
    const toks = sigTokens(term);
    const ok = toks.length > 0 && sents.some((set) => toks.every((t) => set.has(t)));
    (ok ? covered : missing).push(term);
  }
  return { score: round1((covered.length / list.length) * 100), total: list.length, covered, missing };
}

// ---------------------------------------------------------------- supporting topics

const topicNames = (v) => (Array.isArray(v) ? v : []).map((x) => (typeof x === 'string' ? x : x?.name || x?.title || x?.topic || '')).map((s) => String(s).trim()).filter(Boolean);

export function scoreSupporting(article, topics) {
  const seen = new Set();
  const list = topicNames(topics).filter((t) => { const k = tokenize(t).join(' '); if (!k || seen.has(k)) return false; seen.add(k); return true; }).slice(0, 30);
  if (!list.length) return { score: null, total: 0, covered: [], missing: [] };
  const heads = article.headings.map((h) => new Set(tokenize(h.text)));
  const sents = article.sentences.filter(isNatural).map((s) => new Set(tokenize(s)));
  const share = (toks, set) => toks.filter((t) => set.has(t)).length / toks.length;
  let total = 0; const covered = []; const missing = [];
  for (const topic of list) {
    const toks = sigTokens(topic);
    let credit = 0;
    if (toks.length) {
      if (heads.some((h) => share(toks, h) >= 0.75)) credit = 1;
      else if (sents.some((s) => share(toks, s) >= 0.75)) credit = 0.5;
    }
    total += credit;
    (credit > 0 ? covered : missing).push(topic);
  }
  return { score: round1((total / list.length) * 100), total: list.length, covered, missing };
}

// ---------------------------------------------------------------- structure

const CONCLUSION_RE = /conclusion|summary|final thoughts|takeaway|wrap[- ]?up|next steps|in short|to sum up/i;
const CTA_RE = /contact us|call us|get in touch|book\b|request a|schedule|learn more|sign up|get started|free quote|free consultation|reach out|speak to|talk to|start (?:your|today)|today\b/i;

export function scoreStructure(article, research = {}) {
  const issues = [];
  if (!article.words) return { score: 0, issues: ['Article has no body content'] };
  let score = 0;
  const h1 = article.headings.filter((h) => h.level === 1).length;
  if (h1 === 1) score += 15; else issues.push(h1 === 0 ? 'Missing H1 heading' : `Multiple H1 headings (${h1}); use exactly one H1`);

  const h2 = article.headings.filter((h) => h.level === 2).length;
  const target = Number(research?.depthBenchmark?.avgH2 ?? research?.depthBenchmark?.h2Count ?? research?.recommendedDepth?.h2Count) || 0;
  if (target > 0) {
    const ratio = h2 / target;
    score += 15 * Math.min(1, ratio) * (ratio > 2 ? 0.6 : 1);
    if (ratio < 0.7) issues.push(`Only ${h2} H2 sections; competitors average about ${Math.round(target)}`);
  } else {
    score += h2 < 3 ? 15 * (h2 / 3) : h2 > 12 ? 9 : 15;
    if (h2 < 3) issues.push(`Only ${h2} H2 section${h2 === 1 ? '' : 's'}; cover the topic in at least 3`);
  }

  if (article.headings.length) {
    let skips = 0; let prev = article.headings[0].level;
    for (const h of article.headings.slice(1)) {
      if (h.level > prev + 1) { skips++; issues.push(`Heading levels skip from H${prev} to H${h.level} ("${h.text.slice(0, 40)}")`); }
      prev = h.level;
    }
    score += Math.max(0, 15 - 5 * skips);
  }

  const secs = []; let cur = null;
  for (const seg of article.segments) {
    if (seg.heading?.level === 2) { cur = { words: seg.words }; secs.push(cur); } else if (seg.heading?.level > 2 && cur) cur.words += seg.words;
    else if (seg.heading?.level === 1) cur = null;
  }
  if (secs.length) {
    const thin = secs.filter((s) => s.words < 15).length;
    const sorted = secs.map((s) => s.words).sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)] || 1;
    const lopsided = sorted[sorted.length - 1] / median > 4 && secs.length > 2;
    score += 15 * (1 - thin / secs.length) * (lopsided ? 0.6 : 1);
    if (thin) issues.push(`${thin} section${thin > 1 ? 's are' : ' is'} too thin (under 15 words)`);
    if (lopsided) issues.push('Section lengths are unbalanced');
  }

  const faqs = Array.isArray(research?.faqs) ? research.faqs : Array.isArray(research?.faq) ? research.faq : [];
  const hasFaq = article.headings.some((h) => /faq|frequently asked|common questions/i.test(h.text))
    || article.headings.filter((h) => /\?\s*$/.test(h.text)).length >= 2;
  if (!faqs.length || hasFaq) score += 10; else issues.push('No FAQ section although competitor research shows FAQs');

  const firstH2 = article.segments.findIndex((s) => s.heading?.level === 2);
  const introWords = article.segments.slice(0, firstH2 === -1 ? 1 : firstH2).reduce((a, s) => a + s.words, 0);
  score += 10 * Math.min(1, introWords / 25);
  if (introWords < 25) issues.push('Introduction is missing or too short');

  const h2s = article.headings.filter((h) => h.level === 2);
  const tail = article.blocks.slice(-2).join(' ');
  if ((h2s.length && CONCLUSION_RE.test(h2s[h2s.length - 1].text)) || /\b(in conclusion|to sum up|in summary|finally)\b/i.test(tail)) score += 10;
  else issues.push('No conclusion section');

  const lastQuarter = article.blocks.slice(-Math.max(2, Math.ceil(article.blocks.length / 4))).join(' ');
  if (CTA_RE.test(lastQuarter) || article.headings.some((h) => CTA_RE.test(h.text))) score += 10; else issues.push('No call to action near the end');

  return { score: round1(clamp(score)), issues };
}

// ---------------------------------------------------------------- on-page

export function scoreOnPage(meta = {}, primaryKeyword = '', article = null) {
  const issues = [];
  let score = 0;
  const title = String(meta.seoTitle || '').trim();
  const desc = String(meta.metaDescription || '').trim();
  const slug = String(meta.slug || '').trim();
  const h1 = String(meta.h1 || article?.headings?.find((h) => h.level === 1)?.text || '').trim();

  if (!title) issues.push('SEO title missing');
  else if (title.length > 60) { score += 25 * Math.max(0, 1 - (title.length - 60) / 30); issues.push(`SEO title is ${title.length} characters; keep it at 60 or fewer`); }
  else score += title.length >= 15 ? 25 : 25 * (title.length / 15);

  if (!desc) issues.push('Meta description missing');
  else if (desc.length < 120) { score += 25 * (desc.length / 120); issues.push(`Meta description is ${desc.length} characters; aim for 120-160`); }
  else if (desc.length > 160) { score += 25 * Math.max(0, 1 - (desc.length - 160) / 40); issues.push(`Meta description is ${desc.length} characters; aim for 120-160`); }
  else score += 25;

  if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) && slug.length <= 75) score += 20;
  else issues.push(slug ? 'Slug should be lowercase words separated by hyphens (max 75 characters)' : 'Slug missing');

  const kt = tokenize(primaryKeyword);
  if (!h1) issues.push('H1 missing');
  else if (kt.length) {
    const ht = tokenize(h1);
    const exact = countIn(ht, kt) > 0;
    if (exact) score += 20; else if (kt.every((t) => ht.includes(t))) score += 12; else issues.push('H1 does not contain the primary keyword');
    if ((exact || kt.every((t) => ht.includes(t))) && ht.length >= 3 && ht.length <= 20 && countIn(ht, kt) <= 1) score += 10;
    else if (exact) issues.push('H1 is not a natural phrase around the primary keyword');
  }
  return { score: round1(clamp(score)), issues };
}

// ---------------------------------------------------------------- keywords

export function scoreKeywords(article, meta = {}, primaryKeyword = '') {
  const kt = tokenize(primaryKeyword);
  if (!kt.length) return { score: null, density: null, issues: ['No primary keyword to measure'] };
  const issues = [];
  if (!article.words) return { score: 0, density: 0, issues: ['Article has no body content'] };
  const has = (text) => { const t = tokenize(text); return countIn(t, kt) > 0 ? 1 : kt.every((x) => t.includes(x)) ? 0.6 : 0; };
  const h1 = meta.h1 || article.headings.find((h) => h.level === 1)?.text || '';
  const intro = wordsOf(article.text).slice(0, 100).join(' ');
  let score = 20 * has(meta.seoTitle) + 20 * has(h1) + 20 * has(intro);
  if (!has(meta.seoTitle)) issues.push('Primary keyword missing from SEO title');
  if (!has(h1)) issues.push('Primary keyword missing from H1');
  if (!has(intro)) issues.push('Primary keyword missing from the introduction');

  const bodyTokens = tokenize(article.text);
  const occ = countIn(bodyTokens, kt);
  const density = round1((occ / Math.max(1, article.words)) * 100 * 10) / 10;
  const [lo, hi] = DENSITY_BAND;
  if (density >= lo && density <= hi) score += 40;
  else if (density < lo) { score += 40 * (density / lo); issues.push(`Primary keyword density ${density}% is below ${lo}%`); }
  else { score += Math.max(0, 40 * (1 - (density - hi) / hi)); issues.push(`Primary keyword density ${density}% is above ${hi}%`); }

  const stuffedSentences = article.sentences.filter((s) => countIn(tokenize(s), kt) >= 3 || (isListLike(s) && countIn(tokenize(s), kt) >= 2)).length;
  const penalty = Math.min(40, (density > 3.5 ? (density - 3.5) * 8 : 0) + 10 * stuffedSentences);
  if (penalty > 0) issues.push('Primary keyword looks stuffed (too dense or repeated within sentences/lists)');
  return { score: round1(clamp(score - penalty)), density, issues };
}

// ---------------------------------------------------------------- grammar / readability (local proxies)

function syllables(word) {
  const w = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!w) return 1;
  const groups = w.replace(/e$/, '').match(/[aeiouy]+/g);
  return Math.max(1, groups ? groups.length : 1);
}

const PASSIVE_RE = /\b(?:is|are|was|were|been|being|be)\s+(?:\w+ly\s+)?\w+(?:ed|en)\b/i;

/** Proxy only: Flesch reading ease + sentence length + passive-voice and repetition heuristics. */
export function scoreGrammar(article) {
  const sents = article.sentences;
  if (!sents.length || article.words === 0) return { score: 0, flesch: null, issues: ['Article has no body content'] };
  const ws = sents.map((s) => wordsOf(s));
  const totalWords = ws.reduce((a, w) => a + w.length, 0) || 1;
  const avg = totalWords / sents.length;
  const syl = ws.flat().reduce((a, w) => a + syllables(w), 0);
  const flesch = round1(206.835 - 1.015 * avg - 84.6 * (syl / totalWords));
  const issues = [];
  let score = 100;
  if (avg > 22) { score -= Math.min(25, (avg - 22) * 2); issues.push(`Average sentence length is ${round1(avg)} words; shorten sentences`); }
  else if (avg < 8) score -= Math.min(15, (8 - avg) * 3);
  const longRatio = ws.filter((w) => w.length > 35).length / sents.length;
  if (longRatio > 0) { score -= Math.min(20, longRatio * 80); issues.push('Some sentences exceed 35 words'); }
  if (flesch < 30) { score -= Math.min(20, (30 - flesch) * 0.5); issues.push(`Reading ease (Flesch proxy ${flesch}) is hard`); }
  const passive = sents.filter((s) => PASSIVE_RE.test(s)).length / sents.length;
  if (passive > 0.25) { score -= Math.min(15, (passive - 0.25) * 60); issues.push('Heavy passive voice'); }
  const repeats = (article.text.match(/\b([\p{L}]{2,})\s+\1\b/giu) || []).length;
  if (repeats) { score -= Math.min(20, repeats * 4); issues.push('Repeated adjacent words found'); }
  const lower = sents.filter((s) => /^\p{Ll}/u.test(s)).length / sents.length;
  score -= Math.min(10, lower * 30);
  const dupes = sents.length - new Set(sents.map((s) => s.toLowerCase())).size;
  if (dupes) { score -= Math.min(20, (dupes / sents.length) * 50); issues.push('Duplicate sentences found'); }
  if (article.words < 100) score *= article.words / 100;
  return { score: round1(clamp(score)), flesch, avgSentenceWords: round1(avg), issues };
}

// ---------------------------------------------------------------- weights

/** Keep only known keys with non-negative numbers; fall back to defaults when unusable. */
export function resolveWeights(settings) {
  const given = settings?.scoreWeights;
  const out = {};
  let sum = 0;
  for (const k of Object.keys(SCORE_WEIGHTS)) {
    const v = given && typeof given[k] === 'number' && Number.isFinite(given[k]) && given[k] >= 0 ? given[k] : null;
    out[k] = v;
    sum += v ?? 0;
  }
  if (!given || sum <= 0) return { ...SCORE_WEIGHTS };
  for (const k of Object.keys(out)) if (out[k] == null) out[k] = SCORE_WEIGHTS[k];
  return out;
}

/** Effective weights summing to 100 over dimensions with a non-null score; others get 0. */
export function renormalizeWeights(weights, dims) {
  const keys = Object.keys(weights);
  const avail = keys.filter((k) => dims[k] != null && Number.isFinite(dims[k]));
  const sum = avail.reduce((a, k) => a + weights[k], 0);
  const out = Object.fromEntries(keys.map((k) => [k, 0]));
  if (!avail.length) return out;
  for (const k of avail) out[k] = sum > 0 ? (weights[k] / sum) * 100 : 100 / avail.length;
  return out;
}

// ---------------------------------------------------------------- AI judgement

const AI_SCHEMA = {
  type: 'object',
  required: ['searchIntent', 'topicRelevance', 'completeness'],
  properties: {
    searchIntent: { type: 'number' },
    topicRelevance: { type: 'number' },
    completeness: { type: 'number' },
    factualRisks: { type: 'array', maxItems: 10, items: { type: 'object', required: ['claim'], properties: { claim: { type: 'string', maxLength: 400 }, reason: { type: 'string', maxLength: 400 } } } },
    missingSections: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 200 } },
    recommendations: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 300 } }
  }
};

const AI_SYSTEM = [
  'You are a strict SEO content editor scoring one article. Score honestly from 0 to 100; do not inflate scores.',
  'searchIntent: does the article satisfy the search intent of the topic and primary keyword?',
  'topicRelevance: does it stay on topic and cover the right scope for the audience?',
  'completeness: is it complete, useful and accurate enough that a reader needs no other source?',
  'factualRisks: list claims that look unsupported, risky or likely inaccurate (empty array if none).',
  'missingSections and recommendations: concrete, short improvements.',
  'Return JSON: {"searchIntent":n,"topicRelevance":n,"completeness":n,"factualRisks":[{"claim":"","reason":""}],"missingSections":[""],"recommendations":[""]}.'
].join(' ');

async function assessWithAi({ article, meta, topic, research, settings, deps }) {
  if (article.words < 30) return null;
  const call = deps.callStudioAi || defaultCallStudioAi;
  try {
    const res = await call({
      db: deps.db, env: deps.env, user: deps.user, projectId: deps.projectId, deps: deps.aiDeps,
      feature: FEATURE, system: AI_SYSTEM, schema: AI_SCHEMA, model: settings?.model || undefined,
      maxTokens: 1500, timeoutMs: 60000, totalTimeoutMs: 70000,
      data: {
        topic: { name: topic?.name || null, primaryKeyword: topic?.primaryKeyword || topic?.primary_keyword || null, intent: topic?.intent || null },
        meta: { seoTitle: meta?.seoTitle || '', metaDescription: meta?.metaDescription || '' },
        headings: article.headings.map((h) => `H${h.level}: ${h.text}`).slice(0, 60),
        competitorSubtopics: (research?.coveredSubtopics || research?.covered_subtopics || []).slice(0, 30),
        faqs: (research?.faqs || []).slice(0, 15),
        articleText: article.text.slice(0, 14000)
      }
    });
    const json = res?.json;
    if (!json || !validate(AI_SCHEMA, json).ok) return null;
    const n = (v) => round1(clamp(Number(v)));
    const strs = (a) => (Array.isArray(a) ? a.filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim()) : []);
    return {
      searchIntent: n(json.searchIntent), topicRelevance: n(json.topicRelevance), completeness: n(json.completeness),
      factualRisks: (Array.isArray(json.factualRisks) ? json.factualRisks : []).filter((r) => r && typeof r.claim === 'string').map((r) => ({ claim: r.claim, reason: typeof r.reason === 'string' ? r.reason : '' })),
      missingSections: strs(json.missingSections), recommendations: strs(json.recommendations)
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- main

/** Trim a term-coverage result for storage (additive details in score_json). */
const cut = (r) => ({ total: r.total ?? 0, covered: (r.covered || []).slice(0, 30), missing: (r.missing || []).slice(0, 30), ...(r.stuffed ? { stuffed: r.stuffed.slice(0, 30) } : {}) });

const avg = (nums) => { const a = nums.filter((n) => n != null); return a.length ? round1(a.reduce((x, y) => x + y, 0) / a.length) : null; };

export async function scoreArticle({ html, meta = {}, topic = {}, semantic = null, research = {}, settings = {}, deps = {} } = {}) {
  const article = parseArticle(html);
  const m = meta || {};
  const kw = String(topic?.primaryKeyword || topic?.primary_keyword || topic?.name || '').trim();
  const terms = semanticTerms(semantic);

  const entity = scoreTermCoverage(article, terms.entities);
  const nlp = scoreTermCoverage(article, terms.nlp);
  const ngram = scoreTermCoverage(article, terms.ngrams);
  const unique = scoreTermCoverage(article, terms.uniqueNgrams);
  const skip = scoreSkipGrams(article, terms.skipGrams);
  const supportingTopics = [
    ...topicNames(topic?.supportingTopics), ...topicNames(topic?.siblingTopics),
    ...topicNames(research?.coveredSubtopics || research?.covered_subtopics || research?.subtopics)
  ];
  const supporting = scoreSupporting(article, supportingTopics);
  const structure = scoreStructure(article, research || {});
  const grammar = scoreGrammar(article);
  const keywords = scoreKeywords(article, m, kw);
  const onpage = scoreOnPage(m, kw, article);

  const ai = await assessWithAi({ article, meta: m, topic, research, settings, deps });
  const risks = ai ? Math.min(15, ai.factualRisks.length * 3) : 0;

  const breakdown = {
    searchIntent: ai ? ai.searchIntent : null,
    topicRelevance: ai ? ai.topicRelevance : null,
    entityCoverage: entity.score,
    nlpCoverage: nlp.score,
    ngramCoverage: ngram.score,
    uniqueNgramCoverage: unique.score,
    skipGramContextual: skip.score,
    supportingCoverage: supporting.score,
    completeness: ai ? round1(clamp(ai.completeness - risks)) : null,
    structure: structure.score,
    grammar: grammar.score,
    keywordOptimization: keywords.score,
    onPageSeo: onpage.score
  };
  const dimensions = {
    intent: avg([breakdown.searchIntent, breakdown.topicRelevance]),
    entities: breakdown.entityCoverage,
    semantic: avg([breakdown.nlpCoverage, breakdown.ngramCoverage, breakdown.uniqueNgramCoverage, breakdown.skipGramContextual]),
    supporting: breakdown.supportingCoverage,
    completeness: breakdown.completeness,
    structure: breakdown.structure,
    grammar: breakdown.grammar,
    keywords: breakdown.keywordOptimization,
    onpage: breakdown.onPageSeo
  };

  const configured = resolveWeights(settings);
  const effective = renormalizeWeights(configured, dimensions);
  let overall = Object.keys(effective).reduce((a, k) => a + (dimensions[k] ?? 0) * effective[k] / 100, 0);
  const capApplied = (100 * article.words) / MIN_FULL_SCORE_WORDS < overall;
  overall = Math.min(overall, (100 * article.words) / MIN_FULL_SCORE_WORDS);
  overall = round1(clamp(overall));

  // partial = the AI-judged dimensions are unavailable; deterministic dimensions with nothing to measure are listed separately.
  const partial = !ai;
  const notMeasured = Object.keys(dimensions).filter((k) => dimensions[k] == null && !['intent', 'completeness'].includes(k));

  const recs = [];
  const add = (s) => { if (s && !recs.includes(s)) recs.push(s); };
  for (const r of ai?.recommendations || []) add(r);
  for (const s of ai?.missingSections || []) add(`Add a section on: ${s}`);
  for (const r of ai?.factualRisks || []) add(`Verify or remove claim: ${r.claim}`);
  for (const i of [...structure.issues, ...onpage.issues, ...keywords.issues, ...grammar.issues]) add(i);
  if (entity.missing.length) add(`Work these entities into natural sentences: ${entity.missing.slice(0, 6).join(', ')}`);
  if (nlp.missing.length) add(`Cover these related terms in context: ${nlp.missing.slice(0, 6).join(', ')}`);
  if (supporting.missing?.length) add(`Cover supporting topics: ${supporting.missing.slice(0, 5).join(', ')}`);
  if (entity.stuffed.length + nlp.stuffed.length + ngram.stuffed.length) add('Reduce repetition of over-used terms; extra repeats earn no credit.');
  if (article.words < MIN_FULL_SCORE_WORDS) add(`Article is short (${article.words} words); expand it with useful detail.`);
  if (partial && !ai) add('AI-judged dimensions (intent, relevance, completeness) are unavailable; the score is partial.');

  return {
    overall,
    breakdown,
    dimensions,
    missingEntities: entity.missing.slice(0, 30),
    missingConcepts: [...nlp.missing, ...(skip.missing || [])].slice(0, 30),
    missingNgrams: [...ngram.missing, ...unique.missing].slice(0, 30),
    recommendations: recs.slice(0, 20),
    partial,
    aiAssessment: ai,
    details: {
      entities: cut(entity), nlp: cut(nlp), ngrams: cut(ngram), uniqueNgrams: cut(unique), skipGrams: cut(skip), supporting: cut(supporting),
      structure: { issues: structure.issues.slice(0, 30) },
      onPage: { issues: onpage.issues.slice(0, 30) },
      keywords: { issues: keywords.issues.slice(0, 30), density: keywords.density ?? null },
      grammar: { issues: grammar.issues.slice(0, 30), flesch: grammar.flesch ?? null, avgSentenceWords: grammar.avgSentenceWords ?? null },
      wordCount: article.words,
      capApplied
    },
    methodology: {
      version: SCORING_VERSION,
      weights: Object.fromEntries(Object.entries(effective).map(([k, v]) => [k, round1(v)])),
      configuredWeights: configured,
      notes: NOTES,
      notMeasured,
      wordCount: article.words,
      fleschProxy: grammar.flesch ?? null,
      primaryKeywordDensity: keywords.density ?? null
    },
    label: LABEL
  };
}
