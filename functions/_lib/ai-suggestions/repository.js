import { STATUSES } from './schema.js';

// mysql2 may return JSON columns as objects or strings.
const parseJson = (v) => (typeof v === 'string' ? JSON.parse(v) : v);

// Lenient parse: unparseable or non-object values count as "no data".
function parseObject(v) {
  let x = v;
  if (typeof x === 'string') {
    if (!x.trim()) return null;
    try { x = JSON.parse(x); } catch { return null; }
  }
  if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
  return Object.keys(x).length ? x : null;
}

// Mirrors functions/api/projects.js loadToolResult: speed reads
// project_data.speed first, then tool_results, then legacy project_data[toolKey].
// Tool keys map 1:1 to project_data keys there (getToolResultPaths).
export async function getToolResult(db, userId, projectId, toolKey) {
  const uid = String(userId); // user_projects.user_id may be VARCHAR
  if (toolKey === 'speed') {
    const row = await db.queryOne(
      'SELECT project_data, full_url, updated_at FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1',
      [uid, projectId],
    );
    const result = parseObject(parseObject(row?.project_data)?.speed);
    if (result) return { result, updatedAt: row.updated_at || null };
  }

  const stored = await db.queryOne(
    'SELECT result, updated_at FROM tool_results WHERE user_id = ? AND project_id = ? AND tool_key = ? LIMIT 1',
    [userId, projectId, toolKey],
  );
  const storedResult = parseObject(stored?.result);
  if (storedResult) return { result: storedResult, updatedAt: stored.updated_at };

  const row = await db.queryOne(
    'SELECT project_data, updated_at FROM user_projects WHERE user_id = ? AND project_id = ? AND owner_uid = ? LIMIT 1',
    [uid, projectId, uid],
  );
  const legacy = parseObject(parseObject(row?.project_data)?.[toolKey]);
  if (legacy) return { result: legacy, updatedAt: row.updated_at || null };
  return null;
}

export async function getLatestAnalysis(db, userId, projectId, moduleId) {
  const row = await db.queryOne(
    'SELECT id, data_fingerprint, response_json, model, created_at FROM ai_analyses ' +
    'WHERE user_id = ? AND project_id = ? AND module = ? ORDER BY created_at DESC, id DESC LIMIT 1',
    [userId, projectId, moduleId],
  );
  if (!row) return null;
  return {
    id: row.id,
    fingerprint: row.data_fingerprint,
    response: parseJson(row.response_json),
    model: row.model,
    createdAt: row.created_at,
  };
}

export async function saveAnalysis(db, { userId, projectId, category, moduleId, fingerprint, response, model }) {
  const result = await db.insert(
    'INSERT INTO ai_analyses (user_id, project_id, category, module, data_fingerprint, response_json, model) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?)',
    [userId, projectId, category, moduleId, fingerprint, JSON.stringify(response), model],
  );
  return result.insertId;
}

export async function listHistory(db, userId, projectId, moduleId, limit = 10) {
  const n = Math.max(1, Math.min(100, Math.trunc(Number(limit)) || 10));
  const rows = await db.query(
    'SELECT id, created_at FROM ai_analyses WHERE user_id = ? AND project_id = ? AND module = ? ' +
    `ORDER BY created_at DESC, id DESC LIMIT ${n}`,
    [userId, projectId, moduleId],
  );
  return rows.map((r) => ({ id: r.id, createdAt: r.created_at }));
}

export async function getStatuses(db, userId, analysisId) {
  const rows = await db.query(
    'SELECT recommendation_id, status FROM ai_recommendation_status WHERE user_id = ? AND analysis_id = ?',
    [userId, analysisId],
  );
  const out = {};
  for (const r of rows) out[r.recommendation_id] = r.status;
  return out;
}

export async function setStatus(db, { userId, analysisId, recommendationId, status }) {
  if (!STATUSES.includes(status)) throw new Error(`Invalid status: ${status}`);
  const owned = await db.queryOne('SELECT id FROM ai_analyses WHERE id = ? AND user_id = ? LIMIT 1', [analysisId, userId]);
  if (!owned) return false;
  await db.insert(
    'INSERT INTO ai_recommendation_status (user_id, analysis_id, recommendation_id, status) VALUES (?, ?, ?, ?) ' +
    'ON DUPLICATE KEY UPDATE status = VALUES(status)',
    [userId, analysisId, recommendationId, status],
  );
  return true;
}
