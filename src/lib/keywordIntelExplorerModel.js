// Pure view-model helpers for the New / Low Hanging / Lost keyword pages (no React, no fetch).

export const TOP_LIMIT = 10;
export const VIEW_ALL_PAGE_SIZE = 25;
export const MAX_QUERY_LENGTH = 80;
export const MAX_OFFSET = 10000;
export const CUSTOM_LAG_DAYS = 3;
export const CUSTOM_DEFAULT_SPAN_DAYS = 28;
export const SEARCH_DEBOUNCE_MS = 300;

export const KINDS = Object.freeze(['new', 'low-hanging', 'lost', 'all']);

// Mirrors SORTS_BY_KIND in functions/_lib/keyword-intelligence.js.
const SORT_LABELS = {
  rank: 'Best match',
  clicks: 'Clicks',
  impressions: 'Impressions',
  position: 'Avg position',
  ctr: 'CTR',
  first_observed: 'First observed',
  keyword: 'Keyword',
};
const SORTS_BY_KIND = {
  new: ['rank', 'clicks', 'impressions', 'position', 'ctr', 'first_observed', 'keyword'],
  'low-hanging': ['rank', 'clicks', 'impressions', 'position', 'ctr', 'keyword'],
  // Lost rows show previous-period metrics; the server sorts those columns by current values, so only rank/keyword are offered.
  lost: ['rank', 'keyword'],
  all: ['rank', 'clicks', 'impressions', 'position', 'ctr', 'first_observed', 'keyword'],
};

export const BRAND_OPTIONS = Object.freeze([
  { value: 'branded', label: 'Branded' },
  { value: 'non-branded', label: 'Non-branded' },
  { value: 'all', label: 'All keywords' },
]);

export const RELEVANCE_FILTER_OPTIONS = Object.freeze([
  { value: 'default', label: 'Default (visible)' },
  { value: 'all', label: 'All' },
  { value: 'highly_relevant', label: 'Highly relevant' },
  { value: 'relevant', label: 'Relevant' },
  { value: 'partially_relevant', label: 'Partially relevant' },
  { value: 'irrelevant', label: 'Irrelevant' },
  { value: 'needs_review', label: 'Needs review' },
  { value: 'overridden', label: 'Overridden' },
]);

export const isValidKind = (kind) => KINDS.includes(kind);

export function sortOptionsFor(kind) {
  return (SORTS_BY_KIND[kind] || SORTS_BY_KIND.new).map((value) => ({ value, label: SORT_LABELS[value] }));
}

export function normalizeSort(kind, sort) {
  const allowed = SORTS_BY_KIND[kind] || SORTS_BY_KIND.new;
  return allowed.includes(sort) ? sort : 'rank';
}

export function normalizeBrand(brand) {
  return BRAND_OPTIONS.some((o) => o.value === brand) ? brand : 'all';
}

// Non-admins can never use a non-default relevance filter (the server answers 403).
export function normalizeRelevance(relevance, isAdmin) {
  if (!isAdmin) return 'default';
  return RELEVANCE_FILTER_OPTIONS.some((o) => o.value === relevance) ? relevance : 'default';
}

export const relevanceFilterOptions = (isAdmin) => (isAdmin ? RELEVANCE_FILTER_OPTIONS : []);

export function clampQuery(q) {
  return String(q ?? '').trim().slice(0, MAX_QUERY_LENGTH);
}

// The server's per-project default page size (settings.defaultLimit, 5..50) is the 'top' size; 10 when absent.
export function effectiveTopLimit(responseDefault) {
  const n = Number(responseDefault);
  if (responseDefault == null || responseDefault === '' || !Number.isFinite(n)) return TOP_LIMIT;
  return Math.min(50, Math.max(5, Math.floor(n)));
}

export function pageSizeFor(viewAll, topLimit = TOP_LIMIT) {
  return viewAll ? VIEW_ALL_PAGE_SIZE : effectiveTopLimit(topLimit);
}

// Page math. Top-10 mode is a single page; view-all pages by 25 with server offsets.
export function pageInfo({ total, page = 1, viewAll, topLimit = TOP_LIMIT }) {
  const size = pageSizeFor(viewAll, topLimit);
  const t = Math.max(0, Number(total) || 0);
  const rawPages = Math.max(1, Math.ceil(t / size));
  // The server rejects offsets above MAX_OFFSET, so view-all stops at that many results.
  const capped = viewAll && rawPages > Math.floor(MAX_OFFSET / size);
  const totalPages = viewAll ? Math.min(rawPages, Math.floor(MAX_OFFSET / size)) : 1;
  const current = Math.min(Math.max(1, Math.floor(Number(page)) || 1), totalPages);
  const offset = viewAll ? (current - 1) * size : 0;
  const first = t === 0 ? 0 : offset + 1;
  const last = viewAll ? Math.min(offset + size, t) : Math.min(size, t);
  return {
    size, totalPages, page: current, offset, first, last, capped,
    hasPrev: viewAll && current > 1,
    hasNext: viewAll && current < totalPages,
  };
}

