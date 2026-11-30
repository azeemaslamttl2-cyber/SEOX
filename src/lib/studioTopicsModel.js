// Pure view-model helpers for the Topic Strategy page (no React, no network).

const NONE = { label: '—', tone: 'neutral' };
const DONE = new Set(['done', 'approved', 'published', 'ready', 'complete', 'completed']);
const BAD = new Set(['failed', 'error']);
const WARN = new Set(['partial', 'draft_saved', 'needs_review']);

/** Chip for a derived stage status; 'none'/missing means the stage does not exist yet. */
export function statusChip(stage, value) {
  if (!value || value === 'none') return NONE;
  const label = String(value).replace(/_/g, ' ');
  if (BAD.has(value)) return { label, tone: 'danger' };
  if (DONE.has(value)) return { label, tone: 'success' };
  if (WARN.has(value)) return { label, tone: 'warning' };
  return { label, tone: 'info' };
}

export const scoreLabel = (score) => (score == null || Number.isNaN(Number(score)) ? '—' : String(Math.round(Number(score))));
export const approvalTone = (a) => (a === 'approved' ? 'success' : a === 'rejected' ? 'danger' : 'warning');

const STAGE_META = {
  research: { title: 'Competitor research', phase: 'Phase 3' },
  semantic: { title: 'Semantic analysis', phase: 'Phase 4' },
  prompt: { title: 'Prompt', phase: 'Phase 5' },
  article: { title: 'Article', phase: 'Phase 6' }
};

/** What a detail-drawer tab shows for a stage: real state, or an honest not-started message. */
export function stageTab(stage, topic) {
  const meta = STAGE_META[stage];
  const s = topic?.statuses || {};
  const value = s[stage];
  const exists = !!value && value !== 'none';
  let link = null;
  if (exists && stage === 'prompt') link = `/studio/prompts?topic=${topic.id}`;
  if (exists && stage === 'article') link = s.articleId ? `/studio/articles/${s.articleId}` : `/studio/articles?topic=${topic.id}`;
  return {
    stage, title: meta.title, available: exists, status: exists ? value : 'none', link,
    message: exists ? null : `${meta.title} not started for this topic (available after ${meta.phase}).`
  };
}

const lc = (v) => String(v ?? '').toLowerCase();
const stagesOf = (t) => t.statuses || {};
const anyBad = (t) => Object.values(stagesOf(t)).some((v) => BAD.has(v));
const hasArticle = (t) => !!stagesOf(t).article && stagesOf(t).article !== 'none';
const started = (t) => ['research', 'semantic', 'prompt', 'article'].some((k) => stagesOf(t)[k] && stagesOf(t)[k] !== 'none');

export const STATUS_FILTERS = [
  ['all', 'All statuses'], ['not_started', 'Not started'], ['in_progress', 'In progress'], ['failed', 'Failed'], ['has_article', 'Has article']
];
const STATUS_TESTS = {
  all: () => true,
  not_started: (t) => !started(t),
  in_progress: (t) => started(t) && !anyBad(t) && !DONE.has(stagesOf(t).publishing),
  failed: anyBad,
  has_article: hasArticle
};

export function filterTree(tree, { status = 'all', approval = 'all', search = '' } = {}) {
  const q = lc(search).trim();
  const test = STATUS_TESTS[status] || STATUS_TESTS.all;
  const selfMatch = (t) => test(t) && (approval === 'all' || t.approval === approval)
    && (!q || [t.name, t.primaryKeyword, ...(t.secondaryKeywords || [])].some((s) => lc(s).includes(q)));
  const filtering = status !== 'all' || approval !== 'all';
  const out = [];
  for (const m of Array.isArray(tree) ? tree : []) {
    const kids = m.children || [];
    const matchedKids = kids.filter(selfMatch);
    if (selfMatch(m)) out.push({ ...m, children: filtering ? matchedKids : kids });
    else if (matchedKids.length) out.push({ ...m, children: matchedKids });
  }
  return out;
}

