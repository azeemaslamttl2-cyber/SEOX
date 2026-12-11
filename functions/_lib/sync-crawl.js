/**
 * Server-side crawler source for automated project sync (stage 2).
 *
 * Runs one time-boxed slice per invocation. Resume state lives in
 * project_crawl_state (frontier JSON `{ rootHost, items }` + counters); the
 * per-cycle "seen" set is derived from the DB (pages touched since the cycle
 * began) plus the frontier, so no extra columns are needed.
 */
import { parsePublicHttpUrl } from './url-security.js';
import { normalizeCrawlUrl, isLikelyAsset, shouldParseForLinks } from '../../src/lib/siteCrawler.js';
import { scanSitemapLocs } from '../_handlers/crawler-fetch.js';
import { tuneOutboundNetworking } from './google-fetch.js';
import * as defaultStore from './sync-crawl-store.js';
import { fetchPage as defaultFetchPage, matchesPatterns, parseRobots, isAllowedByRobots, SEOX_UA, MAX_URL_LENGTH } from './sync-crawl-fetch.js';
import { enqueueFromSavedCrawl, defaultDb as renderDb } from './render-store.js';

const MAX_CONCURRENCY = 5;
const MAX_FRONTIER = 5000;
const MAX_SITEMAP_URLS = 5000;
const MAX_SITEMAP_CHILDREN = 20;
const MAX_CRAWL_DELAY_MS = 10000;
const MAX_REQUEST_MS = 30000;
const GRACE_MS = 5000;
const PATTERN_SLICE_BUDGET = 5_000_000;
const FLUSH_EVERY = 50;

