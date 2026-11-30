// Pure view-model helpers for Article Detail (no React, no network).
import { statusChip, publishingChip, optimizationChip, scoreView, articleTypeLabel } from './studioArticlesModel.js';

export const TABS = [
  ['content', 'Content'], ['research', 'Research'], ['semantic', 'Semantic'], ['prompt', 'Prompt'], ['quality', 'Quality'],
  ['versions', 'Versions'], ['links', 'Internal links'], ['publishing', 'Publishing']
];
export const tabFromParam = (p) => (TABS.some(([k]) => k === p) ? p : 'content');
export const QUALITY_LABEL = 'Internal content-quality score — not a Google ranking score';

const fmtDate = (iso) => { if (!iso) return null; const d = new Date(iso); return Number.isNaN(d.getTime()) ? null : d.toLocaleString(); };
export const dateText = (iso) => fmtDate(iso) || '—';

/** §14.5 header fields. One status chip (article.status) plus derived chips. */
export function headerInfo(detail) {
  const a = detail?.article;
  if (!a) return null;
  const main = detail.mainTopic?.name || null;
  const supporting = detail.supportingTopic?.name || null;
  return {
    title: a.title || 'Untitled article',
    status: statusChip(a.status),
    publishing: publishingChip(detail.publishing?.status || a.publishingStatus),
    optimization: optimizationChip(a.optimization),
    score: scoreView(a.score),
    fields: [
      ['Main topic', main || '—'], ['Supporting topic', supporting || '—'], ['Primary keyword', a.primaryKeyword || '—'],
      ['Secondary keywords', (a.secondaryKeywords || []).join(', ') || '—'], ['Article type', articleTypeLabel(a.articleType)],
      ['Version', detail.content?.version != null ? `v${detail.content.version}` : '—'],
      ['Generated', dateText(a.createdAt)], ['Last updated', dateText(a.updatedAt)],
      ['SEO title', a.seoTitle || '—'], ['Meta description', a.metaDescription || '—'], ['Slug', a.slug || '—']
    ],
    error: a.status === 'failed' ? (a.lastError || 'Generation failed (no error recorded).') : null,
    optimizationNote: a.optimization?.note || null
  };
}

export const BAR_PARTS = [
  ['searchIntent', 'Search intent match'], ['topicRelevance', 'Topic relevance'], ['entityCoverage', 'Entity coverage'], ['nlpCoverage', 'NLP term coverage'],
  ['ngramCoverage', 'N-gram coverage'], ['uniqueNgramCoverage', 'Unique n-gram coverage'], ['skipGramContextual', 'Skip-gram / contextual'],
  ['supportingCoverage', 'Supporting-topic coverage'], ['completeness', 'Completeness'], ['structure', 'Structure'], ['grammar', 'Grammar & readability'],
  ['keywordOptimization', 'Keyword optimization'], ['onPageSeo', 'On-page SEO']
];
const barTone = (n) => (n >= 80 ? 'success' : n >= 60 ? 'warning' : 'danger');

/** 13-part breakdown as bars. Unmeasured parts are shown as "not measured", never as 0. */
export function scoreBars(breakdown) {
  const b = breakdown || {};
  return BAR_PARTS.map(([key, label]) => {
    const raw = b[key];
    const measured = raw != null && !Number.isNaN(Number(raw));
    const value = measured ? Math.max(0, Math.min(100, Number(raw))) : null;
    return { key, label, value, measured, width: value ?? 0, tone: measured ? barTone(value) : 'neutral', text: measured ? value.toFixed(1) : 'Not measured' };
  });
}

const list = (v) => (Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x : (x?.term || x?.entity || x?.text || x?.name || x?.ngram || ''))).filter(Boolean) : []);
export function qualityView(q) {
  if (!q) return null;
  return {
    score: scoreView(q.score), partial: !!q.partial, bars: scoreBars(q.breakdown),
    missingEntities: list(q.missingEntities), missingConcepts: list(q.missingConcepts), missingNgrams: list(q.missingNgrams),
    recommendations: list(q.recommendations), methodology: q.methodology || '', aiAssessment: q.aiAssessment || null,
    history: scoreHistory(q.history)
  };
}

