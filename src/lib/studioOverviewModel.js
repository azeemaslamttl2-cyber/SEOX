// Pure view-model helpers for the AI Content Studio overview (no React, no network).

export const STAGE_ORDER = ['init', 'crawl', 'profile', 'topics', 'serp', 'competitors', 'keyword_analysis', 'competitor_analysis', 'semantic', 'prompts', 'articles', 'optimize'];

const STAGE_LABELS = {
  init: 'Initialise', crawl: 'Website crawl', profile: 'Business profile', topics: 'Topic discovery',
  serp: 'SERP research', competitors: 'Competitor analysis', keyword_analysis: 'Website keyword analysis', competitor_analysis: 'Competitor page analysis', semantic: 'Semantic analysis',
  prompts: 'Prompt generation', articles: 'Article generation', optimize: 'Optimization'
};

export const stageLabel = (stage) => STAGE_LABELS[stage] || String(stage);

// Highest precedence first: the group takes the first of these that any row has.
const GROUP_PRECEDENCE = ['failed', 'running', 'awaiting', 'blocked'];

function groupStatus(counts, total) {
  for (const s of GROUP_PRECEDENCE) if (counts[s]) return s;
  if (counts.pending) return counts.done ? 'running' : 'pending';
  if (counts.cancelled === total) return 'cancelled';
  if (counts.done) return 'done';
  return 'pending';
}

/** Group per-topic stage rows by stage name, in pipeline order (unknown stages last, alphabetical). */
export function groupStages(rows) {
  const map = new Map();
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || !r.stage) continue;
    if (!map.has(r.stage)) map.set(r.stage, { stage: r.stage, label: stageLabel(r.stage), total: 0, counts: {}, errors: [] });
    const g = map.get(r.stage);
    g.total += 1;
    g.counts[r.status] = (g.counts[r.status] || 0) + 1;
    if (r.error) g.errors.push(r.error);
  }
  const idx = (s) => { const i = STAGE_ORDER.indexOf(s); return i === -1 ? STAGE_ORDER.length : i; };
  return [...map.values()]
    .sort((a, b) => idx(a.stage) - idx(b.stage) || a.stage.localeCompare(b.stage))
    .map((g) => ({ ...g, status: groupStatus(g.counts, g.total) }));
}

export function stageTone(status) {
  if (status === 'done' || status === 'completed') return 'success';
  if (status === 'failed') return 'danger';
  if (status === 'running') return 'info';
  if (status === 'awaiting' || status === 'blocked') return 'warning';
  return 'neutral';
}

export function runTone(status) {
  if (status === 'completed') return 'success';
  if (status === 'failed') return 'danger';
  if (status === 'running' || status === 'queued') return 'info';
  if (status === 'paused' || status === 'awaiting') return 'warning';
  return 'neutral';
}

export function integrationTone(status) {
  if (status === 'connected') return 'success';
  if (status === 'error') return 'danger';
  if (status === 'not_configured') return 'neutral';
  return 'warning';
}

export function integrationLabel(status) {
  if (status === 'connected') return 'Connected';
  if (status === 'not_configured') return 'Not configured';
  if (status === 'error') return 'Error';
  return status ? String(status).replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : 'Unknown';
}

/** Failed stage rows the retry action can pick up (blocked/awaiting need configuration, not a retry). */
export const failedStages = (rows) => (Array.isArray(rows) ? rows : []).filter((r) => r && r.status === 'failed');

const ACTIVE = ['queued', 'running', 'awaiting'];

export function runActions(run, stages) {
  const status = run?.status;
  const active = ACTIVE.includes(status);
  return {
    start: !run || ['completed', 'failed', 'cancelled'].includes(status),
    pause: active,
    resume: status === 'paused',
    cancel: active || status === 'paused',
    retry: !!run && status !== 'cancelled' && failedStages(stages).length > 0
  };
}

/** One of: no-project | loading | error | not-started | no-content | ready */
export function overviewEmptyState({ projectId, loading, error, data }) {
  if (!projectId) return 'no-project';
  if (!data) return error ? 'error' : 'loading';
  if (!data.run) return 'not-started';
  const c = data.counts || {};
  if (!(c.articles || c.mainTopics || c.supportingTopics || c.prompts)) return 'no-content';
  return 'ready';
}

export const WEIGHT_KEYS = ['intent', 'entities', 'semantic', 'supporting', 'completeness', 'structure', 'grammar', 'keywords', 'onpage'];

/** Sum of the score weights as entered (blank/invalid counts as 0). The API requires exactly 100. */
export const weightsTotal = (w) => WEIGHT_KEYS.reduce((a, k) => a + (Number.isFinite(Number(w?.[k])) ? Number(w[k]) : 0), 0);
