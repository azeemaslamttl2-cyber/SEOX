/**
 * Finishes sync work that stopped early and was never continued.
 *
 * A sync source that runs out of its time budget reports `hasMore` / `budgetExhausted` in its summary. The scheduled
 * tick records a "resume chain" (settings.resume_scope) so the next 5-minute tick carries on, but runs started any other
 * way - the manual "Run now" API, Studio's Search Console retry, an operator script - do not. A big site's keyword
 * classification then stopped after the first batch and the dashboard sat on "Syncing Search Console data..." until the
 * next scheduled sync, a week away.
 *
 * Each tick (fire-and-forget) this continues ONE such project by one pass: the source whose latest completed run still
 * has work left, no newer run for it, no resume chain of its own, and a lease that is free. gsc goes before keywords.
 * Only runs from the last 24 hours are considered, so a source that cannot make progress cannot loop forever.
 */
import { randomUUID } from 'node:crypto';
import { defaultDb, ready, toSqlUtc, claimProjectNow as realClaim } from './sync-store.js';

export const CONTINUE_SOURCES = ['gsc', 'keywords'];
export const CONTINUE_WINDOW_HOURS = 24;

const ORDER = (source) => CONTINUE_SOURCES.indexOf(source);

export async function listIncompleteSyncs(db, now = new Date()) {
  const cutoff = toSqlUtc(new Date(now.getTime() - CONTINUE_WINDOW_HOURS * 3600000));
  const rows = await db.query(
    `SELECT r.user_id AS user_id, r.project_id AS project_id, sr.source AS source
       FROM project_sync_source_runs sr
       JOIN project_sync_runs r ON r.id = sr.run_id
      WHERE sr.source IN ('gsc', 'keywords') AND sr.status = 'completed' AND sr.finished_at > ?
        AND (JSON_EXTRACT(sr.summary, '$.hasMore') = TRUE OR JSON_EXTRACT(sr.summary, '$.budgetExhausted') = TRUE)
        AND NOT EXISTS (
          SELECT 1 FROM project_sync_source_runs s2 JOIN project_sync_runs r2 ON r2.id = s2.run_id
           WHERE r2.user_id = r.user_id AND r2.project_id = r.project_id AND s2.source = sr.source AND s2.id > sr.id)
        AND NOT EXISTS (
          SELECT 1 FROM project_sync_settings st
           WHERE st.user_id = r.user_id AND st.project_id = r.project_id AND st.resume_scope IS NOT NULL AND st.resume_scope <> '')
      LIMIT 20`,
    [cutoff]
  );
  return (rows || []).filter((r) => CONTINUE_SOURCES.includes(r.source)).sort((a, b) => ORDER(a.source) - ORDER(b.source));
}

export async function continueIncompleteSyncs({ env, db = defaultDb, deps = {}, now = new Date() } = {}) {
  try {
    if (!deps.listIncomplete) await ready(db);
    const candidates = await (deps.listIncomplete ? deps.listIncomplete() : listIncompleteSyncs(db, now));
    const claim = deps.claimProjectNow || ((u, p, t) => realClaim(u, p, t, new Date(), db));
    for (const c of candidates) {
      const token = randomUUID();
      if (!(await claim(c.user_id, c.project_id, token))) continue; // a sync (or the tick) already holds this project
      const run = deps.runProjectSync || (await import('./sync-runner.js')).runProjectSync;
      const result = await run(env, { userId: c.user_id, projectId: c.project_id, trigger: 'manual', scope: c.source, token });
      return { projectId: c.project_id, source: c.source, status: result?.status || null };
    }
    return { skipped: candidates.length ? 'busy' : 'nothing_incomplete' };
  } catch (error) {
    console.error('[sync-continue] failed:', String(error?.code || error?.message || 'error').slice(0, 160));
    return { error: 'unexpected' };
  }
}
