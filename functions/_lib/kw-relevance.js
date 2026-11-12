/**
 * Pure relevance rules for GSC keywords. No I/O. Keyword text is only ever treated as data.
 * `final` results are trusted without AI; everything else is uncertain (needs AI / review).
 * The costly error is a wrongly FINAL irrelevant (hidden forever), so only HARD junk is ever
 * final-irrelevant; zero overlap, soft flags and low scores always go to AI.
 */
import { createHash } from 'node:crypto';

export const RELEVANCE_VERSION = 2;
export const HIGHLY_RELEVANT_MIN = 80;
export const SOFT_WORDS = 8;
export const SOFT_LENGTH = 80;
export const HARD_WORDS = 12;
export const HARD_LENGTH = 100;

const FINAL_HIGH_MIN = 85;
const FINAL_LOW_MAX = 10;

// Small, configurable lists. Spam terms are skipped when the business context itself uses the term.
export const SPAM_TERMS = Object.freeze([
  'porn', 'porno', 'xxx', 'nude', 'nudes', 'nsfw', 'hentai', 'onlyfans', 'escort', 'escorts',
  'viagra', 'cialis', 'casino', 'casinos', 'poker', 'gambling', 'jackpot',
  'torrent', 'torrents', 'putlocker', 'fmovies', 'airdrop', 'airdrops'
]);
const SPAM_PHRASE_RE = /\b(?:free\s+)?(?:movies?|songs?|mp3|apk|games?)\s+(?:free\s+)?download\b|\bwatch\s+(?:\w+\s+)?online\s+free\b|\bbitcoin\s+doubler\b/u;
const SPAM_PHRASE_WORDS = ['movie', 'movies', 'game', 'games', 'song', 'songs', 'mp3', 'apk'];
export const NAV_BRANDS = Object.freeze([
  'youtube', 'facebook', 'instagram', 'gmail', 'amazon', 'netflix', 'whatsapp', 'twitter', 'tiktok', 'linkedin', 'ebay', 'olx', 'daraz'
]);
const NAV_GENERIC = new Set(['login', 'log', 'in', 'signin', 'sign', 'up', 'signup', 'app', 'download', 'apk', 'near', 'me', 'com', 'www', 'official', 'site', 'website', 'mobile', 'free', 'online', 'web', 'store']);
const DEV_TOKENS = new Set(['asp', 'node', 'vue', 'socket', 'next', 'nuxt', 'react', 'express', 'three', 'chart', 'd3', 'angular', 'ember', 'backbone', 'nest', 'dot', 'ajax', 'jquery', 'gatsby', 'deno', 'bun']);
const URL_TLDS = new Set(['com', 'org', 'net', 'io', 'co', 'pk', 'in', 'uk', 'us', 'info', 'biz', 'app', 'dev', 'ai', 'xyz', 'online', 'site', 'store', 'shop']);
const HOST_RE = /^(?:[a-z0-9][a-z0-9-]*\.)+([a-z]{2,})$/u;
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
  // needs_review = real GSC keywords the AI has not judged yet (e.g. DeepSeek has no credit): shown, never hidden.
  return category === 'highly_relevant' || category === 'relevant' || category === 'needs_review';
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

/** Words that appear anywhere in the context (terms, phrases, name, domain, description). */
function contextWords(ctx) {
  const set = new Set();
  for (const t of [...(ctx.terms || []), ...(ctx.phrases || []), ctx.name, ctx.domain, ctx.description]) {
    for (const w of normalizeKeyword(t).match(TOKEN_RE) || []) set.add(w);
  }
  return set;
}

/**
 * Hard flags make a keyword final-irrelevant; soft flags only lower the score (never final).
 * When unsure a flag is not raised.
 */
