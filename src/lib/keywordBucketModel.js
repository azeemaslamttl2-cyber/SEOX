import { initialPageSize } from './keywordIntelExplorerModel.js';
import { moduleLink, normalizeRange, readRangeFromSearch, rangeToParams, writeRangeToSearch } from './keywordIntelUi.js';

export const GSC_TAB_KINDS = Object.freeze(['new', 'low-hanging', 'lost']);

export const isGscTab = (id) => GSC_TAB_KINDS.includes(id);

// Each tab keeps its own page (per project + range, so those changes start at page 1) and page size.
export function bucketPaging({ pages, sizes }, scope, tab, projectDefault) {
  return { page: pages[scope]?.[tab] || 1, pageSize: sizes[tab] || initialPageSize(projectDefault) };
}

// A changed count or sync time means the stored page is out of date.
export const bucketListKey = ({ scope, tab, page, pageSize, count, lastSyncedAt }) =>
  [scope, tab, page, pageSize, count ?? '', lastSyncedAt || ''].join('|');

export const tabCount = (data, tab) => Number(data?.counts?.[COUNT_KEYS[tab]]) || 0;

export const NO_VALUE = '—';

// While the server is still building the dataset (first sync after project creation, resumed slices,
// relevance classification) the bucket re-reads the dashboard on its own, so nobody has to refresh.
export const POLL_MS = 5000;
export const shouldPollDashboard = (data) =>
  Boolean(data) && (data.syncState === 'syncing' || data.syncState === 'pending_classification' || data.syncing === true);

const COUNT_KEYS = { new: 'new', 'low-hanging': 'lowHanging', lost: 'lostTotal' };
const COUNTED_STATES = ['ready', 'no_relevant', 'pending_classification'];
// Tab badge: a real count only once the dataset exists; '--' (not a misleading 0) before the first sync lands.
export function tabCountText(data, tab) {
  if (!data || !COUNTED_STATES.includes(data.syncState) || !data.counts) return '--';
  return Number(data.counts[COUNT_KEYS[tab]]) || 0;
}
const NO_LINK_STATES = ['no_gsc', 'no_data', 'no_property'];

// Module links are visible on every tab whenever a project is selected, except when there is nothing to link to.
export const shouldShowModuleLinks = (syncState, hasProject) => Boolean(hasProject) && !NO_LINK_STATES.includes(syncState);

const CARDS = [
  { kind: 'new', label: 'New Keywords', cta: 'View New Keywords', countKey: 'new' },
  { kind: 'low-hanging', label: 'Low Hanging Keywords', cta: 'View Opportunities', countKey: 'lowHanging' },
  { kind: 'lost', label: 'Lost Keywords', cta: 'View Lost Keywords', countKey: 'lostTotal' },
];

const countOrDash = (value) => {
  if (value == null || value === '') return NO_VALUE;
  const n = Number(value);
  return Number.isFinite(n) ? n : NO_VALUE;
};

const num = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

// Counts come from the server (same predicate as the module lists), never from the displayed rows.
export function cardsFromCounts(counts, { range, from, to } = {}) {
  return CARDS.map((card) => {
    const count = countOrDash(counts?.[card.countKey]);
    const title = `${card.label} (${count === NO_VALUE ? NO_VALUE : count.toLocaleString('en-US')})`;
    return {
      kind: card.kind,
      count,
      title,
      cta: `${card.cta} →`,
      href: moduleLink(card.kind, { range, from, to }),
      ariaLabel: `${title}. ${card.cta}`,
    };
  });
}

export function bucketSummary(dashboard) {
  const c = dashboard?.counts || {};
  const scoped = dashboard?.relevantTotals || null;
  const totals = scoped || dashboard?.totals || null;
  return {
    totalRelevant: num(c.totalRelevant),
    highlyRelevant: num(c.highlyRelevant),
    new: num(c.new),
    lowHanging: num(c.lowHanging),
    lost: num(c.lostTotal),
    branded: num(c.branded),
    nonBranded: num(c.nonBranded),
    clicks: num(totals?.clicks),
    impressions: num(totals?.impressions),
    totalsLabel: scoped ? 'Relevant keywords' : 'All keywords',
    lastSyncedAt: dashboard?.lastSyncedAt || null,
  };
}

export function rangeFromSearch(search) {
  const params = new URLSearchParams(search || '');
  const range = readRangeFromSearch(params);
  const p = rangeToParams(range, params.get('from'), params.get('to'));
  return { range, from: p.from || '', to: p.to || '' };
}

export function searchWithRange(search, { range, from, to } = {}) {
  const qs = writeRangeToSearch(search || '', range, from, to).toString();
  return qs ? `?${qs}` : '';
}

export function cacheKey(projectId, { range, from, to } = {}, kind) {
  const r = normalizeRange(range);
  return [projectId, r, r === 'custom' ? from || '' : '', r === 'custom' ? to || '' : '', kind].join('|');
}

// Custom range: both dates valid ISO days, from <= to, to <= today - 3 days (Search Console lag).
export function customRangeStatus({ from, to } = {}, todayIso) {
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  if (!iso.test(from || '') || !iso.test(to || '')) return { valid: false, hint: 'Pick both a start and an end date.' };
  if (from > to) return { valid: false, hint: 'The start date must not be after the end date.' };
  const [y, m, d] = String(todayIso).split('-').map(Number);
  const latest = new Date(Date.UTC(y, m - 1, d) - 3 * 86400000).toISOString().slice(0, 10);
  if (to > latest) return { valid: false, hint: `The end date must be on or before ${latest} (Search Console data lags 3 days).` };
  return { valid: true, hint: '' };
}

// What a range-selector interaction should do. Custom with incomplete/invalid dates keeps the inputs visible and writes nothing.
export function rangeSelection(selection, draft, todayIso) {
  if (selection !== 'custom') return { customMode: false, write: { range: selection } };
  const status = customRangeStatus(draft, todayIso);
  return { customMode: true, write: status.valid ? { range: 'custom', from: draft.from, to: draft.to } : null, hint: status.hint };
}

const ROW_COLUMNS = {
  new: ['keyword', 'clicks', 'impressions', 'ctr', 'position', 'relevance', 'firstObserved', 'landingPage'],
  'low-hanging': ['keyword', 'clicks', 'impressions', 'ctr', 'position', 'relevance', 'landingPage'],
  lost: ['keyword', 'status', 'clicks', 'impressions', 'ctr', 'position', 'relevance', 'lastObserved', 'landingPage'],
};
export const columnsForTab = (tab) => ROW_COLUMNS[tab] || ROW_COLUMNS['low-hanging'];

// Per-tab display values. Lost shows the previous period (current is zero by definition); declining also shows current impressions.
export function rowDisplay(tab, row = {}) {
  if (tab === 'lost') {
    return {
      clicks: row.prevClicks, impressions: row.prevImpressions, ctr: row.prevCtr, position: row.prevPosition,
      status: row.lostStatus, currentImpressions: row.lostStatus === 'declining' ? row.impressions : null,
      landingPage: row.prevTopPage || row.topPage || '', lastObserved: row.lastSeenDate || '',
    };
  }
  return {
    clicks: row.clicks, impressions: row.impressions, ctr: row.ctr, position: row.position,
    landingPage: row.topPage || '', firstObserved: row.firstObserved || '',
  };
}

export const emptyTabTitle = (tab) =>
  ({ new: 'No new keywords in this period', 'low-hanging': 'No low hanging keywords in this period', lost: 'No lost keywords in this period' })[tab] || 'No keywords in this period';
