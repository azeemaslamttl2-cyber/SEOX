/**
 * First-sync kickoff for new projects. The Auto Sync schedule used to be created only when a user saved
 * it on the Auto Sync page, with the first run in the next calendar slot (up to a week away), so the
 * dashboard Keyword Bucket (New / Low Hanging / Lost, fed by project_keywords + rollups) stayed at 0.
 *
 * kickoffInitialSync() seeds an enabled settings row (GSC on, crawl off) due immediately; the regular
 * 5-minute sync tick then runs gsc -> keywords with its own lease, retry/backoff and resume chain.
 * If Search Console is not connected the gsc source completes with `skipped: not_connected`
 * (not a failure) and the schedule keeps running, so connecting later just works.
 *
 * Never throws: project creation must not depend on it.
 */
import { defaultDb, ready, toSqlUtc, seedFromProject } from './sync-store.js';
import { DEFAULT_SYNC_SETTINGS } from './sync-schedule.js';

export async function kickoffInitialSync(userId, projectId, { now = new Date(), db = defaultDb } = {}) {
  try {
    await ready(db);
    const project = await db.queryOne(
      'SELECT schedule, url_limit FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1',
      [userId, projectId]
    );
    if (!project) return { started: false, reason: 'not_found' };
    const seed = seedFromProject(project);
    const nowSql = toSqlUtc(now);
    // INSERT IGNORE: an existing schedule (user-configured) is never overwritten.
    await db.insert(
      `INSERT IGNORE INTO project_sync_settings
         (user_id, project_id, enabled, crawl_enabled, gsc_enabled, frequency, options, next_run_at,
          consecutive_failures, created_at, updated_at)
       SELECT user_id, project_id, 1, 0, ?, ?, ?, ?, 0, ?, ?
         FROM user_projects WHERE user_id = ? AND project_id = ?`,
      [
        DEFAULT_SYNC_SETTINGS.gscEnabled ? 1 : 0, seed.frequency, JSON.stringify({ maxUrls: seed.maxUrls }),
        nowSql, nowSql, nowSql, userId, projectId
      ]
    );
    return { started: true };
  } catch (error) {
    console.error('[sync-kickoff] could not start the first sync:', String(error?.code || error?.message || 'error').slice(0, 120));
    return { started: false, reason: 'error' };
  }
}

/** One-off: enabled schedules that never ran and are not due yet become due now. */
export async function backfillNeverSyncedProjects({ now = new Date(), db = defaultDb } = {}) {
  await ready(db);
  const nowSql = toSqlUtc(now);
  const res = await db.update(
    `UPDATE project_sync_settings
        SET next_run_at = ?, updated_at = ?
      WHERE enabled = 1 AND last_run_at IS NULL AND next_run_at > ?`,
    [nowSql, nowSql, nowSql]
  );
  return { updated: Number(res?.affectedRows) || 0 };
}
