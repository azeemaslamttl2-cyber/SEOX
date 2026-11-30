// In-memory simulation of the studio_* tables, dispatching on the exact SQL the Studio job/workflow
// modules issue. Enforces the unique keys (idempotency_key, active_key, run/stage/topic_key).
export function createFakeStudioDb({ projects = [[1, 'p1']] } = {}) {
  const t = { jobs: [], runs: [], stages: [], logs: [], snapshots: [], profiles: [], kwctx: [], topics: [], research: [], semantic: [], kwAnalysis: [], compAnalysis: [], compPages: [], prompts: [], articles: [], publications: [], kwSources: [], topicKeywords: [] };
  let seq = { jobs: 0, runs: 0, stages: 0, logs: 0, topics: 0 };
  const owned = new Set(projects.map(([u, p]) => `${u}:${p}`));
  const dup = () => Object.assign(new Error('Duplicate entry'), { code: 'ER_DUP_ENTRY', errno: 1062 });
  const norm = (s) => String(s).replace(/\s+/g, ' ').trim();
  const sameStage = (s, [runId, stage, key]) => String(s.run_id) === String(runId) && s.stage === stage && s.topic_key === Number(key);


  // ---------- studio_topics (+ read-only derived-status tables), generic over the SQL shapes topics code uses ----------
  const TOPIC_COLS = ['id', 'user_id', 'project_id', 'parent_id', 'kind', 'name', 'slug', 'description', 'primary_keyword', 'secondary_keywords', 'related_queries', 'intent', 'audience', 'business_relevance', 'opportunity', 'coverage', 'content_type', 'priority', 'recommended_action', 'approval', 'dedupe_key', 'planned_date', 'created_at', 'updated_at'];
  const matchWhere = (row, whereSql, params) => {
    let i = 0;
    return whereSql.split(' AND ').every((cond) => {
      const m = cond.trim().match(/^(\w+)( = \?| IN \(([?, ]+)\))$/);
      if (!m) throw new Error(`fake db: bad where ${cond}`);
      if (m[3] === undefined) return String(row[m[1]]) === String(params[i++]);
      const n = m[3].split(',').length;
      const vals = params.slice(i, i + n).map(String); i += n;
      return vals.includes(String(row[m[1]]));
    });
  };
  function topicsRun(kind, sql, p) {
    let m;
    if (kind === 'insert' && (m = sql.match(/^INSERT INTO studio_topics \(([^)]+)\) VALUES/))) {
      const cols = m[1].split(',').map((c) => c.trim());
      const row = Object.fromEntries(TOPIC_COLS.map((c) => [c, null]));
      cols.forEach((c, i) => { row[c] = p[i]; });
      if (t.topics.some((x) => String(x.user_id) === String(row.user_id) && x.project_id === row.project_id && x.dedupe_key === row.dedupe_key)) throw dup();
      row.id = ++seq.topics;
      t.topics.push(row);
      return { insertId: row.id, affectedRows: 1 };
    }
    if (kind === 'update' && (m = sql.match(/^UPDATE studio_topics SET (.+?) WHERE (.+)$/))) {
      const sets = m[1].split(',').map((x) => x.trim().replace(/ = \?$/, ''));
      const where = p.slice(sets.length);
      const rows = t.topics.filter((r) => matchWhere(r, m[2], where));
      rows.forEach((r) => sets.forEach((c, i) => { r[c] = p[i]; }));
      return { affectedRows: rows.length };
    }
    if ((kind === 'query' || kind === 'queryOne') && (m = sql.match(/^SELECT \* FROM studio_topics WHERE (.+?)( LIMIT 1)?$/))) {
      const rows = t.topics.filter((r) => matchWhere(r, m[1], p)).map((r) => ({ ...r }));
      return kind === 'queryOne' ? rows[0] || null : rows;
    }
    // competitor pages + topic research (upserts on the unique keys)
    if (kind === 'insert' && sql.startsWith('INSERT INTO studio_competitor_pages')) {
      const cols = ['user_id', 'project_id', 'topic_id', 'domain', 'url', 'url_hash', 'title', 'meta_description', 'headings', 'content_text', 'word_count', 'faqs', 'serp_rank', 'source', 'researched_at', 'status', 'error'];
      const row = Object.fromEntries(cols.map((c, i) => [c, p[i]]));
      const i = t.compPages.findIndex((x) => String(x.topic_id) === String(row.topic_id) && x.url_hash === row.url_hash);
      if (i >= 0) t.compPages[i] = { ...row, id: t.compPages[i].id }; else t.compPages.push({ ...row, id: t.compPages.length + 1 });
      return { affectedRows: 1 };
    }
    if (kind === 'query' && sql.startsWith('SELECT * FROM studio_competitor_pages WHERE topic_id = ? AND user_id = ? AND project_id = ?')) {
      return t.compPages.filter((x) => String(x.topic_id) === String(p[0]) && String(x.user_id) === String(p[1]) && x.project_id === p[2]).map((x) => ({ ...x }));
    }
    if (kind === 'insert' && sql.startsWith('INSERT INTO studio_topic_research')) {
      const row = Object.fromEntries(['topic_id', 'serp', 'summary', 'gaps', 'status', 'error', 'researched_at'].map((c, i) => [c, p[i]]));
      const i = t.research.findIndex((x) => String(x.topic_id) === String(row.topic_id));
      if (i >= 0) t.research[i] = row; else t.research.push(row);
      return { affectedRows: 1 };
    }
    if (kind === 'queryOne' && sql.startsWith('SELECT * FROM studio_topic_research WHERE topic_id = ?')) {
      const r = t.research.find((x) => String(x.topic_id) === String(p[0]));
      return r ? { ...r } : null;
    }
    if (kind === 'insert' && sql.startsWith('INSERT INTO studio_semantic_results')) {
      const row = Object.fromEntries(['topic_id', 'tool', 'status', 'result', 'error', 'tool_version', 'analyzed_at'].map((c, i) => [c, p[i]]));
      const i = t.semantic.findIndex((x) => String(x.topic_id) === String(row.topic_id) && x.tool === row.tool);
      if (i >= 0) t.semantic[i] = row; else t.semantic.push(row);
      return { affectedRows: 1 };
    }
    if (kind === 'query' && sql.startsWith('SELECT * FROM studio_semantic_results WHERE topic_id = ?')) {
      return t.semantic.filter((x) => String(x.topic_id) === String(p[0])).map((x) => ({ ...x }));
    }
    // dataset tables: website-side per keyword+module, competitor-side per page+module (upsert on the unique keys)
    if (kind === 'insert' && sql.startsWith('INSERT INTO studio_keyword_analysis')) {
      const cols = ['user_id', 'project_id', 'topic_id', 'keyword', 'keyword_hash', 'source', 'landing_page_url', 'module', 'status', 'result', 'error', 'analyzed_at'];
      const row = Object.fromEntries(cols.map((c, i) => [c, p[i]]));
      const i = t.kwAnalysis.findIndex((x) => String(x.user_id) === String(row.user_id) && x.project_id === row.project_id && x.keyword_hash === row.keyword_hash && x.module === row.module);
      if (i >= 0) {
        // mirrors the real UPSERT: topic_id/keyword/source/landing page are kept; a non-done write never replaces a done row
        const prev = t.kwAnalysis[i];
        const keepDone = prev.status === 'done' && row.status !== 'done';
        t.kwAnalysis[i] = keepDone ? prev : { ...prev, status: row.status, result: row.result, error: row.error, analyzed_at: row.analyzed_at };
      } else t.kwAnalysis.push({ ...row, id: t.kwAnalysis.length + 1 });
      return { affectedRows: 1 };
    }
    if (kind === 'query' && sql.startsWith('SELECT * FROM studio_keyword_analysis WHERE user_id = ? AND project_id = ? AND keyword_hash IN (')) {
      const hashes = p.slice(2).map(String);
      return t.kwAnalysis.filter((x) => String(x.user_id) === String(p[0]) && x.project_id === p[1] && hashes.includes(String(x.keyword_hash))).map((x) => ({ ...x }));
    }
    if (kind === 'query' && sql.startsWith('SELECT * FROM studio_keyword_analysis WHERE user_id = ? AND project_id = ? AND topic_id = ?')) {
      return t.kwAnalysis.filter((x) => String(x.user_id) === String(p[0]) && x.project_id === p[1] && String(x.topic_id) === String(p[2])).map((x) => ({ ...x }));
    }
    if (kind === 'insert' && sql.startsWith('INSERT INTO studio_competitor_analysis')) {
      const cols = ['user_id', 'project_id', 'topic_id', 'keyword_hash', 'competitor_page_id', 'url', 'module', 'status', 'result', 'error', 'analyzed_at'];
      const row = Object.fromEntries(cols.map((c, i) => [c, p[i]]));
      const i = t.compAnalysis.findIndex((x) => String(x.competitor_page_id) === String(row.competitor_page_id) && x.module === row.module);
      if (i >= 0) t.compAnalysis[i] = { ...t.compAnalysis[i], ...row }; else t.compAnalysis.push({ ...row, id: t.compAnalysis.length + 1 });
      return { affectedRows: 1 };
    }
    if (kind === 'query' && sql.startsWith('SELECT * FROM studio_competitor_analysis WHERE user_id = ? AND project_id = ? AND topic_id = ?')) {
      return t.compAnalysis.filter((x) => String(x.user_id) === String(p[0]) && x.project_id === p[1] && String(x.topic_id) === String(p[2])).map((x) => ({ ...x }));
    }
    // studio_prompts (versioned) + the articles listing the prompts API joins in JS
    if (kind === 'queryOne' && sql.startsWith('SELECT MAX(version) AS v FROM studio_prompts WHERE')) {
      const vs = t.prompts.filter((r) => String(r.topic_id) === String(p[0]) && String(r.user_id) === String(p[1]) && r.project_id === p[2]).map((r) => Number(r.version));
      return { v: vs.length ? Math.max(...vs) : null };
    }
    if (kind === 'insert' && sql.startsWith('INSERT INTO studio_prompts')) {
      const cols = ['user_id', 'project_id', 'topic_id', 'version', 'prompt_text', 'structured', 'research_hash', 'status', 'approval_by', 'approved_at', 'created_at'];
      const row = Object.fromEntries(cols.map((c, i) => [c, p[i]]));
      if (t.prompts.some((r) => String(r.topic_id) === String(row.topic_id) && Number(r.version) === Number(row.version))) throw dup();
      row.id = (seq.prompts = (seq.prompts || 0) + 1);
      t.prompts.push(row);
      return { insertId: row.id, affectedRows: 1 };
    }
    if (kind === 'update' && sql.startsWith("UPDATE studio_prompts SET status = 'superseded'")) {
      const rows = t.prompts.filter((r) => String(r.topic_id) === String(p[0]) && String(r.user_id) === String(p[1]) && r.project_id === p[2] && Number(r.version) < Number(p[3]) && ['generated', 'approved'].includes(r.status));
      rows.forEach((r) => { r.status = 'superseded'; });
      return { affectedRows: rows.length };
    }
    if (kind === 'update' && sql.startsWith("UPDATE studio_prompts SET status = 'approved'")) {
      const rows = t.prompts.filter((r) => String(r.id) === String(p[2]) && String(r.user_id) === String(p[3]) && r.project_id === p[4] && r.status === 'generated');
      rows.forEach((r) => { r.status = 'approved'; r.approval_by = p[0]; r.approved_at = p[1]; });
      return { affectedRows: rows.length };
    }
    if ((kind === 'query' || kind === 'queryOne') && (m = sql.match(/^SELECT \* FROM studio_prompts WHERE (.+?)( LIMIT 1)?$/))) {
      const rows = t.prompts.filter((r) => matchWhere(r, m[1], p)).map((r) => ({ ...r }));
      return kind === 'queryOne' ? rows[0] || null : rows;
    }
    if (kind === 'query' && sql.startsWith('SELECT id, topic_id, prompt_id, status FROM studio_articles WHERE')) {
      return t.articles.filter((r) => String(r.user_id) === String(p[0]) && r.project_id === p[1]).map((r) => ({ ...r }));
    }
    // ---------- keyword collection: studio_keyword_sources (upsert on topic_id + source) / studio_topic_keywords ----------
    if (kind === 'queryOne' && sql === "SELECT id FROM studio_run_stages WHERE topic_id = ? AND stage = 'keyword_sources' LIMIT 1") {
      const s = t.stages.find((x) => String(x.topic_id) === String(p[0]) && x.stage === 'keyword_sources');
      return s ? { id: s.id } : null;
    }
    if (kind === 'queryOne' && sql === "SELECT id FROM studio_keyword_sources WHERE topic_id = ? AND source = 'finalized' LIMIT 1") {
      const r = t.kwSources.find((x) => String(x.topic_id) === String(p[0]) && x.source === 'finalized');
      return r ? { id: r.id } : null;
    }
    if (kind === 'insert' && sql.startsWith('INSERT INTO studio_keyword_sources')) {
      const cols = ['user_id', 'project_id', 'topic_id', 'source', 'seed', 'region', 'status', 'found', 'suggestions', 'error', 'fetched_at'];
      const row = Object.fromEntries(cols.map((c, i) => [c, p[i]]));
      const i = t.kwSources.findIndex((x) => String(x.topic_id) === String(row.topic_id) && x.source === row.source);
      if (i >= 0) t.kwSources[i] = { ...t.kwSources[i], seed: row.seed, region: row.region, status: row.status, found: row.found, suggestions: row.suggestions, error: row.error, fetched_at: row.fetched_at };
      else t.kwSources.push({ ...row, id: t.kwSources.length + 1 });
      return { affectedRows: 1 };
    }
    if (kind === 'query' && sql === 'SELECT * FROM studio_keyword_sources WHERE topic_id = ?') {
      return t.kwSources.filter((x) => String(x.topic_id) === String(p[0])).map((x) => ({ ...x }));
    }
    if (kind === 'update' && sql === 'DELETE FROM studio_topic_keywords WHERE topic_id = ?') {
      const before = t.topicKeywords.length;
      t.topicKeywords = t.topicKeywords.filter((x) => String(x.topic_id) !== String(p[0]));
      return { affectedRows: before - t.topicKeywords.length };
    }
    if (kind === 'insert' && sql.startsWith('INSERT INTO studio_topic_keywords')) {
      const cols = ['user_id', 'project_id', 'topic_id', 'keyword', 'keyword_key', 'primary_source', 'in_project', 'in_topic', 'in_ubersuggest', 'in_autocomplete', 'sources', 'created_at'];
      for (let i = 0; i < p.length; i += cols.length) {
        const row = Object.fromEntries(cols.map((c, j) => [c, p[i + j]]));
        if (t.topicKeywords.some((x) => String(x.topic_id) === String(row.topic_id) && x.keyword_key === row.keyword_key)) throw dup();
        t.topicKeywords.push({ ...row, id: t.topicKeywords.length + 1 });
      }
      return { affectedRows: p.length / cols.length };
    }
    if (kind === 'query' && sql.startsWith('SELECT keyword, primary_source, in_project, in_topic, in_ubersuggest, in_autocomplete FROM studio_topic_keywords WHERE topic_id = ?')) {
      const lim = Number((sql.match(/LIMIT (\d+)$/) || [])[1]) || 1000;
      return t.topicKeywords.filter((x) => String(x.topic_id) === String(p[0])).slice(0, lim).map((x) => ({ ...x }));
    }
    const derived = { studio_topic_research: 'research', studio_semantic_results: 'semantic', studio_prompts: 'prompts', studio_articles: 'articles', studio_publications: 'publications' };
    if (kind === 'query' && (m = sql.match(/^SELECT .+ FROM (studio_\w+) WHERE (topic_id|article_id) IN \(([?, ]+)\)/))) {
      const n = m[3].split(',').length;
      const ids = p.slice(0, n).map(String);
      return t[derived[m[1]]].filter((r) => ids.includes(String(r[m[2]]))).map((r) => ({ ...r }));
    }
    return undefined;
  }

  async function run(kind, rawSql, p = []) {
    const sql = norm(rawSql);
    const topicsResult = topicsRun(kind, sql, p);
    if (topicsResult !== undefined) return topicsResult;
    const has = (re) => re.test(sql);
    // ---------- INSERT ----------
    if (kind === 'insert') {
      if (has(/^INSERT INTO studio_jobs/)) {
        const [user_id, project_id, run_id, topic_id, article_id, job_type, payload, max_attempts, run_after, idempotency_key, created_at, updated_at] = p;
        if (t.jobs.some((j) => j.idempotency_key === idempotency_key)) throw dup();
        const row = { id: ++seq.jobs, user_id, project_id, run_id, topic_id, article_id, job_type, payload, status: 'pending', attempts: 0, max_attempts, run_after, lock_token: null, locked_at: null, last_error: null, idempotency_key, created_at, updated_at };
        t.jobs.push(row);
        return { insertId: row.id, affectedRows: 1 };
      }
      if (has(/^INSERT INTO studio_runs/)) {
        const [user_id, project_id, trigger_source, active_key, created_at] = p;
        if (active_key && t.runs.some((r) => r.active_key === active_key)) throw dup();
        const row = { id: ++seq.runs, user_id, project_id, status: 'queued', trigger_source, active_key, started_at: null, finished_at: null, last_error: null, created_at };
        t.runs.push(row);
        return { insertId: row.id, affectedRows: 1 };
      }
      if (has(/^INSERT INTO studio_run_stages/)) {
        const [run_id, stage, topic_id, topic_key] = p;
        if (!t.stages.some((s) => sameStage(s, [run_id, stage, topic_key]))) {
          t.stages.push({ id: ++seq.stages, run_id, stage, topic_id, topic_key, status: 'pending', attempts: 0, result_ref: null, error: null, started_at: null, finished_at: null });
        }
        return { affectedRows: 1 };
      }
      if (has(/^INSERT INTO studio_run_logs/)) {
        const [run_id, level, stage, message, created_at] = p;
        t.logs.push({ id: ++seq.logs, run_id, level, stage, message, created_at });
        return { insertId: seq.logs };
      }
    }
    if (kind === 'insert' && has(/^INSERT INTO studio_page_snapshots/)) {
      const [user_id, project_id, url_hash, url, title, h1, headings, text, fetched_at] = p;
      const row = { user_id, project_id, url_hash, url, title, h1, headings, text, fetched_at };
      const i = t.snapshots.findIndex((x) => String(x.user_id) === String(user_id) && x.project_id === project_id && x.url_hash === url_hash);
      if (i >= 0) t.snapshots[i] = row; else t.snapshots.push(row);
      return { affectedRows: 1 };
    }
    if (kind === 'insert' && has(/^INSERT INTO studio_business_profiles/)) {
      const [user_id, project_id, profile, source_hash, version, status, built_at] = p;
      const row = { user_id, project_id, profile, source_hash, version, status, built_at };
      const i = t.profiles.findIndex((x) => String(x.user_id) === String(user_id) && x.project_id === project_id);
      if (i >= 0) t.profiles[i] = row; else t.profiles.push(row);
      return { affectedRows: 1 };
    }
    if (kind === 'insert' && has(/^INSERT INTO studio_keyword_context/)) {
      const [user_id, project_id, context, source, built_at] = p;
      const row = { user_id, project_id, context, source, built_at };
      const i = t.kwctx.findIndex((x) => String(x.user_id) === String(user_id) && x.project_id === project_id);
      if (i >= 0) t.kwctx[i] = row; else t.kwctx.push(row);
      return { affectedRows: 1 };
    }
    // ---------- UPDATE ----------
    if (kind === 'update') {
      if (has(/^UPDATE studio_jobs SET status = 'running', locked_at/)) {
        const [ts, token, , now, limit] = p;
        const blocked = new Set(t.runs.filter((r) => ['paused', 'cancelled'].includes(r.status)).map((r) => r.id));
        const due = t.jobs.filter((j) => j.status === 'pending' && j.run_after <= now && (j.run_id == null || !blocked.has(j.run_id)))
          .sort((a, b) => (a.run_after < b.run_after ? -1 : a.run_after > b.run_after ? 1 : a.id - b.id)).slice(0, limit);
        for (const j of due) { j.status = 'running'; j.locked_at = ts; j.lock_token = token; j.attempts += 1; }
        return { affectedRows: due.length };
      }
      if (has(/^UPDATE studio_jobs SET status = \?, last_error/)) {
        const j = t.jobs.find((x) => x.id === p[3]); Object.assign(j, { status: p[0], last_error: p[1], lock_token: null, locked_at: null }); return { affectedRows: 1 };
      }
      if (has(/^UPDATE studio_jobs SET status = 'pending', run_after = \?/)) {
        const j = t.jobs.find((x) => x.id === p[3]); Object.assign(j, { status: 'pending', run_after: p[0], last_error: p[1], lock_token: null, locked_at: null }); return { affectedRows: 1 };
      }
      if (has(/^UPDATE studio_jobs SET status = 'dead'/)) {
        const j = t.jobs.find((x) => x.id === p[2]); Object.assign(j, { status: 'dead', last_error: p[0], lock_token: null, locked_at: null }); return { affectedRows: 1 };
      }
      if (has(/GREATEST\(attempts - 1, 0\)/)) {
        const j = t.jobs.find((x) => x.id === p[1] && x.status === 'running');
        if (j) Object.assign(j, { status: 'pending', attempts: Math.max(j.attempts - 1, 0), lock_token: null, locked_at: null });
        return { affectedRows: j ? 1 : 0 };
      }
      if (has(/locked_at < \? AND attempts < max_attempts/)) {
        const rows = t.jobs.filter((j) => j.status === 'running' && j.locked_at < p[1] && j.attempts < j.max_attempts);
        rows.forEach((j) => Object.assign(j, { status: 'pending', lock_token: null, locked_at: null }));
        return { affectedRows: rows.length };
      }
      if (has(/^UPDATE studio_jobs SET status = 'cancelled'/)) {
        const rows = t.jobs.filter((j) => j.run_id === p[1] && j.status === 'pending'); rows.forEach((j) => { j.status = 'cancelled'; });
        return { affectedRows: rows.length };
      }
      if (has(/^UPDATE studio_jobs SET attempts = 0, status = 'pending'/)) {
        const [ts, , ...rest] = p;
        const byKey = has(/WHERE idempotency_key = \?/);
        const states = byKey ? ['dead', 'failed'] : ['dead', 'failed', 'cancelled', 'done'];
        const rows = t.jobs.filter((j) => (byKey ? j.idempotency_key === rest[0] : rest.includes(j.id)) && states.includes(j.status));
        rows.forEach((j) => Object.assign(j, { status: 'pending', attempts: 0, run_after: ts, last_error: null, lock_token: null, locked_at: null }));
        return { affectedRows: rows.length };
      }
      if (has(/^UPDATE studio_jobs SET status = 'pending', attempts = 0/)) {
        const rows = t.jobs.filter((j) => j.idempotency_key === p[2] && ['dead', 'failed', 'cancelled', 'done'].includes(j.status));
        rows.forEach((j) => Object.assign(j, { status: 'pending', attempts: 0, run_after: p[0], last_error: null, lock_token: null, locked_at: null }));
        return { affectedRows: rows.length };
      }
      if (has(/^UPDATE studio_runs SET status = \?, active_key = \?/)) {
        const [status, active_key, finished_at, lastErr, started, id] = p;
        const r = t.runs.find((x) => x.id === id);
        if (r && !['paused', 'cancelled'].includes(r.status)) {
          Object.assign(r, { status, active_key, finished_at, last_error: lastErr || r.last_error, started_at: r.started_at || started });
          return { affectedRows: 1 };
        }
        return { affectedRows: 0 };
      }
      if (has(/^UPDATE studio_runs SET status = 'running', started_at/)) {
        const r = t.runs.find((x) => x.id === p[1]);
        if (r && ['queued', 'awaiting'].includes(r.status)) { r.status = 'running'; r.started_at = r.started_at || p[0]; }
        return { affectedRows: 1 };
      }
      if (has(/^UPDATE studio_runs SET last_error = \?, status = 'paused'/)) {
        const r = t.runs.find((x) => x.id === p[1]);
        if (r && ['queued', 'running', 'awaiting'].includes(r.status)) { r.status = 'paused'; r.last_error = p[0]; }
        return { affectedRows: 1 };
      }
      if (has(/^UPDATE studio_runs SET status = 'paused'/)) {
        const r = t.runs.find((x) => x.id === p[0]);
        if (r && ['queued', 'running', 'awaiting'].includes(r.status)) r.status = 'paused';
        return { affectedRows: 1 };
      }
      if (has(/^UPDATE studio_runs SET status = 'running'(, last_error = NULL)? WHERE id = \? AND status = 'paused'/)) {
        const r = t.runs.find((x) => x.id === p[0]); if (r?.status === 'paused') { r.status = 'running'; r.last_error = null; } return { affectedRows: 1 };
      }
      if (has(/^UPDATE studio_runs SET status = 'cancelled'/)) {
        const r = t.runs.find((x) => x.id === p[1]); Object.assign(r, { status: 'cancelled', active_key: null, finished_at: p[0] }); return { affectedRows: 1 };
      }
      if (has(/^UPDATE studio_runs SET status = 'queued', active_key = \?/)) {
        if (t.runs.some((r) => r.active_key === p[0] && r.id !== p[1])) throw dup();
        Object.assign(t.runs.find((x) => x.id === p[1]), { status: 'queued', active_key: p[0], finished_at: null }); return { affectedRows: 1 };
      }
      if (has(/^UPDATE studio_run_stages SET status = \?, error = \?, result_ref/)) {
        const [status, error, resultRef, inc, started, finished, runId, stage, key] = p;
        const s = t.stages.find((x) => sameStage(x, [runId, stage, key]));
        if (s) Object.assign(s, { status, error, result_ref: resultRef || s.result_ref, attempts: s.attempts + inc, started_at: s.started_at || started, finished_at: finished });
        return { affectedRows: s ? 1 : 0 };
      }
      if (has(/^UPDATE studio_run_stages SET status = 'cancelled'/)) {
        const rows = t.stages.filter((s) => s.run_id === p[1] && s.status === 'pending'); rows.forEach((s) => { s.status = 'cancelled'; });
        return { affectedRows: rows.length };
      }
      if (has(/^UPDATE studio_run_stages SET status = 'pending', error = NULL/)) {
        const s = t.stages.find((x) => sameStage(x, p)); if (s) Object.assign(s, { status: 'pending', error: null, finished_at: null }); return { affectedRows: 1 };
      }
    }
    // ---------- SELECT ----------
    if (kind === 'query' || kind === 'queryOne') {
      let rows = null;
      if (has(/^SELECT settings FROM studio_settings/)) rows = [];
      else if (has(/FROM studio_page_snapshots/)) rows = t.snapshots.filter((x) => String(x.user_id) === String(p[0]) && x.project_id === p[1]).map((x) => ({ ...x }));
      else if (has(/FROM studio_keyword_context/)) rows = t.kwctx.filter((x) => String(x.user_id) === String(p[0]) && x.project_id === p[1]).map((x) => ({ ...x }));
      else if (has(/FROM studio_business_profiles/)) rows = t.profiles.filter((x) => String(x.user_id) === String(p[0]) && x.project_id === p[1]).map((x) => ({ ...x }));
      else if (has(/FROM user_projects/)) rows = owned.has(`${p[0]}:${p[1]}`) ? [{ project_id: p[1] }] : [];
      else if (has(/^SELECT id, status FROM studio_jobs WHERE run_id = \? AND \(idempotency_key/)) rows = t.jobs.filter((j) => String(j.run_id) === String(p[0]) && (j.idempotency_key === p[1] || j.idempotency_key.startsWith(p[2].replace(/%$/, '')))).sort((x, y) => y.id - x.id).map((j) => ({ id: j.id, status: j.status }));
      else if (has(/^SELECT id, job_type FROM studio_jobs WHERE run_id = \? AND topic_id = \? AND status = 'done'/)) rows = t.jobs.filter((j) => String(j.run_id) === String(p[0]) && Number(j.topic_id) === Number(p[1]) && j.status === 'done' && j.last_error === 'skipped:rejected').map((j) => ({ id: j.id, job_type: j.job_type }));
      else if (has(/^SELECT id FROM studio_jobs WHERE idempotency_key/)) rows = t.jobs.filter((j) => j.idempotency_key === p[0]).map((j) => ({ id: j.id }));
      else if (has(/^SELECT \* FROM studio_jobs WHERE lock_token/)) rows = t.jobs.filter((j) => j.lock_token === p[0] && j.status === 'running').map((j) => ({ ...j }));
      else if (has(/^SELECT \* FROM studio_jobs WHERE status = 'running' AND locked_at/)) rows = t.jobs.filter((j) => j.status === 'running' && j.locked_at < p[0] && j.attempts >= j.max_attempts).map((j) => ({ ...j }));
      else if (has(/^SELECT \* FROM studio_jobs WHERE id/)) rows = t.jobs.filter((j) => j.id === p[0]).map((j) => ({ ...j }));
      else if (has(/^SELECT \* FROM studio_runs WHERE id = \? AND user_id/)) rows = t.runs.filter((r) => r.id === Number(p[0]) && String(r.user_id) === String(p[1]) && r.project_id === p[2]);
      else if (has(/^SELECT \* FROM studio_runs WHERE id = \? LIMIT 1/)) rows = t.runs.filter((r) => r.id === Number(p[0]));
      else if (has(/^SELECT status FROM studio_runs WHERE id/)) rows = t.runs.filter((r) => r.id === p[0]).map((r) => ({ status: r.status }));
      else if (has(/^SELECT \* FROM studio_runs WHERE active_key/)) rows = t.runs.filter((r) => r.active_key === p[0]);
      else if (has(/^SELECT \* FROM studio_runs WHERE user_id = \? AND project_id = \? ORDER BY id DESC/)) rows = t.runs.filter((r) => String(r.user_id) === String(p[0]) && r.project_id === p[1]).sort((a, b) => b.id - a.id);
      else if (has(/^SELECT status, COUNT\(\*\) AS total FROM studio_run_stages/)) {
        const m = new Map(); t.stages.filter((s) => s.run_id === p[0]).forEach((s) => m.set(s.status, (m.get(s.status) || 0) + 1));
        rows = [...m].map(([status, total]) => ({ status, total }));
      } else if (has(/^SELECT stage, error FROM studio_run_stages/)) rows = t.stages.filter((s) => s.run_id === p[0] && s.status === 'failed');
      else if (has(/^SELECT stage, topic_id FROM studio_run_stages/)) rows = t.stages.filter((s) => s.run_id === p[0] && s.status === 'pending');
      else if (has(/^SELECT \* FROM studio_run_stages WHERE run_id = \? AND stage/)) rows = t.stages.filter((s) => sameStage(s, p));
      else if (has(/^SELECT stage, topic_id, status, attempts/)) rows = t.stages.filter((s) => s.run_id === p[0]);
      else if (has(/^SELECT level, stage, message, created_at FROM studio_run_logs/)) rows = t.logs.filter((l) => l.run_id === p[0]).sort((a, b) => b.id - a.id).slice(0, 100);
      if (rows) return kind === 'queryOne' ? rows[0] || null : rows;
    }
    throw new Error(`fake db: unhandled ${kind}: ${sql}`);
  }

  return {
    t,
    query: (sql, p) => run('query', sql, p),
    queryOne: (sql, p) => run('queryOne', sql, p),
    insert: (sql, p) => run('insert', sql, p),
    update: (sql, p) => run('update', sql, p)
  };
}
