// Fake db for publishing tests: the shared article fake plus studio_publications and studio_cms_connections.
import { createArticleDb } from './studio-article-db.js';

export function createPublishDb() {
  const base = createArticleDb();
  base.t.pubs = [];
  base.t.cms = [];
  let seq = 0;
  let cmsSeq = 0;
  const norm = (s) => String(s).replace(/\s+/g, ' ').trim();
  const run = async (kind, raw, p = []) => {
    const sql = norm(raw);
    let m;
    if (sql.startsWith('SELECT * FROM studio_publications WHERE article_id = ?')) {
      const rows = base.t.pubs.filter((r) => r.article_id === p[0] && String(r.user_id) === String(p[1]) && r.project_id === p[2]).map((r) => ({ ...r }));
      return rows;
    }
    if (sql.startsWith('SELECT * FROM studio_publications WHERE id = ?')) {
      const r = base.t.pubs.find((x) => Number(x.id) === Number(p[0]) && String(x.user_id) === String(p[1]) && x.project_id === p[2]);
      return r ? { ...r } : null;
    }
    if (sql.startsWith('INSERT INTO studio_publications')) {
      const [article_id, user_id, project_id, connection_id, action, attempt, created_at] = p;
      const row = { id: ++seq, article_id, user_id, project_id, connection_id, cms: 'wordpress', action, status: 'pending', cms_post_id: null, remote_url: null, cms_response: null, error_json: null, attempt, created_at };
      base.t.pubs.push(row);
      return { insertId: row.id };
    }
    if (sql.startsWith("UPDATE studio_publications SET status = 'error', error_json = ? WHERE id = ?")) {
      const r = base.t.pubs.find((x) => Number(x.id) === Number(p[1]) && (!sql.includes("status = 'pending'") || x.status === 'pending'));
      if (r) { r.status = 'error'; r.error_json = p[0]; }
      return { affectedRows: r ? 1 : 0 };
    }
    if (sql.startsWith('UPDATE studio_publications SET status = ?, cms_post_id')) {
      const r = base.t.pubs.find((x) => Number(x.id) === Number(p[5]));
      if (r) Object.assign(r, { status: p[0], cms_post_id: p[1], remote_url: p[2], cms_response: p[3], error_json: p[4] });
      return { affectedRows: r ? 1 : 0 };
    }
    if (sql.startsWith('SELECT * FROM studio_cms_connections WHERE user_id = ?')) {
      const r = base.t.cms.find((x) => String(x.user_id) === String(p[0]) && x.project_id === p[1]);
      return r ? { ...r } : null;
    }
    if (sql.startsWith('INSERT INTO studio_cms_connections')) {
      const [user_id, project_id, site_url, credentials, updated_at] = p;
      const i = base.t.cms.findIndex((x) => String(x.user_id) === String(user_id) && x.project_id === project_id);
      const row = { id: i >= 0 ? base.t.cms[i].id : ++cmsSeq, user_id, project_id, cms: 'wordpress', site_url, credentials, status: 'active', last_error: null, updated_at };
      if (i >= 0) base.t.cms[i] = row; else base.t.cms.push(row);
      return { insertId: row.id };
    }
    if ((m = sql.match(/^UPDATE studio_cms_connections SET status = '(\w+)', last_error = (NULL|\?), updated_at = \? WHERE/))) {
      const hasErr = m[2] === '?';
      const r = base.t.cms.find((x) => String(x.user_id) === String(p[hasErr ? 2 : 1]) && x.project_id === p[hasErr ? 3 : 2]);
      if (r) { r.status = m[1]; r.last_error = hasErr ? p[0] : null; r.updated_at = p[hasErr ? 1 : 0]; }
      return { affectedRows: r ? 1 : 0 };
    }
    if (sql.startsWith('DELETE FROM studio_cms_connections')) {
      const n = base.t.cms.length;
      base.t.cms = base.t.cms.filter((x) => !(String(x.user_id) === String(p[0]) && x.project_id === p[1]));
      return { affectedRows: n - base.t.cms.length };
    }
    return base[kind](raw, p);
  };
  const db = { query: (s, p) => run('query', s, p), queryOne: (s, p) => run('queryOne', s, p), insert: (s, p) => run('insert', s, p), update: (s, p) => run('update', s, p) };
  Object.defineProperty(db, 't', { get: () => base.t });
  return db;
}
