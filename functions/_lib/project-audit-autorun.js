/**
 * Server-side "Audit complete site" checks that used to exist only when somebody opened a page in a browser:
 *  - Speed: the real PageSpeed test (mobile + desktop), saved in the same shape the Speed page and the dashboard read.
 *    The module processor only stores an error placeholder, so the dashboard showed "Run a Speed test" for new projects.
 *  - W3C validation: it was not part of the automatic audit at all.
 *
 * Runs for every new project (and once more, cheaply, after the crawl). What is already saved is skipped; transient
 * failures (rate limits, timeouts, 5xx) are retried with a pause; a missing PageSpeed key is reported, not retried; a
 * score is never invented from crawl timing. Saves use JSON_SET so they cannot overwrite what other writers stored in
 * project_data at the same time. Never throws.
 */
import { defaultDb, ready } from './studio-store.js';
import { parsePublicHttpUrl } from './url-security.js';
import { buildSpeedResult, normalizeSpeedUrl } from '../../src/lib/speedTestResult.js';
import { pageSpeed, crawlTarget } from '../api/tech-seo/speed.js';
import { validateWithW3C, summarizeW3CResponse, normalizeW3CInputUrl } from '../api/tech-seo/w3c/validate.js';

export const SPEED_RETRY_DELAYS_MS = [5000, 20000];
export const W3C_RETRY_DELAYS_MS = [10000, 45000, 90000]; // the public validator throttles bursts (HTTP 429): back off, never bypass
export const MAX_RETRY_AFTER_MS = 120000;
const inFlight = new Set();
const sleepDefault = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const parse = (v) => { if (v && typeof v === 'object') return v; try { return JSON.parse(v) || {}; } catch { return {}; } };

export const hasRealSpeed = (projectData) => Number.isFinite(projectData?.speed?.mobile?.score) && !projectData.speed.error;
export const hasW3c = (projectData) => Boolean((projectData?.['w3c-validation'] || projectData?.w3_validation)?.status);

const permanent = (message) => Object.assign(new Error(message), { permanent: true });
const lhOk = (d) => Number.isFinite(d?.lighthouseResult?.categories?.performance?.score);

export function isTransient(error) {
  if (!error || error.permanent) return false;
  const status = Number(error.status);
  if (status === 429 || status >= 500) return true;
  if (error.name === 'AbortError') return true;
  return /timeout|timed out|fetch failed|ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|temporar|rate|quota|unavailable|no data/i.test(String(error.message || ''));
}

/** Real PageSpeed data for mobile AND desktop, or throws (permanent when the key is missing). Never fabricates a score. */
export async function measureSpeed(url, env, deps = {}) {
  const target = parsePublicHttpUrl(normalizeSpeedUrl(url), 'url');
  const ps = deps.pageSpeed || pageSpeed;
  const crawl = deps.crawlTarget || crawlTarget;
  const [crawlData, mobile, desktop] = await Promise.all([
    Promise.resolve(crawl(target.toString())).catch(() => null),
    ps(target.toString(), 'mobile', env),
    ps(target.toString(), 'desktop', env)
  ]);
  for (const d of [mobile, desktop]) {
    if (d?.error && /not configured/i.test(String(d.error))) throw permanent(String(d.error));
  }
  if (!lhOk(mobile) || !lhOk(desktop)) {
    const why = mobile?.error || desktop?.error || 'PageSpeed returned no data';
    throw Object.assign(new Error(String(why).slice(0, 200)), { status: mobile?.status || desktop?.status });
  }
  return buildSpeedResult(target.toString(), mobile, desktop, crawlData);
}

export async function measureW3c(url, deps = {}) {
  const target = normalizeW3CInputUrl(url);
  const payload = await (deps.validate || validateWithW3C)(target);
  return {
    success: true,
    url: target.toString(),
    validator: { name: 'W3C Nu Html Checker', docs: 'https://validator.w3.org/nu/about.html' },
    ...summarizeW3CResponse(payload)
  };
}

async function withRetries(fn, delays, sleep) {
  let last = null;
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try { return { ok: true, value: await fn() }; } catch (error) {
      last = error;
      if (!isTransient(error) || attempt === delays.length) break;
      await sleep(Math.max(delays[attempt], Math.min(Number(error.retryAfterMs) || 0, MAX_RETRY_AFTER_MS)));
    }
  }
  return { ok: false, error: String(last?.message || 'failed').replace(/key=[^&\s]+/gi, 'key=[redacted]').slice(0, 200) };
}

