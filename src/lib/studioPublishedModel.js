// Pure view-model helpers for the Published Articles page (spec 14.9) and its performance panel (no React, no network).
// Only CMS-confirmed published articles are ever listed (the API guarantees it); drafts saved to the CMS appear nowhere here.

export const REFRESH_CONFIRM = 'Request a content refresh? A new prompt version and a new article version are generated using your Search Console performance data. The live post is not changed until you publish the new version.';

/** Safe public link: only http(s) is ever rendered as an href. */
export function safeHttpUrl(url) {
  try {
    const u = new URL(String(url));
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

export const articleLink = (id) => `/studio/articles/${encodeURIComponent(id)}`;
export const versionHistoryLink = (id) => `/studio/articles/${encodeURIComponent(id)}?tab=versions`;
export const isCurrentResponse = ({ seq, current, key, currentKey }) => seq === current && key === currentKey;

export function listState({ projectId, loading, error, data }) {
  if (!projectId) return 'no-project';
  if (!data) return error ? 'error' : 'loading';
  if (loading && !data.rows?.length) return 'loading';
  return data.rows?.length ? 'ready' : 'empty';
}

const nf = new Intl.NumberFormat('en-US');
export const formatInt = (n) => (n == null || !Number.isFinite(Number(n)) ? '—' : nf.format(Number(n)));
export const formatPct = (n) => (n == null || !Number.isFinite(Number(n)) ? '—' : `${Number(n).toFixed(2)}%`);
export const formatPosition = (n) => (n == null || !Number.isFinite(Number(n)) || Number(n) === 0 ? '—' : Number(n).toFixed(1));

export function formatDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString();
}

export function formatDateTime(iso) {
  if (!iso) return 'Never';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? 'Never' : d.toLocaleString();
}

/** Delta chip for a metric: { text, tone }. `lowerIsBetter` for position. Null change -> no chip. */
export function deltaView(change, { lowerIsBetter = false, unit = '%' } = {}) {
  if (change == null || !Number.isFinite(Number(change))) return null;
  const n = Number(change);
  if (n === 0) return { text: `0${unit}`, tone: 'neutral' };
  const good = lowerIsBetter ? n < 0 : n > 0;
  const sign = n > 0 ? '+' : '';
  return { text: `${sign}${unit === '%' ? n : n.toFixed(1)}${unit}`, tone: good ? 'success' : 'danger' };
}

/**
 * Metrics cell model from the API's latest period ({clicks, impressions, ctr, position, deltas, periodStart, periodEnd}) or null.
 * null metrics = not synced yet: show "No data yet", never zeros.
 */
export function metricsView(metrics) {
  if (!metrics) return { available: false, label: 'No data yet', period: null };
  const d = metrics.deltas || {};
  return {
    available: true, label: null,
    period: metrics.periodStart && metrics.periodEnd ? `${metrics.periodStart} to ${metrics.periodEnd}` : null,
    clicks: { value: formatInt(metrics.clicks), delta: deltaView(d.clicksPct) },
    impressions: { value: formatInt(metrics.impressions), delta: deltaView(d.impressionsPct) },
    ctr: { value: formatPct(metrics.ctr), delta: deltaView(d.ctr, { unit: ' pts' }) },
    position: { value: formatPosition(metrics.position), delta: deltaView(d.position, { lowerIsBetter: true, unit: '' }) }
  };
}

/** Chips for the flags column. No evaluation yet -> a single neutral "Awaiting first sync". */
export function flagChips(flags, { hasMetrics = false } = {}) {
  if (!flags) return [{ label: hasMetrics ? 'Not evaluated' : 'Awaiting first sync', tone: 'neutral' }];
  const out = [];
  if (flags.insufficientData) out.push({ label: 'Not enough data yet', tone: 'neutral' });
  if (flags.declining) out.push({ label: 'Declining', tone: 'danger' });
  if (flags.newQueryCount > 0) out.push({ label: `${flags.newQueryCount} new quer${flags.newQueryCount === 1 ? 'y' : 'ies'}`, tone: 'info' });
  if (flags.refreshRecommended) out.push({ label: 'Refresh recommended', tone: 'warning' });
  if (!out.length) out.push({ label: 'Stable', tone: 'success' });
  return out;
}

/** Last-sync text: GSC may be connected but never synced. */
export function syncLabel(iso, gsc) {
  if (iso) return formatDateTime(iso);
  return gsc && gsc.connected === false ? 'Search Console not connected' : 'Never';
}

/** Page-level notice about Search Console (null when everything is fine). */
export function gscNotice(gsc) {
  if (!gsc) return null;
  if (!gsc.connected) return 'Google Search Console is not connected or has not synced yet for this project, so no organic performance is available. Metrics appear after the first sync.';
  return null;
}

/** Performance panel model from GET performance?articleId. */
export function performanceView(detail) {
  if (!detail) return null;
  const synced = !!detail.synced;
  const reasons = detail.flags?.insufficientReasons || [];
  return {
    synced,
    connected: detail.gsc?.connected !== false,
    notEnoughData: synced && !!detail.insufficientData,
    notEnoughReasons: reasons.map((r) => r.message),
    declining: !!detail.flags?.declining,
    declines: detail.flags?.declines || [],
    latest: metricsView(synced ? detail.latest : null),
    history: (detail.history || []).map((h) => ({ period: `${h.periodStart} to ${h.periodEnd}`, clicks: formatInt(h.clicks), impressions: formatInt(h.impressions), ctr: formatPct(h.ctr), position: formatPosition(h.position), syncedAt: formatDateTime(h.syncedAt) })),
    topQueries: (detail.latest?.queries || []).map(queryRow),
    newQueries: (detail.newQueries || []).map(queryRow),
    contentGaps: (detail.contentGaps || []).map(queryRow),
    refresh: {
      recommended: !!detail.refresh?.recommended, reasons: detail.refresh?.reasons || [],
      requestedAt: detail.refresh?.requested?.at || null
    }
  };
}

function queryRow(q) {
  return { query: q.query, clicks: formatInt(q.clicks), impressions: formatInt(q.impressions), ctr: q.ctr == null ? '—' : formatPct(q.ctr), position: formatPosition(q.position) };
}

/** Outcome of POST articles { action: 'request-refresh' }. */
export function refreshOutcome(res, err) {
  if (err) {
    if (err.status === 409) return { ok: false, tone: 'warning', message: err.message || 'A refresh cannot be requested right now.' };
    if (err.status === 404) return { ok: false, tone: 'warning', message: 'That article was not found.' };
    return { ok: false, tone: 'danger', message: err.message || 'The refresh request failed.' };
  }
  if (res?.articleQueued === false) return { ok: true, tone: 'warning', message: res.warning || 'The prompt was regenerated, but the article regeneration was not queued.' };
  return { ok: true, tone: 'info', message: 'Content refresh queued. A new prompt and article version are being generated; follow progress in All Articles.' };
}

/** Outcome of POST performance { action: 'sync' }. */
export function syncOutcome(res, err) {
  if (err) {
    if (err.status === 409) return { ok: false, tone: 'warning', message: err.message || 'Search Console is not connected, so there is nothing to sync.' };
    return { ok: false, tone: 'danger', message: err.message || 'Could not queue the sync.' };
  }
  return { ok: true, tone: 'info', message: 'Performance sync queued. Refresh in a minute to see the result.' };
}
