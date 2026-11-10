/**
 * Server-side crawler source for automated project sync (stage 2).
 *
 * Runs one time-boxed slice per invocation. Resume state lives in
 * project_crawl_state (frontier JSON + counters); the per-cycle "seen" set is
 * derived from the DB (pages touched since the cycle began) plus the frontier,
 * so no extra columns are needed.
 */
import { parsePublicHttpUrl } from './url-security.js';
import { normalizeCrawlUrl, isLikelyAsset, shouldParseForLinks } from '../../src/lib/siteCrawler.js';
import * as defaultStore from './sync-crawl-store.js';
import { fetchPage as defaultFetchPage, matchesPatterns, parseRobots, isAllowedByRobots, SEOX_UA } from './sync-crawl-fetch.js';

const MAX_CONCURRENCY = 5;
const MAX_FRONTIER = 5000;
const MAX_SITEMAP_URLS = 5000;
const MAX_SITEMAP_CHILDREN = 20;
const MAX_CRAWL_DELAY_MS = 10000;
const FLUSH_EVERY = 50;

const clampInt = (v, lo, hi, dflt) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : dflt;
};
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const hostKey = (host) => String(host).toLowerCase().replace(/^www\./, '');

function sitemapLocs(text) {
  const out = [];
  for (const m of String(text || '').matchAll(/<loc[^>]*>\s*([^<]+?)\s*<\/loc>/gi)) {
    out.push(m[1].replace(/&amp;/g, '&'));
  }
  return out;
}

function linkUrl(item) {
  return typeof item === 'string' ? item : item?.url || '';
}

