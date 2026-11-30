// Data sources for AI-suggestion modules whose data does not live in tool_results / project_data.
//
// Most modules read the result their audit page saved (repository.getToolResult). The Keywords tools keep their data
// elsewhere: saved searches in their own tables (Research, Suggest, Ubersuggest) and the Search Console keyword engine
// (Low Hanging, Lost, Cannibalization). Each loader below reads the SAME store / engine function the page itself uses,
// so the AI sees the numbers the user sees, and returns { result, updatedAt } or null when there is nothing real to
// analyse yet (the panel then says to run the tool first). Server-only: the registry stays browser-safe.
// Nothing is invented: every figure comes straight from those functions.
import { getToolResult } from './repository.js';
import { loadLatestKeywordSearch } from '../keyword-research-store.js';
import { loadLatestKeywordSuggestSearch } from '../keyword-suggest-store.js';
import { loadLatestKeywordUbersuggestSearch } from '../keyword-ubersuggest-store.js';
import { listKeywords } from '../keyword-intelligence.js';
import { listCannibalization } from '../kw-cannibalization.js';
import * as gtmetrixStore from '../gtmetrix-store.js';

export const GSC_RANGE = '3m'; // 90 days, the window the Studio keyword context also uses
const ROWS = 40;

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const iso = (v) => { const d = v ? new Date(v) : null; return d && !Number.isNaN(d.getTime()) ? d.toISOString() : null; };
const cap = (list, n) => (Array.isArray(list) ? list.slice(0, n) : []);

// ---------------------------------------------------------------- saved-search tools

async function keywordResearch({ userId, projectId, deps }) {
  const latest = await (deps.loadLatestKeywordSearch || loadLatestKeywordSearch)(userId, projectId, { withResults: true });
  if (!latest || !latest.results?.length) return null;
  const rows = [...latest.results].sort((a, b) => num(b.search_volume) - num(a.search_volume));
  const s = latest.search;
  return {
    result: {
      query: s.query, mode: s.mode, locationCode: s.location_code, languageCode: s.language_code, source: s.source,
      volumesAreEstimates: Boolean(s.estimated), searchedAt: iso(s.created_at),
      totalKeywords: rows.length, withVolume: rows.filter((r) => num(r.search_volume) > 0).length,
      keywords: rows.slice(0, 60).map((r) => ({
        keyword: r.keyword, searchVolume: num(r.search_volume), cpc: num(r.cpc), competition: r.competition ?? null, competitionIndex: r.competition_index ?? null,
      })),
      sampleIsPartial: rows.length > 60,
    },
    updatedAt: iso(s.created_at),
  };
}

async function keywordSuggest({ userId, projectId, deps }) {
  const latest = await (deps.loadLatestKeywordSuggestSearch || loadLatestKeywordSuggestSearch)(userId, projectId);
  if (!latest) return null;
  const letters = Object.fromEntries(Object.entries(latest.letters || {}).filter(([, v]) => v?.length).map(([k, v]) => [k, cap(v, 8)]));
  const numbers = Object.fromEntries(Object.entries(latest.numbers || {}).filter(([, v]) => v?.length).map(([k, v]) => [k, cap(v, 8)]));
  const total = (latest.suggestions?.length || 0) + Object.values(latest.letters || {}).flat().length + Object.values(latest.numbers || {}).flat().length;
  if (!total) return null;
  return {
    result: {
      seedKeyword: latest.search.keyword, region: latest.search.region_code, searchedAt: iso(latest.search.created_at),
      totalSuggestions: total, baseSuggestions: cap(latest.suggestions, 40), byLetter: letters, byNumber: numbers,
      note: 'Autocomplete phrases only: there is no search volume or difficulty data in this tool.',
    },
    updatedAt: iso(latest.search.created_at),
  };
}

