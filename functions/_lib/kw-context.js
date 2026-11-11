/**
 * Business context for keyword relevance classification. Built ONLY from the project row,
 * the saved description/brand variations and already-crawled pages (never fetches the site).
 * Every store function takes an optional trailing `db`; all queries use bound params only
 * (no cross-table string comparisons, so the prod user_projects collation is irrelevant).
 */
import { createHash } from 'node:crypto';
import { defaultDb, ready, toSqlUtc } from './sync-store.js';
import { listPages } from './sync-crawl-store.js';
import { getKwSettings } from './kw-settings.js';

export const CONTEXT_VERSION = 1;
const MAX_TERMS = 300;
const MAX_PAGES = 200;
const MAX_PAGE_FETCHES = 5;
const MAX_DESCRIPTION = 2000;
const MAX_SEED_TERMS = 150;
const MAX_SEED_PHRASES = 100;
const TOPIC_COUNT = 12;
const THIN_PAGE_MIN = 5;
const GOOD_STATES = new Set(['new', 'updated', 'unchanged']);

const STOP_WORDS = new Set((
  'a above after again against all also am an and any are aren as at be because been before being below between both but by ' +
  'can cannot could did do does doing down during each few for from further had has have having he her here hers him his how ' +
  'i if in into is it its just me more most my no nor not now of off on once only or other our ours out over own same she should so ' +
  'some such than that the their theirs them then there these they this those through to too under until up us very was we were ' +
  'what when where which while who whom why will with would you your yours ' +
  // pure UI boilerplate only; business words (home, search, content, news, blog, account, policy, terms, about, contact...) are
  // deliberately NOT here and are handled by the frequency rule.
  'login logout signin signup cart checkout cookie cookies privacy copyright skip menu www com http https html php nav navigation ' +
  'dont cant isnt youre wont didnt doesnt couldnt wouldnt shouldnt arent wasnt werent hasnt havent ive ill thats theres heres whats ' +
  'footer header sidebar toggle close open click read share follow subscribe newsletter'
).split(/\s+/).filter(Boolean));

const SHORT_OK = new Set(['ai', 'hr', 'uk', 'seo', '3d', 'ux', 'ui', 'vr', 'ar', 'iot']);

