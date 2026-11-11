/**
 * Stages "init" and "crawl". init validates the project URL, makes sure the sync crawler is enabled
 * for the project (without touching the user's cadence) and hands over to crawl. crawl reuses the
 * existing time-boxed, resumable crawler (crawlProject, state in project_crawl_state): each slice is
 * one job; while the crawler reports hasMore the stage 'continues' with a new idempotency key.
 */
import { registerHandler } from './studio-jobs.js';
import { jobKey } from './studio-workflow.js';
import { getStudioSettings } from './studio-settings.js';
import { parsePublicHttpUrl } from './url-security.js';
import { crawlProject } from './sync-crawl.js';
import { getSyncSettings, saveSyncSettings } from './sync-store.js';

export const MAX_CRAWL_SLICES = 200;
export const CRAWL_SLICE_BUDGET_MS = 60000;

const permanent = (message) => Object.assign(new Error(message), { retryable: false });

async function defaultLoadProject(db, userId, projectId) {
  return db.queryOne(
    'SELECT user_id, project_id, domain, full_url FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1',
    [userId, projectId]
  );
}

/** Normalised public http(s) URL of the project (full_url, else https://domain); throws a permanent error. */
export function resolveProjectUrl(project) {
  const raw = String(project?.full_url || '').trim()
    || (project?.domain ? `https://${String(project.domain).trim()}` : '');
  if (!raw) throw permanent('Project URL is missing.');
  try {
    return parsePublicHttpUrl(raw, 'project URL').toString();
  } catch (error) {
    throw permanent(`Project URL is invalid: ${error?.message || 'not a public http(s) address'}`);
  }
}

async function loadProject(job, ctx) {
  const load = ctx.deps?.loadProject || ((u, p) => defaultLoadProject(ctx.db, u, p));
  const project = await load(job.user_id, job.project_id);
  if (!project) throw permanent('Project not found.');
  return project;
}

async function stageEnabled(job, ctx, stage) {
  const settings = await (ctx.deps?.getStudioSettings || getStudioSettings)(job.user_id, job.project_id, { db: ctx.db });
  return settings?.stages?.[stage] !== false;
}

const profileJob = (runId) => ({ jobType: 'studio.profile', stage: 'profile', idempotencyKey: jobKey(runId, 'profile', 0) });

async function initHandler(job, ctx) {
  const project = await loadProject(job, ctx);
  const url = resolveProjectUrl(project);
  if (!(await stageEnabled(job, ctx, 'crawl'))) {
    return { outcome: 'done', message: 'Crawl stage disabled in settings; skipping.', next: [profileJob(job.run_id)] };
  }
  const getSettings = ctx.deps?.getSyncSettings || getSyncSettings;
  const saveSettings = ctx.deps?.saveSyncSettings || saveSyncSettings;
  const current = await getSettings(job.user_id, job.project_id);
  if (!current) throw permanent('Project not found.');
  if (!current.crawlEnabled) {
    const saved = await saveSettings(job.user_id, job.project_id, { ...current, crawlEnabled: true });
    if (!saved?.ok) throw new Error(`Could not enable crawling: ${(saved?.errors || []).join('; ') || 'unknown error'}`);
  }
  return {
    outcome: 'done',
    message: `Project URL ${url} validated; crawl enabled.`,
    next: [{ jobType: 'studio.crawl', stage: 'crawl', payload: { slice: 1 } }]
  };
}

async function crawlHandler(job, ctx) {
  const slice = Math.max(1, Number(job.payload?.slice) || 1);
  const project = await loadProject(job, ctx);
  const fullUrl = resolveProjectUrl(project);
  const settings = await (ctx.deps?.getSyncSettings || getSyncSettings)(job.user_id, job.project_id);
  const crawl = ctx.deps?.crawlProject || crawlProject;
  const result = await crawl({
    env: ctx.env,
    project: { ...project, user_id: job.user_id, project_id: job.project_id, full_url: fullUrl },
    settings: settings || {},
    mode: 'incremental',
    options: { budgetMs: CRAWL_SLICE_BUDGET_MS, ...(ctx.deps?.crawlOptions || {}) }
  });
  if (!result || result.status === 'failed') {
    const message = result?.error || 'Crawl failed.';
    if (/missing, invalid or not a public/i.test(message)) throw permanent(message);
    return { outcome: 'retry', message };
  }
  const s = result.summary || {};
  const counts = `${s.pagesThisCycle ?? result.recordsProcessed ?? 0} pages this cycle (${result.recordsChanged ?? 0} new/updated in slice ${slice})`;
  if (s.hasMore) {
    if (slice >= MAX_CRAWL_SLICES) throw permanent(`Crawl did not finish within ${MAX_CRAWL_SLICES} slices.`);
    return {
      outcome: 'continue',
      message: `Crawl slice ${slice}: ${counts}; more pages remain.`,
      next: [{ jobType: 'studio.crawl', stage: 'crawl', payload: { slice: slice + 1 }, idempotencyKey: `${jobKey(job.run_id, 'crawl', 0)}:s${slice + 1}` }]
    };
  }
  const note = s.robotsUnavailable ? ' (robots.txt unavailable; nothing crawled this slice)' : '';
  return { outcome: 'done', message: `Crawl complete: ${counts}${note}.`, next: [profileJob(job.run_id)] };
}

registerHandler('studio.init', initHandler);
registerHandler('studio.crawl', crawlHandler);
