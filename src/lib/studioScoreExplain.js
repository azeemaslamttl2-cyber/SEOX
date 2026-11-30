/**
 * Explains a stored Studio article score (score_json from functions/_lib/studio-scoring.js) category by category.
 * Pure and deterministic: every sentence is derived from stored numbers and evidence; nothing is invented, and
 * nothing here recalculates a score. The score is an internal content-quality estimate, not a Google ranking score.
 */

export const SCORE_LABEL = 'Internal content-quality score — not a Google ranking score';

export const SCORE_BANDS = [
  { min: 90, label: 'Excellent' }, { min: 80, label: 'Very good' }, { min: 70, label: 'Good' },
  { min: 50, label: 'Needs improvement' }, { min: 0, label: 'Poor' }
];
export const bandFor = (score) => (SCORE_BANDS.find((b) => Number(score) >= b.min) || SCORE_BANDS[SCORE_BANDS.length - 1]).label;

export const DIMENSIONS = [
  { key: 'intent', label: 'Search intent & topic relevance' },
  { key: 'entities', label: 'Entity coverage' },
  { key: 'semantic', label: 'Semantic terms (NLP, n-grams, skip-grams)' },
  { key: 'supporting', label: 'Supporting-topic coverage' },
  { key: 'completeness', label: 'Completeness & usefulness' },
  { key: 'structure', label: 'Content structure' },
  { key: 'grammar', label: 'Grammar & readability' },
  { key: 'keywords', label: 'Keyword optimization' },
  { key: 'onpage', label: 'On-page SEO (title, meta, slug, H1)' }
];

const STRONG = 80;
const OK = 60;
const MAX_LISTED = 8;
const r1 = (n) => Math.round(n * 10) / 10;
const isNum = (v) => v != null && v !== '' && Number.isFinite(Number(v));
const strs = (a) => (Array.isArray(a) ? a.filter((x) => typeof x === 'string' && x.trim()) : []);
const listed = (a, n = MAX_LISTED) => strs(a).slice(0, n).join(', ');

const statusOf = (pct) => (pct >= STRONG ? 'strong' : pct >= OK ? 'ok' : 'weak');
const priorityOf = (lost, pct) => {
  if (lost == null) return pct < OK ? 'high' : pct < STRONG ? 'medium' : 'low';
  return lost >= 8 ? 'high' : lost >= 3 ? 'medium' : 'low';
};

