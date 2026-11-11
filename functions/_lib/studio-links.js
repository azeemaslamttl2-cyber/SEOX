/**
 * Internal link suggestions for Studio articles (spec 13): ONLY from known site pages (crawl) and sibling Studio
 * articles (parent <-> supporting). Anchor text comes from the article's own text or the target's keywords.
 * Nothing here edits the live site; results are stored as suggestions on studio_articles.internal_links.
 */
import { contentTokens, jaccard } from './studio-topics.js';
import { listPages as realListPages } from './sync-crawl-store.js';
import { fetchPage } from './sync-crawl-fetch.js';
import { stripHtml } from '../api/content/semantic-writer/editor.js';

export const MAX_INTERNAL_LINKS = 8;
export const WORDS_PER_LINK = 150;
export const LINK_CHECK_TIMEOUT_MS = 6000;
const SKIP_PAGE_STATES = new Set(['removed', 'blocked', 'error']);

const norm = (u) => String(u || '').trim().replace(/#.*$/, '').replace(/\/+$/, '').toLowerCase();
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const words = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').split(' ').filter(Boolean);

/** Paragraph / list text only (headings and existing anchors are not link locations). */
export function linkableText(html) {
  const src = String(html || '').replace(/<a\b[^>]*>[\s\S]*?<\/a>/gi, ' ');
  const blocks = [];
  const re = /<(p|li|td|blockquote)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let m;
  while ((m = re.exec(src))) blocks.push(stripHtml(m[2]));
  return blocks.join(' \n ');
}

/** Finds an exact phrase (whole words, case-insensitive) in the text; returns it as written, or ''. */
export function findPhrase(text, phrase) {
  const p = String(phrase || '').trim();
  if (!p || p.length < 3) return '';
  const m = new RegExp(`(?<![\\p{L}\\p{N}])${esc(p).replace(/\s+/g, '\\s+')}(?![\\p{L}\\p{N}])`, 'iu').exec(text);
  return m ? m[0].replace(/\s+/g, ' ') : '';
}

/** Longest 2-4 word run of the target's words that appears in the text (anchor taken from the article). */
function bestSubPhrase(text, label) {
  const w = String(label || '').split(/\s+/).filter(Boolean);
  for (let n = Math.min(4, w.length); n >= 2; n -= 1) {
    for (let i = 0; i + n <= w.length; i += 1) {
      const hit = findPhrase(text, w.slice(i, i + n).join(' '));
      if (hit) return hit;
    }
  }
  return '';
}

function anchorFor(text, target) {
  for (const label of [target.primaryKeyword, target.name, target.title]) {
    const hit = findPhrase(text, label);
    if (hit) return { anchor: hit, inText: true };
  }
  for (const label of [target.title, target.name, target.primaryKeyword]) {
    const hit = bestSubPhrase(text, label);
    if (hit) return { anchor: hit, inText: true };
  }
  return { anchor: '', inText: false };
}

/**
 * Candidate targets: crawled site pages + the topic's parent / siblings / children that have a Studio article.
 * Studio articles have no live URL yet, so they are addressed by their planned relative slug.
 */
export async function collectLinkTargets({ db, userId, projectId, topic, topics = [], articles = [], deps = {} }) {
  const out = [];
  let pages = [];
  try {
    const fn = deps.listPages || ((u, p, o) => realListPages(u, p, o));
    pages = (await fn(userId, projectId, { limit: 300 })) || [];
  } catch { pages = []; }
  for (const p of pages) {
    if (!p?.url || SKIP_PAGE_STATES.has(p.state)) continue;
    if (p.status_code && Number(p.status_code) >= 400) continue;
    out.push({ kind: 'page', url: p.url, title: p.title || p.h1 || '', name: p.h1 || p.title || '', primaryKeyword: '' });
  }
  const byId = new Map(topics.map((t) => [Number(t.id), t]));
  const parent = topic.parent_id != null ? byId.get(Number(topic.parent_id)) : null;
  const related = [];
  if (parent) related.push({ t: parent, rel: 'parent' });
  for (const t of topics) {
    if (Number(t.id) === Number(topic.id) || t.approval === 'rejected') continue;
    if (topic.parent_id != null && Number(t.parent_id) === Number(topic.parent_id)) related.push({ t, rel: 'sibling' });
    if (Number(t.parent_id) === Number(topic.id)) related.push({ t, rel: 'supporting' });
  }
  const artByTopic = new Map(articles.map((a) => [Number(a.topic_id), a]));
  for (const { t, rel } of related) {
    const a = artByTopic.get(Number(t.id));
    if (!a || !a.current_version_id) continue; // only articles that really exist
    const slug = a.slug || t.slug;
    if (!slug) continue;
    out.push({
      kind: 'article', rel, url: `/${String(slug).replace(/^\/+/, '')}`, planned: true, topicId: Number(t.id),
      title: a.title || t.name, name: t.name, primaryKeyword: t.primary_keyword || ''
    });
  }
  return out;
}

/**
 * Pure: choose and anchor at most `max` links. Parent (for a supporting article) and supporting children (for a main
 * article) come first; then AI suggestions that name a known target; then other targets that match the article text.
 */
export function suggestInternalLinks({ html, topic, targets, aiSuggestions = [], max = MAX_INTERNAL_LINKS }) {
  const text = linkableText(html);
  const wordCount = words(stripHtml(html)).length;
  const cap = Math.max(1, Math.min(max, Math.ceil(wordCount / WORDS_PER_LINK)));
  const chosen = [];
  const usedUrl = new Set();
  const usedAnchor = new Set();
  const selfTokens = contentTokens(topic.primary_keyword || topic.name);

  const add = (target, reason, force = false) => {
    const key = norm(target.url);
    if (usedUrl.has(key) || (chosen.length >= cap && !force) || chosen.length >= max) return false;
    let { anchor, inText } = anchorFor(text, target);
    if (!anchor) {
      if (target.kind !== 'article') return false; // site pages are only linked where the text already mentions them
      anchor = String(target.primaryKeyword || target.name || '').trim();
      if (!anchor) return false;
    }
    const a = anchor.toLowerCase();
    if (usedAnchor.has(a)) return false;
    usedUrl.add(key);
    usedAnchor.add(a);
    chosen.push({
      url: target.url, anchor, kind: target.kind === 'article' ? (target.rel || 'article') : 'page', title: target.title || target.name || '',
      reason, inText, planned: !!target.planned, topicId: target.topicId ?? null, status: 'suggested'
    });
    return true;
  };

  const articles = targets.filter((t) => t.kind === 'article');
  for (const t of articles.filter((x) => x.rel === 'parent')) add(t, 'Supporting article links to its parent topic.', true);
  for (const t of articles.filter((x) => x.rel === 'supporting')) add(t, 'Parent article links to a supporting article.');
  const known = new Map(targets.map((t) => [norm(t.url), t]));
  for (const s of aiSuggestions || []) {
    const t = known.get(norm(s?.url));
    if (t) add({ ...t, primaryKeyword: t.primaryKeyword || String(s.anchor || '') }, String(s.reason || 'Suggested while writing.').slice(0, 200));
  }
  const rest = [...articles.filter((x) => x.rel === 'sibling'), ...targets.filter((t) => t.kind === 'page')]
    .map((t) => ({ t, sim: jaccard(selfTokens, contentTokens(t.title || t.name)) }))
    // never link to something that is the same intent as this article (that would be a duplicate, not a link)
    .filter(({ sim }) => sim < 0.8)
    .sort((a, b) => b.sim - a.sim);
  for (const { t } of rest) add(t, 'Related page mentioned in the article.');
  return chosen;
}

/** GET (fetchPage has no HEAD) each non-planned link with a short timeout; 4xx/5xx marks it broken. */
export async function checkLinks(links, { fetchImpl = fetchPage, timeoutMs = LINK_CHECK_TIMEOUT_MS } = {}) {
  const check = async (link) => {
    if (link.planned || !/^https?:\/\//i.test(link.url)) return { ...link, checked: false };
    try {
      const res = await fetchImpl(link.url, { timeoutMs, maxBytes: 4096 });
      const status = Number(res?.status) || 0;
      if (status >= 400) return { ...link, status: 'broken', httpStatus: status, checked: true };
      return { ...link, status: 'ok', httpStatus: status, checked: true };
    } catch (error) {
      const code = error?.code || 'FETCH_FAILED';
      if (code === 'TIMEOUT') return { ...link, checked: false, checkError: 'TIMEOUT' }; // not proven broken
      return { ...link, status: 'broken', checked: true, checkError: String(code).slice(0, 40) };
    }
  };
  const out = [];
  for (let i = 0; i < links.length; i += 4) out.push(...await Promise.all(links.slice(i, i + 4).map(check)));
  return out;
}

export async function buildArticleLinks({ db, userId, projectId, topic, topics, articles, html, aiSuggestions, deps = {} }) {
  const targets = await collectLinkTargets({ db, userId, projectId, topic, topics, articles, deps });
  const suggested = suggestInternalLinks({ html, topic, targets, aiSuggestions });
  return (deps.checkLinks || checkLinks)(suggested, { fetchImpl: deps.fetchPage });
}
