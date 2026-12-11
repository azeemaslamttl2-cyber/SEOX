// One keyword difficulty analysis: collect the evidence (APIs first, free sources as fallbacks), then score it with
// src/lib/kdScore.js. No AI. Every factor records its source, or why it is unavailable. Page text is not kept.
import {
  KD_VERSION, KD_WEIGHTS, MIN_ITEMS, backlinkScore, combine, containsKeyword, contentScore, domainScore,
  onPageScore, serpScore, topicalScore,
} from '../../src/lib/kdScore.js';
import { parsePageForKd } from './kd-page.js';
import { createDataForSeo, openPageRank as realOpenPageRank } from './kd-sources.js';
import { fetchKdPage } from './kd-fetch.js';
import { analyzeViaNlp as realAnalyzeViaNlp } from './nlp-client.js';
import { WRITER_NLP_OPTIONS, aggregateWriterResults, fetchGoogleSuggestions } from './writer-nlp.js';
import { normalizeDomain } from './studio-serp.js';
import { ubersuggestMetrics as realUbersuggestMetrics } from './ubersuggest-mcp.js';

export const MAX_COMPETITORS = 10;
const MIN_PAGE_WORDS = 100;
// The whole run must finish well inside kd-store's 10 minute "did not finish" limit.
const NLP_BUDGET_MS = 3 * 60 * 1000;
const NLP_PAGE_TIMEOUT_MS = 30_000;
const NAMES = { domain: 'Domain strength', backlinks: 'Backlink strength', content: 'Competitor content quality', topical: 'Topical coverage', onPage: 'Competitor on-page SEO', serp: 'SERP competition' };
const STOPWORDS = new Set('a about after all also an and any are as at be because been but by can could do does for from had has have how i if in into is it its may more most no not of on one only or other our out over should so some such than that the their them then there these they this to up use was we were what when which who why will with would you your'.split(' '));

const trimUrl = (url) => String(url).trim().replace(/\/+$/, '');

export function competitorList(urls, ownDomain) {
  const own = normalizeDomain(ownDomain);
  const seen = new Set();
  const out = [];
  for (const raw of urls || []) {
    let parsed;
    try { parsed = new URL(String(raw).trim()); } catch { continue; }
    if (!/^https?:$/.test(parsed.protocol)) continue;
    const domain = normalizeDomain(parsed.hostname);
    const url = parsed.toString();
    if (!domain || (own && (domain === own || domain.endsWith(`.${own}`))) || seen.has(trimUrl(url))) continue;
    seen.add(trimUrl(url));
    out.push({ url, domain });
    if (out.length >= MAX_COMPETITORS) break;
  }
  return out;
}

async function inBatches(items, size, work) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(...await Promise.all(items.slice(i, i + size).map(work)));
  return out;
}

/** Fallback when the NLP service is off: one and two word terms, counted once per page. */
function builtInTerms(pages) {
  const counts = new Map();
  for (const page of pages) {
    const list = page.text.toLowerCase().match(/[a-z][a-z0-9]+/g) || [];
    const here = new Set();
    for (let i = 0; i < list.length; i += 1) {
      if (STOPWORDS.has(list[i])) continue;
      if (list[i].length > 3) here.add(list[i]);
      if (list[i + 1] && !STOPWORDS.has(list[i + 1])) here.add(`${list[i]} ${list[i + 1]}`);
    }
    for (const term of here) counts.set(term, (counts.get(term) || 0) + 1);
  }
  return [...counts].map(([term, n]) => ({ term, pages: n })).sort((a, b) => b.pages - a.pages || b.term.includes(' ') - a.term.includes(' ')).slice(0, 200);
}

