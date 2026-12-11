// One similarity scan from start to end: find the website's pages, read them, then compare every stored page.
import * as realStore from './minhash-store.js';
import { analyze as realAnalyze } from './minhash-client.js';
import { fetchPage, parseRobots, isAllowedByRobots, SEOX_UA } from './sync-crawl-fetch.js';
import { extractMain, prepareDocuments, blocksFromText, wordCount, sha, THIN_WORDS } from './minhash-text.js';
import { getRender } from './render-store.js';

export const MAX_PAGES = 2000;
export const DEFAULT_PAGES = 200;
export const DEFAULTS = { threshold: 0.5, shingleSize: 3, numPerm: 128 };
const CONCURRENCY = 4;
const MAX_SITEMAPS = 20;
const SKIP_EXTENSION = /\.(?:jpe?g|png|gif|webp|svg|ico|pdf|zip|rar|gz|mp4|mp3|docx?|xlsx?|pptx?|css|js|json|xml|txt|woff2?)$/i;

export const hostOf = (value) => {
  try { return new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`).hostname.replace(/^www\./i, '').toLowerCase(); } catch { return ''; }
};

/** One spelling per page: no fragment or tracking parameters. Empty when it is not a page of this website. */
export function cleanUrl(value, site) {
  let url;
  try { url = new URL(String(value || '').trim()); } catch { return ''; }
  if (!/^https?:$/.test(url.protocol) || hostOf(url.href) !== site || SKIP_EXTENSION.test(url.pathname)) return '';
  url.hash = '';
  for (const name of [...url.searchParams.keys()]) if (/^(utm_|fbclid$|gclid$|msclkid$|mc_)/i.test(name)) url.searchParams.delete(name);
  return url.href.length > 2048 ? '' : url.href;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function readRobots(origin, fetchImpl) {
  try {
    const reply = await fetchImpl(`${origin}/robots.txt`, { timeoutMs: 10_000 });
    return parseRobots(reply.status === 200 ? reply.text : '', SEOX_UA);
  } catch {
    return parseRobots('', SEOX_UA);
  }
}

async function sitemapUrls(origin, robots, site, max, fetchImpl) {
  const queue = robots.sitemaps.length ? [...robots.sitemaps] : [`${origin}/sitemap.xml`];
  const seen = new Set();
  const urls = new Set();
  while (queue.length && seen.size < MAX_SITEMAPS && urls.size < max) {
    const next = queue.shift();
    if (seen.has(next) || hostOf(next) !== site) continue;
    seen.add(next);
    try {
      const reply = await fetchImpl(next, { timeoutMs: 15_000, maxBytes: 8_000_000 });
      if (reply.status !== 200) continue;
      const isIndex = /<sitemapindex/i.test(reply.text);
      for (const [, raw] of reply.text.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]\s]+)/gi)) {
        const loc = raw.replace(/&amp;/g, '&');
        if (isIndex) queue.push(loc);
        else if (urls.size < max) { const url = cleanUrl(loc, site); if (url) urls.add(url); }
      }
    } catch { /* a missing sitemap is normal; links on the pages are followed too */ }
  }
  return [...urls];
}

export async function discover(job, { db, store, siteUrl, site, origin, robots, fetchImpl, max }) {
  const found = new Set([cleanUrl(siteUrl.startsWith('http') ? siteUrl : `https://${siteUrl}`, site)].filter(Boolean));
  for (const url of await sitemapUrls(origin, robots, site, max, fetchImpl)) found.add(url);
  try {
    const rows = await db.query(
      "SELECT url FROM project_crawl_pages WHERE user_id = ? AND project_id = ? AND status_code = 200 AND state NOT IN ('removed', 'blocked') LIMIT 2000",
      [job.userId, job.projectId]);
    for (const row of rows) { const url = cleanUrl(row.url, site); if (url) found.add(url); }
  } catch { /* no saved crawl for this website */ }
  for (const url of await store.knownUrls(db, job.userId, job.projectId)) found.add(url);
  return [...found].slice(0, max);
}

/** Reads one page and stores it. Returns its same-website links, and whether it counts as failed. */
export async function readPage(url, job, { db, store, site, robots, fetchImpl, render }) {
  const page = { userId: job.userId, projectId: job.projectId, url };
  const target = new URL(url);
  if (!isAllowedByRobots(target.pathname + target.search, robots)) {
    await store.savePage(db, { ...page, status: 'skipped', reason: 'robots.txt does not allow this page' });
    return { links: [], failed: false };
  }
  let reply = null;
  let reason = '';
  for (let attempt = 0; attempt < 2 && !reply; attempt += 1) {
    try {
      const got = await fetchImpl(url, { timeoutMs: 15_000 });
      if (got.status >= 500 || got.status === 429) reason = `HTTP ${got.status}`;
      else reply = got;
    } catch (error) {
      reason = error?.message || 'Request failed';
      if (error?.code === 'SSRF_BLOCKED') break;
    }
    if (!reply && attempt === 0) await sleep(1000);
  }
  if (!reply) {
    await store.savePage(db, { ...page, status: 'failed', reason });
    return { links: [], failed: true };
  }
  if (reply.status === 404 || reply.status === 410) {
    await store.savePage(db, { ...page, status: 'gone', reason: `HTTP ${reply.status}` });
    return { links: [], failed: true };
  }
  const finalUrl = cleanUrl(reply.finalUrl || url, site);
  if (reply.status !== 200 || !/html/i.test(reply.contentType) || !finalUrl) {
    await store.savePage(db, { ...page, status: 'skipped', reason: !finalUrl ? 'Redirects away from this website' : `Not an HTML page (HTTP ${reply.status})` });
    return { links: [], failed: false };
  }
  if (finalUrl !== url) await store.savePage(db, { ...page, status: 'gone', reason: `Redirects to ${finalUrl}`.slice(0, 255) });

  const main = extractMain(reply.text, finalUrl);
  let { blocks } = main;
  if (wordCount(blocks.join(' ')) < 50) {
    // A page built by JavaScript: use the text the rendering service saw, when it has one.
    const rendered = await render(db, job.userId, job.projectId, finalUrl).catch(() => null);
    if (rendered && wordCount(rendered.text) > wordCount(blocks.join(' '))) blocks = blocksFromText(rendered.text);
  }
  await store.savePage(db, { ...page, url: finalUrl, status: 'ok', title: main.title, canonical: main.canonical, noindex: main.noindex, blocks, words: wordCount(blocks.join(' ')) });
  const links = (reply.parsed?.links || []).map((l) => cleanUrl(typeof l === 'string' ? l : l?.url || l?.href, site)).filter(Boolean);
  return { links, failed: false };
}

export async function compareStored(job, { db, store = realStore, analyze = realAnalyze, env }) {
  const options = { ...DEFAULTS, ...job.options };
  const stored = await store.loadComparable(db, job.userId, job.projectId);
  const prepared = prepareDocuments(stored);
  const byId = new Map(stored.map((d) => [d.id, d]));
  const result = await analyze({
    documents: prepared.documents.map((d) => ({ id: d.id, text: d.text, signature: byId.get(d.id).signature || undefined, signatureKey: byId.get(d.id).signatureKey || undefined })),
    shingleSize: options.shingleSize,
    numPerm: options.numPerm,
    threshold: options.threshold,
  }, { env });
  const info = new Map(prepared.documents.map((d) => [d.id, d]));
  let reused = 0;
  for (const doc of result.documents) {
    if (doc.reused) reused += 1;
    await store.saveSignature(db, doc.id, { signature: doc.signature, signatureKey: doc.signatureKey, shingleSize: options.shingleSize, numPerm: options.numPerm, boilerplatePercent: info.get(doc.id).boilerplatePercent });
  }
  const previous = await store.latestJob(db, job.userId, job.projectId, 'completed');
  await store.saveResults(db, { userId: job.userId, projectId: job.projectId, jobId: job.id, previousJobId: previous?.id, pairs: result.pairs, clusters: result.clusters });
  return {
    pages: stored.length,
    tooShort: result.documents.filter((d) => d.tooShort).length,
    thin: prepared.documents.filter((d) => d.comparedWords < THIN_WORDS).length,
    heavyBoilerplate: prepared.documents.filter((d) => d.boilerplatePercent >= 60).length,
    signaturesReused: reused,
    pairs: result.totalPairs,
    clusters: result.clusters.length,
    truncated: result.truncated,
    repeatedSections: prepared.repeatedSections,
    repeatedIntros: prepared.repeatedIntros,
  };
}

export async function runScan(job, deps = {}) {
  const { db = realStore.defaultDb, store = realStore, fetchImpl = fetchPage, render = getRender, beat = async () => {}, env = process.env } = deps;
  try {
    const project = await db.queryOne('SELECT domain, full_url FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1', [job.userId, job.projectId]);
    const siteUrl = project?.full_url || project?.domain || '';
    const site = hostOf(siteUrl);
    if (!site) throw new Error('This project has no website address.');
    const max = Math.min(MAX_PAGES, Math.max(1, Number(job.options.maxPages) || DEFAULT_PAGES));
    const origin = new URL(siteUrl.startsWith('http') ? siteUrl : `https://${siteUrl}`).origin;
    const robots = await readRobots(origin, fetchImpl);
    const context = { db, store, siteUrl, site, origin, robots, fetchImpl, render, max };
    if (!job.urls) job.urls = job.scanType === 'recheck' ? await store.knownUrls(db, job.userId, job.projectId) : await discover(job, context);
    const queued = new Set(job.urls.map(sha));

    const delay = Math.min(10_000, robots.crawlDelayMs || 0);
    const width = delay ? 1 : CONCURRENCY;
    while (job.processed < job.urls.length) {
      const batch = job.urls.slice(job.processed, job.processed + width);
      const results = await Promise.all(batch.map((url) => readPage(url, job, context).catch(async (error) => {
        await store.savePage(db, { userId: job.userId, projectId: job.projectId, url, status: 'failed', reason: error?.message });
        return { links: [], failed: true };
      })));
      for (const result of results) {
        if (result.failed) job.failed += 1;
        // A full-site scan also follows links, for websites with a partial or missing sitemap.
        if (job.scanType === 'site') {
          for (const link of result.links) {
            if (job.urls.length >= max) break;
            if (!queued.has(sha(link))) { queued.add(sha(link)); job.urls.push(link); }
          }
        }
      }
      job.processed += batch.length;
      await beat();
      if (!(await store.saveProgress(db, job))) {
        await store.endJob(db, job.id, 'cancelled');
        return { status: 'cancelled' };
      }
      if (delay) await sleep(delay);
    }

    const summary = await compareStored(job, { db, store, analyze: deps.analyze, env });
    await store.endJob(db, job.id, 'completed', { summary });
    return { status: 'completed', summary };
  } catch (error) {
    console.error(`Similarity scan ${job.id} failed:`, error?.message || error);
    await store.endJob(db, job.id, 'failed', { error: error?.status === 503 ? error.message : String(error?.message || 'The scan failed') });
    return { status: 'failed' };
  }
}
