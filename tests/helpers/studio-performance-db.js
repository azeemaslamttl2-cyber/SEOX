// Fake db for performance tests: the publish fake plus gsc_history, studio_article_performance and the studio_jobs lookups
// the performance module issues. Mirrors the exact SQL shapes of functions/_lib/studio-performance.js.
import { createPublishDb } from './studio-publish-db.js';

const norm = (s) => String(s).replace(/\s+/g, ' ').trim();
const likeMatch = (value, pattern) => {
  const core = pattern.replace(/^%/, '').replace(/%$/, '').replace(/\\([\\%_])/g, '$1');
  return String(value ?? '').toLowerCase().includes(core.toLowerCase());
};

export function createPerformanceDb() {
  const base = createPublishDb();
  base.t.gsc = [];
  base.t.perf = [];
  let seq = 0;
  const run = async (kind, raw, p = []) => {
    const sql = norm(raw);
    if (sql.startsWith('SELECT MAX(snapshot_date) AS d FROM gsc_history WHERE project_id = ? AND user_id = ?')) {
      const ds = base.t.gsc.filter((r) => r.project_id === p[0] && String(r.user_id) === String(p[1])).map((r) => r.snapshot_date).sort();
      return { d: ds.length ? ds[ds.length - 1] : null };
    }
    if (sql.startsWith('SELECT page_url, query, SUM(clicks) AS clicks')) {
      const [project, start, end, user, ...likes] = p;
      const rows = base.t.gsc.filter((r) => r.project_id === project && r.snapshot_date >= start && r.snapshot_date <= end && String(r.user_id) === String(user) && likes.some((l) => likeMatch(r.page_url, l)));
      const groups = new Map();
      for (const r of rows) {
        const k = `${r.page_url}\u0000${r.query}`;
        const g = groups.get(k) || { page_url: r.page_url, query: r.query, clicks: 0, impressions: 0, pos_weighted: 0 };
        g.clicks += r.clicks; g.impressions += r.impressions; g.pos_weighted += r.position * r.impressions;
        groups.set(k, g);
      }
      return [...groups.values()].map((g) => ({ ...g, pos_weighted: String(g.pos_weighted) }));
    }
    if (sql.startsWith('INSERT INTO studio_article_performance')) {
      const [article_id, period_start, period_end, clicks, impressions, ctr, position, queries, synced_at] = p;
      const row = { article_id, period_start, period_end, clicks, impressions, ctr, position, queries, synced_at };
      const i = base.t.perf.findIndex((r) => r.article_id === article_id && r.period_start === period_start && r.period_end === period_end);
      if (i >= 0) base.t.perf[i] = { id: base.t.perf[i].id, ...row }; else base.t.perf.push({ id: ++seq, ...row });
      return { affectedRows: 1 };
    }
    if (sql.startsWith('SELECT period_start, period_end, clicks, impressions, ctr, position, queries, synced_at FROM studio_article_performance WHERE article_id = ?')) {
      return base.t.perf.filter((r) => r.article_id === p[0]).map((r) => ({ ...r }));
    }
    if (sql.startsWith('SELECT article_id, period_start, period_end, clicks, impressions, ctr, position, synced_at FROM studio_article_performance WHERE article_id IN')) {
      return base.t.perf.filter((r) => p.includes(r.article_id)).map((r) => ({ ...r }));
    }
    if (sql.startsWith("SELECT id, article_id, cms, status, cms_post_id, remote_url, created_at FROM studio_publications WHERE user_id = ? AND project_id = ? AND status = 'published'")) {
      return base.t.pubs.filter((r) => String(r.user_id) === String(p[0]) && r.project_id === p[1] && r.status === 'published').map((r) => ({ ...r }));
    }
    if (sql.startsWith("SELECT id FROM studio_jobs WHERE user_id = ? AND project_id = ? AND job_type = 'studio.performance'")) {
      return base.t.jobs.find((j) => String(j.user_id) === String(p[0]) && j.project_id === p[1] && j.job_type === 'studio.performance' && ['pending', 'running'].includes(j.status) && j.article_id == null && Number(j.id) !== Number(p[2])) || null;
    }
    return base[kind](raw, p);
  };
  const db = { query: (s, p) => run('query', s, p), queryOne: (s, p) => run('queryOne', s, p), insert: (s, p) => run('insert', s, p), update: (s, p) => run('update', s, p) };
  Object.defineProperty(db, 't', { get: () => base.t });
  return db;
}