async function keywordUbersuggest({ userId, projectId, deps }) {
  const latest = await (deps.loadLatestKeywordUbersuggestSearch || loadLatestKeywordUbersuggestSearch)(userId, projectId);
  if (!latest) return null;
  const categories = {};
  let total = 0;
  for (const [category, modifiers] of Object.entries(latest.results || {})) {
    const out = {};
    for (const [modifier, list] of Object.entries(modifiers || {})) {
      if (list?.length) { out[modifier] = cap(list, 10); total += list.length; }
    }
    if (Object.keys(out).length) categories[category] = out;
  }
  if (!total) return null;
  return {
    result: {
      seedKeyword: latest.search.keyword, region: latest.search.region_code, searchedAt: iso(latest.search.created_at),
      totalSuggestions: total, categories,
      note: 'Autocomplete phrases grouped by category and modifier: there is no search volume or difficulty data in this tool.',
    },
    updatedAt: iso(latest.search.created_at),
  };
}

// ---------------------------------------------------------------- Search Console keyword engine

const slimKeyword = (r) => ({
  keyword: r.keyword, clicks: num(r.clicks), impressions: num(r.impressions), ctr: num(r.ctr), position: num(r.position),
  prevClicks: num(r.prevClicks), prevImpressions: num(r.prevImpressions), prevPosition: num(r.prevPosition),
  lostStatus: r.lostStatus || null, lastSeenDate: r.lastSeenDate || null, topPage: r.topPage || null,
  relevance: r.relevanceCategory || null, isBranded: Boolean(r.isBranded),
});

function gscLoader(kind, label) {
  return async ({ db, userId, projectId, deps }) => {
    const list = deps.listKeywords || listKeywords;
    const res = await list(userId, projectId, kind, { range: GSC_RANGE, sort: 'rank', limit: ROWS, offset: 0 }, 'user', db);
    // Not synced / no Search Console yet: there is nothing real to analyse.
    if (!res || res.syncState !== 'ready') return null;
    return {
      result: {
        range: 'last 90 days', lastSyncedAt: iso(res.lastSyncedAt), totalKeywords: num(res.total),
        [label]: cap(res.rows, ROWS).map(slimKeyword), sampleIsPartial: num(res.total) > ROWS,
      },
      updatedAt: iso(res.lastSyncedAt),
    };
  };
}

async function cannibalization({ db, userId, projectId, deps }) {
  const list = deps.listCannibalization || listCannibalization;
  const res = await list(userId, projectId, { range: GSC_RANGE, status: 'likely', limit: 30, sort: 'severity' }, { isAdmin: false, db });
  if (!res || res.syncState !== 'ready') return null;
  return {
    result: {
      range: 'last 90 days', lastSyncedAt: iso(res.lastSyncedAt), statusCounts: res.statusCounts || {}, likelyCannibalizing: num(res.total),
      keywords: cap(res.rows, 30), sampleIsPartial: num(res.total) > 30,
    },
    updatedAt: iso(res.lastSyncedAt),
  };
}

// ---------------------------------------------------------------- GTmetrix (own tables, not tool_results)

const GTMETRIX_METRICS = [
  ['largestContentfulPaint', 'lcp', 'ms'], ['totalBlockingTime', 'tbt', 'ms'], ['cumulativeLayoutShift', 'cls', ''],
  ['firstContentfulPaint', 'fcp', 'ms'], ['speedIndex', 'speedIndex', 'ms'], ['timeToInteractive', 'tti', 'ms'],
  ['timeToFirstByte', 'ttfb', 'ms'], ['onload', 'onload', 'ms'], ['fullyLoaded', 'fullyLoaded', 'ms'],
  ['pageSizeBytes', 'pageBytes', 'bytes'], ['totalRequests', 'pageRequests', 'count'], ['htmlSizeBytes', 'htmlBytes', 'bytes'],
];
const COMPARED = ['performanceScore', 'structureScore', 'lcp', 'tbt', 'cls', 'pageBytes', 'pageRequests'];

/**
 * The latest saved GTmetrix report for the project, shaped for the model: only values GTmetrix returned (a missing metric
 * is listed under notProvided, never guessed), the failing audits with their reported savings, the slowest requests, and
 * the change since the previous test. Reads the same store the GTmetrix page reads. Returns null until a test has run.
 */
