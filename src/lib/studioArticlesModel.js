// Pure view-model helpers for All Articles (no React, no network).
// Single source of truth for status: article.status. Every other label is derived here.

export const STATUS_CHIPS = [
  ['all', 'All'], ['draft', 'Draft'], ['generating', 'Generating'], ['optimizing', 'Optimizing'],
  ['needs_review', 'Needs Review'], ['ready_to_publish', 'Ready to Publish'], ['published', 'Published'], ['failed', 'Failed']
];
export const ARTICLE_TYPES = ['blog_post', 'guide', 'how_to', 'listicle', 'comparison', 'faq', 'landing_page', 'pillar', 'case_study'];
export const SORTS = [['updated', 'Last updated'], ['created', 'Generated date'], ['score', 'Quality score'], ['title', 'Title']];
export const SCORE_TOOLTIP = 'Internal content-quality score (0-100). Not a Google ranking score.';
export const POLLING_STATUSES = ['generating', 'optimizing', 'researching'];
export const PAGE_SIZE = 25;

const titleCase = (s) => String(s ?? '').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

const STATUS_VIEW = {
  pending: ['Pending', 'neutral'], researching: ['Researching', 'info'], analyzing: ['Analyzing', 'info'], prompt_generated: ['Prompt ready', 'neutral'],
  generating: ['Generating', 'info'], optimizing: ['Optimizing', 'info'], needs_review: ['Needs Review', 'warning'], draft: ['Draft', 'neutral'],
  ready_to_publish: ['Ready to Publish', 'success'], publishing: ['Publishing', 'info'], published: ['Published', 'success'], failed: ['Failed', 'danger']
};
export function statusChip(status) {
  const v = STATUS_VIEW[status];
  return v ? { label: v[0], tone: v[1] } : { label: status ? titleCase(status) : '—', tone: 'neutral' };
}

const PUB_VIEW = {
  not_published: ['Not published', 'neutral'], draft_saved: ['Draft saved to CMS', 'info'], publishing: ['Publishing', 'info'],
  published: ['Published', 'success'], error: ['Publish error', 'danger']
};
export function publishingChip(ps) {
  const v = PUB_VIEW[ps];
  return v ? { label: v[0], tone: v[1] } : { label: 'Not published', tone: 'neutral' };
}

const OPT_TONE = { not_started: 'neutral', running: 'info', completed: 'success', stopped: 'warning' };
/** Optimization chip; the server-derived label is authoritative, we only choose the tone. */
export function optimizationChip(opt) {
  if (!opt) return { label: 'Not started', tone: 'neutral' };
  const label = opt.label || titleCase(opt.state || 'not_started');
  return { label, tone: opt.flagged ? 'warning' : (OPT_TONE[opt.state] || 'neutral') };
}

export const articleTypeLabel = (t) => (t ? titleCase(t) : '—');

export function scoreView(score) {
  if (score == null || Number.isNaN(Number(score))) return { text: 'Not scored', tone: 'neutral', value: null };
  const n = Number(score);
  return { text: n.toFixed(1), tone: n >= 80 ? 'success' : n >= 60 ? 'warning' : 'danger', value: n };
}

/** UI filter state -> GET query params (defaults omitted so URLs stay short). */
export function buildListQuery(projectId, f = {}) {
  const q = { projectId };
  const search = String(f.search || '').trim();
  if (search) q.q = search;
  if (f.status && f.status !== 'all') q.status = f.status;
  if (f.mainTopicId && f.mainTopicId !== 'all') q.mainTopicId = f.mainTopicId;
  if (f.type && f.type !== 'all') q.type = f.type;
  if (f.page && Number(f.page) > 1) q.page = Number(f.page);
  if (f.pageSize && Number(f.pageSize) !== PAGE_SIZE) q.pageSize = Number(f.pageSize);
  if (f.sort && f.sort !== 'updated') q.sort = f.sort;
  if (f.order) q.order = f.order;
  return q;
}

/** Chips with counts from the server's `counts` (over all project articles). */
export function chipCounts(counts) {
  const c = counts || {};
  const total = Object.values(c).reduce((a, n) => a + (Number(n) || 0), 0);
  return STATUS_CHIPS.map(([value, label]) => ({ value, label, count: value === 'all' ? total : (Number(c[value]) || 0) }));
}

export function paginationModel({ page = 1, totalPages = 1, total = 0, pageSize = PAGE_SIZE } = {}) {
  const p = Math.max(1, Number(page) || 1);
  const tp = Math.max(1, Number(totalPages) || 1);
  return { page: p, totalPages: tp, from: total ? (p - 1) * pageSize + 1 : 0, to: Math.min(total, p * pageSize), hasPrev: p > 1, hasNext: p < tp };
}

