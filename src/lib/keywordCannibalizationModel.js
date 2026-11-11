// Pure view-model helpers for the Keyword Cannibalization page (no React, no fetch).

export const TOP_LIMIT = 10;
export const VIEW_ALL_PAGE_SIZE = 25;
export const MAX_QUERY_LENGTH = 80;
export const MAX_OFFSET = 10000;
export const SEARCH_DEBOUNCE_MS = 300;
export const CUSTOM_LAG_DAYS = 3;
export const CUSTOM_DEFAULT_SPAN_DAYS = 28;

export const STATUS_OPTIONS = Object.freeze([
  { value: 'all', label: 'All statuses' },
  { value: 'likely', label: 'Likely' },
  { value: 'possible', label: 'Possible' },
  { value: 'normal', label: 'Normal' },
]);
export const SORT_OPTIONS = Object.freeze([
  { value: 'severity', label: 'Severity' },
  { value: 'impressions', label: 'Impressions' },
  { value: 'clicks', label: 'Clicks' },
  { value: 'pages', label: 'Competing pages' },
  { value: 'keyword', label: 'Keyword' },
]);
// Non-default relevance filters are admin only (the server answers 403 otherwise).
export const RELEVANCE_FILTER_OPTIONS = Object.freeze([
  { value: 'default', label: 'Default (visible)' },
  { value: 'all', label: 'All' },
  { value: 'partially_relevant', label: 'Partially relevant' },
  { value: 'irrelevant', label: 'Irrelevant' },
  { value: 'needs_review', label: 'Needs review' },
  { value: 'overridden', label: 'Overridden' },
]);

export const STATUS_META = Object.freeze({
  likely: { label: 'Likely', tone: 'error', hint: 'Two pages split impressions and compete closely.' },
  possible: { label: 'Possible', tone: 'warning', hint: 'Two pages share impressions; worth a look.' },
  normal: { label: 'Normal', tone: 'muted', hint: 'One page clearly leads or the pages serve different intent.' },
});
export const statusLabel = (status) => (STATUS_META[status] || STATUS_META.normal).label;
export const statusTone = (status) => (STATUS_META[status] || STATUS_META.normal).tone;

export const normalizeStatus = (s) => (STATUS_OPTIONS.some((o) => o.value === s) ? s : 'all');
export const normalizeSort = (s) => (SORT_OPTIONS.some((o) => o.value === s) ? s : 'severity');
export const normalizeRelevance = (r, isAdmin) => (isAdmin && RELEVANCE_FILTER_OPTIONS.some((o) => o.value === r) ? r : 'default');
export const relevanceFilterOptions = (isAdmin) => (isAdmin ? RELEVANCE_FILTER_OPTIONS : []);
export const clampQuery = (q) => String(q ?? '').trim().slice(0, MAX_QUERY_LENGTH);

export const pageSizeFor = (viewAll) => (viewAll ? VIEW_ALL_PAGE_SIZE : TOP_LIMIT);
export const canViewAll = (total) => Number(total) > TOP_LIMIT;

// Top-10 mode is a single page; view-all pages by 25 using server offsets (the server rejects offsets above MAX_OFFSET).
export function pageInfo({ total, page = 1, viewAll }) {
  const size = pageSizeFor(viewAll);
  const t = Math.max(0, Number(total) || 0);
  const rawPages = Math.max(1, Math.ceil(t / size));
  const maxPages = Math.floor(MAX_OFFSET / size);
  const totalPages = viewAll ? Math.min(rawPages, maxPages) : 1;
  const current = Math.min(Math.max(1, Math.floor(Number(page)) || 1), totalPages);
  const offset = viewAll ? (current - 1) * size : 0;
  return {
    size, totalPages, page: current, offset,
    first: t === 0 ? 0 : offset + 1,
    last: viewAll ? Math.min(offset + size, t) : Math.min(size, t),
    hasPrev: viewAll && current > 1,
    hasNext: viewAll && current < totalPages,
  };
}

// Builds the fetchCannibalization option bag. Defaults (status all, sort severity, default relevance) are omitted.
export function buildCannibalizationParams({ projectId, range, from, to, q, status, sort, relevance, isAdmin = false, viewAll = false, page = 1 }) {
  const size = pageSizeFor(viewAll);
  const offset = viewAll ? (Math.max(1, Math.floor(Number(page)) || 1) - 1) * size : 0;
  const params = { projectId, range, limit: size, offset };
  if (range === 'custom') { params.from = from; params.to = to; }
  const query = clampQuery(q);
  if (query) params.q = query;
  const st = normalizeStatus(status);
  if (st !== 'all') params.status = st;
  const so = normalizeSort(sort);
  if (so !== 'severity') params.sort = so;
  const rel = normalizeRelevance(relevance, isAdmin);
  if (rel !== 'default') params.relevance = rel;
  return params;
}

// Filters that make an empty list a "no match" rather than "nothing to report".
export const hasActiveFilters = ({ q, status, relevance, isAdmin }) =>
  Boolean(clampQuery(q)) || normalizeStatus(status) !== 'all' || normalizeRelevance(relevance, isAdmin) !== 'default';

