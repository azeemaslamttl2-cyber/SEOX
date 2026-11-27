// Writes the report of a scheduled PageSpeed run where the Speed page and the dashboard read it
// (user_projects.project_data.speed). JSON_SET only: nothing else in the project is rewritten or removed.
import { defaultDb, ready } from './studio-store.js';
import { buildSpeedResult } from '../../src/lib/speedTestResult.js';
import { crawlTarget } from '../api/tech-seo/speed.js';

const WHERE = 'WHERE user_id = ? AND project_id = ?';

export function createSpeedReport(db) {
  const database = async () => {
    if (db) return db;
    await ready(defaultDb);
    return defaultDb;
  };
  return {
    crawl: crawlTarget,
    async save(project, { url, mobile, desktop, crawl }) {
      const result = buildSpeedResult(url, mobile, desktop, crawl);
      const report = { ...result, syncedAt: result.analyzedAt, source: 'scheduled' };
      await (await database()).update(
        `UPDATE user_projects SET project_data = JSON_SET(COALESCE(project_data, JSON_OBJECT()), '$.speed', CAST(? AS JSON)), updated_at = NOW() ${WHERE}`,
        [JSON.stringify(report), project.user_id, project.project_id]
      );
    },
    // Only an existing report is annotated; the last good scores stay as they are.
    async fail(project, message) {
      await (await database()).update(
        `UPDATE user_projects SET project_data = JSON_SET(project_data, '$.speed.lastFailure', CAST(? AS JSON)) ${WHERE} AND JSON_EXTRACT(project_data, '$.speed.mobile') IS NOT NULL`,
        [JSON.stringify({ at: new Date().toISOString(), error: String(message).slice(0, 300) }), project.user_id, project.project_id]
      );
    },
  };
}

export const scheduledSpeedReport = createSpeedReport();

/** When the stored report was made and when a test last failed, without loading the report itself. */
export async function speedStamp(userId, projectId, db = defaultDb) {
  if (db === defaultDb) await ready(db);
  const row = await db.queryOne(
    `SELECT JSON_UNQUOTE(JSON_EXTRACT(project_data, '$.speed.analyzedAt')) AS analyzed_at,
            JSON_UNQUOTE(JSON_EXTRACT(project_data, '$.speed.lastFailure.at')) AS failed_at
       FROM user_projects ${WHERE} LIMIT 1`,
    [userId, projectId]
  );
  return { analyzedAt: row?.analyzed_at || null, failedAt: row?.failed_at || null };
}