async function extractTerms(pages, keyword, env, analyze) {
  const analyses = [];
  const deadline = Date.now() + NLP_BUDGET_MS;
  for (const page of pages) {
    if (Date.now() > deadline) break;
    // one at a time: the NLP service shares a small CPU
    const results = await analyze(page.text.slice(0, 30_000), { keyword, options: WRITER_NLP_OPTIONS, bertMaxChars: 2000, env, timeoutMs: NLP_PAGE_TIMEOUT_MS }).catch(() => null);
    if (!results) break; // all pages or none: mixed methods would not be comparable
    analyses.push({ ref: page.url, results });
  }
  if (analyses.length < pages.length) return { terms: builtInTerms(pages), entities: [], source: 'built-in term extraction (NLP service unavailable)' };
  const aggregate = aggregateWriterResults(analyses, { keyword });
  const terms = [
    ...aggregate.ngrams.filter((g) => g.n === 2 || g.n === 3).map((g) => ({ term: g.phrase, pages: g.pages })),
    ...aggregate.entities.map((e) => ({ term: e.entity.toLowerCase(), pages: e.pages })),
  ];
  const unique = [...new Map(terms.map((t) => [t.term, t])).values()];
  const entities = aggregate.entities.filter((e) => e.pages >= 2).slice(0, 25).map((e) => ({ entity: e.entity, pages: e.pages }));
  return { terms: unique, entities, source: 'NLP service (spaCy, NLTK, Hugging Face)' };
}

async function defaultGscRows(db, { userId, projectId, keyword }) {
  if (!db) return [];
  const select = `SELECT k.keyword, r.clicks, r.impressions, r.ctr, r.position, r.window_days
       FROM project_keywords k JOIN project_keyword_rollups r ON r.keyword_id = k.id AND r.user_id = k.user_id
      WHERE k.user_id = ? AND k.project_id = ? AND r.window_days = 28 AND r.impressions > 0`;
  // The keyword itself first: a rarely seen one would not make the related list below.
  const exact = await db.query(`${select} AND k.normalized_keyword = ? LIMIT 1`, [userId, projectId, keyword.toLowerCase()]);
  const first = keyword.toLowerCase().split(/\s+/).filter((w) => w.length > 2).slice(0, 4);
  if (!first.length) return exact;
  const related = await db.query(
    `${select} AND (${first.map(() => 'k.normalized_keyword LIKE ?').join(' OR ')}) ORDER BY r.impressions DESC LIMIT 100`,
    [userId, projectId, ...first.map((w) => `%${w.replace(/[\\%_]/g, '\\$&')}%`)],
  );
  return [...exact, ...related];
}

/** Values for one factor from the first source that covers at least three competitors. */
function pick(choices, score, notes) {
  for (const [source, values, reason] of choices) {
    const result = score(values);
    if (result !== null) return { score: result, source, count: values.filter((v) => typeof v === 'number').length };
    if (reason) notes.push(reason);
  }
  return { reason: notes.join(' ') || 'No data source covers at least 3 competitors.' };
}

