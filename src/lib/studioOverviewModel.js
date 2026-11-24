// Pure view-model helpers for the AI Content Studio overview (no React, no network).

export const STAGE_ORDER = ['init', 'crawl', 'profile', 'gsc', 'keywords', 'topics', 'serp', 'competitors', 'topic_research', 'keyword_sources', 'keyword_analysis', 'competitor_analysis', 'semantic', 'prompt', 'prompts', 'article', 'articles', 'score', 'optimize', 'validate'];

const STAGE_LABELS = {
  init: 'Initialise', crawl: 'Website crawl', profile: 'Business profile', gsc: 'Search Console keywords', keywords: 'Keyword selection', topic_research: 'Topic research', keyword_sources: 'Keyword sources', topics: 'Topic discovery',
  serp: 'SERP research', competitors: 'Competitor analysis', keyword_analysis: 'Website keyword analysis', competitor_analysis: 'Competitor page analysis', semantic: 'Semantic analysis',
  prompts: 'Prompt generation', articles: 'Article generation', optimize: 'Optimization',
  prompt: 'Prompt generation', article: 'Article generation', score: 'Content scoring', validate: 'Quality validation'
};

export const stageLabel = (stage) => STAGE_LABELS[stage] || String(stage);

// Highest precedence first: the group takes the first of these that any row has.
const GROUP_PRECEDENCE = ['failed', 'running', 'awaiting', 'blocked'];