// The View all toggle is only worth showing when there is more than the top-10 to see.
export const canViewAll = (total, topLimit = TOP_LIMIT) => Number(total) > effectiveTopLimit(topLimit);

/**
 * Builds the fetchKeywords option bag from UI state. `dir` is only sent when the user picked one
 * explicitly (the server picks the natural direction otherwise).
 */
export function buildListParams({
  kind, projectId, range, from, to, q, brand, sort, dir, relevance, isAdmin = false, viewAll = false, page = 1,
  topLimit = TOP_LIMIT, serverTop = false,
}) {
  const size = pageSizeFor(viewAll, topLimit);
  const offset = viewAll ? (Math.max(1, Math.floor(Number(page)) || 1) - 1) * size : 0;
  const params = { projectId, range, limit: size, offset };
  // serverTop: let the server apply the project's defaultLimit for the top view instead of sending a limit.
  if (serverTop && !viewAll) delete params.limit;
  if (range === 'custom') { params.from = from; params.to = to; }
  const query = clampQuery(q);
  if (query) params.q = query;
  const b = normalizeBrand(brand);
  if (b !== 'all') params.brand = b;
  const s = normalizeSort(kind, sort);
  if (s !== 'rank') params.sort = s;
  if (dir === 'asc' || dir === 'desc') { params.sort = s; params.dir = dir; }
  const rel = normalizeRelevance(relevance, isAdmin);
  if (rel !== 'default') params.relevance = rel;
  return params;
}

// defaultBrand: the page's own brand mode (Branded page defaults to 'branded'), which is not a user filter.
export function hasActiveFilters({ q, brand, relevance, isAdmin, defaultBrand = 'all' }) {
  return Boolean(clampQuery(q)) || normalizeBrand(brand) !== normalizeBrand(defaultBrand) || normalizeRelevance(relevance, isAdmin) !== 'default';
}

const COL = (key, label, extra = {}) => ({ key, label, ...extra });
const COLUMNS = {
  all: [
    COL('keyword', 'Keyword', { sort: 'keyword' }),
    COL('branded', 'Type'),
    COL('clicks', 'Clicks', { numeric: true, sort: 'clicks' }),
    COL('impressions', 'Impressions', { numeric: true, sort: 'impressions' }),
    COL('ctr', 'CTR', { numeric: true, sort: 'ctr' }),
    COL('position', 'Avg position', { numeric: true, sort: 'position' }),
    COL('topPage', 'Landing page'),
    COL('relevance', 'Relevance'),
  ],
  new: [
    COL('keyword', 'Keyword', { sort: 'keyword' }),
    COL('firstObserved', 'First Observed', { sort: 'first_observed' }),
    COL('clicks', 'Clicks', { numeric: true, sort: 'clicks' }),
    COL('impressions', 'Impressions', { numeric: true, sort: 'impressions' }),
    COL('ctr', 'CTR', { numeric: true, sort: 'ctr' }),
    COL('position', 'Avg position', { numeric: true, sort: 'position' }),
    COL('topPage', 'Landing page'),
    COL('relevance', 'Relevance'),
  ],
  'low-hanging': [
    COL('keyword', 'Keyword', { sort: 'keyword' }),
    COL('clicks', 'Clicks', { numeric: true, sort: 'clicks' }),
    COL('impressions', 'Impressions', { numeric: true, sort: 'impressions' }),
    COL('ctr', 'CTR', { numeric: true, sort: 'ctr' }),
    COL('position', 'Avg position', { numeric: true, sort: 'position' }),
    COL('topPage', 'Landing page'),
    COL('opportunity', 'Opportunity'),
    COL('relevance', 'Relevance'),
  ],
  lost: [
    COL('keyword', 'Keyword', { sort: 'keyword' }),
    COL('prevClicks', 'Previous clicks', { numeric: true }),
    COL('prevImpressions', 'Previous impressions', { numeric: true }),
    COL('prevCtr', 'Previous CTR', { numeric: true }),
    COL('prevPosition', 'Previous position', { numeric: true }),
    COL('lastSeenDate', 'Last observed'),
    COL('prevTopPage', 'Previous landing page'),
    COL('relevance', 'Relevance'),
    COL('status', 'Status'),
  ],
};