/** { evidence: string[], recommendation: string|null } for one dimension, from stored details only. */
function evidenceFor(key, q, d) {
  const ev = [];
  let rec = null;
  const termLine = (name, part, fallbackMissing) => {
    const total = part?.total;
    const missing = strs(part?.missing?.length ? part.missing : fallbackMissing);
    if (isNum(total) && total > 0) ev.push(`${(part.covered || []).length} of ${total} ${name} appear in natural sentences`);
    if (missing.length) ev.push(`Missing ${name}: ${listed(missing)}`);
    if (strs(part?.stuffed).length) ev.push(`Over-used ${name}: ${listed(part.stuffed, 5)} (repeats earn no extra credit)`);
    return missing;
  };
  switch (key) {
    case 'intent': {
      const a = q.aiAssessment;
      if (a) {
        if (isNum(a.searchIntent)) ev.push(`AI-judged search intent match: ${a.searchIntent}/100`);
        if (isNum(a.topicRelevance)) ev.push(`AI-judged topic relevance: ${a.topicRelevance}/100`);
        if (strs(a.missingSections).length) rec = `Add sections on: ${listed(a.missingSections, 5)}`;
      }
      break;
    }
    case 'entities': {
      const m = termLine('research entities', d?.entities, q.missingEntities);
      if (m.length) rec = `Work these entities into natural sentences and explain how they relate to the topic: ${listed(m, 6)}`;
      break;
    }
    case 'semantic': {
      const all = [];
      for (const [name, part] of [['NLP terms', d?.nlp], ['n-grams', d?.ngrams], ['unique n-grams', d?.uniqueNgrams], ['skip-gram relationships', d?.skipGrams]]) {
        if (part?.total > 0 || strs(part?.missing).length) all.push(...termLine(name, part, []));
      }
      if (!d) { const m = strs([...(q.missingConcepts || []), ...(q.missingNgrams || [])]); if (m.length) { ev.push(`Missing terms: ${listed(m)}`); all.push(...m); } }
      if (all.length) rec = `Cover these related terms in context: ${listed(all, 6)}`;
      break;
    }
    case 'supporting': {
      const m = termLine('supporting topics', d?.supporting, []);
      if (m.length) rec = `Cover supporting topics with their own headings or paragraphs: ${listed(m, 5)}`;
      break;
    }
    case 'completeness': {
      const a = q.aiAssessment;
      if (a) {
        if (isNum(a.completeness)) ev.push(`AI-judged completeness: ${a.completeness}/100`);
        if ((a.factualRisks || []).length) { ev.push(`${a.factualRisks.length} claim(s) flagged as unsupported`); rec = 'Verify or remove the flagged claims and add the missing detail.'; }
        if (strs(a.missingSections).length) ev.push(`Missing sections: ${listed(a.missingSections, 5)}`);
      }
      break;
    }
    case 'structure': {
      const i = strs(d?.structure?.issues); ev.push(...i);
      if (i.length) rec = i[0];
      break;
    }
    case 'grammar': {
      const i = strs(d?.grammar?.issues); ev.push(...i);
      if (isNum(d?.grammar?.flesch)) ev.push(`Reading ease (Flesch proxy): ${d.grammar.flesch}`);
      if (isNum(d?.grammar?.avgSentenceWords)) ev.push(`Average sentence length: ${d.grammar.avgSentenceWords} words`);
      if (i.length) rec = i[0];
      break;
    }
    case 'keywords': {
      const i = strs(d?.keywords?.issues); ev.push(...i);
      if (isNum(d?.keywords?.density)) ev.push(`Primary keyword density: ${d.keywords.density}% (target 0.5-2.5%)`);
      if (i.length) rec = i[0];
      break;
    }
    case 'onpage': {
      const i = strs(d?.onPage?.issues); ev.push(...i);
      if (i.length) rec = i[0];
      break;
    }
    default: break;
  }
  return { evidence: ev, recommendation: rec };
}