async function gtmetrix({ db, userId, projectId, deps }) {
  const store = deps.gtmetrixStore || gtmetrixStore;
  let rows;
  try {
    rows = await store.listReports(db, userId, projectId, 2);
  } catch (error) {
    if (error?.code === 'ER_NO_SUCH_TABLE') return null; // GTmetrix has never been used on this install
    throw error;
  }
  if (!rows?.length) return null;
  const latest = store.presentReport(rows[0]);
  const previous = rows[1] ? store.presentReport(rows[1]) : null;
  const reportId = Number(rows[0].id);
  const testedAt = latest.reportCreated || latest.createdAt;

  const metrics = [];
  const notProvided = [];
  for (const [name, key, unit] of GTMETRIX_METRICS) {
    const value = latest.metrics?.[key];
    if (value === null || value === undefined) { notProvided.push(name); continue; }
    metrics.push({ metric: name, value: num(value), ...(unit ? { unit } : {}), ...(latest.summary?.metrics?.[key]?.status ? { status: latest.summary.metrics[key].status } : {}) });
  }

  const recs = await store.listRecommendations(db, reportId);
  const failing = recs.filter((r) => r.severity !== 'info');
  const slow = await store.listWaterfall(db, reportId, { sort: 'duration', pageSize: 10 });

  const delta = (key) => {
    const now = key.endsWith('Score') ? latest[key] : latest.metrics?.[key];
    const before = key.endsWith('Score') ? previous[key] : previous.metrics?.[key];
    return now === null || now === undefined || before === null || before === undefined ? null : { metric: key, before: num(before), after: num(now), change: Math.round((num(now) - num(before)) * 1000) / 1000 };
  };

  return {
    result: {
      website: latest.url, testedAt: iso(testedAt), gtReportId: latest.gtReportId,
      grade: latest.grade, scores: { gtmetrix: latest.gtmetrixScore, performance: latest.performanceScore, structure: latest.structureScore },
      testConfig: { location: latest.config?.location ?? null, browser: latest.config?.browser ?? null },
      metrics, notProvided,
      pageResources: (latest.resources?.rows || []).map((r) => ({ type: r.label || r.type, requests: r.count ?? null, transferredBytes: r.transferred ?? null })),
      failingAudits: cap(failing, 25).map((r) => ({
        audit: r.title, category: r.category, severity: r.severity, detail: r.displayValue || undefined, resource: r.resourceUrl || undefined,
        savingsMs: r.savingsMs ?? undefined, savingsBytes: r.savingsBytes ?? undefined,
      })),
      totalFailingAudits: failing.length, sampleIsPartial: failing.length > 25,
      ...(latest.summary?.security ? {
        securityObservations: {
          source: 'response headers, request URLs and cookies recorded by GTmetrix in this test (not a security scan)',
          passed: latest.summary.security.counts?.pass ?? 0,
          needAttention: latest.summary.security.checks.filter((c) => c.status === 'fail' || c.status === 'warn')
            .map((c) => ({ check: c.label, status: c.status, detail: c.detail, ...(c.fix ? { fix: c.fix } : {}) })),
        },
      } : { securityObservations: null }),
      slowestRequests: cap(slow?.rows, 8).map((w) => ({ url: w.url, type: w.resourceType, status: w.status, durationMs: w.durationMs, transferredBytes: w.transferBytes })),
      ...(previous ? { previousTest: { testedAt: iso(previous.reportCreated || previous.createdAt), changes: COMPARED.map(delta).filter(Boolean) } } : {}),
      note: 'Lab measurements from one GTmetrix test (Lighthouse). GTmetrix does not report INP. Severity is derived from the score of each audit.',
    },
    updatedAt: iso(testedAt),
  };
}

// ---------------------------------------------------------------- registry of sources

export const SOURCES = {
  'keyword-research': keywordResearch,
  'keyword-suggest': keywordSuggest,
  'keyword-ubersuggest': keywordUbersuggest,
  'low-hanging': gscLoader('low-hanging', 'lowHangingKeywords'),
  'lost-keywords': gscLoader('lost', 'lostKeywords'),
  cannibalization,
  gtmetrix,
};

/**
 * The saved result for a module: its custom source when it has one, otherwise the tool result its page saved.
 * Every module that existed before the Keywords tools takes the second branch, exactly as before.
 */
export async function loadModuleResult(db, userId, projectId, mod, deps = {}) {
  const source = SOURCES[mod.id];
  if (!source) return getToolResult(db, userId, projectId, mod.toolKey);
  return source({ db, userId, projectId, deps });
}
