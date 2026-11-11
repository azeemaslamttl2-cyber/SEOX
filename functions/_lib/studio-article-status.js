/**
 * Single source of truth for article status rules. `studio_articles.status` is the only stored status; every other
 * label (optimisation, publishing, UI filter chips) is DERIVED from it here so the UI can never show contradictions.
 * Pure module: no db, no I/O.
 */
export const ARTICLE_STATUSES = Object.freeze(['pending', 'researching', 'analyzing', 'prompt_generated', 'generating', 'optimizing', 'needs_review', 'draft', 'ready_to_publish', 'publishing', 'published', 'failed']);

const EDITABLE = ['needs_review', 'ready_to_publish', 'draft'];

/** action -> statuses it may start from, and the status it leaves the article in (null = unchanged). */
export const ACTION_RULES = Object.freeze({
  approve: { from: ['needs_review', 'draft'], to: 'ready_to_publish' },
  unapprove: { from: ['ready_to_publish'], to: 'needs_review' },
  'save-draft': { from: EDITABLE, to: 'draft' },
  improve: { from: [...EDITABLE, 'failed'], to: 'optimizing' },
  regenerate: { from: [...EDITABLE, 'failed'], to: 'generating' },
  rescore: { from: [...EDITABLE, 'published', 'failed'], to: null },
  revalidate: { from: [...EDITABLE, 'published', 'failed'], to: null },
  'select-version': { from: [...EDITABLE, 'failed'], to: null }
});

export function canTransition(action, status) {
  const rule = ACTION_RULES[action];
  if (!rule) return { ok: false, reason: 'Unknown action.' };
  if (!ARTICLE_STATUSES.includes(status)) return { ok: false, reason: `Unknown article status "${status}".` };
  if (!rule.from.includes(status)) return { ok: false, reason: `"${action}" is not allowed while the article is ${status.replace(/_/g, ' ')}.` };
  return { ok: true, to: rule.to };
}

const IN_PROGRESS = ['pending', 'researching', 'analyzing', 'prompt_generated', 'generating', 'optimizing'];
/** Virtual UI filters mapped server-side onto real statuses. */
export const STATUS_FILTER_ALIASES = Object.freeze({
  in_progress: IN_PROGRESS,
  needs_attention: ['needs_review', 'failed'],
  awaiting_approval: ['needs_review'],
  not_published: ARTICLE_STATUSES.filter((s) => s !== 'published'),
  publishable: ['ready_to_publish', 'draft']
});

/** undefined = no filter, null = invalid value, array = statuses to match. */
export function resolveStatusFilter(value) {
  const v = String(value ?? '').trim();
  if (!v) return undefined;
  if (ARTICLE_STATUSES.includes(v)) return [v];
  return STATUS_FILTER_ALIASES[v] ? [...STATUS_FILTER_ALIASES[v]] : null;
}

export const STOP_REASON_LABELS = Object.freeze({
  target_reached: 'Target score reached',
  max_iterations: 'Stopped: maximum iterations reached',
  no_improvement: 'Stopped: no further improvement',
  ai_unavailable: 'Stopped: AI unavailable',
  revision_rejected: 'Stopped: revision rejected by safety checks',
  incomparable: 'Stopped: scores not comparable',
  superseded: 'Stopped: article changed while optimizing',
  disabled: 'Optimization disabled'
});

const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

export function deriveOptimizationStatus({ status, validation } = {}) {
  const opt = obj(obj(validation).optimization);
  const iteration = Number.isFinite(Number(opt.iterations)) ? Number(opt.iterations) : null;
  const base = { iteration, stopReason: null, flagged: false, note: null, startScore: opt.startScore ?? null, finalScore: opt.finalScore ?? null };
  if (status === 'optimizing') {
    return { ...base, state: 'running', label: `Optimizing${iteration ? ` (revision ${iteration} done)` : ''}` };
  }
  if (!opt.reason) return { ...base, iteration: null, state: 'not_started', label: 'Not optimized' };
  const label = STOP_REASON_LABELS[opt.reason] || `Stopped: ${String(opt.reason).replace(/_/g, ' ')}`;
  return { ...base, state: opt.reason === 'target_reached' ? 'completed' : 'stopped', stopReason: opt.reason, flagged: !!opt.flagged, note: opt.note || null, label };
}

/** Publishing label: article status first, then the newest CMS-confirmed row (a live post stays "published" during a refresh); error rows only refine "not published". */
export function derivePublishingStatus({ status, publications = [] } = {}) {
  if (status === 'published') return 'published';
  if (status === 'publishing') return 'publishing';
  const sorted = [...publications].sort((a, b) => Number(b.id) - Number(a.id));
  // A post that WordPress confirmed live stays live while the article is being refreshed/regenerated (status generating, needs_review...).
  if (sorted.find((r) => r.status === 'published' || r.status === 'draft_saved')?.status === 'published') return 'published';
  const latest = sorted[0];
  if (latest?.status === 'draft_saved') return 'draft_saved';
  if (latest?.status === 'error') return 'error';
  return 'not_published';
}