// ---------- per-row display ----------

export const shareWidth = (share) => `${Math.min(100, Math.max(0, Number(share) || 0))}%`;

export function displayUrl(url) {
  const raw = String(url || '');
  try { const u = new URL(raw); return `${u.pathname}${u.search}` || '/'; } catch { return raw || '-'; }
}

// Percent change versus the previous period; null when there is no previous data to compare against.
export function pctChange(current, previous) {
  const c = Number(current); const p = Number(previous);
  if (!Number.isFinite(c) || !Number.isFinite(p) || p <= 0) return null;
  return ((c - p) / p) * 100;
}

export function formatPct(value) {
  if (value == null || !Number.isFinite(Number(value))) return '-';
  const n = Number(value);
  return `${n > 0 ? '+' : ''}${n.toFixed(1)}%`;
}

// Position change: positive = ranking got worse (higher number). Returns { text, direction } for display.
export function positionChangeInfo(change) {
  if (change == null || !Number.isFinite(Number(change))) return { text: '-', direction: 'none' };
  const n = Number(change);
  if (Math.abs(n) < 0.05) return { text: '0.0', direction: 'none' };
  return { text: `${n > 0 ? '+' : ''}${n.toFixed(1)}`, direction: n > 0 ? 'worse' : 'better' };
}

export function previousSummary(row) {
  const prev = row?.previous || {};
  return {
    impressionsPct: pctChange(row?.totalImpressions, prev.totalImpressions),
    clicksPct: pctChange(row?.totalClicks, prev.totalClicks),
    position: positionChangeInfo(prev.positionChange),
    leaderChanged: !!prev.leaderChanged,
    leaderUrl: prev.leaderUrl || null,
  };
}

// Text cells that a spreadsheet could evaluate as a formula get a leading single quote (numbers are left alone).
export function csvSafe(value) {
  if (typeof value !== 'string') return value;
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

// Status filter chips with counts from the server's full (unpaged) list.
export function statusChips(counts) {
  const c = counts || {};
  return STATUS_OPTIONS.map((o) => ({ value: o.value, label: o.value === 'all' ? 'All' : o.label, count: Number(c[o.value]) || 0 }));
}

// Page to show once data arrives: never past the last page.
export const clampPage = (page, total, viewAll) => pageInfo({ total, page, viewAll }).page;

export function csvRows(rows) {
  return [
    ['Keyword', 'Status', 'Pages', 'Page URLs', 'Impressions', 'Clicks', 'Position', 'Reason'],
    ...(rows || []).map((r) => [
      r.keyword, statusLabel(r.status), r.pageCount, (r.pages || []).map((p) => p.url).join(' | '),
      r.totalImpressions, r.totalClicks, r.position ?? '', r.reason || '',
    ].map(csvSafe)),
  ];
}

// ---------- custom date range (same behaviour as the other keyword pages) ----------

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const DAY = 86400000;
const dayMs = (iso) => Date.parse(`${iso}T00:00:00Z`);
const isoOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const validDay = (v) => ISO.test(String(v || '')) && !Number.isNaN(dayMs(v)) && isoOf(dayMs(v)) === v;

export function customRangeDefaults(today) {
  const to = isoOf(dayMs(today) - CUSTOM_LAG_DAYS * DAY);
  const from = isoOf(dayMs(to) - (CUSTOM_DEFAULT_SPAN_DAYS - 1) * DAY);
  return { from, to };
}

export function validateCustomRange(from, to, today) {
  if (!validDay(from) || !validDay(to)) return { ok: false, hint: 'Pick both a start and an end date.' };
  if (from > to) return { ok: false, hint: 'The start date must be on or before the end date.' };
  const latest = isoOf(dayMs(today) - CUSTOM_LAG_DAYS * DAY);
  if (to > latest) return { ok: false, hint: `The end date must be on or before ${latest} (Search Console data lags ${CUSTOM_LAG_DAYS} days).` };
  if ((dayMs(to) - dayMs(from)) / DAY + 1 > 400) return { ok: false, hint: 'A custom range may span at most 400 days.' };
  return { ok: true, hint: '' };
}

/**
 * selected: dropdown value; draft: { from, to } shown in the inputs. `write` is the range to put in the URL, or
 * null to leave the URL (and data on screen) untouched, so invalid custom input never silently reverts to 28d.
 */
export function resolveRangeChange({ selected, draft = {}, today, urlFrom = '', urlTo = '' }) {
  if (selected !== 'custom') return { customMode: false, draft: { from: '', to: '' }, write: { range: selected }, hint: '' };
  const hasDraft = draft.from || draft.to;
  const seeded = hasDraft ? draft : (validDay(urlFrom) && validDay(urlTo) ? { from: urlFrom, to: urlTo } : customRangeDefaults(today));
  const check = validateCustomRange(seeded.from, seeded.to, today);
  return {
    customMode: true,
    draft: { from: seeded.from || '', to: seeded.to || '' },
    write: check.ok ? { range: 'custom', from: seeded.from, to: seeded.to } : null,
    hint: check.hint,
  };
}