const SORT_KEYS = {
  priority: (t) => t.priority ?? 0,
  name: (t) => lc(t.name),
  keyword: (t) => lc(t.primaryKeyword),
  score: (t) => (t.statuses?.score == null ? null : Number(t.statuses.score))
};

export function sortTree(tree, key = 'priority', dir = 'desc') {
  const get = SORT_KEYS[key] || SORT_KEYS.priority;
  const sign = dir === 'asc' ? 1 : -1;
  const cmp = (a, b) => {
    const x = get(a); const y = get(b);
    if (x == null && y == null) return a.id - b.id;
    if (x == null) return 1;
    if (y == null) return -1;
    return (x < y ? -1 : x > y ? 1 : 0) * sign || a.id - b.id;
  };
  return [...(tree || [])].sort(cmp).map((m) => ({ ...m, children: [...(m.children || [])].sort(cmp) }));
}

export const allMainIds = (tree) => (tree || []).filter((t) => (t.children || []).length).map((t) => t.id);

export function flattenTree(tree, expanded, { forceExpand = false } = {}) {
  const rows = [];
  for (const m of tree || []) {
    const kids = m.children || [];
    const open = forceExpand || expanded.has(m.id);
    rows.push({ topic: m, depth: 0, hasChildren: kids.length > 0, expanded: open });
    if (open) for (const c of kids) rows.push({ topic: c, depth: 1, hasChildren: false, expanded: false });
  }
  return rows;
}

export function toggleId(set, id) {
  const next = new Set(set);
  if (next.has(id)) next.delete(id); else next.add(id);
  return next;
}

export function selectionState(selected, visibleIds) {
  if (!visibleIds.length) return 'none';
  const n = visibleIds.filter((id) => selected.has(id)).length;
  return n === 0 ? 'none' : n === visibleIds.length ? 'all' : 'some';
}

export const MAX_BULK = 200;

/** Selected, currently visible topic ids whose approval differs from the target, capped at the API limit. */
export function bulkIds(visibleTree, selected, approval) {
  const out = [];
  for (const m of visibleTree || []) {
    for (const t of [m, ...(m.children || [])]) {
      if (selected.has(t.id) && t.approval !== approval) out.push(t.id);
    }
  }
  return out.slice(0, MAX_BULK);
}

export function findTopic(tree, id) {
  for (const m of tree || []) {
    if (m.id === id) return m;
    const c = (m.children || []).find((x) => x.id === id);
    if (c) return c;
  }
  return null;
}

export function parentNameOf(tree, topic) {
  if (!topic || topic.parentId == null) return '—';
  return findTopic(tree, topic.parentId)?.name || '—';
}

export function treeCounts(tree) {
  const c = { main: 0, supporting: 0, proposed: 0, approved: 0, rejected: 0 };
  for (const m of tree || []) {
    for (const t of [m, ...(m.children || [])]) {
      c[t.kind === 'main' ? 'main' : 'supporting'] += 1;
      if (c[t.approval] != null) c[t.approval] += 1;
    }
  }
  return c;
}

/** Replace one topic (from a PUT response) in the tree, keeping the main topic's children. */
export function applyUpdatedTopic(tree, topic) {
  return (tree || []).map((m) => {
    if (m.id === topic.id) return { ...topic, children: m.children || [] };
    if ((m.children || []).some((c) => c.id === topic.id)) return { ...m, children: m.children.map((c) => (c.id === topic.id ? { ...topic } : c)) };
    return m;
  });
}

export function topicsEmptyState({ projectId, loading, error, tree, visibleCount }) {
  if (!projectId) return 'no-project';
  if (!tree) return error && !loading ? 'error' : 'loading';
  if (!tree.length) return 'no-topics';
  if (visibleCount === 0) return 'no-match';
  return 'ready';
}
