// Pure view-model helpers for the Article Prompts page (no React, no network).

const lc = (v) => String(v ?? '').toLowerCase();

export const STATUS_OPTIONS = [['all', 'All statuses'], ['generated', 'Awaiting approval'], ['approved', 'Approved'], ['superseded', 'Superseded'], ['failed', 'Failed']];

/** Approval chip for a prompt version status. */
export function promptStatusChip(status) {
  if (status === 'approved') return { label: 'approved', tone: 'success' };
  if (status === 'generated') return { label: 'awaiting approval', tone: 'warning' };
  if (status === 'superseded') return { label: 'superseded', tone: 'neutral' };
  if (status === 'failed' || status === 'error') return { label: String(status), tone: 'danger' };
  return { label: status ? String(status).replace(/_/g, ' ') : '—', tone: 'neutral' };
}

/** "v3 (edited by you)" / "v1 (AI)". */
export function versionLabel(v) {
  if (!v || v.version == null) return '—';
  return `v${v.version} (${v.source === 'user' ? 'edited by you' : 'AI'})`;
}

/** Main-topic name the prompt belongs to (its parent for supporting topics). */
export function mainTopicName(p) {
  if (p?.parent?.name) return p.parent.name;
  return p?.topic?.name || '';
}
export const supportingTopicName = (p) => (p?.parent?.name && p?.topic?.name ? p.topic.name : '');

/** Associated-article cell: link only when the article exists. */
export function articleCell(p) {
  const a = p?.article;
  if (!a || a.id == null) return { label: 'No article yet', link: null, status: null };
  return { label: String(a.status || 'created').replace(/_/g, ' '), link: `/studio/articles/${a.id}`, status: a.status };
}

