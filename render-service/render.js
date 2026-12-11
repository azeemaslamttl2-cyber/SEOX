// Opening one page in Chromium, and deciding what to do with one queued job.
import { extractPage, needsBrowser } from '../functions/_lib/render-page.js';
import { fetchPage, parseRobots, isAllowedByRobots, SEOX_UA } from '../functions/_lib/sync-crawl-fetch.js';

const NAVIGATE_MS = 30_000;
const SETTLE_MS = 10_000;
const HARD_LIMIT_MS = 60_000;
const SKIPPED_TYPES = new Set(['image', 'media', 'font']);

export async function renderInBrowser(browser, url) {
  const context = await browser.newContext({
    serviceWorkers: 'block',
    acceptDownloads: false,
    userAgent: `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${browser.version()} Safari/537.36 SEOXBot/1.0`,
  });
  let timer;
  try {
    const work = (async () => {
      const page = await context.newPage();
      const failed = [];
      const errors = [];
      page.on('requestfailed', (r) => { if (!SKIPPED_TYPES.has(r.resourceType()) && failed.length < 10) failed.push(r.url().slice(0, 300)); });
      page.on('pageerror', (e) => { if (errors.length < 5) errors.push(String(e.message).slice(0, 200)); });
      await page.route('**/*', (route) => (SKIPPED_TYPES.has(route.request().resourceType()) ? route.abort() : route.continue()));
      const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAVIGATE_MS });
      await page.waitForLoadState('networkidle', { timeout: SETTLE_MS }).catch(() => {});
      return { status: response?.status() ?? 0, finalUrl: page.url(), html: await page.content(), failed, errors };
    })();
    const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('The page took too long to render')), HARD_LIMIT_MS); });
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
    await context.close().catch(() => {});
  }
}

const robotsCache = new Map();
async function robotsAllows(url, fetchImpl) {
  const target = new URL(url);
  let rules = robotsCache.get(target.origin);
  if (!rules || Date.now() - rules.at > 3_600_000) {
    let text = '';
    try {
      const reply = await fetchImpl(`${target.origin}/robots.txt`, { timeoutMs: 10_000 });
      if (reply.status === 200) text = reply.text;
    } catch { /* no robots.txt to honour */ }
    rules = { at: Date.now(), parsed: parseRobots(text, SEOX_UA) };
    robotsCache.set(target.origin, rules);
  }
  return isAllowedByRobots(target.pathname + target.search, rules.parsed);
}

const brief = ({ text, links, ...rest }) => rest;

/** @returns the fields for render-store.finish(): skipped (raw HTML is enough), done, or failed. */
export async function processJob(url, { getBrowser, fetchImpl = fetchPage }) {
  if (!(await robotsAllows(url, fetchImpl))) return { status: 'skipped', reason: 'robots.txt does not allow this page' };
  let raw;
  try {
    raw = await fetchImpl(url, { timeoutMs: 15_000 });
  } catch (error) {
    return { status: 'failed', reason: `The page could not be read (${error?.code || 'error'})` };
  }
  if (raw.status !== 200 || !/html/i.test(raw.contentType)) return { status: 'skipped', reason: `Not a working HTML page (HTTP ${raw.status})` };
  const before = extractPage(raw.text, raw.finalUrl);
  const why = needsBrowser(before, raw.text);
  if (!why) return { status: 'skipped', reason: 'The content is already there without JavaScript', summary: { raw: brief(before) } };
  try {
    const result = await renderInBrowser(await getBrowser(), raw.finalUrl);
    const after = extractPage(result.html, result.finalUrl);
    return {
      status: 'done',
      reason: why,
      summary: { raw: brief(before), rendered: brief(after), finalUrl: result.finalUrl, httpStatus: result.status, failedRequests: result.failed, pageErrors: result.errors },
      text: after.text,
      links: after.links,
    };
  } catch (error) {
    return { status: 'failed', reason: `The browser could not render it: ${String(error?.message || error).split('\n')[0]}`, summary: { raw: brief(before) } };
  }
}
