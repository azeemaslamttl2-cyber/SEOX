/**
 * Pure relevance rules for GSC keywords. No I/O. Keyword text is only ever treated as data.
 * `final` results are trusted without AI; everything else is uncertain (needs AI / review).
 */
import { createHash } from 'node:crypto';

export const RELEVANCE_VERSION = 1;
export const HIGHLY_RELEVANT_MIN = 80;
export const MAX_WORDS = 8;
export const MAX_LENGTH = 80;

const FINAL_HIGH_MIN = 85;
const FINAL_LOW_MAX = 10;
const RICH_CONTEXT_TERMS = 10;

// Small, configurable list. Skipped when the business context itself uses the term.
export const SPAM_TERMS = Object.freeze([
  'porn', 'porno', 'xxx', 'nude', 'nudes', 'nsfw', 'hentai', 'onlyfans', 'escort', 'escorts',
  'viagra', 'cialis', 'casino', 'casinos', 'poker', 'gambling', 'jackpot'
]);

const URL_TLDS = 'com|net|org|io|co|info|biz|us|uk|de|fr|in|pk|ae|app|dev|ai|xyz|shop|online|site|edu|gov|tv|me';
const URL_RE = new RegExp(`(^(https?:\\/\\/|www\\.))|(\\b[a-z0-9][a-z0-9-]*\\.(${URL_TLDS})(\\/|\\b))`, 'iu');
const TOKEN_RE = /[\p{L}\p{M}\p{N}]+/gu;
const LATIN_RE = /\p{Script=Latin}/u;
const LETTER_RE = /\p{L}/u;
const QUERY_STOP = new Set((
  'the and for with from that this you your are was how what when where who why can does into have has not but our out all any ' +
  'best top near free online new'
).split(' '));
const SHORT_OK = new Set(['ai', 'hr', 'uk', 'seo', 'ux', 'ui', 'vr', 'ar', 'iot']);

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wholeWord = (needle) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(needle)}(?![\\p{L}\\p{N}])`, 'u');

export function normalizeKeyword(k) {
  return String(k ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
    .trim();
}

export function keywordHash(k) {
  return createHash('sha256').update(normalizeKeyword(k)).digest('hex');
}

export function categoryForScore(score, settings = {}) {
  const visibleMin = Number.isFinite(settings?.visibleMinScore) ? settings.visibleMinScore : 60;
  const partialMin = Number.isFinite(settings?.partialMinScore) ? settings.partialMinScore : 40;
  const s = Number(score);
  if (s >= Math.max(HIGHLY_RELEVANT_MIN, visibleMin)) return 'highly_relevant';
  if (s >= visibleMin) return 'relevant';
  if (s >= partialMin) return 'partially_relevant';
  return 'irrelevant';
}

/** Single source of truth for the visibility rule. */
export function isVisible({ category, override_state: override } = {}) {
  if (override === 'relevant') return true;
  if (override === 'irrelevant') return false;
  return category === 'highly_relevant' || category === 'relevant';
}

const stripPlural = (t) => (t.length > 3 && t.endsWith('s') ? t.slice(0, -1) : t);
const keepable = (t) => (t.length >= 3 || SHORT_OK.has(t)) && !/^\p{N}+$/u.test(t) && !QUERY_STOP.has(t);

function domainStem(domain) {
  const host = String(domain ?? '').trim().toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/[/?#].*$/, '').replace(/^www\./, '');
  return host.split('.')[0] || '';
}

function strongBrandTerms(context) {
  const stem = domainStem(context.domain);
  const nameTokens = normalizeKeyword(context.name).match(TOKEN_RE) || [];
  const multiName = nameTokens.length > 1;
  const out = [];
  for (const raw of context.brandTerms || []) {
    const b = normalizeKeyword(raw);
    if (b.length < 3) continue;
    // a single word of a multi-word name (e.g. "shoes" of "Acme Shoes") is a generic term, not a brand
    const weak = multiName && !b.includes(' ') && nameTokens.includes(b) && b !== stem && b !== stem.replace(/-+/g, '');
    if (!weak) out.push(b);
  }
  return out;
}

function junkFlags(norm, tokens, context, brandHit) {
  const hard = [];
  const soft = [];
  const compact = norm.replace(/\s/g, '');
  if (!brandHit && URL_RE.test(norm)) hard.push('looks like another site\'s URL');
  if (compact.length) {
    const alnum = (compact.match(/[\p{L}]/gu) || []).length;
    if (alnum / compact.length < 0.4) hard.push('mostly digits or symbols');
  }
  const ctxTerms = new Set(context.terms || []);
  if (!brandHit && tokens.some((t) => SPAM_TERMS.includes(t) && !ctxTerms.has(t))) hard.push('adult/pharma/casino spam');
  const ctxLatin = (context.terms || []).length === 0
    || (context.terms.join('').match(LATIN_RE) !== null);
  if (ctxLatin) {
    const letters = Array.from(compact).filter((c) => LETTER_RE.test(c));
    if (letters.length >= 3) {
      const nonLatin = letters.filter((c) => !LATIN_RE.test(c)).length;
      if (nonLatin / letters.length > 0.5) hard.push('non-Latin text for a Latin-language business');
    }
  }
  if (tokens.length > MAX_WORDS) soft.push(`more than ${MAX_WORDS} words`);
  if (Array.from(norm).length > MAX_LENGTH) soft.push(`longer than ${MAX_LENGTH} characters`);
  return { hard, soft };
}

export function scoreByRules(keyword, context = {}, settings = {}) {
  const norm = normalizeKeyword(keyword);
  const tokens = norm.match(TOKEN_RE) || [];
  const ctx = context || {};
  const thin = !!ctx.thin;
  const signals = [];
  const evidence = [];
  let best = 0;
  const use = (value, label) => { best = Math.max(best, value); signals.push(label); };

  if (!norm) {
    return { score: 0, category: 'irrelevant', reason: 'Empty keyword', final: !thin };
  }

  // brand (branded queries are relevant to the business)
  const brands = strongBrandTerms(ctx);
  const brandMatch = brands.find((b) => wholeWord(b).test(norm));
  if (brandMatch) { use(88, 'brand'); evidence.push(`brand term "${brandMatch}"`); }

  // domain stem inside the (space-less) query
  const stem = domainStem(ctx.domain).replace(/-+/g, '');
  if (stem.length >= 4 && norm.replace(/[^\p{L}\p{N}]/gu, '').includes(stem)) {
    use(80, 'domain');
    evidence.push('domain name');
  }

  // phrases
  const phrases = Array.isArray(ctx.phrases) ? ctx.phrases : [];
  const exact = phrases.find((p) => normalizeKeyword(p) === norm);
  if (exact) { use(92, 'phrase'); evidence.push(`exact topic "${exact}"`); }
  else {
    const part = phrases.find((p) => { const n = normalizeKeyword(p); return n.includes(' ') && wholeWord(n).test(norm); });
    if (part) { use(82, 'phrase'); evidence.push(`topic phrase "${part}"`); }
  }

  // term overlap, weighted by rank order (earlier terms weigh more)
  const terms = Array.isArray(ctx.terms) ? ctx.terms : [];
  const weights = new Map();
  terms.forEach((t, i) => {
    const w = 1 + (terms.length - i) / terms.length;
    for (const form of [t, stripPlural(t)]) if (!weights.has(form)) weights.set(form, w);
  });
  const qTokens = tokens.filter(keepable);
  let total = 0;
  let matched = 0;
  let matchedCount = 0;
  const matchedWords = [];
  for (const t of qTokens) {
    const w = weights.get(t) ?? weights.get(stripPlural(t)) ?? null;
    const base = w ?? 1.5;
    total += base;
    if (w != null) { matched += w; matchedCount += 1; matchedWords.push(t); }
  }
  const ratio = total > 0 ? matched / total : 0;
  if (matchedCount > 0) {
    let termScore = ratio * 80;
    if (matchedCount === 1) termScore = Math.min(termScore, 60);
    if (ratio >= 0.5) signals.push('terms');
    best = Math.max(best, termScore);
    evidence.push(`terms ${matchedWords.slice(0, 4).join(', ')}`);
  }

  let score = best > 0 ? Math.min(100, best + Math.max(0, signals.length - 1) * 5) : 0;

  const brandHit = !!brandMatch;
  const { hard, soft } = junkFlags(norm, tokens, ctx, brandHit);
  if (hard.length) score = Math.min(score, 5);
  else if (soft.length) score = Math.max(0, score - 30);
  score = Math.round(Math.max(0, Math.min(100, score)));

  const zeroOverlap = signals.length === 0 && matchedCount === 0;
  let final = false;
  if (!hard.length && score >= FINAL_HIGH_MIN && signals.length >= 2) final = true;
  else if (!thin && score <= FINAL_LOW_MAX
    && (hard.length > 0 || soft.length > 0 || (zeroOverlap && terms.length >= RICH_CONTEXT_TERMS))) final = true;

  const category = categoryForScore(score, settings);
  let reason;
  if (hard.length) reason = `Junk: ${hard[0]}`;
  else if (soft.length && score <= FINAL_LOW_MAX) reason = `Junk: ${soft[0]}`;
  else if (evidence.length) reason = `Matches ${evidence.slice(0, 3).join('; ')}`;
  else reason = 'No overlap with the business context';
  return { score, category, reason: reason.slice(0, 140), final };
}
