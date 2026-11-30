/**
 * Per-project keyword intelligence settings. Every function takes an optional
 * LAST `db` argument ({ query, queryOne, insert, update }) so tests can inject a fake.
 * Ownership is checked via user_projects with bound params (no column-to-column
 * string comparison, so the prod 0900_ai_ci collation of user_projects is irrelevant).
 */
import { defaultDb, ready, toSqlUtc } from './sync-store.js';
import { HIGHLY_RELEVANT_MIN } from './kw-relevance.js';

export const KW_DEFAULTS = Object.freeze({
  brandVariations: Object.freeze([]),
  lowHangingMinPosition: 4,
  lowHangingMaxPosition: 20,
  minImpressions: 50,
  lostMinPrevImpressions: 50,
  lostConfirmChecks: 2,
  declinePct: 50,
  visibleMinScore: 60,
  partialMinScore: 40,
  defaultLimit: 10,
  aiBatchesPerRun: 3,
  description: null
});

// patch key -> [column, min, max]
const INT_FIELDS = {
  lowHangingMinPosition: ['low_hanging_min_position', 1, 100],
  lowHangingMaxPosition: ['low_hanging_max_position', 1, 100],
  minImpressions: ['min_impressions', 0, 100000000],
  lostMinPrevImpressions: ['lost_min_prev_impressions', 0, 100000000],
  lostConfirmChecks: ['lost_confirm_checks', 1, 30],
  declinePct: ['decline_pct', 1, 100],
  visibleMinScore: ['visible_min_score', 0, 100],
  partialMinScore: ['partial_min_score', 0, 100],
  defaultLimit: ['default_limit', 5, 50],
  aiBatchesPerRun: ['ai_batches_per_run', 0, 20]
};

const MAX_BRANDS = 50;
const MAX_BRAND_LEN = 100;
const MAX_DESCRIPTION = 5000;

/** Pure validation of a (partial) settings patch. Returns { ok, errors } or { ok, value }. */
export function validateKwSettings(patch) {
  const errors = [];
  const out = {};
  if (patch == null || typeof patch !== 'object' || Array.isArray(patch)) {
    return { ok: false, errors: ['Settings must be an object'] };
  }
  for (const key of Object.keys(patch)) {
    const v = patch[key];
    if (INT_FIELDS[key]) {
      const [, min, max] = INT_FIELDS[key];
      if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
        errors.push(`${key} must be an integer between ${min} and ${max}`);
      } else out[key] = v;
    } else if (key === 'brandVariations') {
      if (!Array.isArray(v)) { errors.push('brandVariations must be an array'); continue; }
      if (v.length > MAX_BRANDS) { errors.push(`brandVariations allows at most ${MAX_BRANDS} entries`); continue; }
      const seen = new Set();
      const list = [];
      let bad = false;
      for (const raw of v) {
        if (typeof raw !== 'string') { bad = true; break; }
        const s = raw.trim();
        if (s.length > MAX_BRAND_LEN) { bad = true; break; }
        if (!s || seen.has(s.toLowerCase())) continue;
        seen.add(s.toLowerCase());
        list.push(s);
      }
      if (bad) errors.push(`brandVariations entries must be strings of at most ${MAX_BRAND_LEN} characters`);
      else out.brandVariations = list;
    } else if (key === 'description') {
      if (v == null) out.description = null;
      else if (typeof v !== 'string' || v.length > MAX_DESCRIPTION) errors.push(`description must be a string of at most ${MAX_DESCRIPTION} characters`);
      else out.description = v.trim() || null;
    } else {
      errors.push(`Unknown setting: ${key}`);
    }
  }
  if (!errors.length && out.lowHangingMinPosition != null && out.lowHangingMaxPosition != null
    && out.lowHangingMinPosition >= out.lowHangingMaxPosition) {
    errors.push('lowHangingMinPosition must be less than lowHangingMaxPosition');
  }
  return errors.length ? { ok: false, errors } : { ok: true, value: out };
}

// Order- and case-insensitive identity of a brand list (reorder or case-only edits are not changes).
const brandKey = (list) => JSON.stringify([...new Set((list || []).map((s) => String(s).trim().toLowerCase()))].sort());

function parseJsonArray(v) {
  if (Array.isArray(v)) return v.filter((x) => typeof x === 'string');
  if (v == null || v === '') return [];
  try {
    const p = JSON.parse(v);
    return Array.isArray(p) ? p.filter((x) => typeof x === 'string') : [];
  } catch { return []; }
}

function rowToSettings(row) {
  const out = { ...KW_DEFAULTS, brandVariations: parseJsonArray(row.brand_variations) };
  for (const [key, [col]] of Object.entries(INT_FIELDS)) {
    if (row[col] != null) out[key] = Number(row[col]);
  }
  out.description = row.description ?? null;
  return out;
}

const COLUMNS = ['brand_variations', ...Object.values(INT_FIELDS).map((f) => f[0]), 'description'].join(', ');

/** Saved settings merged over defaults; null when the user does not own the project. */
export async function getKwSettings(userId, projectId, db = defaultDb) {
  await ready(db);
  const row = await db.queryOne(
    `SELECT ${COLUMNS} FROM project_keyword_settings WHERE user_id = ? AND project_id = ? LIMIT 1`,
    [userId, projectId]
  );
  if (row) return rowToSettings(row);
  const owned = await db.queryOne(
    'SELECT project_id FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1',
    [userId, projectId]
  );
  if (!owned) return null;
  return { ...KW_DEFAULTS, brandVariations: [] };
}

