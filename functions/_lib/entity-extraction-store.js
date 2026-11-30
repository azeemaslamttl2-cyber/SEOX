// One row per user + website + source (URL, or a hash of pasted text). Additive table, created on first use.
// Never ORDER BY or SELECT the large columns in lists (prod sort buffer is 256K).
import * as mysql from './mysql.js';
import { fromSqlUtc, toSqlUtc } from './sync-store.js';

export const ENTITY_EXTRACTIONS_SQL = `
  CREATE TABLE IF NOT EXISTS entity_extractions (
    id BIGINT NOT NULL AUTO_INCREMENT,
    user_id BIGINT UNSIGNED NOT NULL,
    project_id VARCHAR(255) COLLATE utf8mb4_general_ci NOT NULL,
    source_key CHAR(40) NOT NULL,
    source_url VARCHAR(2000) NOT NULL DEFAULT '',
    canonical_url VARCHAR(2000) NOT NULL DEFAULT '',
    page_title VARCHAR(500) NOT NULL DEFAULT '',
    meta_description TEXT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'completed',
    engine VARCHAR(64) NOT NULL DEFAULT '',
    model VARCHAR(255) NOT NULL DEFAULT '',
    entity_count INT NOT NULL DEFAULT 0,
    extracted_form LONGTEXT NULL,
    user_form LONGTEXT NULL,
    entities LONGTEXT NULL,
    page_data LONGTEXT NULL,
    created_at DATETIME NOT NULL,
    updated_at DATETIME NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_entity_extraction (user_id, project_id, source_key),
    KEY idx_entity_extraction_list (user_id, project_id, updated_at, id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`;

const LIST_COLUMNS = 'id, project_id, source_url, canonical_url, page_title, status, engine, entity_count, created_at, updated_at';
const json = (value, fallback) => {
  try {
    return value == null || value === '' ? fallback : JSON.parse(value);
  } catch {
    return fallback;
  }
};
const iso = (value) => fromSqlUtc(value)?.toISOString() ?? null;

const summary = (row) => ({
  id: Number(row.id),
  projectId: row.project_id,
  sourceUrl: row.source_url,
  canonicalUrl: row.canonical_url,
  pageTitle: row.page_title,
  status: row.status,
  engine: row.engine,
  entityCount: Number(row.entity_count),
  createdAt: iso(row.created_at),
  updatedAt: iso(row.updated_at),
});
const full = (row) => row && ({
  ...summary(row),
  userId: row.user_id,
  sourceKey: row.source_key,
  metaDescription: row.meta_description || '',
  model: row.model,
  extractedForm: json(row.extracted_form, {}),
  userForm: json(row.user_form, {}),
  entities: json(row.entities, []),
  pageData: json(row.page_data, {}),
});

export function createEntityExtractionStore(db = mysql) {
  let schema = null;
  const ready = () => {
    if (!schema) {
      schema = Promise.resolve(db.query(ENTITY_EXTRACTIONS_SQL));
      schema.catch(() => { schema = null; });
    }
    return schema;
  };
  const one = async (where, params) => {
    await ready();
    return full(await db.queryOne(`SELECT * FROM entity_extractions WHERE ${where} LIMIT 1`, params));
  };

  return {
    findByKey: (userId, projectId, key) => one('user_id = ? AND project_id = ? AND source_key = ?', [userId, projectId, key]),
    get: (userId, projectId, id) => one('user_id = ? AND project_id = ? AND id = ?', [userId, projectId, Number(id) || 0]),

    async save(record) {
      await ready();
      const now = toSqlUtc(new Date());
      await db.query(
        `INSERT INTO entity_extractions (user_id, project_id, source_key, source_url, canonical_url, page_title, meta_description,
           status, engine, model, entity_count, extracted_form, user_form, entities, page_data, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE source_url = VALUES(source_url), canonical_url = VALUES(canonical_url), page_title = VALUES(page_title),
           meta_description = VALUES(meta_description), status = VALUES(status), engine = VALUES(engine), model = VALUES(model),
           entity_count = VALUES(entity_count), extracted_form = VALUES(extracted_form), user_form = VALUES(user_form),
           entities = VALUES(entities), page_data = VALUES(page_data), updated_at = VALUES(updated_at)`,
        [record.userId, record.projectId, record.sourceKey, record.sourceUrl.slice(0, 2000), record.canonicalUrl.slice(0, 2000),
          record.pageTitle.slice(0, 500), record.metaDescription, record.status, record.engine, record.model.slice(0, 255),
          record.entityCount, JSON.stringify(record.extractedForm), JSON.stringify(record.userForm), JSON.stringify(record.entities),
          JSON.stringify(record.pageData), now, now],
      );
      return this.findByKey(record.userId, record.projectId, record.sourceKey);
    },

    async list(userId, projectId, { page = 1, pageSize = 10 } = {}) {
      await ready();
      const offset = (page - 1) * pageSize;
      const rows = await db.query(
        `SELECT ${LIST_COLUMNS} FROM entity_extractions WHERE user_id = ? AND project_id = ?
         ORDER BY updated_at DESC, id DESC LIMIT ${Number(pageSize)} OFFSET ${Number(offset)}`,
        [userId, projectId],
      );
      const count = await db.queryOne('SELECT COUNT(*) AS total FROM entity_extractions WHERE user_id = ? AND project_id = ?', [userId, projectId]);
      return { items: (rows || []).map(summary), total: Number(count?.total) || 0 };
    },

    async remove(userId, projectId, id) {
      await ready();
      const result = await db.query('DELETE FROM entity_extractions WHERE user_id = ? AND project_id = ? AND id = ?', [userId, projectId, Number(id) || 0]);
      return Boolean(result?.affectedRows);
    },
  };
}

export const entityExtractionStore = createEntityExtractionStore();
