// Run on the server from /opt/seo-crawl. Usage:
//   node verify.mjs show                         -> every active website's module times (read only)
//   node verify.mjs set <projectId> <module> <minutesFromNow>
//   node verify.mjs restore <projectId> <module> <originalStartIso>
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const load = (p) => import(pathToFileURL(path.resolve(p)).href);
const store = await load('functions/_lib/sync-store.js');
const mysql = await load('functions/_lib/mysql.js');

const [cmd, projectId, key, value] = process.argv.slice(2);
const rows = await mysql.query(
  `SELECT s.user_id, s.project_id, p.domain FROM project_sync_settings s
     JOIN user_projects p ON p.user_id = s.user_id AND p.project_id = s.project_id COLLATE utf8mb4_general_ci
    WHERE s.enabled = 1 ORDER BY s.next_run_at`, []);
const short = (iso) => (iso ? iso.slice(5, 19).replace('T', ' ') : '-');

if (cmd === 'show') {
  for (const r of rows) {
    const s = await store.getSyncSettings(r.user_id, r.project_id);
    console.log(`\n${r.domain} [${r.project_id}] project next=${short(s.nextRunAt)} resume=${s.resumeScope.join(',') || '-'}`);
    for (const [k, m] of Object.entries(s.modules)) {
      if (!m.enabled) continue;
      console.log(`  ${k.padEnd(17)} ${m.frequency.padEnd(8)} next=${short(m.nextRunAt)} start=${short(m.startAt)} last=${short(m.lastRunAt)} ${m.lastStatus || ''} ${m.resumeSources.join(',')}`);
    }
  }
} else {
  const r = rows.find((x) => x.project_id === projectId);
  const s = await store.getSyncSettings(r.user_id, projectId);
  const startAt = cmd === 'set' ? new Date(Date.now() + Number(value) * 60000).toISOString() : value;
  // The same save path the page uses.
  const patch = { modules: { [key]: { startAt } } };
  const out = await store.saveSyncSettings(r.user_id, projectId, store.mergeSyncSettings(s, patch));
  console.log(out.ok ? `${key}: startAt=${startAt} next=${out.settings.modules[key].nextRunAt} project next=${out.settings.nextRunAt}` : out.errors);
}
process.exit(0);
