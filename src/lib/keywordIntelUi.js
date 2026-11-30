import { DEFAULT_TIMEZONE } from './appTimezone.js';

const DASH = '—';

export const DEFAULT_RANGE = '28d';
export const RANGE_OPTIONS = Object.freeze([
  { value: '7d', label: 'Last 7 days' },
  { value: '28d', label: 'Last 28 days' },
  { value: '3m', label: 'Last 3 months' },
  { value: '6m', label: 'Last 6 months' },
  { value: '12m', label: 'Last 12 months' },
  { value: 'custom', label: 'Custom range' }
]);
const RANGE_VALUES = RANGE_OPTIONS.map((o) => o.value);

export function normalizeRange(value) {
  const v = Array.isArray(value) ? value[0] : value;
  return RANGE_VALUES.includes(v) ? v : DEFAULT_RANGE;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const isIsoDay = (v) => {
  const s = String(v || '');
  if (!ISO_DAY.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

// Custom dates from a search string / URLSearchParams: ISO-validated, else null.
export function readCustomDatesFromSearch(search) {
  const params = search instanceof URLSearchParams ? search : new URLSearchParams(search || '');
  const from = params.get('from');
  const to = params.get('to');
  return { from: isIsoDay(from) ? from : null, to: isIsoDay(to) ? to : null };
}

// Reads ?range= from a search string or URLSearchParams. range=custom without valid from AND to falls back to the default.
export function readRangeFromSearch(search) {
  const params = search instanceof URLSearchParams ? search : new URLSearchParams(search || '');
  const range = normalizeRange(params.get('range'));
  if (range === 'custom') {
    const { from, to } = readCustomDatesFromSearch(params);
    if (!from || !to) return DEFAULT_RANGE;
  }
  return range;
}

// A custom range needs both valid dates; anything else collapses to a preset (invalid -> default) with no from/to.
export function rangeToParams(range, from, to) {
  const r = normalizeRange(range);
  if (r !== 'custom') return { range: r };
  if (isIsoDay(from) && isIsoDay(to)) return { range: 'custom', from, to };
  return { range: DEFAULT_RANGE };
}

// Returns a new URLSearchParams with range written (from/to only for a valid custom range; stale ones removed).
export function writeRangeToSearch(search, range, from, to) {
  const params = new URLSearchParams(search instanceof URLSearchParams ? search.toString() : search || '');
  params.delete('from');
  params.delete('to');
  Object.entries(rangeToParams(range, from, to)).forEach(([k, v]) => params.set(k, v));
  return params;
}

const MODULE_PATHS = { new: '/keywords/new', 'low-hanging': '/keywords/low-hanging', lost: '/keywords/lost' };
export function moduleLink(kind, { range, from, to } = {}) {
  const path = MODULE_PATHS[kind];
  if (!path) return '/keywords/research';
  const qs = new URLSearchParams(rangeToParams(range, from, to)).toString();
  return `${path}?${qs}`;
}

const RELEVANCE = {
  highly_relevant: { label: 'Highly relevant', tone: 'success' },
  relevant: { label: 'Relevant', tone: 'info' },
  partially_relevant: { label: 'Partially relevant', tone: 'warning' },
  irrelevant: { label: 'Irrelevant', tone: 'error' },
  needs_review: { label: 'Needs review', tone: 'muted' }
};
const UNKNOWN_RELEVANCE = { label: 'Needs review', tone: 'muted' };
// An override wins over the classified category ('relevant' -> relevant, 'irrelevant' -> irrelevant).
export function effectiveCategory(category, overrideState) {
  if (overrideState === 'relevant') return 'relevant';
  if (overrideState === 'irrelevant') return 'irrelevant';
  return category;
}
export const relevanceLabel = (category) => (RELEVANCE[category] || UNKNOWN_RELEVANCE).label;
export const relevanceTone = (category) => (RELEVANCE[category] || UNKNOWN_RELEVANCE).tone;

export function formatLastSynced(iso, tz = DEFAULT_TIMEZONE) {
  if (!iso) return 'Never synced';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Never synced';
  const make = (zone) => new Intl.DateTimeFormat('en-GB', {
    timeZone: zone, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  });
  let fmt;
  try { fmt = make(tz || DEFAULT_TIMEZONE); } catch { fmt = make(DEFAULT_TIMEZONE); }
  const p = Object.fromEntries(fmt.formatToParts(date).map((x) => [x.type, x.value]));
  return `${p.day} ${p.month} ${p.year}, ${p.hour}:${p.minute}`;
}

// The API returns ctr already as a percentage (clicks / impressions * 100).
export function formatMetric(kind, value) {
  const n = Number(value);
  if (value == null || value === '' || !Number.isFinite(n)) return DASH;
  if (kind === 'ctr') return `${n.toFixed(2).replace(/(\.\d)0$/, '$1')}%`;
  if (kind === 'position') return n > 0 ? n.toFixed(1) : DASH;
  if (kind === 'clicks' || kind === 'impressions') return Math.round(n).toLocaleString('en-US');
  return n.toLocaleString('en-US');
}

const LOST_LABELS = { lost: 'Lost', declining: 'Declining' };
export const lostStatusLabel = (status) => LOST_LABELS[status] || DASH;

// Sync/empty-state messaging. 'No relevant keywords' is only ever returned for the settled no_relevant state.
export function describeSyncState(state, { syncing = false, lastSyncedAt = null, tz = DEFAULT_TIMEZONE } = {}) {
  const last = lastSyncedAt ? ` Last synced ${formatLastSynced(lastSyncedAt, tz)}.` : '';
  if (state === 'no_gsc') {
    return { kind: 'no_gsc', tone: 'warning', title: 'Search Console is not connected for this project',
      body: 'Connect Google Search Console in the project settings to see keyword intelligence.' };
  }
  if (state === 'no_property') {
    return { kind: 'no_property', tone: 'warning', title: 'This site was not found in your Search Console',
      body: 'Add and verify this website as a property in Google Search Console (or connect the Google account that owns it). Keywords load automatically once it is found.' };
  }
  if (state === 'syncing' || (syncing && state !== 'ready')) {
    return { kind: 'syncing', tone: 'info', title: 'Syncing Search Console data…',
      body: `Keywords will appear here as soon as the sync finishes.${last}` };
  }
  if (state === 'no_data') {
    return { kind: 'no_data', tone: 'muted', title: 'No Search Console data yet',
      body: 'Search Console has not returned any keyword data for this project. Run a sync or check back later.' };
  }
  if (state === 'pending_classification') {
    return { kind: 'pending_classification', tone: 'info', title: 'Classifying keywords…',
      body: `Keywords are being checked for relevance to your business. They will appear once classification completes.${last}` };
  }
  if (state === 'no_relevant') {
    return { kind: 'no_relevant', tone: 'muted', title: 'No relevant keywords found for this period',
      body: `Try a longer date range.${last}` };
  }
  if (state !== 'ready') return { kind: 'unknown', tone: 'muted', title: 'Loading status…', body: '' };
  return { kind: 'ready', tone: syncing ? 'info' : 'success', title: syncing ? 'Syncing in the background' : 'Up to date',
    body: lastSyncedAt ? `Last synced ${formatLastSynced(lastSyncedAt, tz)}.` : '' };
}

// Page URLs come from Search Console data: only http(s) may become an href (blocks javascript:, data:, ...).
export function safeHttpUrl(url) {
  if (typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    return u.protocol === 'http:' || u.protocol === 'https:' ? trimmed : null;
  } catch { return null; }
}

export function describeFilterEmpty() {
  return { kind: 'filter_empty', tone: 'muted', title: 'No keywords match your filters',
    body: 'Clear the search or filters to see all keywords for this period.' };
}