const TOKEN_RE = /[\p{L}\p{M}\p{N}]+/gu;
// Punctuation that separates phrases so bigrams never bridge "A | B" or "A, B".
const SEGMENT_RE = /[.,;:|!?()[\]{}<>"“”«»/\\–—•\n\r\t]+| - | – | — /;

const len = (s) => Array.from(s).length;
const isKeepable = (t) => (len(t) >= 3 || SHORT_OK.has(t)) && !/^\p{N}+$/u.test(t) && !STOP_WORDS.has(t);

const normalise = (text) => String(text ?? '').toLowerCase().replace(/(?<=[\p{L}\p{N}])['’`](?=[\p{L}\p{N}])/gu, '');
const HYPHEN_RE = /[\p{L}\p{M}\p{N}]+(?:-[\p{L}\p{M}\p{N}]+)+/gu;

/** Returns arrays of keepable-token runs (a stop-word or short token breaks a run). */
function runsOf(text) {
  const runs = [];
  for (const seg of normalise(text).split(SEGMENT_RE)) {
    let cur = [];
    for (const t of seg.match(TOKEN_RE) || []) {
      if (isKeepable(t)) cur.push(t);
      else { if (cur.length) runs.push(cur); cur = []; }
    }
    if (cur.length) runs.push(cur);
  }
  return runs;
}

function termsOf(text) {
  const uni = new Set();
  const bi = new Set();
  for (const run of runsOf(text)) {
    for (let i = 0; i < run.length; i++) {
      uni.add(run[i]);
      if (i + 1 < run.length) bi.add(`${run[i]} ${run[i + 1]}`);
    }
  }
  // hyphenated words: joined form (e-commerce -> ecommerce) and spaced phrase, only when no part is a
  // stop-word or digits-only (drops up-to-date, step-by-step, one-on-one, phone numbers)
  for (const w of normalise(text).match(HYPHEN_RE) || []) {
    const parts = w.split('-');
    if (parts.some((x) => STOP_WORDS.has(x) || /^\p{N}+$/u.test(x))) continue;
    const alpha = parts.every((x) => /^[\p{L}\p{M}]+$/u.test(x)) && parts.some((x) => len(x) >= 3);
    if (alpha && isKeepable(parts.join(''))) uni.add(parts.join(''));
    if (parts.every(isKeepable) || (alpha && parts.length === 2)) bi.add(parts.join(' '));
  }
  return { uni, bi };
}

function rank(counts, seeded, maxSeeds) {
  const byWeight = (x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0);
  const entries = [...counts.entries()];
  // seeds (name/domain/description) are force-included before the cap; others need >= 2 texts
  const forced = entries.filter(([k]) => seeded.has(k)).sort(byWeight).slice(0, maxSeeds);
  const forcedSet = new Set(forced.map(([k]) => k));
  const rest = entries.filter(([k, n]) => !forcedSet.has(k) && n >= 2).sort(byWeight);
  return [...forced, ...rest].slice(0, MAX_TERMS).sort(byWeight).map(([k]) => k);
}

/**
 * Pure. Terms/phrases by document frequency across distinct texts; a term needs >= 2 texts
 * unless it also occurs in `seedTexts` (name/domain/description).
 */
export function extractTerms(texts, seedTexts = []) {
  const uc = new Map();
  const bc = new Map();
  const distinct = new Set((texts || []).map((t) => String(t ?? '').trim().toLowerCase()).filter(Boolean));
  for (const t of distinct) {
    const { uni, bi } = termsOf(t);
    for (const u of uni) uc.set(u, (uc.get(u) || 0) + 1);
    for (const b of bi) bc.set(b, (bc.get(b) || 0) + 1);
  }
  const seedU = new Set();
  const seedB = new Set();
  for (const s of seedTexts || []) {
    const { uni, bi } = termsOf(s);
    for (const u of uni) { seedU.add(u); if (!uc.has(u)) uc.set(u, 1); }
    for (const b of bi) { seedB.add(b); if (!bc.has(b)) bc.set(b, 1); }
  }
  return { terms: rank(uc, seedU, MAX_SEED_TERMS), phrases: rank(bc, seedB, MAX_SEED_PHRASES) };
}

function domainStem(domain) {
  const host = String(domain ?? '').trim().toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/[/?#].*$/, '').replace(/^www\./, '');
  return host.split('.')[0] || '';
}

function pageText(p) {
  return [p?.title, p?.h1, p?.meta_description].map((s) => String(s ?? '').trim()).filter(Boolean).join(' . ');
}

/**
 * Top-200 distinct page texts. In ensureContext the cut already happened by id order (listPages is id DESC =
 * most recently inserted first); the last_crawled_at preference below only matters when buildContext is called
 * directly with more than 200 pages. Ties by text so the
 * choice is deterministic), returned sorted so the result is independent of input order.
 */
function uniqueSortedTexts(pages) {
  const items = (pages || []).map((p) => ({ t: pageText(p), at: p?.last_crawled_at ? String(p.last_crawled_at) : '' })).filter((x) => x.t);
  items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
  return [...new Set(items.map((x) => x.t))].slice(0, MAX_PAGES).sort();
}

function brandTermsOf(project, variations) {
  const out = new Set();
  const stem = domainStem(project?.domain || project?.full_url);
  if (stem) {
    out.add(stem);
    if (stem.includes('-')) {
      out.add(stem.replace(/-+/g, ''));
      out.add(stem.split('-').filter(Boolean).join(' '));
    }
  }
  const name = String(project?.project_name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (name) {
    out.add(name);
    for (const t of name.match(TOKEN_RE) || []) if (isKeepable(t)) out.add(t);
  }
  for (const v of variations || []) {
    const s = String(v ?? '').trim().toLowerCase();
    if (s) out.add(s);
  }
  out.delete('');
  return [...out];
}

const capDescription = (d) => (d ? Array.from(String(d)).slice(0, MAX_DESCRIPTION).join('') : null);

/**
 * Pure. `brandVariations` (from settings) are merged into brandTerms.
 * NOTE: name, description and brandTerms are raw user text; downstream AI prompts must
 * serialise them as JSON data and never interpolate them into instruction text.
 */
export function buildContext({ project, description: rawDescription = null, pages = [], brandVariations = [] }) {
  const description = rawDescription ? capDescription(rawDescription) : null;
  const name = project?.project_name ?? null;
  const domain = project?.domain ?? null;
  const texts = uniqueSortedTexts(pages);
  const stem = domainStem(domain || project?.full_url);
  const seeds = [name, stem.replace(/-+/g, ' '), description].filter(Boolean);
  const { terms, phrases } = extractTerms(texts, seeds);
  return {
    name,
    domain,
    description: description || null,
    terms,
    phrases,
    brandTerms: brandTermsOf(project, brandVariations),
    topics: phrases.slice(0, TOPIC_COUNT),
    thin: texts.length < THIN_PAGE_MIN && !description
  };
}

function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

/** sha256 of canonical JSON of the build inputs; stable under input reordering. */
export function contextHash({ name = null, domain = null, description = null, brandVariations = [], pages = [] } = {}) {
  const input = {
    name: name ?? null,
    domain: domain ?? null,
    description: capDescription(description),
    brandVariations: [...new Set((brandVariations || []).map((s) => String(s).trim().toLowerCase()).filter(Boolean))].sort(),
    pageTexts: uniqueSortedTexts(pages)
  };
  return createHash('sha256').update(canonical(input)).digest('hex');
}

function parseStored(v) {
  if (v && typeof v === 'object') return v;
  try { return JSON.parse(v); } catch { return null; }
}

/**
 * Loads (or rebuilds when inputs changed / version bumped / forced) the stored context.
 * Returns null for a project the user does not own.
 */
export async function ensureContext(userId, projectId, { db = defaultDb, force = false, now = new Date() } = {}) {
  await ready(db);
  const project = await db.queryOne(
    'SELECT user_id, project_id, domain, full_url, project_name FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1',
    [userId, projectId]
  );
  if (!project) return null;
  const settings = (await getKwSettings(userId, projectId, db)) || {};
  const pages = [];
  for (let i = 0; i < MAX_PAGE_FETCHES && pages.length < MAX_PAGES; i++) {
    const batch = await listPages(userId, projectId, { limit: 200, offset: i * 200 }, db);
    for (const p of batch) if (Number(p.status_code) === 200 && GOOD_STATES.has(p.state)) pages.push(p);
    if (batch.length < 200) break;
  }
  pages.length = Math.min(pages.length, MAX_PAGES);

  const description = settings.description ?? null;
  const brandVariations = settings.brandVariations || [];
  const hash = contextHash({ name: project.project_name, domain: project.domain, description, brandVariations, pages });

  if (!force) {
    const row = await db.queryOne(
      'SELECT context, content_hash, version FROM project_business_context WHERE user_id = ? AND project_id = ? LIMIT 1',
      [userId, projectId]
    );
    if (row && row.content_hash === hash && Number(row.version) === CONTEXT_VERSION) {
      const stored = parseStored(row.context);
      if (stored) return { context: stored, changed: false };
    }
  }

  const context = buildContext({ project, description, pages, brandVariations });
  await db.insert(
    `INSERT INTO project_business_context (user_id, project_id, context, content_hash, version, built_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE context = VALUES(context), content_hash = VALUES(content_hash),
       version = VALUES(version), built_at = VALUES(built_at)`,
    [userId, projectId, JSON.stringify(context), hash, CONTEXT_VERSION, toSqlUtc(now)]
  );
  return { context, changed: true };
}
