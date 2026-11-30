// One-off / repeatable backfill: adds the security analysis to reports saved before it existed, computed from the HAR already
// stored for each report. No GTmetrix call, no credits. Idempotent: reports that already have it are skipped.

import { defaultDb } from './studio-store.js';
import * as store from './gtmetrix-store.js';
import { normalizeSecurity, securityRecommendations } from './gtmetrix-security.js';

const parse = (v) => (typeof v === 'string' ? (() => { try { return JSON.parse(v); } catch { return null; } })() : v);

export async function backfillSecurity({ db = defaultDb, userId } = {}) {
  await store.ensureGtmetrixTables(db);
  const where = userId ? 'WHERE user_id = ?' : '';
  const ids = ((await db.query(`SELECT id FROM gtmetrix_reports ${where} ORDER BY id ASC`, userId ? [userId] : [])) || []).map((r) => Number(r.id));
  const result = { checked: ids.length, updated: 0, skippedAlreadyDone: 0, skippedNoHar: 0 };
  for (const id of ids) {
    const row = await db.queryOne('SELECT summary FROM gtmetrix_reports WHERE id = ? LIMIT 1', [id]);
    const summary = parse(row?.summary) || {};
    if (Object.prototype.hasOwnProperty.call(summary, 'security')) { result.skippedAlreadyDone += 1; continue; }
    const har = await store.getRaw(db, id, 'har');
    const security = normalizeSecurity(har);
    if (!security) { result.skippedNoHar += 1; continue; }
    await store.updateReportSummary(db, id, { ...summary, security });
    await store.upsertRecommendations(db, id, securityRecommendations(security));
    result.updated += 1;
  }
  return result;
}