export async function runProjectAuditChecks({ userId, projectId, env, db = defaultDb, deps = {} } = {}) {
  const key = `${userId}:${projectId}`;
  if (inFlight.has(key)) return { skipped: 'in_flight' };
  inFlight.add(key);
  try {
    if (!deps.loadProject) await ready(db);
    const project = await (deps.loadProject
      ? deps.loadProject(userId, projectId)
      : db.queryOne('SELECT full_url, domain, project_data FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1', [userId, projectId]));
    if (!project) return { skipped: 'not_found' };
    const url = project.full_url || (project.domain ? `https://${project.domain}` : '');
    if (!url) return { skipped: 'no_url' };
    const data = parse(project.project_data);
    const sleep = deps.sleep || sleepDefault;
    const save = deps.save || ((field, value) => db.update(
      `UPDATE user_projects SET project_data = JSON_SET(COALESCE(project_data, JSON_OBJECT()), ?, CAST(? AS JSON)), updated_at = NOW() WHERE user_id = ? AND project_id = ?`,
      [field === 'speed' ? '$.speed' : '$."w3c-validation"', JSON.stringify(value), userId, projectId]
    ));

    const one = async (name, exists, measure, delays) => {
      if (exists) return 'exists';
      const res = await withRetries(measure, delays, sleep);
      if (!res.ok) return `failed: ${res.error}`;
      await save(name, res.value);
      return 'saved';
    };
    const [speed, w3c] = await Promise.all([
      one('speed', hasRealSpeed(data), () => (deps.measureSpeed || measureSpeed)(url, env), deps.speedDelays || SPEED_RETRY_DELAYS_MS),
      one('w3c', hasW3c(data), () => (deps.measureW3c || measureW3c)(url), deps.w3cDelays || W3C_RETRY_DELAYS_MS)
    ]);
    if (/^failed/.test(speed) || /^failed/.test(w3c)) console.warn(`[audit-autorun] ${projectId}: speed=${speed} w3c=${w3c}`);
    return { speed, w3c };
  } catch (error) {
    console.error('[audit-autorun] failed:', String(error?.message || error).slice(0, 160));
    return { error: 'unexpected' };
  } finally {
    inFlight.delete(key);
  }
}

// ---------------------------------------------------------------- background self-heal (called from the 5-minute sync tick)

export const BACKFILL_RETRY_MS = 60 * 60000; // one attempt per project per hour (in-process)
export const BACKFILL_MAX_AGE_DAYS = 14;     // only recent projects: an old project without a key must not be retried forever
const lastTry = new Map();

/**
 * Finds ONE recent project that still lacks a real speed result or a W3C result and audits it, at most once an hour per
 * project. Covers the cases the creation-time run could not finish (validator throttling, PageSpeed outage, restart).
 * Fire-and-forget from the tick: never throws and never delays it.
 */
export async function backfillMissingAuditChecks({ env, db = defaultDb, deps = {}, now = Date.now() } = {}) {
  try {
    if (!deps.listCandidates) await ready(db);
    const rows = (await (deps.listCandidates
      ? deps.listCandidates()
      : db.query(
        `SELECT user_id, project_id FROM user_projects
          WHERE created_at > NOW() - INTERVAL ${BACKFILL_MAX_AGE_DAYS} DAY
            AND (JSON_EXTRACT(project_data, '$."w3c-validation".status') IS NULL OR JSON_EXTRACT(project_data, '$.speed.mobile.score') IS NULL)
          LIMIT 20`))) || [];
    const pick = rows.find((r) => now - (lastTry.get(`${r.user_id}:${r.project_id}`) || 0) >= BACKFILL_RETRY_MS && !inFlight.has(`${r.user_id}:${r.project_id}`));
    if (!pick) return { skipped: rows.length ? 'recently_tried' : 'nothing_missing' };
    lastTry.set(`${pick.user_id}:${pick.project_id}`, now);
    return { projectId: pick.project_id, ...(await (deps.run || runProjectAuditChecks)({ userId: pick.user_id, projectId: pick.project_id, env, db })) };
  } catch (error) {
    console.error('[audit-backfill] failed:', String(error?.message || error).slice(0, 160));
    return { error: 'unexpected' };
  }
}

export const _resetBackfillForTests = () => lastTry.clear();
