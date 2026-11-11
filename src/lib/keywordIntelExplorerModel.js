// Pure view-model helpers for the New / Low Hanging / Lost keyword pages (no React, no fetch).

export const TOP_LIMIT = 10;
export const VIEW_ALL_PAGE_SIZE = 25;
export const MAX_QUERY_LENGTH = 80;
export const SEARCH_DEBOUNCE_MS = 300;

export const KINDS = Object.freeze(['new', 'low-hanging', 'lost']);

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
  lost: ['rank', 'clicks', 'impressions', 'position', 'ctr', 'keyword'],
};

export const BRAND_OPTIONS = Object.freeze([
  { value: 'all', label: 'All keywords' },
  { value: 'branded', label: 'Branded' },
  { value: 'non-branded', label: 'Non-branded' },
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

export function pageSizeFor(viewAll) {
  return viewAll ? VIEW_ALL_PAGE_SIZE : TOP_LIMIT;
}

// Page math. Top-10 mode is a single page; view-all pages by 25 with server offsets.
export function pageInfo({ total, page = 1, viewAll }) {
  const size = pageSizeFor(viewAll);
  const t = Math.max(0, Number(total) || 0);
  const totalPages = viewAll ? Math.max(1, Math.ceil(t / size)) : 1;
  const current = Math.min(Math.max(1, Math.floor(Number(page)) || 1), totalPages);
  const offset = viewAll ? (current - 1) * size : 0;
  const first = t === 0 ? 0 : offset + 1;
  const last = viewAll ? Math.min(offset + size, t) : Math.min(size, t);
  return {
    size, totalPages, page: current, offset, first, last,
    hasPrev: viewAll && current > 1,
    hasNext: viewAll && current < totalPages,
  };
}

// The View all toggle is only worth showing when there is more than the top-10 to see.
export const canViewAll = (total) => Number(total) > TOP_LIMIT;

/**
 * Builds the fetchKeywords option bag from UI state. `dir` is only sent when the user picked one
 * explicitly (the server picks the natural direction otherwise).
 */
export function buildListParams({
  kind, projectId, range, from, to, q, brand, sort, dir, relevance, isAdmin = false, viewAll = false, page = 1,
}) {
  const size = pageSizeFor(viewAll);
  const offset = viewAll ? (Math.max(1, Math.floor(Number(page)) || 1) - 1) * size : 0;
  const params = { projectId, range, limit: size, offset };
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

export function hasActiveFilters({ q, brand, relevance, isAdmin }) {
  return Boolean(clampQuery(q)) || normalizeBrand(brand) !== 'all' || normalizeRelevance(relevance, isAdmin) !== 'default';
}

const COL = (key, label, extra = {}) => ({ key, label, ...extra });
const COLUMNS = {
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