export function explainScore(quality) {
  if (!quality || !isNum(quality.score)) return null;
  const score = Number(quality.score);
  const dims = quality.dimensions || {};
  const weights = quality.methodology?.weights || null;
  const details = quality.details || null;
  const hasDetails = !!details;

  const categories = DIMENSIONS.map(({ key, label }) => {
    const raw = dims[key];
    const measured = isNum(raw);
    if (!measured) {
      return { key, label, measured: false, scorePct: null, weight: 0, earned: null, max: null, status: 'not_measured', pointsLost: 0, priority: null,
        explanation: `${label} was not measured for this version, so it neither adds nor removes points.`, evidence: [], recommendation: null };
    }
    const pct = r1(Math.max(0, Math.min(100, Number(raw))));
    const w = weights && isNum(weights[key]) ? Number(weights[key]) : null;
    const earned = w == null ? null : r1(pct * w / 100);
    const max = w == null ? null : r1(w);
    const pointsLost = w == null ? null : r1(w - pct * w / 100);
    const { evidence, recommendation } = hasDetails || key === 'intent' || key === 'completeness' || key === 'entities'
      ? evidenceFor(key, quality, details) : { evidence: [], recommendation: null };
    const status = statusOf(pct);
    const pointsText = earned == null ? '' : `, earning ${earned} of ${max} points`;
    return {
      key, label, measured: true, scorePct: pct, weight: w ?? 0, earned, max, status, pointsLost, priority: priorityOf(pointsLost, pct),
      explanation: `${label} scored ${pct}%${pointsText}.`, evidence, recommendation: pct >= 98 ? null : recommendation
    };
  });

  const sum = categories.reduce((a, c) => a + (c.earned ?? 0), 0);
  // A cap is only real when the engine said so; without recorded details only a gap of a full point counts.
  // Smaller gaps are rounding drift between the rounded dimensions, weights and stored score.
  const rawGap = Math.max(0, r1(sum - score));
  const capApplied = details ? details.capApplied === true : rawGap >= 1;
  const capPoints = capApplied ? rawGap : 0;

  const measuredCats = categories.filter((c) => c.measured);
  const strengths = measuredCats.filter((c) => c.status === 'strong').map((c) => `${c.label}: ${c.scorePct}%`);
  const issues = measuredCats.filter((c) => c.status !== 'strong' && (c.pointsLost == null || c.pointsLost >= 0.5))
    .sort((a, b) => (b.pointsLost ?? 0) - (a.pointsLost ?? 0) || (a.scorePct - b.scorePct))
    .map((c) => ({
      key: c.key, label: c.label, priority: c.priority, pointsLost: c.pointsLost ?? 0, evidence: c.evidence,
      recommendation: c.recommendation || `Improve ${c.label.toLowerCase()} (currently ${c.scorePct}%).`
    }));
  const opportunities = measuredCats.filter((c) => c.status === 'strong' && c.pointsLost != null && c.pointsLost >= 0.5)
    .sort((a, b) => b.pointsLost - a.pointsLost).map((c) => `${c.label}: ${c.pointsLost} points still available (${c.scorePct}%)`);
  if (capApplied && capPoints > 0) opportunities.push(`Article length caps the score by ${capPoints} points; expand the article to at least 300 words.`);

  return { score, band: bandFor(score), partial: !!quality.partial, capApplied, capPoints, categories, strengths, issues, opportunities, hasDetails, label: SCORE_LABEL };
}

/**
 * Real competitor benchmarks from the article-detail payload (detail.research). Only counts and averages that the
 * research actually stored; no competitor score exists in this system, so none is returned or implied.
 */
export function competitorBenchmarks(detail) {
  const pages = (detail?.research?.competitors || []).filter((p) => p && ['ok', 'fetched'].includes(p.status) && Number(p.wordCount) > 0);
  const depth = detail?.research?.summary?.depth || {};
  const num = (...vals) => { const v = vals.find((x) => isNum(x) && Number(x) > 0); return v == null ? null : Math.round(Number(v)); };
  const targets = { words: num(depth.avgWords, depth.words, depth.targetWords), headings: num(depth.avgH2, depth.h2Count, depth.headings) };
  if (!pages.length) {
    return { available: false, competitorsAnalyzed: 0, avgWords: null, avgHeadings: null, targets, note: 'Competitor benchmark unavailable: no competitor page was analysed for this topic.' };
  }
  const mean = (arr) => Math.round(arr.reduce((a, b) => a + b, 0) / arr.length);
  return {
    available: true, competitorsAnalyzed: pages.length,
    avgWords: mean(pages.map((p) => Number(p.wordCount))),
    avgHeadings: mean(pages.map((p) => (Array.isArray(p.headings) ? p.headings.length : 0))),
    targets, note: `Averages across ${pages.length} analysed competitor page${pages.length === 1 ? '' : 's'}. No competitor content score is calculated.`
  };
}

const EDITOR_ID_PREFIX = 'studio_';
/** Editor article ids for Studio articles are `studio_<articleId>`; anything else is not a Studio article. */
export function studioArticleIdFromParam(param) {
  const s = String(param || '');
  if (!s.startsWith(EDITOR_ID_PREFIX)) return null;
  const id = s.slice(EDITOR_ID_PREFIX.length);
  return /^[A-Za-z0-9-]{1,36}$/.test(id) ? id : null;
}

/** Plain comparable text of an article body: first H1 removed, tags and entities dropped, lowercase, one space. */
export function comparableText(html) {
  return String(html || '')
    .replace(/<h1\b[^>]*>[\s\S]*?<\/h1>/i, ' ')
    .replace(/<\/?(?:p|div|li|ul|ol|br|tr|td|th|table|blockquote|h[1-6]|section|article)\b[^>]*>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (m, e) => decodeEntity(e, m))
    .replace(/[‘’‛]/g, "'").replace(/[“”]/g, '"').replace(/ /g, ' ')
    .replace(/\s+/g, ' ').trim().toLowerCase();
}