export function columnsFor(kind, isAdmin = false) {
  const cols = COLUMNS[kind] || COLUMNS.new;
  return isAdmin ? [...cols, COL('adminAction', 'Admin')] : [...cols];
}

// Honest, simple opportunity label from position + impressions only (no invented gain numbers).
export function opportunityLabel(row) {
  const position = Number(row?.position);
  const impressions = Number(row?.impressions);
  if (!Number.isFinite(position) || position <= 0) return { label: '-', tone: 'muted' };
  const imp = Number.isFinite(impressions) ? Math.round(impressions).toLocaleString('en-US') : '0';
  if (position <= 3) return { label: 'Already in top 3', tone: 'muted' };
  const tone = impressions >= 500 ? 'high' : impressions >= 100 ? 'medium' : 'low';
  return { label: `Position ${position.toFixed(1)} -> top 3 (${imp} impressions)`, tone };
}

export function declineNote(row) {
  if (row?.lostStatus !== 'declining') return '';
  const imp = Math.round(Number(row.impressions) || 0).toLocaleString('en-US');
  return `${imp} impressions now`;
}

// ---------- custom date range ----------

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const DAY = 86400000;
const dayMs = (iso) => Date.parse(`${iso}T00:00:00Z`);
const isoOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const validDay = (v) => ISO.test(String(v || "")) && !Number.isNaN(dayMs(v)) && isoOf(dayMs(v)) === v;

// today: YYYY-MM-DD (UTC). Default custom range = the 28 days ending today-3 (Search Console lag).
export function customRangeDefaults(today) {
  const to = isoOf(dayMs(today) - CUSTOM_LAG_DAYS * DAY);
  const from = isoOf(dayMs(to) - (CUSTOM_DEFAULT_SPAN_DAYS - 1) * DAY);
  return { from, to };
}

export function validateCustomRange(from, to, today) {
  if (!validDay(from) || !validDay(to)) return { ok: false, hint: "Pick both a start and an end date." };
  if (from > to) return { ok: false, hint: "The start date must be on or before the end date." };
  const latest = isoOf(dayMs(today) - CUSTOM_LAG_DAYS * DAY);
  if (to > latest) return { ok: false, hint: `The end date must be on or before ${latest} (Search Console data lags ${CUSTOM_LAG_DAYS} days).` };
  if ((dayMs(to) - dayMs(from)) / DAY + 1 > 400) return { ok: false, hint: "A custom range may span at most 400 days." };
  return { ok: true, hint: "" };
}

/**
 * Decides what the range controls do. selected: dropdown value; draft: { from, to } shown in the inputs.
 * `write` is the range to put in the URL, or null to leave the URL (and data on screen) untouched, so
 * invalid custom input never silently reverts to 28d.
 */
export function resolveRangeChange({ selected, draft = {}, today, urlFrom = "", urlTo = "" }) {
  if (selected !== "custom") return { customMode: false, draft: { from: "", to: "" }, write: { range: selected }, hint: "" };
  const hasDraft = draft.from || draft.to;
  const seeded = hasDraft ? draft : (validDay(urlFrom) && validDay(urlTo) ? { from: urlFrom, to: urlTo } : customRangeDefaults(today));
  const check = validateCustomRange(seeded.from, seeded.to, today);
  return {
    customMode: true,
    draft: { from: seeded.from || "", to: seeded.to || "" },
    write: check.ok ? { range: "custom", from: seeded.from, to: seeded.to } : null,
    hint: check.hint,
  };
}

// Everything the admin relevance drawer renders, from the unwrapped detail object.
export function relevanceDetailView(detail) {
  const d = detail || {};
  return {
    badge: badgeProps({ relevanceCategory: d.category, relevanceScore: d.score, overrideState: d.override?.state }, true),
    scoreText: d.score == null ? '-' : `${Math.round(d.score)}/100`,
    hasOverride: Boolean(d.override),
    canReset: Boolean(d.override),
  };
}

// Props for RelevanceBadge. Admin rows carry the RAW category plus overrideState; non-admin rows already
// carry the effective category and never an override.
export function badgeProps(row, isAdmin) {
  return {
    category: row?.relevanceCategory ?? null,
    score: row?.relevanceScore ?? null,
    overrideState: isAdmin ? (row?.overrideState ?? null) : null,
  };
}