function groupStatus(counts, total) {
  for (const s of GROUP_PRECEDENCE) if (counts[s]) return s;
  if (counts.pending) return counts.done ? 'queued' : 'pending'; // some finished, the rest waiting: not running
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

/** Stages the Retry action can pick up: failed ones, and blocked ones (blocked by a setting such as maxArticlesPerRun, fixable then retried). */
export const retryableStages = (rows) => (Array.isArray(rows) ? rows : []).filter((r) => r && (r.status === 'failed' || r.status === 'blocked'));

/**
 * The run is blocked by the per-run article limit: how many article stages exist and a limit that covers them all
 * (at least 60, at most the setting's maximum of 200). null when nothing is blocked by that limit.
 */
export function articleLimitFix(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const blocked = list.some((r) => r && r.stage === 'article' && r.status === 'blocked' && /maxArticlesPerRun/i.test(String(r.error || '')));
  if (!blocked) return null;
  const needed = list.filter((r) => r && r.stage === 'article' && r.status !== 'cancelled').length;
  return { needed, suggested: Math.min(200, Math.max(60, needed)) };
}

const ACTIVE = ['queued', 'running', 'awaiting'];

export function runActions(run, stages) {
  const status = run?.status;
  const active = ACTIVE.includes(status);
  return {
    start: !run || ['completed', 'failed', 'cancelled'].includes(status),
    pause: active,
    resume: status === 'paused',
    cancel: active || status === 'paused',
    retry: !!run && status !== 'cancelled' && retryableStages(stages).length > 0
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

// ---- live progress -------------------------------------------------------------------------------------------

/** True while the run can still make progress on its own (the page polls only then). */
export const isRunActive = (run) => ACTIVE.includes(run?.status);

const isDone = (s) => s === 'done' || s === 'completed';

/** Done stage rows over all rows that are not cancelled. */
export function runProgress(rows) {
  const live = (Array.isArray(rows) ? rows : []).filter((r) => r && r.status !== 'cancelled');
  const done = live.filter((r) => isDone(r.status)).length;
  const total = live.length;
  // Floor, and only report 100% when every step is done: 374/375 must not round up to "100%".
  return { done, total, percent: !total ? 0 : done >= total ? 100 : Math.min(99, Math.floor((done / total) * 100)) };
}

/** Plain-words description of what is being worked on now: the first running stage, else the next pending one. */
export function currentStep(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const row = list.find((r) => r?.status === 'running') || list.find((r) => r?.status === 'pending');
  if (!row) return null;
  return row.topicName ? `${stageLabel(row.stage)}: "${row.topicName}"` : stageLabel(row.stage);
}

/** "45s", "2m 5s", "1h 2m". Empty when the start time is unknown. */
export function elapsedText(startedAt, now = new Date()) {
  const start = startedAt ? new Date(startedAt).getTime() : NaN;
  if (!Number.isFinite(start)) return '';
  const secs = Math.max(0, Math.floor((new Date(now).getTime() - start) / 1000));
  if (secs < 60) return `${secs}s`;
  if (secs < 3600) return `${Math.floor(secs / 60)}m ${secs % 60}s`;
  return `${Math.floor(secs / 3600)}h ${Math.floor((secs % 3600) / 60)}m`;
}

/** Counter keys whose value went up between two refreshes (first load never counts: prev is null). */
export function bumpedCounts(prev, next) {
  if (!prev || !next) return [];
  return Object.keys(next).filter((k) => Number(next[k]) > Number(prev[k] || 0));
}

/**
 * Stages that are waiting for the user to do something (status 'awaiting' with a message), one entry per stage.
 * `link` is the in-app page where the user can fix it (only known for Search Console).
 */
export function actionsNeeded(rows) {
  const out = new Map();
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || r.status !== 'awaiting' || !r.error || out.has(r.stage)) continue;
    out.set(r.stage, {
      stage: r.stage,
      label: stageLabel(r.stage),
      message: String(r.error),
      link: r.stage === 'gsc' ? { to: '/gsc', label: 'Reconnect Google Search Console' } : null,
    });
  }
  return [...out.values()];
}

// The seven semantic tools in the order they are shown under "Semantic analysis".
export const SEMANTIC_TOOLS = [
  ['entities_extractor', 'Entities Extractor'],
  ['ngrams', 'N-Grams Extractor'],
  ['nlp', 'NLP Extractor'],
  ['unique_ngrams', 'Unique N-Grams'],
  ['skip_gram', 'Skip Gram Words'],
  ['entities_generator', 'Entities Generator'],
  ['grammar', 'Grammar Generator'],
];

/**
 * One row per semantic tool: { tool, label, done, total, status, error }. `tools` is the API's per-tool tally
 * ({ tool, done, failed, awaiting, error }); `total` is the number of topics the semantic stage runs for.
 * status: done (all topics) | failed | awaiting (needs the user) | queued (some done) | pending.
 */
export function semanticToolRows(tools, total) {
  const by = new Map((Array.isArray(tools) ? tools : []).map((t) => [t.tool, t]));
  const n = Math.max(0, Number(total) || 0);
  return SEMANTIC_TOOLS.map(([tool, label]) => {
    const t = by.get(tool) || {};
    const done = Math.min(Number(t.done) || 0, n || Number(t.done) || 0);
    const status = n > 0 && done >= n ? 'done' : t.failed ? 'failed' : t.awaiting ? 'awaiting' : done > 0 ? 'queued' : 'pending';
    return { tool, label, done, total: n, status, error: status === 'failed' || status === 'awaiting' ? (t.error || null) : null };
  });
}

// ---- integrations & activity (presentation helpers) ---------------------------------------------------------

/** Integration rows in display order. `ai` rows are the AI providers; only the one active in Settings is required. */
export const INTEGRATION_META = [
  { key: 'gsc', label: 'Google Search Console', icon: 'search', blurb: 'Keyword and ranking data' },
  { key: 'openai', label: 'OpenAI', icon: 'ai', blurb: 'Writing and analysis model', ai: true },
  { key: 'gemini', label: 'Google Gemini', icon: 'ai', blurb: 'Writing and analysis model', ai: true },
  { key: 'llama', label: 'Meta Llama', icon: 'ai', blurb: 'Writing and analysis model', ai: true },
  { key: 'grok', label: 'Grok (xAI)', icon: 'ai', blurb: 'Writing and analysis model', ai: true },
  { key: 'deepseek', label: 'DeepSeek AI', icon: 'ai', blurb: 'Writing and analysis model', ai: true },
  { key: 'claude', label: 'Claude AI', icon: 'ai', blurb: 'Writing and analysis model', ai: true },
  { key: 'serp', label: 'SERP provider', icon: 'serp', blurb: 'Competitor rankings' },
  { key: 'cms', label: 'CMS / WordPress', icon: 'cms', blurb: 'Publishing' },
];

export function integrationRows(integrations) {
  return INTEGRATION_META.map((m) => {
    const i = (integrations && integrations[m.key]) || { status: 'not_configured' };
    return {
      key: m.key, label: m.label, icon: m.icon, blurb: m.blurb, ai: Boolean(m.ai),
      status: i.status || 'not_configured', detail: i.detail || '', model: i.model || null,
      active: Boolean(i.active), lastSyncedAt: i.lastSyncedAt || null,
    };
  });
}

/** Ready count over the integrations the workflow actually uses (the standby AI provider is not required). */
export function integrationSummary(rows) {
  const needed = (Array.isArray(rows) ? rows : []).filter((r) => !r.ai || r.active);
  const connected = needed.filter((r) => r.status === 'connected').length;
  const total = needed.length;
  return { connected, total, allReady: total > 0 && connected === total };
}

/** "just now", "5 min ago", "3 h ago", "2 d ago"; older than a week returns null so the caller shows the date. */
export function relativeTime(iso, now = Date.now()) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return null;
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d <= 7 ? `${d} d ago` : null;
}

