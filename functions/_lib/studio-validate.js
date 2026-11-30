/**
 * Stage "validate" (spec 12): quality assurance of the CURRENT article version before it can be published.
 * Result -> studio_articles.validation = { version, versionId, checkedAt, status, summary, checks[], originality,
 * factualFlags[], approvalRequired, nextStatus, optimization (kept from studio-optimize.js) }.
 * Each check = { id, label, status: pass|warn|fail, blocking, messages[] }. Only 'fail' blocks.
 *
 * Final article status:
 *   any failing check            -> needs_review (failing checks listed in last_error)
 *   all pass, approval required  -> needs_review (a human approves; Task 6.4 moves it to ready_to_publish)
 *   all pass, no approval needed -> ready_to_publish   (an already ready_to_publish article stays so)
 * Statuses past review (draft / publishing / published) are never changed here, only the validation record.
 *
 * Honesty rules: originality is ALWAYS 'not independently checked' (no checker is integrated); duplicate-content
 * risk is a word 5-gram shingle containment measure, never a plagiarism-free claim; unsupported factual claims are
 * flagged for a human, never removed; link checks are capped and a timeout is "unchecked", not "broken".
 */
import { registerHandler } from './studio-jobs.js';
import { loadTopic, loadCompetitorPages } from './studio-competitors.js';
import { getStudioSettings } from './studio-settings.js';
import { parseArticle } from './studio-scoring.js';
import { checkLinks, MAX_INTERNAL_LINKS } from './studio-links.js';
import { listPages as realListPages } from './sync-crawl-store.js';
import { findArticle, updateArticle, loadVersions, scoreVersion, nowOf } from './studio-articles.js';
import { stripHtml } from '../api/content/semantic-writer/editor.js';
import { maybeEnqueueAutoPublish } from './studio-publish.js';

export const VALIDATION_VERSION = 'validate-1';
export const SHINGLE_SIZE = 5;
export const DUPLICATE_WARN = 0.25;   // share of the article's 5-grams that also occur in one source text
export const DUPLICATE_FAIL = 0.5;
export const MAX_LINK_CHECKS = 12;
export const MIN_WORDS = 300;
export const ORIGINALITY = Object.freeze({ status: 'not independently checked', checker: null, note: 'No plagiarism / originality checker is integrated. Duplicate-content risk below is an internal n-gram overlap estimate, not proof of originality.' });
const MAX_SOURCE_CHARS = 200000;

const parseJson = (v, fallback) => {
  if (v == null || v === '') return fallback;
  if (typeof v === 'object') return v;
  try { return JSON.parse(v); } catch { return fallback; }
};
const permanent = (message) => Object.assign(new Error(message), { retryable: false });
const wordsOf = (s) => (String(s || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []);
const check = (id, label, status, messages) => ({ id, label, status, blocking: status === 'fail', messages: messages.length ? messages : ['OK'] });
const band = (value, { pass, warn }) => (value == null ? null : value >= pass ? 'pass' : value >= warn ? 'warn' : 'fail');

// ---------------------------------------------------------------- pure checks

/** Set of word n-gram shingles of a text. */
export function shingles(text, n = SHINGLE_SIZE) {
  const w = wordsOf(String(text).slice(0, MAX_SOURCE_CHARS));
  const out = new Set();
  for (let i = 0; i + n <= w.length; i += 1) out.add(w.slice(i, i + n).join(' '));
  return out;
}

/** containment = share of A's shingles found in B (the plagiarism-style measure); jaccard for reference. */
export function overlap(a, b) {
  if (!a.size || !b.size) return { containment: 0, jaccard: 0 };
  let both = 0;
  for (const s of a) if (b.has(s)) both += 1;
  return { containment: both / a.size, jaccard: both / (a.size + b.size - both) };
}

export function checkDuplicateContent(html, sources, { warnAt = DUPLICATE_WARN, failAt = DUPLICATE_FAIL } = {}) {
  const mine = shingles(stripHtml(html));
  if (mine.size < 20) return check('duplicateContent', 'Duplicate-content risk', 'warn', ['The article is too short to measure duplicate-content overlap reliably.']);
  const hits = [];
  for (const s of sources) {
    const o = overlap(mine, shingles(s.text));
    if (o.containment >= warnAt) hits.push({ source: s.label, kind: s.kind, containment: Number(o.containment.toFixed(2)), jaccard: Number(o.jaccard.toFixed(2)) });
  }
  hits.sort((a, b) => b.containment - a.containment);
  const checked = `${sources.length} source text${sources.length === 1 ? '' : 's'} compared (competitor pages and the project's own pages)`;
  if (!hits.length) return { ...check('duplicateContent', 'Duplicate-content risk', sources.length ? 'pass' : 'warn', [sources.length ? `No source shares ${Math.round(warnAt * 100)}% or more of this article's 5-word sequences (${checked}). This is not an originality check.` : 'No competitor or own-page text is stored to compare against; duplicate-content risk could not be measured.']), hits: [] };
  const worst = hits[0].containment;
  return {
    ...check('duplicateContent', 'Duplicate-content risk', worst >= failAt ? 'fail' : 'warn', hits.slice(0, 5).map((h) => `${Math.round(h.containment * 100)}% of the article's 5-word sequences also appear in ${h.kind} ${h.source}.`).concat([`Rewrite the overlapping passages in your own words. (${checked}.)`])),
    hits: hits.slice(0, 10)
  };
}

export function checkMetadata({ seoTitle, metaDescription, slug }) {
  const fails = [];
  const warns = [];
  const t = String(seoTitle || '').trim();
  const d = String(metaDescription || '').trim();
  const s = String(slug || '').trim();
  if (!t) fails.push('SEO title is missing.'); else if (t.length > 65) warns.push(`SEO title is ${t.length} characters (aim for 20-60; search results truncate above ~60).`); else if (t.length < 20) warns.push(`SEO title is only ${t.length} characters.`);
  if (!d) fails.push('Meta description is missing.'); else if (d.length > 165) warns.push(`Meta description is ${d.length} characters (aim for 70-160).`); else if (d.length < 70) warns.push(`Meta description is only ${d.length} characters (aim for 70-160).`);
  if (!s) fails.push('Slug is missing.'); else if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s)) fails.push(`Slug "${s}" is not URL-safe (lowercase letters, digits and hyphens only).`); else if (s.length > 75) warns.push(`Slug is ${s.length} characters; shorter is better.`);
  return check('metadata', 'Metadata (title, description, slug)', fails.length ? 'fail' : warns.length ? 'warn' : 'pass', [...fails, ...warns]);
}