export async function crawlProject({ env, project, settings = {}, mode = 'incremental', now, options = {} }) {
  const store = { ...defaultStore, ...(options.store || {}) };
  const db = options.db; // undefined -> store default
  const doFetch = options.fetchPage || defaultFetchPage;
  const clock = options.clock || Date.now;
  const sleep = options.sleep || defaultSleep;
  const budgetMs = options.budgetMs ?? 60000;
  const nowDate = now || options.now || new Date();
  const startedAt = clock();
  const outOfBudget = () => clock() - startedAt >= budgetMs;

  const maxUrls = clampInt(settings.maxUrls, 1, 100000, 5000);
  const maxDepth = clampInt(settings.maxDepth, 1, 20, 10);
  const concurrency = clampInt(settings.concurrency, 1, MAX_CONCURRENCY, 3);
  const timeoutMs = clampInt(settings.timeoutMs, 1000, 60000, 15000);
  let delayMs = clampInt(settings.delayMs, 0, MAX_CRAWL_DELAY_MS, 250);
  const respectRobots = settings.respectRobots !== false;
  const includePatterns = settings.includePatterns || [];
  const excludePatterns = settings.excludePatterns || [];

  let root;
  try {
    root = parsePublicHttpUrl(project?.full_url, 'project URL');
  } catch {
    return { status: 'failed', recordsProcessed: 0, recordsChanged: 0, error: 'Project URL is missing, invalid or not a public address', summary: {} };
  }
  const rootUrl = normalizeCrawlUrl(root.toString()) || root.toString();
  const rootKey = hostKey(root.hostname);
  const userId = project.user_id;
  const projectId = project.project_id;

  const inScope = (u) => {
    try {
      const p = new URL(u);
      return (p.protocol === 'http:' || p.protocol === 'https:') && hostKey(p.hostname) === rootKey;
    } catch {
      return false;
    }
  };
  const fetchOpts = { timeoutMs, userAgent: SEOX_UA };

  try {
    // ---- state ----
    const state = await store.loadCrawlState(userId, projectId, db);
    const resuming = Boolean(state && state.status === 'running' && Array.isArray(state.frontier) && state.frontier.length);
    const cycleStartedAt = resuming && state.cycleStartedAt ? state.cycleStartedAt : nowDate;
    let pagesThisCycle = resuming ? state.pagesThisCycle : 0;

    // ---- robots ----
    let rules = { disallow: [], allow: [], sitemaps: [], crawlDelayMs: null };
    try {
      const rp = await doFetch(new URL('/robots.txt', root.origin).toString(), fetchOpts);
      if (rp.status === 200) rules = parseRobots(rp.text, SEOX_UA);
    } catch { /* no robots available: treat as allow-all */ }
    if (respectRobots && rules.crawlDelayMs != null) {
      delayMs = Math.min(MAX_CRAWL_DELAY_MS, Math.max(delayMs, rules.crawlDelayMs));
    }

    // ---- queue / seen ----
    const queue = [];
    const seen = new Set();
    const enqueue = (rawUrl, depth, { force = false } = {}) => {
      const norm = normalizeCrawlUrl(rawUrl);
      if (!norm || depth > maxDepth) return false;
      if (!force) {
        if (isLikelyAsset(norm) || !inScope(norm) || !matchesPatterns(norm, includePatterns, excludePatterns)) return false;
      }
      const h = store.urlHash ? store.urlHash(norm) : norm;
      if (seen.has(h)) return false;
      if (pagesThisCycle + queue.length >= maxUrls) return false;
      seen.add(h);
      queue.push({ url: norm, depth });
      return true;
    };

    if (resuming) {
      for (const f of state.frontier) {
        if (f && f.url) {
          seen.add(store.urlHash(f.url));
          queue.push({ url: f.url, depth: Number(f.depth) || 0 });
        }
      }
      const done = await store.getCrawledHashesSince(userId, projectId, cycleStartedAt, 200000, db);
      for (const h of done) seen.add(h);
    } else {
      enqueue(rootUrl, 0, { force: true });
      // sitemap discovery: robots Sitemap lines + /sitemap.xml, one level of index
      const sitemapUrls = [...new Set([...rules.sitemaps, new URL('/sitemap.xml', root.origin).toString()])]
        .filter(inScope)
        .slice(0, MAX_SITEMAP_CHILDREN);
      let read = 0;
      const readSitemap = async (u) => {
        try {
          const sp = await doFetch(u, fetchOpts);
          return sp.status === 200 ? { text: sp.text } : null;
        } catch {
          return null;
        }
      };
      const found = [];
      for (const sm of sitemapUrls) {
        if (read >= MAX_SITEMAP_URLS || outOfBudget()) break;
        const first = await readSitemap(sm);
        if (!first) continue;
        const locs = sitemapLocs(first.text);
        if (/<sitemapindex/i.test(first.text)) {
          for (const child of locs.filter(inScope).slice(0, MAX_SITEMAP_CHILDREN)) {
            if (read >= MAX_SITEMAP_URLS || outOfBudget()) break;
            const c = await readSitemap(child);
            if (!c) continue;
            const cl = sitemapLocs(c.text).slice(0, MAX_SITEMAP_URLS - read);
            read += cl.length;
            found.push(...cl);
          }
        } else {
          const cl = locs.slice(0, MAX_SITEMAP_URLS - read);
          read += cl.length;
          found.push(...cl);
        }
      }
      for (const u of found) enqueue(u, 1);

      const known = await store.getKnownUrls(userId, projectId, maxUrls, { includeRemoved: mode === 'full' }, db);
      for (const k of known || []) enqueue(k.url, 1);
    }

    // ---- workers ----
    const totals = { newPages: 0, updatedPages: 0, unchangedPages: 0, failedPages: 0, blockedPages: 0 };
    let attempted = 0;
    let pageBuf = [];
    let failBuf = [];
    let inflight = 0;

    const flush = async () => {
      const pages = pageBuf; pageBuf = [];
      const failures = failBuf; failBuf = [];
      if (pages.length) {
        const c = await store.upsertPages(userId, projectId, pages, nowDate, db);
        totals.newPages += c.new || 0;
        totals.updatedPages += c.updated || 0;
        totals.unchangedPages += c.unchanged || 0;
      }
      if (failures.length) await store.recordFailures(userId, projectId, failures, nowDate, db);
    };

    const processItem = async (item) => {
      const { url, depth } = item;
      let fetched;
      try {
        fetched = await doFetch(url, fetchOpts);
      } catch (error) {
        if (error?.code === 'SSRF_BLOCKED') {
          totals.blockedPages += 1;
          failBuf.push({ url, status: null, error: 'ssrf_blocked', blocked: true });
        } else {
          totals.failedPages += 1;
          failBuf.push({ url, status: null, error: String(error?.code || 'FETCH_FAILED').toLowerCase() });
        }
        return;
      }
      if (fetched.finalUrl && fetched.finalUrl !== url) {
        if (!inScope(fetched.finalUrl)) {
          totals.failedPages += 1;
          failBuf.push({ url, status: fetched.status, error: 'redirect_offsite' });
          return;
        }
        const fh = store.urlHash(fetched.finalUrl);
        seen.add(fh);
      }
      if (Number(fetched.status) >= 400) {
        totals.failedPages += 1;
        failBuf.push({ url, status: fetched.status, error: `http_${fetched.status}` });
        return;
      }
      const parsed = fetched.parsed || {};
      const audit = parsed.audit || {};
      pageBuf.push({
        url,
        status: fetched.status,
        title: audit.titleText,
        metaDescription: audit.metaDescriptionText,
        canonical: audit.canonicalUrl,
        h1: audit.h1Text,
        robotsMeta: audit.robotsMeta,
        contentType: fetched.contentType,
        sizeKb: fetched.sizeKb,
        loadMs: fetched.loadMs,
        depth,
        contentText: parsed.contentText
      });
      if (depth < maxDepth && shouldParseForLinks(fetched.contentType)) {
        const base = fetched.finalUrl || url;
        for (const l of Array.isArray(parsed.links) ? parsed.links : []) {
          const target = linkUrl(l);
          if (!target) continue;
          try { enqueue(new URL(target, base).toString(), depth + 1); } catch { /* bad link */ }
        }
      }
    };

    const worker = async () => {
      for (;;) {
        if (outOfBudget() || pagesThisCycle >= maxUrls) return;
        const item = queue.shift();
        if (!item) {
          if (inflight === 0) return;
          await defaultSleep(2);
          continue;
        }
        if (respectRobots) {
          let path = '/';
          try { const u = new URL(item.url); path = u.pathname + u.search; } catch { /* keep default */ }
          if (!isAllowedByRobots(path, rules)) {
            totals.blockedPages += 1;
            failBuf.push({ url: item.url, status: null, error: 'robots', blocked: true });
            continue;
          }
        }
        inflight += 1;
        pagesThisCycle += 1;
        attempted += 1;
        try {
          await processItem(item);
          if (pageBuf.length + failBuf.length >= FLUSH_EVERY) await flush();
        } finally {
          inflight -= 1;
        }
        if (delayMs > 0) await sleep(delayMs);
      }
    };

    await Promise.all(Array.from({ length: concurrency }, worker));
    await flush();

    // ---- persist ----
    const finished = queue.length === 0 || pagesThisCycle >= maxUrls;
    const summary = { ...totals, pagesThisCycle, queueLeft: finished ? 0 : queue.length, hasMore: !finished };
    if (finished) {
      await store.saveCrawlState(userId, projectId, {
        status: 'idle', cycleStartedAt, frontier: null, seenCount: seen.size, sitemapDone: true, pagesThisCycle
      }, db);
      try {
        Object.assign(summary, await store.crawlStats(userId, projectId, db));
      } catch { /* stats are optional */ }
    } else {
      let frontier = queue;
      if (frontier.length > MAX_FRONTIER) {
        frontier = [...frontier].sort((a, b) => a.depth - b.depth).slice(0, MAX_FRONTIER);
        summary.frontierTrimmed = true;
      }
      await store.saveCrawlState(userId, projectId, {
        status: 'running', cycleStartedAt, frontier, seenCount: seen.size, sitemapDone: true, pagesThisCycle
      }, db);
    }

    return {
      status: 'completed',
      recordsProcessed: attempted,
      recordsChanged: totals.newPages + totals.updatedPages,
      summary
    };
  } catch (error) {
    const code = error?.code && /^[A-Z_]{3,40}$/.test(String(error.code)) ? error.code : 'INTERNAL';
    return { status: 'failed', recordsProcessed: 0, recordsChanged: 0, error: `Crawl failed (${code})`, summary: {} };
  }
}

export const crawlSource = {
  key: 'crawl',
  enabled: (settings) => Boolean(settings?.crawlEnabled),
  run: (args) => crawlProject(args)
};