/** Validate the patch, check ownership, merge over saved settings (cross-field check on the merge) and upsert. */
export async function saveKwSettings(userId, projectId, patch, db = defaultDb) {
  const v = validateKwSettings(patch);
  if (!v.ok) return { ok: false, errors: v.errors };
  await ready(db);
  const owned = await db.queryOne(
    'SELECT project_id FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1',
    [userId, projectId]
  );
  if (!owned) return { ok: false, errors: ['Project not found'] };

  // Ownership already verified above, so read only the settings row (no second user_projects query).
  // Read-merge-write is last-writer-wins for concurrent saves of different fields (admin-only, rare).
  const row = await db.queryOne(
    `SELECT ${COLUMNS} FROM project_keyword_settings WHERE user_id = ? AND project_id = ? LIMIT 1`,
    [userId, projectId]
  );
  const existing = row ? rowToSettings(row) : { ...KW_DEFAULTS, brandVariations: [] };
  const merged = { ...existing, ...v.value };
  if (merged.lowHangingMinPosition >= merged.lowHangingMaxPosition) {
    return { ok: false, errors: ['lowHangingMinPosition must be less than lowHangingMaxPosition'] };
  }

  const changed = Object.keys(merged).filter((k) => (
    k === 'brandVariations'
      ? brandKey(merged[k]) !== brandKey(existing[k])
      : k === 'description'
        ? (merged[k] ?? null) !== (existing[k] ?? null)
      : merged[k] !== existing[k]
  ));

  const cols = Object.values(INT_FIELDS).map((f) => f[0]);
  const intVals = Object.keys(INT_FIELDS).map((k) => merged[k]);
  await db.insert(
    `INSERT INTO project_keyword_settings
       (user_id, project_id, brand_variations, ${cols.join(', ')}, description, updated_at)
     VALUES (?, ?, ?, ${cols.map(() => '?').join(', ')}, ?, ?)
     ON DUPLICATE KEY UPDATE
       brand_variations = VALUES(brand_variations),
       ${cols.map((c) => `${c} = VALUES(${c})`).join(', ')},
       description = VALUES(description), updated_at = VALUES(updated_at)`,
    [userId, projectId, JSON.stringify(merged.brandVariations), ...intVals, merged.description ?? null, toSqlUtc(new Date())]
  );

  // Brand terms or thresholds changed: drop the resumable keywords pass so the next run starts fresh and
  // re-evaluates everything with the new settings instead of waiting for the daily pass.
  if (changed.some((k) => k === 'brandVariations' || INT_FIELDS[k])) {
    try {
      await db.update(
        'UPDATE project_keyword_settings SET kw_progress = NULL WHERE user_id = ? AND project_id = ?',
        [userId, projectId]
      );
    } catch (error) {
      // The upsert is already committed: a failed clear (missing column on an older schema, lock, ...)
      // must never fail the save. The change then applies on the next fresh pass.
      if (error?.code !== 'ER_BAD_FIELD_ERROR') {
        console.error('[kw-settings] could not reset kw_progress:', String(error?.code || error?.message || 'error').slice(0, 120));
      }
    }
  }

  // Score thresholds changed: re-derive stored categories from the stored scores (same bands as
  // categoryForScore) and the rollup visibility, so the new thresholds apply without a re-score.
  const result = { ok: true, settings: merged, changed };
  if (changed.includes('visibleMinScore') || changed.includes('partialMinScore')) {
    try {
      await rederiveRelevance(userId, projectId, merged, db);
    } catch (error) {
      console.error('[kw-settings] could not re-derive relevance categories:', String(error?.code || error?.message || 'error').slice(0, 120));
      result.rederiveFailed = true;
    }
  }
  return result;
}

/** Re-bands relevance_category from relevance_score (overrides and unscored rows untouched), then refreshes rollup visibility. */
export async function rederiveRelevance(userId, projectId, settings, db = defaultDb) {
  const visibleMin = settings.visibleMinScore;
  await db.update(
    `UPDATE project_keywords SET relevance_category = CASE
       WHEN relevance_score >= ? THEN 'highly_relevant'
       WHEN relevance_score >= ? THEN 'relevant'
       WHEN relevance_score >= ? THEN 'partially_relevant'
       ELSE 'irrelevant' END
     WHERE user_id = ? AND project_id = ? AND override_state IS NULL
       AND relevance_score IS NOT NULL AND relevance_method IN ('rules','ai')`,
    [Math.max(HIGHLY_RELEVANT_MIN, visibleMin), visibleMin, settings.partialMinScore, userId, projectId]
  );
  await db.update(
    `UPDATE project_keyword_rollups r JOIN project_keywords k ON k.id = r.keyword_id
     SET r.visible = CASE
       WHEN k.override_state = 'relevant' THEN 1
       WHEN k.override_state IS NULL AND k.relevance_category IN ('highly_relevant','relevant','needs_review') THEN 1
       ELSE 0 END
     WHERE r.user_id = ? AND r.project_id = ?`,
    [userId, projectId]
  );
}
