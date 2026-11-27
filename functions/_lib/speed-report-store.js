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

// Module -> key in user_projects.project_data. GTmetrix keeps its reports in its own table.
const DATA_KEYS = { speed: 'speed', eeat: 'eeat', semantic: 'semantic', crawlOptimization: 'crawlOptimization', w3c: 'w3c-validation' };

/** When a module's stored result was made and when it last failed, without loading the result itself. */
export async function runStamp(userId, projectId, module = 'speed', db = defaultDb) {
  if (db === defaultDb) await ready(db);
  if (module === 'gtmetrix') {
    const row = await db.queryOne(
      `SELECT UNIX_TIMESTAMP(CONVERT_TZ(MAX(created_at), '+00:00', @@session.time_zone)) AS made FROM gtmetrix_reports ${WHERE}`,
      [userId, projectId]
    ).catch(() => null);
    return { analyzedAt: row?.made ? new Date(Number(row.made) * 1000).toISOString() : null, failedAt: null };
  }
  if (!Object.hasOwn(DATA_KEYS, module)) return { analyzedAt: null, failedAt: null };
  const path = `$."${DATA_KEYS[module]}"`;
  const field = (name) => `JSON_UNQUOTE(JSON_EXTRACT(project_data, '${path}.${name}'))`;
  const row = await db.queryOne(
    `SELECT COALESCE(${field('analyzedAt')}, ${field('generatedAt')}, ${field('syncedAt')}) AS analyzed_at,
            ${field('lastFailure.at')} AS failed_at
       FROM user_projects ${WHERE} LIMIT 1`,
    [userId, projectId]
  );
  return { analyzedAt: row?.analyzed_at || null, failedAt: row?.failed_at || null };
}
