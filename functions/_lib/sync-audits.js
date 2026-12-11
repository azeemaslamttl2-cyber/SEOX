// Scheduled-sync sources for the Technical SEO modules. Each saves where its page and the dashboard read;
// a failure keeps the last good report and notes why.
import { defaultDb, ready } from './studio-store.js';
import { sanitizeMessage } from './sync-gsc.js';

// source key (sync settings) -> tool key (saved result)
const TOOL_KEYS = { eeat: 'eeat', semantic: 'semantic', crawlOptimization: 'crawlOptimization', w3c: 'w3c-validation' };
export const AUDIT_SOURCE_KEYS = [...Object.keys(TOOL_KEYS), 'gtmetrix', 'malware'];

const DEFAULT_BUDGET_MS = 60000;

const homepage = (project) => String(project.full_url || '') || (project.domain ? `https://${project.domain}` : '');

async function database() {
  await ready(defaultDb);
  return defaultDb;
}

const defaultDeps = {
  measure: async (key, url, env) => (await import('./server-audits.js')).runServerAudit(key, url, env),
  // Imported on use: the projects route imports the sync runner, which imports this file.
  save: async (project, toolKey, url, result) =>
    (await import('../api/projects.js')).saveToolResult(project.user_id, project.project_id, toolKey, {
      result, project_url: url, updated_at: result.syncedAt,
    }),
  fail: async (project, toolKey, message) => {
    const db = await database();
    const failure = JSON.stringify({ at: new Date().toISOString(), error: message.slice(0, 300) });
    const path = `$."${toolKey}"`;
    // updated_at stays: it is when the last successful result was saved.
    await db.update(
      `UPDATE tool_results SET result = JSON_SET(result, '$.lastFailure', CAST(? AS JSON)), updated_at = updated_at
        WHERE user_id = ? AND project_id = ? AND tool_key = ?`,
      [failure, project.user_id, project.project_id, toolKey]
    );
    await db.update(
      `UPDATE user_projects SET project_data = JSON_SET(project_data, ?, CAST(? AS JSON))
        WHERE user_id = ? AND project_id = ? AND JSON_EXTRACT(project_data, ?) IS NOT NULL`,
      [`${path}.lastFailure`, failure, project.user_id, project.project_id, path]
    );
  },
  gtmetrix: {
    getSettings: async (args) => {
      await (await import('./gtmetrix-store.js')).ensureGtmetrixTables(await database());
      return (await import('./gtmetrix-service.js')).getSettings(args);
    },
    startAnalysis: async (args) => (await import('./gtmetrix-service.js')).startAnalysis(args),
  },
  // Queues a scan; the malware worker (ClamAV) runs it and the page reads the stored result.
  malware: {
    queue: async (project) => {
      const store = await import('./malware-store.js');
      const db = await database();
      const site = await store.projectSite(db, project.user_id, project.project_id);
      if (!site) return { skipped: 'no_website' };
      if (!(await store.getConfig(db, project.user_id, project.project_id)).enabled) return { skipped: 'disabled' };
      const out = await store.enqueueScan(db, { userId: project.user_id, projectId: project.project_id, url: site.url, type: 'scheduled' });
      return { alreadyRunning: !out.created };
    },
  },
};

function withTimeout(promise, ms) {
  let timer;
  promise.catch(() => {});
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('The check took too long and was stopped')), ms); }),
  ]).finally(() => clearTimeout(timer));
}

const done = (summary = {}) => ({ status: 'completed', recordsProcessed: summary.skipped ? 0 : 1, recordsChanged: 0, summary });
const failed = (error) => ({ status: 'failed', recordsProcessed: 0, recordsChanged: 0, error, summary: {} });

export function createAuditSources(deps = {}) {
  const d = { ...defaultDeps, ...deps };
  const source = (key, run) => ({ key, enabled: (settings) => Boolean(settings?.integrations?.includes(key)), run });

  const audits = Object.entries(TOOL_KEYS).map(([key, toolKey]) => source(key, async ({ env, project, options = {} }) => {
    const url = homepage(project);
    if (!url) return failed('The project has no website address.');
    try {
      const measured = await withTimeout(Promise.resolve(d.measure(key, url, env)), options.budgetMs || DEFAULT_BUDGET_MS);
      await d.save(project, toolKey, url, { ...measured, syncedAt: new Date().toISOString(), source: 'scheduled' });
      return done();
    } catch (error) {
      const message = sanitizeMessage(error?.message || 'The check failed.');
      try { await d.fail(project, toolKey, message); } catch (inner) { console.error('[sync-audits] could not record failure:', sanitizeMessage(inner?.message)); }
      return failed(message);
    }
  }));

  // GTmetrix only needs submitting: its own background poller stores the report. Each test spends account credits.
  const gtmetrix = source('gtmetrix', async ({ env, project }) => {
    try {
      const args = { env, userId: project.user_id };
      if (!(await d.gtmetrix.getSettings(args))?.connected) return done({ skipped: 'not_configured' });
      const out = await d.gtmetrix.startAnalysis({ ...args, projectId: project.project_id });
      return done({ alreadyRunning: Boolean(out?.reused) });
    } catch (error) {
      return failed(sanitizeMessage(error?.message || 'GTmetrix test could not be started.'));
    }
  });

  const malware = source('malware', async ({ project }) => {
    try {
      return done(await d.malware.queue(project));
    } catch (error) {
      return failed(sanitizeMessage(error?.message || 'The malware scan could not be queued.'));
    }
  });

  return [...audits, gtmetrix, malware];
}

export const auditSources = createAuditSources();
