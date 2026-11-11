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
const TOPIC_COUNT = 12;
const THIN_PAGE_MIN = 5;
const GOOD_STATES = new Set(['new', 'updated', 'unchanged']);

const STOP_WORDS = new Set((
  'a about above after again against all also am an and any are aren as at be because been before being below between both but by ' +
  'can cannot could did do does doing down during each few for from further had has have having he her here hers him his how ' +
  'i if in into is it its just me more most my no nor not now of off on once only or other our ours out over own same she should so ' +
  'some such than that the their theirs them then there these they this those through to too under until up us very was we were ' +
  'what when where which while who whom why will with would you your yours ' +
  'home contact about login logout signin signup register privacy policy terms conditions menu cart checkout copyright rights reserved ' +
  'search skip content navigation nav page pages click here read more learn view next previous back top blog news faq sitemap cookies cookie ' +
  'account www com http https html'
).split(/\s+/).filter(Boolean));

const TOKEN_RE = /[\p{L}\p{M}\p{N}]+/gu;
// Punctuation that separates phrases so bigrams never bridge "A | B" or "A, B".
const SEGMENT_RE = /[.,;:|!?()[\]{}<>"“”«»/\\–—•\n\r\t]+| - | – | — /;

const len = (s) => Array.from(s).length;
const isKeepable = (t) => len(t) >= 3 && !/^\p{N}+$/u.test(t) && !STOP_WORDS.has(t);

/** Returns arrays of keepable-token runs (a stop-word or short token breaks a run). */
function runsOf(text) {
  const runs = [];
  for (const seg of String(text ?? '').toLowerCase().split(SEGMENT_RE)) {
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
  return { uni, bi };
}

function rank(counts, seeded) {
  return [...counts.entries()]
    .filter(([k, n]) => n >= 2 || seeded.has(k))
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .slice(0, MAX_TERMS)
    .map(([k]) => k);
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
  return { terms: rank(uc, seedU), phrases: rank(bc, seedB) };
}

function domainStem(domain) {
  const host = String(domain ?? '').trim().toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/[/?#].*$/, '').replace(/^www\./, '');
  return host.split('.')[0] || '';
}

function pageText(p) {
  return [p?.title, p?.h1, p?.meta_description].map((s) => String(s ?? '').trim()).filter(Boolean).join(' . ');
}

function uniqueSortedTexts(pages) {
  return [...new Set((pages || []).map(pageText).filter(Boolean))].sort().slice(0, MAX_PAGES);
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

/** Pure. `brandVariations` (from settings) are merged into brandTerms. */
export function buildContext({ project, description = null, pages = [], brandVariations = [] }) {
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
    description: description ?? null,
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
  const all = await listPages(userId, projectId, { limit: MAX_PAGES }, db);
  const pages = all.filter((p) => Number(p.status_code) === 200 && GOOD_STATES.has(p.state)).slice(0, MAX_PAGES);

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