export async function runKdAnalysis(input, { env = {}, db = null, deps = {} } = {}) {
  const { userId, projectId, keyword, country, competitorUrls = [], external = null, backlinks = {}, ownDomain = '', updateDifficulty = false } = input;
  const dfs = deps.dataForSeo || createDataForSeo({ env, deps });

  // ---- competitors: a live SERP when DataForSEO answers, otherwise the user's ranking URLs
  const serp = await dfs.serp(keyword, country, normalizeDomain(ownDomain));
  const live = serp.ok && serp.data.length >= MIN_ITEMS;
  const competitorListSource = live ? 'serp' : 'user';
  const list = competitorList(live ? serp.data.map((r) => r.url) : competitorUrls, ownDomain);

  // ---- pages
  const fetchHtml = deps.fetchHtml || fetchKdPage;
  const pages = [];
  const competitors = await inBatches(list, 4, async ({ url, domain }) => {
    try {
      const page = parsePageForKd(await fetchHtml(url), url);
      if (page.words < MIN_PAGE_WORDS) return { url, domain, readable: false, words: page.words, error: 'No readable article text was found.' };
      pages.push(page);
      return { url, domain, readable: true, words: page.words };
    } catch (error) {
      return { url, domain, readable: false, error: String(error?.message || 'Could not fetch the page.').slice(0, 200) };
    }
  });
  pages.sort((a, b) => list.findIndex((c) => c.url === a.url) - list.findIndex((c) => c.url === b.url));

  const nlp = pages.length >= MIN_ITEMS
    ? await extractTerms(pages, keyword, env, deps.analyzeViaNlp || realAnalyzeViaNlp)
    : { terms: [], entities: [], source: '' };

  // ---- authority: DataForSEO, then the uploaded CSV, then Open PageRank
  const domains = [...new Set(list.map((c) => c.domain))];
  const worthPaying = list.length >= MIN_ITEMS;
  const ranks = worthPaying ? await dfs.domainRanks(domains) : { ok: false, reason: '' };
  const refs = worthPaying ? await dfs.referringDomains(list.map((c) => c.url)) : { ok: false, reason: '' };
  const dfsRanks = list.map((c) => ranks.data?.[c.domain]);
  const dfsRefs = list.map((c) => refs.data?.[c.url]);
  const csv = new Map(Object.entries(backlinks || {}).map(([k, v]) => [trimUrl(k).toLowerCase(), v]));
  const csvRefs = list.map((c) => csv.get(trimUrl(c.url).toLowerCase()) ?? csv.get(c.domain));

  let opr = { ok: false, reason: '', data: {} };
  if (worthPaying && (domainScore(dfsRanks) === null || (backlinkScore(dfsRefs) === null && backlinkScore(csvRefs) === null))) {
    opr = await (deps.openPageRank || realOpenPageRank)(domains, { env, deps });
  }

  const unavailable = list.length < MIN_ITEMS ? `Needs at least ${MIN_ITEMS} competitor pages.` : null;
  const domain = pick([
    ['DataForSEO domain rank', dfsRanks, ranks.reason],
    ['Open PageRank', list.map((c) => opr.data?.[c.domain]?.rank), opr.reason],
  ], domainScore, []);
  const backlink = pick([
    ['DataForSEO referring domains (page level)', dfsRefs, refs.reason],
    ['Uploaded CSV', csvRefs, csv.size ? 'The CSV does not cover at least 3 competitors.' : 'No backlink CSV uploaded.'],
    ['Open PageRank (domain level)', list.map((c) => opr.data?.[c.domain]?.referringDomains), opr.reason],
  ], backlinkScore, []);

  const fromPages = (score, source) => (score === null ? { reason: unavailable || `Fewer than ${MIN_ITEMS} competitor pages could be read.` } : { score, source, count: pages.length });
  const topical = topicalScore(pages, nlp.terms);
  const serpFactor = live
    ? { score: serpScore(serp.data, keyword), source: 'DataForSEO live Google results', count: serp.data.length }
    : { reason: serp.reason || 'The live results held fewer than 3 competitors.' };
  const factors = {
    domain,
    backlinks: backlink,
    content: fromPages(contentScore(pages), 'competitor pages'),
    topical: fromPages(topical?.score ?? null, nlp.source),
    onPage: fromPages(onPageScore(pages, keyword), 'competitor pages'),
    serp: serpFactor,
  };
  const scores = combine(factors, pages.length);

  // ---- display values (never part of the score). External KD, volume and CPC come from Ubersuggest (official MCP) when
  // it is connected; DataForSEO is only asked for what Ubersuggest did not give; a typed KD is the last resort.
  const ub = await (deps.ubersuggestMetrics || realUbersuggestMetrics)(
    { keyword, country, updateDifficulty, userId, projectId }, { db, env, fetchImpl: deps.fetchImpl },
  ).catch((error) => ({ provider: 'Ubersuggest', status: 'unavailable', message: String(error?.message || 'Ubersuggest lookup failed.').slice(0, 200), data: null, retained: false, cached: false }));
  const ubData = ub.data || null;
  const needDfs = scores.overall !== null && (ubData?.externalKd == null || ubData?.searchVolume == null || ubData?.cpc == null);
  const [difficulty, volume] = !needDfs ? [{ ok: false }, { ok: false }]
    : await Promise.all([
      ubData?.externalKd == null ? dfs.keywordDifficulty(keyword, country) : { ok: false },
      ubData?.searchVolume == null || ubData?.cpc == null ? dfs.searchVolume(keyword, country) : { ok: false },
    ]);
  const typed = Number(external?.value);
  let externalKd = null;
  if (ubData?.externalKd != null) externalKd = { value: ubData.externalKd, source: 'Ubersuggest', retrievedAt: ubData.retrievedAt || null, retained: Boolean(ub.retained) };
  else if (difficulty.ok && typeof difficulty.data === 'number') externalKd = { value: difficulty.data, source: 'DataForSEO' };
  else if (external?.value !== '' && external?.value !== null && external?.value !== undefined && typed >= 0 && typed <= 100) {
    externalKd = { value: typed, source: String(external.tool || 'entered by you').slice(0, 60) };
  }

  let gscRows = [];
  try { gscRows = await (deps.gscRows || ((args) => defaultGscRows(db, args)))({ userId, projectId, keyword }); } catch { gscRows = []; }
  gscRows = gscRows.filter((row) => Number(row.impressions) > 0); // rows with no data are zeroed, not measured
  const exact = gscRows.find((row) => String(row.keyword).toLowerCase() === keyword.toLowerCase());
  const gsc = exact ? { clicks: Number(exact.clicks), impressions: Number(exact.impressions), ctr: Number(exact.ctr), position: Number(exact.position), windowDays: Number(exact.window_days) } : null;

  let suggestions = [];
  try { suggestions = await (deps.googleSuggestions || ((k) => fetchGoogleSuggestions(k)))(keyword); } catch { suggestions = []; }
  const supporting = [];
  const have = new Set([keyword.toLowerCase()]);
  const add = (items, source, limit) => {
    let n = 0;
    for (const item of items) {
      const text = String(item || '').trim();
      if (!text || have.has(text.toLowerCase()) || n >= limit) continue;
      have.add(text.toLowerCase());
      supporting.push({ keyword: text, source });
      n += 1;
    }
  };
  add(gscRows.map((r) => r.keyword), 'Search Console', 15);
  add(suggestions.map((s) => s.keyword), 'Google autocomplete', 15);
  add((topical?.coreTerms || []).filter((t) => t.includes(' ') || containsKeyword(keyword, t)), 'Competitor pages', 15);

  const message = scores.overall === null
    ? `Only ${pages.length} competitor page${pages.length === 1 ? '' : 's'} could be read; at least ${MIN_ITEMS} are needed.`
    : null;

  const explanation = [];
  if (scores.overall !== null) explanation.push(`Overall ${scores.overall}/100 (${scores.band}), from ${scores.coverage}% of the weighting and ${pages.length} readable pages.`);
  for (const id of Object.keys(KD_WEIGHTS)) {
    const factor = factors[id];
    if (typeof factor.score === 'number') explanation.push(`${NAMES[id]}: ${factor.score}/100, counted at ${scores.weights[id]}% (source: ${factor.source}).`);
    else explanation.push(`${NAMES[id]}: not measured. ${factor.reason}`);
  }
  if (scores.overall !== null && scores.provisional) explanation.push('Provisional: domain, backlink or search-result data is missing, so this is not complete ranking difficulty.');
  if (!live && scores.overall !== null) explanation.push('Competitors are the URLs you chose, not a live Google result.');

  return {
    version: KD_VERSION, weights: KD_WEIGHTS, keyword, country, scores, factors, competitors, competitorListSource,
    externalKd, volume: ubData?.searchVolume ?? volume.data?.volume ?? null, cpc: ubData?.cpc ?? volume.data?.cpc ?? null,
    // Separate from AI Smart SEO KD: what Ubersuggest reported, when, and why a lookup did not work (the last good values are kept).
    ubersuggest: {
      provider: 'Ubersuggest', status: ub.status, message: ub.message || null, retained: Boolean(ub.retained), cached: Boolean(ub.cached),
      updateRequested: Boolean(updateDifficulty),
      data: ubData ? { externalKd: ubData.externalKd, searchVolume: ubData.searchVolume, cpc: ubData.cpc, paidDifficulty: ubData.paidDifficulty, language: ubData.language, locId: ubData.locId, retrievedAt: ubData.retrievedAt, difficultyUpdated: Boolean(ubData.difficultyUpdated) } : null,
    },
    supporting, entities: nlp.entities, gsc, explanation, message,
  };
}