function junkFlags(norm, tokens, ctx, brandHit, hasOverlap, ctxWords) {
  const hard = [];
  const soft = [];
  const words = norm.split(' ');

  // another site's URL / hostname
  if (!brandHit) {
    const explicit = /^https?:\/\//.test(norm) || words.some((w) => w.startsWith('www.'));
    let hostLike = false;
    if (!explicit && words.length <= 3) {
      for (const w of words) {
        const m = HOST_RE.exec(w);
        if (!m || !URL_TLDS.has(m[1])) continue;
        const known = w.split('.').some((l) => DEV_TOKENS.has(l) || ctxWords.has(l));
        if (!known) hostLike = true;
      }
    }
    if (explicit || hostLike) hard.push("looks like another site's URL");
  }

  // mostly digits/symbols, unless the numbers/words are part of the business context
  const compact = norm.replace(/\s/g, '');
  if (compact.length && !brandHit && !hasOverlap) {
    const letters = (compact.match(/\p{L}/gu) || []).length;
    const numberInCtx = tokens.some((t) => /\p{N}/u.test(t) && ctxWords.has(t));
    if (letters / compact.length < 0.4 && !numberInCtx) hard.push('mostly digits or symbols');
  }

  if (!brandHit) {
    // spam is final only for whole-word matches with no overlap with the context; with overlap it is just a penalty
    const spamToken = tokens.some((t) => SPAM_TERMS.includes(t) && !ctxWords.has(t));
    const spamPhrase = SPAM_PHRASE_RE.test(norm) && !tokens.some((t) => SPAM_PHRASE_WORDS.includes(t) && ctxWords.has(t));
    if (spamToken) (hasOverlap ? soft : hard).push(hasOverlap ? 'spam term' : 'adult/pharma/casino spam');
    else if (spamPhrase) (hasOverlap ? soft : hard).push(hasOverlap ? 'spam phrase' : 'spam/piracy query');
  }

  if (tokens.length > HARD_WORDS || Array.from(norm).length > HARD_LENGTH) {
    // a long tail that overlaps the business is only penalised (AI decides); final only with zero overlap
    if (hasOverlap) soft.push('very long query');
    else hard.push(`longer than ${HARD_WORDS} words or ${HARD_LENGTH} characters`);
  }
  else if (tokens.length >= SOFT_WORDS || Array.from(norm).length > SOFT_LENGTH) soft.push('very long query');

  // navigational query for another brand
  if (!brandHit) {
    const nav = tokens.find((t) => NAV_BRANDS.includes(t) && !ctxWords.has(t));
    if (nav) {
      const rest = tokens.filter((t) => t !== nav);
      if (rest.length <= 2 && rest.every((t) => NAV_GENERIC.has(t))) hard.push(`navigational query for ${nav}`);
      else soft.push(`mentions ${nav}`);
    }
  }

  // script differs from the (Latin) context: soft only, the AI decides
  const ctxLatin = (ctx.terms || []).length === 0 || LATIN_RE.test((ctx.terms || []).join(''));
  if (ctxLatin) {
    const letters = Array.from(compact).filter((c) => LETTER_RE.test(c));
    if (letters.length >= 3 && letters.filter((c) => !LATIN_RE.test(c)).length / letters.length > 0.5) soft.push('non-Latin script');
  }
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

  // domain stem as a whole token
  const stem = domainStem(ctx.domain);
  const stemJoined = stem.replace(/-+/g, '');
  if (stemJoined.length >= 4 && (tokens.includes(stemJoined) || (stem.includes('-') && wholeWord(stem.replace(/-+/g, ' ')).test(norm)))) {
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
    total += w ?? 1.5;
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
  const hasOverlap = signals.length > 0 || matchedCount > 0;
  const { hard, soft } = junkFlags(norm, tokens, ctx, brandHit, hasOverlap, contextWords(ctx));
  if (hard.length) score = Math.min(score, 5);
  else {
    if (soft.length) score = Math.max(0, score - 30);
    if (brandHit) score = Math.max(score, 80);
  }
  score = Math.round(Math.max(0, Math.min(100, score)));

  // final: clear matches (>= 2 independent signals), or HARD junk in a non-thin context.
  let final = false;
  if (!hard.length && score >= FINAL_HIGH_MIN && signals.length >= 2) final = true;
  else if (!thin && hard.length > 0 && score <= FINAL_LOW_MAX) final = true;

  const category = categoryForScore(score, settings);
  let reason;
  if (hard.length) reason = `Junk: ${hard[0]}`;
  else if (evidence.length) reason = `Matches ${evidence.slice(0, 3).join('; ')}`;
  else reason = 'No overlap with the business context';
  return { score, category, reason: reason.slice(0, 140), final };
}