export function listState({ projectId, loading, error, data, filtered }) {
  if (!projectId) return 'no-project';
  if (loading && !data) return 'loading';
  if (error && !data) return 'error';
  if (!data || data.total === 0) return filtered ? 'no-match' : 'empty';
  return 'ready';
}
export const hasActiveFilters = (f = {}) => !!(String(f.search || '').trim() || (f.status && f.status !== 'all') || (f.mainTopicId && f.mainTopicId !== 'all') || (f.type && f.type !== 'all'));

// Client mirror of the server transition table (functions/_lib/studio-article-status.js). The detail API's
// availableActions is authoritative whenever present; this is only used for list rows.
const EDITABLE = ['needs_review', 'ready_to_publish', 'draft'];
const RULES = {
  approve: ['needs_review', 'draft'], unapprove: ['ready_to_publish'], 'save-draft': EDITABLE, improve: [...EDITABLE, 'failed'],
  regenerate: [...EDITABLE, 'failed'], rescore: [...EDITABLE, 'published', 'failed'], revalidate: [...EDITABLE, 'published', 'failed'], 'select-version': [...EDITABLE, 'failed']
};
const ALWAYS_VIEW = ['view'];
const WP_DRAFT_FROM = ['needs_review', 'draft', 'ready_to_publish'];

/**
 * Which row/bar actions are enabled. `available` (detail API availableActions) overrides the local table.
 * Returns { enabled: Set-like object, reasons } keyed by button id.
 */
export const cmsReady = (conn) => !!conn && conn.connected !== false && ['active', 'connected'].includes(conn.status);

/** `cmsConnected`: true / false / null (unknown). Saving a WordPress draft needs a connection; going live needs a KNOWN connection. */
export function articleActions(article, { busy = false, available = null, cmsConnected = null } = {}) {
  const status = article?.status;
  const allowed = (a) => (Array.isArray(available) ? available.includes(a) : (RULES[a] || []).includes(status));
  const has = !!article;
  const isLive = ['generating', 'optimizing', 'researching', 'analyzing', 'pending', 'prompt_generated', 'publishing'].includes(status);
  const on = (cond) => has && !busy && !!cond;
  const enabled = {
    view: has,
    edit: on([...EDITABLE, 'published'].includes(status)),
    review: on(EDITABLE.includes(status)),
    viewPrompt: has && !!article.topicId,
    viewSemantic: has,
    improve: on(allowed('improve')),
    regenerate: on(allowed('regenerate')),
    rescore: on(allowed('rescore')),
    versions: has,
    approve: on(allowed('approve')),
    unapprove: on(allowed('unapprove')),
    saveDraft: on(allowed('save-draft')),
    wpDraft: on(WP_DRAFT_FROM.includes(status) && cmsConnected !== false),
    publish: on(status === 'ready_to_publish' && cmsConnected === true)
  };
  const reasons = {};
  if (has && isLive) reasons.all = `Article is ${statusChip(status).label.toLowerCase()}; actions unlock when it finishes.`;
  if (has && !enabled.approve && !isLive) reasons.approve = status === 'ready_to_publish' ? 'Already approved.' : (status === 'published' ? 'Already published.' : 'Approval is available for Needs Review or Draft articles.');
  if (has && !enabled.publish && !isLive) reasons.publish = status === 'published' ? 'Already published.' : (status !== 'ready_to_publish' ? 'Approve the article first (Ready to Publish).' : 'Connect WordPress in Settings first.');
  if (has && !enabled.wpDraft && !isLive) reasons.wpDraft = cmsConnected === false ? 'Connect WordPress in Settings first.' : 'Only Needs Review, Draft or Ready to Publish articles can be saved to WordPress.';
  if (has) reasons.saveDraft = 'Local only: marks the article as a draft in the Studio. Nothing is sent to WordPress.';
  return { enabled, reasons, view: ALWAYS_VIEW };
}

const STATUS_LABEL_FOR_ACTION = { improve: 'Improve', regenerate: 'Regenerate', rescore: 'Recalculate score', revalidate: 'Revalidate', approve: 'Approve', unapprove: 'Unapprove', 'save-draft': 'Mark as draft (local)', 'select-version': 'Use this version' };

/** Outcome message for a POST /api/studio/articles action. */
export function actionOutcome(action, res, err) {
  const label = STATUS_LABEL_FOR_ACTION[action] || action;
  if (err) {
    if (err.status === 409) return { ok: false, tone: 'warning', message: err.message || `${label} is not allowed right now.`, refresh: true };
    return { ok: false, tone: 'danger', message: err.message || `${label} failed.`, refresh: false };
  }
  if (res?.queued) return { ok: true, tone: 'info', message: `${label} queued. The article updates here when the job finishes.`, refresh: true };
  if (action === 'select-version') return { ok: true, tone: 'success', message: 'Version restored as a new version. Score and validation are being recalculated.', refresh: true };
  if (action === 'approve') return { ok: true, tone: 'success', message: 'Article approved and marked Ready to Publish.', refresh: true };
  if (action === 'save-draft') return { ok: true, tone: 'success', message: 'Marked as a local draft in the Studio. Nothing was sent to WordPress and nothing was published.', refresh: true };
  return { ok: true, tone: 'success', message: `${label} done.`, refresh: true };
}

