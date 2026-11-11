import { moduleLink, normalizeRange, readRangeFromSearch, rangeToParams, writeRangeToSearch } from './keywordIntelUi.js';

export const DISPLAY_LIMIT = 10;
export const GSC_TAB_KINDS = Object.freeze(['new', 'low-hanging', 'lost']);

export const isGscTab = (id) => GSC_TAB_KINDS.includes(id);

// Rows for one tab, capped at the display limit. Never padded.
export function tabFromKinds(rows, kind, limit = DISPLAY_LIMIT) {
  if (!Array.isArray(rows)) return [];
  return rows.filter((row) => Array.isArray(row?.kinds) && row.kinds.includes(kind)).slice(0, limit);
}

export const tabRowsFromDashboard = (dashboard, kind) => tabFromKinds(dashboard?.top, kind);

const CARDS = [
  { kind: 'new', label: 'New Keywords', cta: 'View New Keywords', countKey: 'new' },
  { kind: 'low-hanging', label: 'Low Hanging Keywords', cta: 'View Opportunities', countKey: 'lowHanging' },
  { kind: 'lost', label: 'Lost Keywords', cta: 'View Lost Keywords', countKey: 'lostTotal' },
];

const num = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

// Counts come from the server (same predicate as the module lists), never from the displayed rows.
export function cardsFromCounts(counts, { range, from, to } = {}) {
  return CARDS.map((card) => {
    const count = num(counts?.[card.countKey]);
    const title = `${card.label} (${count.toLocaleString('en-US')})`;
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
