// Keyword difficulty, calculated. No AI and no I/O: the same evidence always gives the same numbers.
//
// Every factor is 0-100 (higher = harder to compete) or null when there is not enough evidence. Missing factors are
// left out and the other weights are rescaled; they never count as zero.

export const KD_VERSION = 'kd-1';
export const KD_WEIGHTS = { domain: 20, backlinks: 20, content: 15, topical: 15, onPage: 15, serp: 15 };
export const MIN_ITEMS = 3;

const clamp = (n) => Math.min(100, Math.max(0, n));
const average = (values) => values.reduce((sum, v) => sum + v, 0) / values.length;
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const numbers = (values) => (values || []).filter((v) => typeof v === 'number' && Number.isFinite(v));
const enough = (items) => Array.isArray(items) && items.length >= MIN_ITEMS;

export function kdBand(score) {
  if (!Number.isFinite(score)) return null;
  if (score <= 20) return 'Very Easy';
  if (score <= 40) return 'Easy';
  if (score <= 60) return 'Medium';
  if (score <= 80) return 'Hard';
  return 'Very Hard';
}

const words = (text) => String(text || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];

/** Every keyword word appears in the text as a whole word (hyphens and slashes count as spaces). */
export function containsKeyword(text, keyword) {
  const wanted = words(keyword);
  if (!wanted.length) return false;
  const have = new Set(words(text));
  return wanted.every((w) => have.has(w));
}

const syllables = (word) => {
  const w = word.replace(/e$/, '');
  return Math.max(1, (w.match(/[aeiouy]+/g) || []).length);
};

/** Flesch reading ease, clamped to 0-100 (higher = easier to read). English only. */
export function readability(text) {
  const list = words(text);
  if (!list.length) return 0;
  const sentences = Math.max(1, (String(text).match(/[.!?]+(\s|$)/g) || []).length);
  const total = list.reduce((sum, w) => sum + syllables(w), 0);
  return Math.round(clamp(206.835 - 1.015 * (list.length / sentences) - 84.6 * (total / list.length)));
}

export function domainScore(ranks) {
  const values = numbers(ranks);
  return enough(values) ? Math.round(clamp(median(values))) : null;
}

/** 25 * log10(1 + referring domains): about 10,000 referring domains is full marks. */
export function backlinkScore(counts) {
  const values = numbers(counts);
  return enough(values) ? Math.round(median(values.map((n) => clamp(25 * Math.log10(1 + Math.max(0, n)))))) : null;
}

export function contentScore(pages) {
  if (!enough(pages)) return null;
  return Math.round(average(pages.map((p) => clamp(
    Math.min(1, (p.words || 0) / 2000) * 40
    + Math.min(1, (Array.isArray(p.subheadings) ? p.subheadings.length : p.subheadings || 0) / 8) * 25
    + ([p.lists, p.tables, p.images].filter((n) => n > 0).length / 3) * 15
    + clamp(p.readability || 0) * 0.2,
  ))));
}

const phraseIn = (haystack, phrase) => haystack.includes(` ${words(phrase).join(' ')} `);

/** terms: [{ term, pages }]. Core = on at least half the pages; the score is the average share of the core each page covers. */
export function topicalScore(pages, terms) {
  if (!enough(pages)) return null;
  const half = Math.ceil(pages.length / 2);
  const coreTerms = (terms || []).filter((t) => t.pages >= half && words(t.term).length)
    .sort((a, b) => b.pages - a.pages).slice(0, 40).map((t) => t.term);
  if (!coreTerms.length) return null;
  const score = Math.round(average(pages.map((p) => {
    const text = ` ${words(p.text).join(' ')} `;
    return (100 * coreTerms.filter((term) => phraseIn(text, term)).length) / coreTerms.length;
  })));
  return { score, coreTerms };
}

export function onPageScore(pages, keyword) {
  if (!enough(pages)) return null;
  return Math.round(average(pages.map((p) => {
    const checks = [p.title, p.h1, p.url, p.metaDescription, p.firstParagraph].map((text) => containsKeyword(text, keyword));
    checks.push((p.subheadings || []).some((text) => containsKeyword(text, keyword)));
    return (100 * checks.filter(Boolean).length) / checks.length;
  })));
}

const isInnerPage = (url) => {
  try { return new URL(url).pathname.replace(/\/+$/, '') !== ''; } catch { return false; }
};

export function serpScore(results, keyword) {
  if (!enough(results)) return null;
  const titled = results.filter((r) => containsKeyword(r.title, keyword)).length / results.length;
  const inner = results.filter((r) => isInnerPage(r.url)).length / results.length;
  return Math.round(60 * titled + 40 * inner);
}

const weighted = (factors, ids) => {
  const used = ids.filter((id) => Number.isFinite(factors[id]?.score));
  if (!used.length) return null;
  const total = used.reduce((sum, id) => sum + KD_WEIGHTS[id], 0);
  return Math.round(used.reduce((sum, id) => sum + factors[id].score * KD_WEIGHTS[id], 0) / total);
};

/** factors: { domain|backlinks|content|topical|onPage|serp: { score, source } | { reason } }. */
export function combine(factors, readablePages) {
  const used = Object.keys(KD_WEIGHTS).filter((id) => Number.isFinite(factors[id]?.score));
  const coverage = used.reduce((sum, id) => sum + KD_WEIGHTS[id], 0);
  const scorable = readablePages >= MIN_ITEMS;
  const overall = scorable ? weighted(factors, Object.keys(KD_WEIGHTS)) : null;
  let confidence = 'Low';
  if (coverage >= 85 && readablePages >= 7) confidence = 'High';
  else if (coverage >= 60 && readablePages >= 5) confidence = 'Medium';
  return {
    overall,
    contentDifficulty: scorable ? weighted(factors, ['content', 'topical', 'onPage']) : null,
    competitorDifficulty: scorable ? weighted(factors, ['domain', 'backlinks']) : null,
    serpCompetition: scorable ? weighted(factors, ['serp']) : null,
    band: kdBand(overall),
    provisional: ['domain', 'backlinks', 'serp'].some((id) => !used.includes(id)),
    confidence,
    coverage,
    weights: Object.fromEntries(used.map((id) => [id, Math.round((1000 * KD_WEIGHTS[id]) / coverage) / 10])),
  };
}