export function checkHeadingHierarchy(parsed) {
  const h = parsed.headings;
  const fails = [];
  const warns = [];
  const h1 = h.filter((x) => x.level === 1).length;
  if (h1 === 0) fails.push('The article has no H1.'); else if (h1 > 1) fails.push(`The article has ${h1} H1 headings; use exactly one.`);
  if (h.length && h[0].level !== 1) warns.push('The first heading is not the H1.');
  for (let i = 1; i < h.length; i += 1) if (h[i].level > h[i - 1].level + 1) warns.push(`Heading level jumps from H${h[i - 1].level} to H${h[i].level} at "${h[i].text.slice(0, 60)}".`);
  const h2 = h.filter((x) => x.level === 2).length;
  if (parsed.words >= 600 && h2 < 2) warns.push('A long article should be broken into at least two H2 sections.');
  if (h.some((x) => !x.text)) warns.push('There is an empty heading.');
  return check('headingHierarchy', 'Heading hierarchy', fails.length ? 'fail' : warns.length ? 'warn' : 'pass', [...fails, ...warns.slice(0, 5)]);
}

// ---------------------------------------------------------------- data loading

async function loadSources(db, userId, projectId, topicId) {
  const sources = [];
  let competitors = [];
  try { competitors = await loadCompetitorPages(db, userId, projectId, topicId); } catch { competitors = []; }
  for (const p of competitors) if (p.content_text) sources.push({ kind: 'competitor', label: p.url, text: p.content_text });
  let snaps = [];
  try { snaps = (await db.query('SELECT url, title, text FROM studio_page_snapshots WHERE user_id = ? AND project_id = ? LIMIT 100', [userId, projectId])) || []; } catch { snaps = []; }
  for (const p of snaps) if (p.text) sources.push({ kind: 'own page', label: p.url, text: p.text });
  return sources;
}

const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; } };

// ---------------------------------------------------------------- handler