const NAMED_ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', mdash: '—', ndash: '–', hellip: '…', copy: '©', reg: '®', trade: '™' };
function decodeEntity(e, whole) {
  try {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  } catch { return whole; }
  return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, e.toLowerCase()) ? NAMED_ENTITIES[e.toLowerCase()] : whole;
}

/** Is the score for what is in the editor right now? 'unknown' when either side is missing. */
export function scoreFreshness({ scoredHtml, currentHtml } = {}) {
  const a = comparableText(scoredHtml);
  const b = comparableText(currentHtml);
  if (!a || !b) return 'unknown';
  return a === b ? 'current' : 'stale';
}

/** Last two versions that have a score (history is oldest first, as the article-detail payload returns it). */
export function scoreDelta(history) {
  const rows = (Array.isArray(history) ? history : []).filter((h) => h && isNum(h.score));
  const current = rows.length ? Number(rows[rows.length - 1].score) : null;
  const previous = rows.length > 1 ? Number(rows[rows.length - 2].score) : null;
  return { previous, current, delta: previous == null || current == null ? null : r1(current - previous) };
}

/** Categories that moved by at least 1 point between two stored qualities (unmeasured on either side are skipped). */
export function categoryChanges(before, after) {
  const out = { improved: [], declined: [] };
  if (!before?.dimensions || !after?.dimensions) return out;
  for (const { key, label } of DIMENSIONS) {
    const a = before.dimensions[key]; const b = after.dimensions[key];
    if (!isNum(a) || !isNum(b)) continue;
    const delta = r1(Number(b) - Number(a));
    if (delta >= 1) out.improved.push({ key, label, from: Number(a), to: Number(b), delta });
    else if (delta <= -1) out.declined.push({ key, label, from: Number(a), to: Number(b), delta });
  }
  return out;
}

/**
 * Which Studio article (if any) the editor is showing. The `?studioArticle=&project=` link ref only applies while the
 * editor is on that very article; after switching to a new or other article it must not leak onto it.
 */
export function resolveStudioLink({ ref = {}, currentArticleId = null, paramArticle = null, selectedProjectId = null } = {}) {
  const none = { articleId: null, projectId: null };
  if (ref?.articleId && (!currentArticleId || currentArticleId === `${EDITOR_ID_PREFIX}${ref.articleId}`)) {
    return { articleId: ref.articleId, projectId: ref.projectId || selectedProjectId || null };
  }
  const id = studioArticleIdFromParam(currentArticleId) || (currentArticleId ? null : studioArticleIdFromParam(paramArticle));
  return id ? { articleId: id, projectId: selectedProjectId || null } : none;
}

/** Gauge number: the stored Studio score for Studio articles (null => show a dash), the local score otherwise. */
export function gaugeValue({ isStudio, stored, local }) {
  if (!isStudio) return local;
  return isNum(stored) ? Math.round(Number(stored)) : null;
}

/** pullFromEditor already queues a rescore when it creates a new version; only queue another when it did not. */
export function needsExtraRescore(pullResult) {
  return pullResult?.changed !== true;
}

/** Before/after of one recalculation run (not a comparison of versions). */
export function recalcSummary(before, after) {
  const to = isNum(after?.score) ? r1(Number(after.score)) : null;
  const from = isNum(before?.score) ? r1(Number(before.score)) : null;
  return { from, to, delta: from == null || to == null ? null : r1(to - from) };
}

/** 'calculated' only when the score recorded when it was computed; otherwise the time is the version's creation. */
export function scoredAtLabel(quality) {
  if (quality?.calculatedAt) return { kind: 'calculated', iso: quality.calculatedAt };
  if (quality?.scoredAt) return { kind: 'version', iso: quality.scoredAt };
  return null;
}
