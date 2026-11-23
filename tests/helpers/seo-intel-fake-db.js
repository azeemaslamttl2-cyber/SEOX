// Minimal in-memory DB that understands exactly the SQL seo-intel-store issues.
export function fakeDb() {
  const t = { sessions: [], analyses: [], ngrams: [], entities: [] };
  let id = 0;
  const matchBy = (sql) => (sql.includes('FROM seo_research_sessions') ? 'sessions' : sql.includes('FROM seo_nlp_analysis') ? 'analyses' : null);
  return {
    t,
    async insert(sql, p) {
      if (sql.startsWith('INSERT INTO seo_research_sessions')) { t.sessions.push({ id: ++id, user_id: p[0], project_id: p[1], topic_id: p[2], target_keyword: p[4], status: 'running' }); return { insertId: id }; }
      if (sql.startsWith('INSERT INTO seo_nlp_analysis')) {
        const dupe = t.analyses.some((a) => a.session_id === p[0] && a.source_type === p[3] && a.content_hash === p[5]);
        if (dupe) throw Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' });
        t.analyses.push({ id: ++id, session_id: p[0], user_id: p[1], project_id: p[2], source_type: p[3], source_ref: p[4], content_hash: p[5], status: 'running', results: null }); return { insertId: id };
      }
      if (sql.startsWith('INSERT INTO seo_ngrams')) { for (let i = 0; i < p.length; i += 9) t.ngrams.push({ session_id: p[i], analysis_id: p[i + 1], ngram_type: p[i + 2], phrase: p[i + 4] }); return {}; }
      if (sql.startsWith('INSERT INTO seo_entities')) { for (let i = 0; i < p.length; i += 8) t.entities.push({ session_id: p[i], analysis_id: p[i + 1], entity_text: p[i + 2] }); return {}; }
      throw new Error(`fake: ${sql}`);
    },
    async update(sql, p) {
      if (sql.startsWith('DELETE FROM seo_ngrams')) { t.ngrams = t.ngrams.filter((r) => r.analysis_id !== p[0]); return {}; }
      if (sql.startsWith('DELETE FROM seo_entities')) { t.entities = t.entities.filter((r) => r.analysis_id !== p[0]); return {}; }
      if (sql.includes("status = 'running', error = NULL")) { t.analyses.find((a) => a.id === p[0]).status = 'running'; return {}; }
      if (sql.includes("status = 'completed', results")) { Object.assign(t.analyses.find((a) => a.id === p[p.length - 1]), { status: 'completed', results: p[0] }); return {}; }
      if (sql.includes("status = 'failed'")) { Object.assign(t.analyses.find((a) => a.id === p[1]), { status: 'failed', error: p[0] }); return {}; }
      if (sql.startsWith('UPDATE seo_research_sessions')) { Object.assign(t.sessions.find((s) => s.id === p[3]), { status: p[0] }); return {}; }
      throw new Error(`fake: ${sql}`);
    },
    async query(sql, p) {
      if (sql.includes('SELECT status FROM seo_nlp_analysis')) return t.analyses.filter((a) => a.session_id === p[0]);
      if (sql.includes('SELECT id, source_type, source_ref, results FROM seo_nlp_analysis')) return t.analyses.filter((a) => a.session_id === p[0] && a.user_id === p[1] && a.project_id === p[2] && a.status === 'completed');
      return [];
    },
    async queryOne(sql, p) {
      if (sql.includes('FROM seo_research_sessions') && sql.includes('topic_id = ?')) { const r = t.sessions.filter((x) => x.user_id === p[0] && x.project_id === p[1] && x.topic_id === p[2]); return r[r.length - 1] || null; }
      if (matchBy(sql) === 'sessions') return t.sessions.find((s) => s.id === p[0] && s.user_id === p[1] && s.project_id === p[2]) || null;
      if (matchBy(sql) === 'analyses') return t.analyses.find((a) => a.session_id === p[0] && a.source_type === p[1] && a.content_hash === p[2]) || null;
      return null;
    },
  };
}