export async function runValidate(job, ctx) {
  const { db, deps = {}, env } = ctx;
  const userId = job.user_id;
  const projectId = job.project_id;
  const topicId = Number(job.topic_id || job.payload?.topicId);
  const now = nowOf(deps);
  const topic = await loadTopic(db, userId, projectId, topicId);
  if (!topic) throw permanent('Topic not found.');
  const article = await findArticle(db, userId, projectId, topicId);
  if (!article?.current_version_id) return { outcome: 'blocked', message: 'There is no generated article to validate yet.' };
  const versions = await loadVersions(db, article.id);
  const version = versions.find((v) => Number(v.id) === Number(article.current_version_id));
  if (!version?.content_html) return { outcome: 'blocked', message: 'The current article version has no content to validate.' };
  const settings = (await (deps.getStudioSettings || getStudioSettings)(userId, projectId, { db })) || {};

  let score = parseJson(version.score_json, null);
  if (!score) score = await scoreVersion({ db, env, deps, userId, projectId, topic, article, version, settings }); // validation needs the breakdown
  const html = version.content_html;
  const parsed = parseArticle(html);
  const ai = score.aiAssessment || null;
  const dims = score.dimensions || {};
  const checks = [];

  // judgement dimensions (from the scoring engine's AI assessment; never invented here)
  const judged = (id, label, value, extra = []) => {
    if (value == null) return check(id, label, 'warn', ['Not assessed: the AI-judged score dimensions were unavailable. Review manually.', ...extra]);
    const st = band(value, { pass: 70, warn: 50 });
    return check(id, label, st, [`${label} rated ${value}/100 (internal estimate).`, ...extra]);
  };
  checks.push(judged('topicRelevance', 'Topic relevance', ai?.topicRelevance ?? null));
  checks.push(judged('searchIntent', 'Search intent match', ai?.searchIntent ?? null));
  const completeness = judged('completeness', 'Completeness', ai ? score.breakdown?.completeness ?? null : null, (ai?.missingSections || []).slice(0, 5).map((s) => `Missing section suggested: ${s}`));
  if (parsed.words < MIN_WORDS) { completeness.status = 'fail'; completeness.blocking = true; completeness.messages.push(`The article has only ${parsed.words} words (minimum ${MIN_WORDS}).`); }
  else if (completeness.status === 'pass' && (ai?.missingSections || []).length) completeness.status = 'warn';
  checks.push(completeness);

  const semVals = [dims.entities, dims.semantic, dims.supporting].filter((n) => n != null);
  const semAvg = semVals.length ? Math.round((semVals.reduce((a, b) => a + b, 0) / semVals.length) * 10) / 10 : null;
  checks.push(semAvg == null
    ? check('semanticCoverage', 'Semantic coverage', 'warn', ['Not measured: no semantic terms or supporting topics were available.'])
    : check('semanticCoverage', 'Semantic coverage', band(semAvg, { pass: 70, warn: 45 }), [`Entity / semantic / supporting coverage averages ${semAvg}/100.`, ...(score.missingEntities || []).slice(0, 5).map((e) => `Entity not covered naturally: ${e}`)]));

  const grammarScore = dims.grammar ?? null;
  checks.push(grammarScore == null
    ? check('grammar', 'Grammar', 'warn', ['Not measured.'])
    : check('grammar', 'Grammar', band(grammarScore, { pass: 70, warn: 40 }), [`Local grammar proxy ${grammarScore}/100 (not a full grammar check).`]));
  const flesch = score.methodology?.fleschProxy ?? null;
  checks.push(flesch == null
    ? check('readability', 'Readability', 'warn', ['Not measured.'])
    : check('readability', 'Readability', flesch >= 30 ? 'pass' : 'warn', [`Flesch reading ease about ${flesch}${flesch < 30 ? ' (hard to read for a general audience)' : ''}.`]));

  checks.push(checkMetadata({ seoTitle: article.seo_title, metaDescription: article.meta_description, slug: article.slug }));
  checks.push(checkHeadingHierarchy(parsed));

  // links
  let siteHosts = new Set();
  try { siteHosts = new Set(((await (deps.listPages || ((u, p, o) => realListPages(u, p, o)))(userId, projectId, { limit: 300 })) || []).map((p) => hostOf(p.url)).filter(Boolean)); } catch { siteHosts = new Set(); }
  const suggestions = parseJson(article.internal_links, []) || [];
  const anchors = [...html.matchAll(/<a\b[^>]*\shref\s*=\s*"([^"]*)"/gi)].map((m) => m[1].replace(/&amp;/g, '&'));
  const isInternal = (u) => !/^https?:\/\//i.test(u) || siteHosts.has(hostOf(u));
  const internalAnchors = anchors.filter(isInternal);
  const externalAnchors = anchors.filter((u) => !isInternal(u));
  const linkMsgs = [`${internalAnchors.length} internal link${internalAnchors.length === 1 ? '' : 's'} in the text, ${suggestions.length} suggestion${suggestions.length === 1 ? '' : 's'} stored.`];
  let linkStatus = 'pass';
  if (!internalAnchors.length && !suggestions.length) { linkStatus = 'warn'; linkMsgs.push('No internal links or suggestions: add contextual links to related pages.'); }
  if (internalAnchors.length > MAX_INTERNAL_LINKS) { linkStatus = 'warn'; linkMsgs.push(`${internalAnchors.length} internal links is more than ${MAX_INTERNAL_LINKS}; keep linking natural.`); }
  checks.push(check('internalLinks', 'Internal links', linkStatus, linkMsgs));

  const refs = parseJson(version.meta, {})?.externalReferences || [];
  const unverified = refs.filter((r) => !r.verified);
  const refMsgs = [`${externalAnchors.length} external link${externalAnchors.length === 1 ? '' : 's'} in the text.`];
  if (unverified.length) refMsgs.push(`${unverified.length} suggested reference${unverified.length === 1 ? '' : 's'} are unverified: a human must confirm each source exists and supports the claim before citing it.`);
  checks.push(check('externalReferences', 'External references', unverified.length ? 'warn' : 'pass', refMsgs));

  const candidates = [];
  const seen = new Set();
  const addCandidate = (url, where) => { const key = url.replace(/#.*$/, ''); if (!/^https?:\/\//i.test(url) || seen.has(key)) return; seen.add(key); candidates.push({ url, where, status: 'suggested', planned: false }); };
  for (const u of anchors) addCandidate(u, 'article text');
  for (const l of suggestions) if (!l.planned) addCandidate(String(l.url || ''), 'link suggestion');
  const toCheck = candidates.slice(0, MAX_LINK_CHECKS);
  let results = [];
  try { results = await (deps.checkLinks || checkLinks)(toCheck, { fetchImpl: deps.fetchPage }); } catch { results = toCheck.map((c) => ({ ...c, checked: false })); }
  const broken = results.filter((r) => r.status === 'broken');
  const unchecked = results.filter((r) => r.checked === false).length + Math.max(0, candidates.length - toCheck.length);
  const brokenMsgs = broken.map((r) => `Broken link (${r.httpStatus || r.checkError || 'unreachable'}): ${r.url} (${r.where})`);
  if (unchecked) brokenMsgs.push(`${unchecked} link${unchecked === 1 ? '' : 's'} could not be checked (timeout or over the ${MAX_LINK_CHECKS}-link cap); not proven broken.`);
  if (!candidates.length && !brokenMsgs.length) brokenMsgs.push('No absolute links to check.');
  checks.push(check('brokenLinks', 'Broken links', broken.length ? 'fail' : unchecked ? 'warn' : 'pass', brokenMsgs));

  const sources = await loadSources(db, userId, projectId, topicId);
  const dup = checkDuplicateContent(html, sources);
  const { hits, ...dupCheck } = dup;
  checks.push(dupCheck);

  const risks = ai?.factualRisks || [];
  const factualFlags = risks.map((r) => ({ claim: r.claim, reason: r.reason || '' }));
  checks.push(ai
    ? check('factualConsistency', 'Factual consistency', risks.length ? 'warn' : 'pass', risks.length ? risks.slice(0, 10).map((r) => `Unsupported or risky claim for human review: "${r.claim}"${r.reason ? ` - ${r.reason}` : ''}`).concat(['Claims are flagged, not removed.']) : ['The AI assessment flagged no unsupported claims. This is not a fact check.'])
    : check('factualConsistency', 'Factual consistency', 'warn', ['Not assessed: the AI assessment was unavailable. A human should fact-check the article.']));

  const failing = checks.filter((c) => c.status === 'fail');
  const summary = { pass: checks.filter((c) => c.status === 'pass').length, warn: checks.filter((c) => c.status === 'warn').length, fail: failing.length };
  const approvalRequired = settings.requireArticleApproval !== false;
  let nextStatus;
  if (failing.length) nextStatus = 'needs_review';
  else if (article.status === 'ready_to_publish') nextStatus = 'ready_to_publish';
  else nextStatus = approvalRequired ? 'needs_review' : 'ready_to_publish';

  const prev = parseJson(article.validation, {}) || {};
  const validation = {
    ...prev, version: VALIDATION_VERSION, versionId: Number(version.id), checkedAt: now.toISOString(), status: failing.length ? 'fail' : 'pass', summary, checks,
    originality: { ...ORIGINALITY }, factualFlags, duplicateOverlap: hits || [], approvalRequired, nextStatus
  };
  const fields = { validation: JSON.stringify(validation), last_error: failing.length ? `Validation failed: ${failing.map((c) => c.label).join(', ')}`.slice(0, 1000) : null };
  if (['generating', 'optimizing', 'needs_review', 'ready_to_publish'].includes(article.status)) fields.status = nextStatus;
  await updateArticle(db, article, fields, now);
  // Auto-publish hook: a no-op unless the owner enabled AND authorized autoPublish (default off); never fails validation.
  try { await maybeEnqueueAutoPublish({ db, userId, projectId, article: { ...article, status: fields.status || article.status, validation: fields.validation }, settings, failing: failing.length, nextStatus }); } catch { /* publishing is optional; the validation result stands */ }
  return {
    outcome: 'done', message: failing.length ? `Validation failed: ${failing.map((c) => c.id).join(', ')}. Article needs review.` : `Validation passed (${summary.warn} warning${summary.warn === 1 ? '' : 's'}); article is ${nextStatus === 'needs_review' ? 'awaiting approval' : 'ready to publish'}.`,
    resultRef: { articleId: article.id, status: validation.status, fail: failing.length, warn: summary.warn }
  };
}

registerHandler('studio.validate', runValidate);
