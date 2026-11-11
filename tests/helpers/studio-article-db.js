// Fake db for the Studio article pipeline (studio_articles / studio_article_versions on top of the shared fake).
// Generic over the column lists the article, optimise and validate modules issue.
import { createFakeStudioDb } from './studio-fake-db.js';

export function createArticleDb() {
  const base = createFakeStudioDb();
  base.t.articles = []; base.t.versions = [];
  const norm = (s) => String(s).replace(/\s+/g, ' ').trim();
  const dup = () => Object.assign(new Error('Duplicate entry'), { code: 'ER_DUP_ENTRY', errno: 1062 });
  const run = async (kind, raw, p = []) => {
    const sql = norm(raw);
    let m;
    const A = base.t.articles; const V = base.t.versions;
    if (sql.startsWith('SELECT * FROM studio_articles WHERE topic_id = ? AND user_id')) {
      const rows = A.filter((a) => String(a.topic_id) === String(p[0]) && String(a.user_id) === String(p[1]) && a.project_id === p[2]).map((a) => ({ ...a }));
      return kind === 'queryOne' ? rows[0] || null : rows;
    }
    if (sql.startsWith('SELECT * FROM studio_articles WHERE id = ? AND user_id')) return A.filter((a) => a.id === p[0] && String(a.user_id) === String(p[1]) && a.project_id === p[2]).map((a) => ({ ...a }))[0] || null;
    if (sql.startsWith('SELECT * FROM studio_articles WHERE user_id = ? AND project_id = ?')) return A.filter((a) => String(a.user_id) === String(p[0]) && a.project_id === p[1]).map((a) => ({ ...a }));
    if ((m = sql.match(/^INSERT INTO studio_articles \(([^)]+)\) VALUES/))) {
      const cols = m[1].split(',').map((c) => c.trim());
      const row = Object.fromEntries(cols.map((c, i) => [c, p[i]]));
      if (A.some((a) => String(a.topic_id) === String(row.topic_id))) throw dup();
      A.push({ current_version_id: null, score: null, score_json: null, validation: null, internal_links: null, last_error: null, ...row });
      return { affectedRows: 1 };
    }
    if ((m = sql.match(/^SELECT ([\w, ]+) FROM studio_articles WHERE user_id = \? AND project_id = \?$/))) {
      const cols = m[1].split(',').map((c) => c.trim());
      return A.filter((a) => String(a.user_id) === String(p[0]) && a.project_id === p[1]).map((a) => Object.fromEntries(cols.map((c) => [c, a[c] ?? null])));
    }
    if ((m = sql.match(/^SELECT ([\w, ]+) FROM studio_articles WHERE id IN \(([?, ]+)\) AND user_id = \? AND project_id = \?$/))) {
      const cols = m[1].split(',').map((c) => c.trim());
      const n = m[2].split(',').length;
      return A.filter((a) => p.slice(0, n).includes(a.id) && String(a.user_id) === String(p[n]) && a.project_id === p[n + 1]).map((a) => Object.fromEntries(cols.map((c) => [c, a[c] ?? null])));
    }
    if ((m = sql.match(/^UPDATE studio_articles SET (.+) WHERE id = \? AND user_id = \? AND project_id = \?( AND status = \?)?$/))) {
      const cols = m[1].split(',').map((c) => c.trim().replace(/ = \?$/, ''));
      const a = A.find((x) => x.id === p[cols.length] && String(x.user_id) === String(p[cols.length + 1]) && x.project_id === p[cols.length + 2] && (!m[2] || x.status === p[cols.length + 3]));
      cols.forEach((c, i) => { if (a) a[c] = p[i]; });
      return { affectedRows: a ? 1 : 0 };
    }
    if ((m = sql.match(/^SELECT ([\w, ]+) FROM studio_article_versions WHERE article_id = \?$/))) {
      const cols = m[1].split(',').map((c) => c.trim());
      return V.filter((v) => v.article_id === p[0]).map((v) => Object.fromEntries(cols.map((c) => [c, v[c] ?? null])));
    }
    if ((m = sql.match(/^SELECT ([\w, *]+) FROM studio_article_versions WHERE id = \? AND article_id = \? LIMIT 1$/))) {
      const v = V.find((x) => Number(x.id) === Number(p[0]) && x.article_id === p[1]);
      return v ? { ...v } : null;
    }
    if (sql.startsWith('SELECT * FROM studio_article_versions WHERE article_id = ?')) return V.filter((v) => v.article_id === p[0]).map((v) => ({ ...v }));
    if (sql.startsWith('SELECT MAX(version) AS v FROM studio_article_versions')) { const vs = V.filter((v) => v.article_id === p[0]).map((v) => v.version); return { v: vs.length ? Math.max(...vs) : null }; }
    if ((m = sql.match(/^INSERT INTO studio_article_versions \(([^)]+)\) VALUES/))) {
      const cols = m[1].split(',').map((c) => c.trim());
      const row = { id: Math.max(0, ...V.map((x) => x.id)) + 1, source: 'generated', content_html: null, meta: null, score: null, score_json: null, change_summary: null, tokens_in: 0, tokens_out: 0, ...Object.fromEntries(cols.map((c, i) => [c, p[i]])) };
      if (V.some((v) => v.article_id === row.article_id && v.version === row.version)) throw dup();
      V.push(row);
      return { insertId: row.id };
    }
    if ((m = sql.match(/^UPDATE studio_article_versions SET (.+) WHERE id = \? AND article_id = \?$/))) {
      const cols = m[1].split(',').map((c) => c.trim().replace(/ = \?$/, ''));
      const v = V.find((x) => x.id === p[cols.length] && x.article_id === p[cols.length + 1]);
      cols.forEach((c, i) => { if (v) v[c] = p[i]; });
      return { affectedRows: v ? 1 : 0 };
    }
    return base[kind](raw, p);
  };
  return { t: base.t, query: (s, p) => run('query', s, p), queryOne: (s, p) => run('queryOne', s, p), insert: (s, p) => run('insert', s, p), update: (s, p) => run('update', s, p) };
}