/** Publish / open-in-editor are provided by later tasks; 404/405/501 mean "not there yet". Success only if the API confirms. */
const unavailable = (e) => e && [404, 405, 501].includes(e.status);
export function publishOutcome(res, err, mode = 'publish') {
  if (err) {
    if (unavailable(err)) return { ok: false, tone: 'warning', message: 'Publishing is not available yet. Nothing was published.' };
    if (err.status === 409) return { ok: false, tone: 'warning', message: err.message || 'This article cannot be published right now. Nothing was published.' };
    return { ok: false, tone: 'danger', message: err.message || 'Publishing failed. Nothing was published.' };
  }
  if (mode === 'draft') {
    if (res && res.confirmed === true && res.status !== 'published') return { ok: true, tone: 'success', message: res.publishedUrl ? `Draft saved to WordPress (not live): ${res.publishedUrl}` : 'Draft saved to WordPress (confirmed). It is not live.' };
    return { ok: false, tone: 'info', message: 'The draft request was not confirmed by WordPress. Check the Publishing tab for the real status.' };
  }
  if (res && res.warning) return { ok: false, tone: 'warning', message: res.warning };
  if (res && res.confirmed === true) return { ok: true, tone: 'success', message: res.publishedUrl ? `Published: ${res.publishedUrl}` : 'Published (confirmed by the CMS).' };
  return { ok: false, tone: 'info', message: 'The publish request was accepted but not confirmed yet. Check the Publishing tab for the real status.' };
}
export function editorOutcome(res, err) {
  if (err) {
    if (unavailable(err)) return { ok: false, tone: 'warning', message: 'The editor integration is not available yet. The article was not sent to the editor.' };
    return { ok: false, tone: err.status === 409 ? 'warning' : 'danger', message: err.message || 'Could not open the article in the editor.' };
  }
  const url = res?.editorUrl || res?.url || null;
  return { ok: true, tone: 'success', message: 'Article opened in the editor.', url, articleId: res?.articleId ?? res?.editorArticleId ?? null };
}

/** The in-app semantic-writer editor path the server returns (relative), or null for anything else (never leaves the app). */
export const editorRoute = (url) => (typeof url === 'string' && /^\/content\/semantic-writer\/editor\?[A-Za-z0-9_=&%.-]+$/.test(url) && !url.includes('..') ? url : null);

/**
 * Posting an article from the editor: the next server step for the current status. Draft: save to WordPress from any draft-like status.
 * Live: an article must be approved (Ready to Publish) first; the owner pressing "Publish live" in the editor is that approval.
 */
export function nextPublishStep({ status, mode } = {}) {
  if (mode !== 'draft' && mode !== 'live') return { step: null, reason: 'Unknown publish mode.' };
  if (!['needs_review', 'draft', 'ready_to_publish'].includes(status)) {
    return { step: null, reason: status === 'published' ? 'This article is already published.' : `The article is ${String(status || 'not ready').replace(/_/g, ' ')}; try again when it has finished.` };
  }
  if (mode === 'draft') return { step: 'draft' };
  return { step: status === 'ready_to_publish' ? 'publish' : 'approve' };
}

const WRITING = ['generating', 'optimizing', 'researching', 'analyzing', 'pending', 'prompt_generated', 'publishing'];
/** The article is still being produced (actions are locked, the list refreshes by itself). */
export const isWriting = (article) => !!article && WRITING.includes(article.status);

/** Optimization / publishing chips worth showing in a list row: the "Not optimized" / "Not published" defaults are noise and are hidden. */
export function secondaryBadges(article) {
  const out = [];
  const opt = article?.optimization;
  if (opt && opt.state && opt.state !== 'not_started') { const c = optimizationChip(opt); out.push({ key: 'optimization', label: c.label, tone: c.tone }); }
  const ps = article?.publishingStatus;
  if (ps && ps !== 'not_published') { const c = publishingChip(ps); out.push({ key: 'publishing', label: c.label, tone: c.tone }); }
  return out;
}

export const isPollingStatus = (status) => POLLING_STATUSES.includes(status);
export const shouldPoll = (article) => !!article && isPollingStatus(article.status);

/** Main-topic filter options from the topics tree/list the page already has: [{id,name}] sorted. */
export function mainTopicOptions(topics) {
  return (topics || []).filter((t) => t && t.id != null && t.name).map((t) => ({ id: String(t.id), name: t.name })).sort((a, b) => a.name.localeCompare(b.name));
}

export const promptLink = (article) => (article?.topicId ? `/studio/prompts?topic=${encodeURIComponent(article.topicId)}` : null);
export const detailLink = (id, tab) => `/studio/articles/${encodeURIComponent(id)}${tab ? `?tab=${tab}` : ''}`;
export const isCurrentResponse = ({ seq, current, key, currentKey }) => seq === current && key === currentKey;