const clampInt = (v, lo, hi, dflt) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : dflt;
};
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const hostKey = (host) => String(host).toLowerCase().replace(/^www\./, '');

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
  const remainingMs = () => budgetMs - (clock() - startedAt);
  const outOfBudget = () => remainingMs() <= 0;

  const maxUrls = clampInt(settings.maxUrls, 1, 100000, 5000);
  const maxDepth = clampInt(settings.maxDepth, 1, 20, 10);
  const concurrency = clampInt(settings.concurrency, 1, MAX_CONCURRENCY, 3);
  const timeoutSetting = clampInt(settings.timeoutMs, 1000, 60000, 15000);
  let delayMs = clampInt(settings.delayMs, 0, MAX_CRAWL_DELAY_MS, 250);
  const respectRobots = settings.respectRobots !== false;
  const includePatterns = settings.includePatterns || [];
  const excludePatterns = settings.excludePatterns || [];

  // Never let one request outlive the invocation budget by more than a small grace period.
  const requestOpts = () => ({
    timeoutMs: Math.max(1000, Math.min(timeoutSetting, remainingMs() + GRACE_MS, MAX_REQUEST_MS)),
    userAgent: SEOX_UA
  });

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
      if (String(u).length > MAX_URL_LENGTH) return false;
      const p = new URL(u);
      return (p.protocol === 'http:' || p.protocol === 'https:') && hostKey(p.hostname) === rootKey && p.port === root.port;
    } catch {
      return false;
    }
  };
  // Cumulative pattern-matching step budget for this slice; once spent, further discovered
  // links count as out of scope (summary.patternBudgetExceeded).
  const patternBudget = { left: Number.isFinite(options.patternBudgetSteps) ? options.patternBudgetSteps : PATTERN_SLICE_BUDGET, exceeded: false };
  const eligible = (norm) => !isLikelyAsset(norm) && inScope(norm) && matchesPatterns(norm, includePatterns, excludePatterns, patternBudget);

  try {
    try { await tuneOutboundNetworking(); } catch { /* tuning is best-effort */ }

    // ---- state ----
    const state = await store.loadCrawlState(userId, projectId, db);
    const saved = state?.frontier;
    const savedItems = Array.isArray(saved) ? saved : Array.isArray(saved?.items) ? saved.items : null;
    const savedHost = Array.isArray(saved) ? null : saved?.rootHost ?? null;
    const resuming = Boolean(
      state && state.status === 'running' && savedItems && savedItems.length &&
      (savedHost === null || savedHost === rootKey)
    );
    const cycleStartedAt = resuming && state.cycleStartedAt ? state.cycleStartedAt : nowDate;
    let pagesThisCycle = resuming ? state.pagesThisCycle : 0;

    // ---- robots ----
    let rules = { disallow: [], allow: [], sitemaps: [], crawlDelayMs: null };
    let robotsUnavailable = false;
    try {
      const rp = await doFetch(new URL('/robots.txt', root.origin).toString(), requestOpts());
      if (rp.status === 200) rules = parseRobots(rp.text, SEOX_UA);
      else if (rp.status >= 500) robotsUnavailable = true;
    } catch {
      robotsUnavailable = true;
    }
    if (robotsUnavailable && respectRobots) {
      // Unknown robots policy: do not crawl this slice (treated as disallow-all) and leave state untouched.
      return {
        status: 'completed', recordsProcessed: 0, recordsChanged: 0,
        summary: {
          newPages: 0, updatedPages: 0, unchangedPages: 0, failedPages: 0, blockedPages: 0,
          pagesThisCycle: resuming ? pagesThisCycle : 0, queueLeft: resuming ? savedItems.length : 0,
          hasMore: false, robotsUnavailable: true
        }
      };
    }
    if (respectRobots && rules.crawlDelayMs != null) {
      delayMs = Math.min(MAX_CRAWL_DELAY_MS, Math.max(delayMs, rules.crawlDelayMs));
    }

    // ---- queue / seen ----
    const queue = [];
    const seen = new Set();
    let frontierCapped = false;
    const enqueue = (rawUrl, depth, { force = false } = {}) => {
      if (String(rawUrl).length > MAX_URL_LENGTH) return false;
      const norm = normalizeCrawlUrl(rawUrl);
      if (!norm || depth > maxDepth) return false;
      if (!force && !eligible(norm)) return false;
      const h = store.urlHash(norm);
      if (seen.has(h)) return false;
      if (pagesThisCycle + queue.length >= maxUrls) return false;
      if (queue.length >= MAX_FRONTIER) { frontierCapped = true; return false; }
      seen.add(h);
      queue.push({ url: norm, depth });
      return true;
    };

    if (resuming) {
      for (const f of savedItems) {
        if (!f || !f.url) continue;
        // Re-validate everything read back from storage.
        const norm = normalizeCrawlUrl(String(f.url));
        if (!norm || norm.length > MAX_URL_LENGTH || !eligible(norm)) continue;
        const h = store.urlHash(norm);
        if (seen.has(h)) continue;
        seen.add(h);
        queue.push({ url: norm, depth: Math.min(maxDepth, Math.max(0, Number(f.depth) || 0)) });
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
        if (outOfBudget()) return null;
        try {
          const sp = await doFetch(u, requestOpts());
          return sp.status === 200 ? sp.text : null;
        } catch {
          return null;
        }
      };
      const found = [];
      for (const sm of sitemapUrls) {
        if (read >= MAX_SITEMAP_URLS || outOfBudget()) break;
        const text = await readSitemap(sm);
        if (text == null) continue;
        const locs = scanSitemapLocs(text, { maxLocs: MAX_SITEMAP_URLS, maxLen: MAX_URL_LENGTH });
        if (/<sitemapindex/i.test(text.slice(0, 4096))) {
          for (const child of locs.filter(inScope).slice(0, MAX_SITEMAP_CHILDREN)) {
            if (read >= MAX_SITEMAP_URLS || outOfBudget()) break;
            const ct = await readSitemap(child);
            if (ct == null) continue;
            const cl = scanSitemapLocs(ct, { maxLocs: MAX_SITEMAP_URLS - read, maxLen: MAX_URL_LENGTH });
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
    let truncatedPages = 0;
    let pageBuf = [];
    let failBuf = [];
    let stop = false;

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

    // Shared limiter: one request start per delay interval across all workers.
    let nextSlot = 0;
    const acquireSlot = async () => {
      if (delayMs <= 0) return true;
      const t = clock();
      const startAt = Math.max(t, nextSlot);
      if (startAt - t >= remainingMs()) return false; // would only wake after the budget is gone
      nextSlot = startAt + delayMs;
      if (startAt > t) await sleep(startAt - t);
      return !outOfBudget();
    };

    const processItem = async (item) => {
      const { url, depth } = item;
      let fetched;
      try {
        fetched = await doFetch(url, requestOpts());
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
        seen.add(store.urlHash(fetched.finalUrl));
      }
      if (Number(fetched.status) >= 400) {
        totals.failedPages += 1;
        failBuf.push({ url, status: fetched.status, error: `http_${fetched.status}` });
        return;
      }
      const parsed = fetched.parsed || {};
      if (parsed.truncatedForParse) truncatedPages += 1;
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
          if (!target || target.length > MAX_URL_LENGTH) continue;
          try { enqueue(new URL(target, base).toString(), depth + 1); } catch { /* bad link */ }
        }
      }
    };

    let inflight = 0;
    const worker = async () => {
      for (;;) {
        if (stop || outOfBudget() || pagesThisCycle >= maxUrls) return;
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
        try {
          if (!(await acquireSlot())) {
            queue.unshift(item); // not started: keep it in the frontier
            return;
          }
          pagesThisCycle += 1;
          attempted += 1;
          await processItem(item);
          if (pageBuf.length + failBuf.length >= FLUSH_EVERY) await flush();
        } catch (error) {
          stop = true;
          throw error;
        } finally {
          inflight -= 1;
        }
      }
    };

    const settled = await Promise.allSettled(Array.from({ length: concurrency }, worker));
    const failed = settled.find((r) => r.status === 'rejected');
    if (failed) throw failed.reason;
    await flush();

    // ---- persist ----
    const finished = queue.length === 0 || pagesThisCycle >= maxUrls;
    const summary = { ...totals, truncatedForParse: truncatedPages, pagesThisCycle, queueLeft: finished ? 0 : queue.length, hasMore: !finished };
    if (frontierCapped) summary.frontierCapped = true;
    if (robotsUnavailable) summary.robotsUnavailable = true;
    if (patternBudget.exceeded) summary.patternBudgetExceeded = true;
    if (finished) {
      await store.saveCrawlState(userId, projectId, {
        status: 'idle', cycleStartedAt, frontier: null, seenCount: seen.size, sitemapDone: true, pagesThisCycle
      }, db);
      try {
        Object.assign(summary, await store.crawlStats(userId, projectId, db));
      } catch { /* stats are optional */ }
    } else {
      await store.saveCrawlState(userId, projectId, {
        status: 'running', cycleStartedAt, frontier: { rootHost: rootKey, items: queue },
        seenCount: seen.size, sitemapDone: true, pagesThisCycle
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
  run: async (args) => {
    const result = await crawlProject(args);
    // Once the whole crawl is finished, queue pages for the JavaScript rendering check. It must never fail the crawl.
    if (result.status === 'completed' && result.summary?.hasMore === false && !args.options?.store) {
      try {
        const project = args.project || {};
        await enqueueFromSavedCrawl(renderDb, { userId: project.user_id, projectId: project.project_id, siteUrl: project.full_url });
      } catch (error) {
        console.warn('Could not queue pages for rendering:', error?.code || error?.message);
      }
    }
    return result;
  }
};