export const activityTone = (level) => (level === 'error' ? 'danger' : level === 'warn' || level === 'warning' ? 'warning' : 'info');

// ---- keyword sources (Search Console / topic / Ubersuggest / Google Autocomplete) ---------------------------------

export const KEYWORD_SOURCES = [
  { key: 'project', label: 'Search Console', hint: 'Relevant keywords your site already gets impressions for', fetched: false },
  { key: 'topic', label: 'Topic', hint: "The topic's own primary, secondary and related keywords", fetched: false },
  { key: 'ubersuggest', label: 'Ubersuggest', hint: 'Question, preposition and comparison variations', fetched: true },
  { key: 'autocomplete', label: 'Google Autocomplete', hint: 'Live Google suggestions for the topic', fetched: true },
];
export const keywordSourceLabel = (key) => KEYWORD_SOURCES.find((s) => s.key === key)?.label || String(key || '');

/** One card per source: how many keywords it contributed and, for the fetched sources, whether it was reachable. */
export function keywordSourceCards(summary) {
  const by = summary?.bySource || {};
  const status = summary?.sourceStatus || {};
  return KEYWORD_SOURCES.map((s) => {
    const st = s.fetched ? status[s.key] || { done: 0, unavailable: 0 } : null;
    const state = !st ? 'ok' : st.unavailable && !st.done ? 'unavailable' : st.unavailable ? 'partial' : st.done ? 'ok' : 'pending';
    return { ...s, count: Number(by[s.key]) || 0, done: st?.done || 0, unavailable: st?.unavailable || 0, state };
  });
}

/** Share of each source in one topic's collection, for the mini bar (retrieved counts, sums to 100 when anything exists). */
export function sourceShares(perSource) {
  const parts = KEYWORD_SOURCES.map((s) => ({ key: s.key, count: Number(perSource?.[s.key]) || 0 }));
  const total = parts.reduce((a, p) => a + p.count, 0);
  return parts.map((p) => ({ ...p, percent: total ? Math.round((p.count / total) * 100) : 0 }));
}

/** Short status text for a topic's collection, and whether a fetched source was unavailable. */
export function describeCollection(entry) {
  const unavailable = ['ubersuggest', 'autocomplete'].filter((k) => entry?.status?.[k]?.status === 'unavailable');
  const dup = Number(entry?.duplicatesRemoved) || 0;
  const parts = [`${Number(entry?.total) || 0} unique`];
  if (dup) parts.push(`${dup} duplicate${dup === 1 ? '' : 's'} merged`);
  return { text: parts.join(' · '), unavailable: unavailable.map(keywordSourceLabel), degraded: unavailable.length > 0 };
}