/** Score history (oldest first) -> table rows + sparkline polyline points for a 100x28 box. */
export function scoreHistory(history) {
  const rows = (history || []).filter((h) => h && h.score != null).map((h) => ({ versionId: h.versionId, version: h.version, score: Number(h.score), source: h.source, createdAt: h.createdAt }));
  const W = 100; const H = 28;
  const pts = rows.map((r, i) => {
    const x = rows.length === 1 ? W / 2 : (i / (rows.length - 1)) * W;
    const y = H - (Math.max(0, Math.min(100, r.score)) / 100) * H;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
  const delta = rows.length >= 2 ? Math.round((rows[rows.length - 1].score - rows[0].score) * 10) / 10 : null;
  return { rows, points: pts, delta };
}

const CHECK_TONE = { pass: 'success', warn: 'warning', warning: 'warning', fail: 'danger' };
export const checkTone = (s) => CHECK_TONE[s] || 'neutral';
export function validationView(v) {
  if (!v) return { present: false, message: 'No validation has run for this article yet.' };
  const rank = { fail: 0, warn: 1, warning: 1, pass: 2 };
  const checks = [...(v.checks || [])].sort((a, b) => (rank[a.status] ?? 3) - (rank[b.status] ?? 3))
    .map((c) => ({ id: c.id, label: c.label || c.id, status: c.status === 'warning' ? 'warn' : c.status, tone: checkTone(c.status), messages: Array.isArray(c.messages) ? c.messages : [], blocking: !!c.blocking }));
  return {
    present: true, stale: !!v.stale, status: v.status, tone: v.status === 'pass' ? 'success' : 'danger', checkedAt: dateText(v.checkedAt), checks,
    summary: v.summary || { pass: 0, warn: 0, fail: 0 },
    message: v.stale ? 'These results are for an older version; revalidation is needed.' : null
  };
}

export const SOURCE_LABELS = { generated: 'AI generated', optimized: 'AI optimized', manual: 'Manual / restored', editor: 'Editor' };
export const sourceLabel = (s) => SOURCE_LABELS[s] || (s ? String(s) : '—');

export function versionRows(versions) {
  return (versions || []).map((v) => ({
    id: v.id, version: v.version, label: `v${v.version}`, source: sourceLabel(v.source), score: scoreView(v.score), date: dateText(v.createdAt),
    summary: v.changeSummary || '—', isCurrent: !!v.isCurrent,
    optimization: v.optimization ? `iteration ${v.optimization.iteration}, ${v.optimization.delta > 0 ? '+' : ''}${v.optimization.delta}${v.optimization.promoted ? ' (promoted)' : ' (not promoted)'}` : null
  }));
}

/** Toggle a version in the compare selection (max two, oldest-selected dropped). Returns ids in selection order. */
export function toggleCompare(selected, id) {
  const cur = selected || [];
  if (cur.includes(id)) return cur.filter((x) => x !== id);
  return cur.length >= 2 ? [cur[1], id] : [...cur, id];
}
/** Order a pair so A is the older version. */
export function orderPair(selected, versions) {
  if (!selected || selected.length !== 2) return null;
  const v = (id) => (versions || []).find((x) => x.id === id)?.version ?? 0;
  const [a, b] = v(selected[0]) <= v(selected[1]) ? selected : [selected[1], selected[0]];
  return { a, b };
}
export const canUseVersion = (version, availableActions) => !!version && !version.isCurrent && Array.isArray(availableActions) && availableActions.includes('select-version');

export function internalLinkRows(links) {
  return (links || []).map((l, i) => {
    const status = String(l.status || (l.planned ? 'planned' : 'unknown'));
    const broken = /broken|404|error|dead/i.test(status);
    return { key: i, anchor: l.anchor || '—', target: l.url || l.target || '—', status, broken, tone: broken ? 'danger' : (/ok|live|valid|published/i.test(status) ? 'success' : 'neutral') };
  });
}

/** Publishing tab model with honest empty states. */
export function publishingView(p) {
  const pub = p || {};
  const records = (pub.records || []).map((r) => ({
    id: r.id, cms: r.cms || '—', action: r.action || '—', status: r.status || '—', cmsPostId: r.cmsPostId ?? '—', url: r.publishedUrl || null,
    date: dateText(r.createdAt), attempt: r.attempt ?? 1, error: r.error || null, tone: /error|fail/i.test(r.status || '') ? 'danger' : (/publish/i.test(r.status || '') ? 'success' : 'neutral')
  }));
  const conn = pub.cms?.connection || null;
  const last = records.find((r) => r.url) || null;
  return {
    status: publishingChip(pub.status), cms: pub.cms?.platform || '—',
    connection: conn ? `${conn.platform || 'CMS'} ${conn.siteUrl || ''} (${conn.status || 'unknown'})`.trim() : 'No CMS connection configured.',
    connectionError: conn?.error || null, url: last?.url || null, cmsPostId: last?.cmsPostId ?? '—', date: last?.date || '—', records,
    empty: records.length ? null : 'No publishing attempts have been recorded for this article.'
  };
}

export function researchView(research, keywords) {
  const r = research || {};
  const s = r.summary || {};
  const gsc = keywords?.gsc || null;
  return {
    status: r.status || 'none', error: r.error || null, researchedAt: dateText(r.researchedAt),
    covered: list(s.coveredSubtopics), structure: list(s.commonStructure), faqs: list(s.faqs), depth: s.depth || null,
    gaps: list(r.contentGaps), intent: r.searchIntent?.intent || keywords?.intent || null, serpKeywords: list(r.searchIntent?.serpKeywords),
    competitors: Array.isArray(r.competitors) ? r.competitors : [],
    keywords: { primary: keywords?.primary || null, secondary: list(keywords?.secondary), related: list(keywords?.related) },
    gsc: gsc && gsc.available ? { available: true, rows: gsc.keywords || [], source: gsc.source, builtAt: dateText(gsc.builtAt) } : { available: false, reason: gsc?.reason || 'No Google Search Console data is linked to this topic.' }
  };
}

export function promptView(p) {
  if (!p) return null;
  const tone = p.status === 'approved' ? 'success' : p.status === 'generated' ? 'warning' : 'neutral';
  return { version: `v${p.version}`, created: dateText(p.createdAt), status: p.status, tone, approved: p.approvedAt ? dateText(p.approvedAt) : 'Not approved', topic: p.topicName || '—', text: p.text || '', link: p.topicId ? `/studio/prompts?topic=${encodeURIComponent(p.topicId)}` : null };
}