export function mainTopicOptions(prompts) {
  return [...new Set((prompts || []).map(mainTopicName).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

export function filterPrompts(prompts, { search = '', status = 'all', mainTopic = 'all' } = {}) {
  const q = lc(search).trim();
  return (prompts || []).filter((p) => {
    if (status !== 'all' && p.status !== status) return false;
    if (mainTopic !== 'all' && mainTopicName(p) !== mainTopic) return false;
    if (!q) return true;
    return [p.title, p.topic?.name, p.parent?.name, p.primaryKeyword].some((s) => lc(s).includes(q));
  });
}

const SORTERS = {
  title: (p) => lc(p.title || p.topic?.name),
  main: (p) => lc(mainTopicName(p)),
  keyword: (p) => lc(p.primaryKeyword),
  created: (p) => p.createdAt || '',
  version: (p) => Number(p.version) || 0
};
export function sortPrompts(prompts, key = 'created', dir = 'desc') {
  const get = SORTERS[key] || SORTERS.created;
  const sign = dir === 'asc' ? 1 : -1;
  return [...(prompts || [])].sort((a, b) => {
    const x = get(a); const y = get(b);
    const c = typeof x === 'number' ? x - y : String(x).localeCompare(String(y));
    return c * sign || (Number(a.id) - Number(b.id));
  });
}

/** Resolve ?topic=<id> to the prompt that should open. */
export function promptForTopicParam(prompts, param) {
  const id = Number(param);
  if (!Number.isInteger(id) || id <= 0) return null;
  return (prompts || []).find((p) => Number(p.topic?.id ?? p.topicId) === id) || null;
}

/** Which buttons are usable for a prompt version, and why not. */
export function promptActions(prompt, { latestId = null, busy = false, editing = false } = {}) {
  const none = { canEdit: false, canApprove: false, canRegenerate: false, canCompare: false, canGenerate: false, canOpenArticle: false, reason: null };
  if (!prompt) return none;
  const isLatest = latestId == null || Number(latestId) === Number(prompt.id);
  const hasArticle = !!prompt.article && prompt.article.id != null;
  const live = prompt.status === 'generated' || prompt.status === 'approved';
  return {
    canEdit: !busy && !editing,
    canApprove: !busy && !editing && isLatest && prompt.status === 'generated',
    canRegenerate: !busy && !editing,
    canCompare: !busy && (prompt.versionCount ?? 2) > 1,
    canGenerate: !busy && !editing && isLatest && live && !hasArticle,
    canOpenArticle: hasArticle,
    reason: !isLatest ? 'This is an older version; open the latest version to approve or generate.' : (hasArticle ? 'An article already exists for this topic.' : null)
  };
}

/** Messages for the Generate Article outcome; 409 is shown honestly, never as success. */
export function generateArticleOutcome(error) {
  if (!error) return { ok: true, tone: 'info', message: 'Prompt approved and the article job was queued.' };
  if (error.status === 409) return { ok: false, tone: 'warning', message: error.message || 'Article generation is not available yet.' };
  return { ok: false, tone: 'danger', message: error.message || 'Could not start article generation.' };
}

const SECTIONS = [
  ['A', 'Topic information', 'topic_info'], ['B', 'SEO block', 'seo'], ['C', 'Competitor intelligence', 'competitor_intelligence'],
  ['D', 'Semantic requirements', 'semantic_requirements'], ['E', 'Article structure', 'article_structure'],
  ['F', 'Quality rules', 'quality_rules'], ['G', 'Writing instructions', 'writing_instructions']
];
const label = (k) => String(k).replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

function itemText(v) {
  if (v == null) return '';
  if (typeof v !== 'object') return `• ${v}`;
  return `• ${Object.entries(v).filter(([, x]) => x != null && x !== '' && typeof x !== 'object').map(([k, x]) => `${k}: ${x}`).join(' | ')}`;
}

/** Render a JSON value as readable rows: [{label, text}], nested objects flattened one level. */
function toRows(value) {
  if (value == null || value === '') return [];
  if (Array.isArray(value)) return value.length ? [{ label: '', text: value.map(itemText).filter(Boolean).join('\n') }] : [];
  if (typeof value === 'object') {
    return Object.entries(value).filter(([k, v]) => k !== 'meta' && v != null && v !== '' && !(Array.isArray(v) && !v.length))
      .map(([k, v]) => ({ label: label(k), text: Array.isArray(v) ? v.map(itemText).filter(Boolean).join('\n') : (typeof v === 'object' ? itemText(v) : String(v)) }));
  }
  return [{ label: '', text: String(value) }];
}

/** Sections A-G with rows; sections the prompt does not have come back empty (shown as "not provided"). */
export function structuredSections(structured) {
  const s = structured || {};
  return SECTIONS.map(([letter, title, key]) => ({ letter, title, key, rows: toRows(s[key]) }));
}

/** SEO headline fields for the drawer header. */
export function seoSummary(structured) {
  const seo = structured?.seo || {};
  return { title: seo.seo_title || '', meta: seo.meta_description || '', slug: seo.slug || '' };
}

/** Diff view model from the compare API payload. mode: 'words' | 'lines'. */
export function diffSegments(compare, mode = 'words') {
  const ops = (mode === 'lines' ? compare?.lines : compare?.words) || [];
  return ops.map((o, i) => ({
    key: i, type: o.type, text: o.text,
    className: o.type === 'add' ? 'bg-emerald-500/20 text-emerald-200' : o.type === 'remove' ? 'bg-rose-500/20 text-rose-200 line-through' : 'text-white/70',
    marker: o.type === 'add' ? '+' : o.type === 'remove' ? '-' : ' '
  }));
}

export function diffSummary(compare) {
  const s = compare?.stats;
  if (!s) return '';
  const base = `${s.wordsAdded} words added, ${s.wordsRemoved} removed; ${s.linesAdded} lines added, ${s.linesRemoved} removed`;
  return compare.truncated ? `${base} (very long text: only the first part was compared)` : base;
}

/** Default pair for compare: the two newest versions. Versions arrive as {id, version}. */
export function defaultComparePair(versions) {
  const sorted = [...(versions || [])].sort((a, b) => b.version - a.version);
  if (sorted.length < 2) return null;
  return { a: sorted[1].id, b: sorted[0].id };
}

export function canCompareSelection(a, b) {
  return a != null && b != null && a !== '' && b !== '' && Number(a) !== Number(b);
}

export function promptsEmptyState({ projectId, loading, error, prompts, visibleCount }) {
  if (!projectId) return 'no-project';
  if (loading && !prompts) return 'loading';
  if (error && !prompts) return 'error';
  if (!prompts || prompts.length === 0) return 'no-prompts';
  if (visibleCount === 0) return 'no-match';
  return 'ready';
}

export const PREREQUISITES = 'Prompts are written per approved topic once competitor research has finished and all 7 semantic analysis tools have run for that topic. Start or resume the workflow from the Overview, and approve topics in Topic Strategy.';
