/**
 * Per-project AI Content Studio settings (one JSON document in studio_settings).
 * Functions take an optional LAST `{ db }` option so tests can inject a fake. Ownership is checked
 * against user_projects with bound params only.
 */
import { defaultDb, ready, toSqlUtc } from './studio-store.js';

export const STUDIO_STAGES = Object.freeze(['crawl', 'profile', 'topics', 'serp', 'competitors', 'semantic', 'prompts', 'articles', 'optimize', 'intelligence']);

// Spec section 10 scoring weights (percent, must total 100).
export const SCORE_WEIGHTS = Object.freeze({
  intent: 15, entities: 15, semantic: 15, supporting: 15, completeness: 15,
  structure: 10, grammar: 5, keywords: 5, onpage: 5
});

export const STUDIO_DEFAULTS = Object.freeze({
  stages: Object.freeze(Object.fromEntries(STUDIO_STAGES.map((s) => [s, true]))),
  requirePromptApproval: false,
  requireArticleApproval: true,
  autoPublish: false,
  // ISO time the owner switched autoPublish on. Server-managed: a patch can never set it (see saveStudioSettings).
  // Background auto-publish needs BOTH autoPublish and this flag.
  autoPublishAuthorizedAt: null,
  autoStart: true,
  autoApproveTopics: true,
  targetScore: 95,
  maxIterations: 3,
  minImprovement: 1,
  maxArticlesPerRun: 20,
  maxMainTopics: 8,
  maxSupportingPerMain: 6,
  geo: '',
  // Competitor URLs entered by hand; used when no SERP provider is configured or it fails permanently.
  manualCompetitorUrls: Object.freeze([]),
  // Project-specific rules DeepSeek must follow when it writes the article prompt: [{ id, title, text, enabled }].
  promptRules: Object.freeze([]),
  syncFrequencyDays: 7,
  scoreWeights: SCORE_WEIGHTS,
  model: 'deepseek-chat'
});

const BOOL_FIELDS = ['requirePromptApproval', 'requireArticleApproval', 'autoPublish', 'autoStart', 'autoApproveTopics'];
// key -> [min, max]; out-of-range numbers are clamped, non-numbers rejected.
const INT_FIELDS = {
  targetScore: [50, 100],
  maxIterations: [0, 10],
  minImprovement: [0, 20],
  maxArticlesPerRun: [1, 200],
  maxMainTopics: [1, 50],
  maxSupportingPerMain: [0, 30],
  syncFrequencyDays: [1, 90]
};
const MAX_GEO = 120;
const MAX_MANUAL_URLS = 20;

/** Trim, keep only valid http(s) URLs, dedupe, cap. Returns null when the value is not an array. */
export function cleanManualCompetitorUrls(value) {
  if (!Array.isArray(value)) return null;
  const seen = new Set();
  const out = [];
  for (const item of value) {
    let u;
    try { u = new URL(String(item ?? '').trim()); } catch { continue; }
    if (!/^https?:$/.test(u.protocol) || !u.hostname.includes('.')) continue;
    const href = u.toString().slice(0, 1900);
    if (seen.has(href)) continue;
    seen.add(href);
    out.push(href);
    if (out.length >= MAX_MANUAL_URLS) break;
  }
  return out;
}
const MAX_MODEL = 64;
export const MAX_PROMPT_RULES = 30;

/** Starter rules given to a NEW project (kickoff) so its first auto-written prompts already follow them. Editable per project. */
export const DEFAULT_PROMPT_RULES = Object.freeze([
  ['Prioritize semantic entities', 'Prioritize semantically relevant entities and use them naturally throughout the article.'],
  ['Natural keyword distribution', 'Maintain natural keyword distribution. Avoid keyword stuffing and unnecessary repetition.'],
  ['Use NLP terms and N-grams', 'Include the important NLP terms and N-grams from the analysis where they fit the context.'],
  ['Cover competitor gaps', 'Follow competitor content gaps and topical coverage so the article is more complete than the pages that rank.'],
  ['Structure and headings', 'Maintain the required content structure and a clean heading hierarchy (one H1, logical H2/H3 nesting).'],
  ['Tone and writing guidelines', "Follow the website's content tone and writing guidelines: clear, professional and helpful to the reader."]
].map(([title, text], i) => Object.freeze({ id: `default-${i + 1}`, title, text, enabled: true })));
const MAX_RULE_TITLE = 120;
const MAX_RULE_TEXT = 1500;

/** Trim and validate prompt rules; rules with no text are dropped, ids are made unique. Null when not an array. */
export function cleanPromptRules(value) {
  if (!Array.isArray(value)) return null;
  const seen = new Set();
  const out = [];
  for (const raw of value) {
    if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const text = String(raw.text ?? '').replace(/\r\n/g, '\n').trim().slice(0, MAX_RULE_TEXT);
    if (!text) continue;
    const title = String(raw.title ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_RULE_TITLE) || text.slice(0, 60);
    let id = String(raw.id ?? '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || `rule-${out.length + 1}`;
    while (seen.has(id)) id = `${id}-x`;
    seen.add(id);
    out.push({ id, title, text, enabled: raw.enabled !== false });
    if (out.length >= MAX_PROMPT_RULES) break;
  }
  return out;
}

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const isPlain = (v) => v != null && typeof v === 'object' && !Array.isArray(v);

function freshDefaults() {
  return { ...STUDIO_DEFAULTS, manualCompetitorUrls: [], promptRules: [], stages: { ...STUDIO_DEFAULTS.stages }, scoreWeights: { ...STUDIO_DEFAULTS.scoreWeights } };
}

/** Pure validation of a (partial) patch. Unknown keys are dropped. Returns { ok, value } or { ok:false, errors }. */
export function validateStudioSettings(patch) {
  if (!isPlain(patch)) return { ok: false, errors: ['Settings must be an object'] };
  const errors = [];
  const out = {};
  for (const key of BOOL_FIELDS) {
    if (!(key in patch)) continue;
    if (typeof patch[key] !== 'boolean') errors.push(`${key} must be a boolean`);
    else out[key] = patch[key];
  }
  for (const [key, [min, max]] of Object.entries(INT_FIELDS)) {
    if (!(key in patch)) continue;
    const v = patch[key];
    if (typeof v !== 'number' || !Number.isFinite(v)) errors.push(`${key} must be a number`);
    else out[key] = clamp(Math.round(v), min, max);
  }
  if ('geo' in patch) {
    if (patch.geo == null) out.geo = '';
    else if (typeof patch.geo !== 'string') errors.push('geo must be a string');
    else out.geo = patch.geo.trim().slice(0, MAX_GEO);
  }
  if ('manualCompetitorUrls' in patch) {
    const list = patch.manualCompetitorUrls == null ? [] : cleanManualCompetitorUrls(patch.manualCompetitorUrls);
    if (!list) errors.push('manualCompetitorUrls must be an array of URLs');
    else out.manualCompetitorUrls = list;
  }
  if ('promptRules' in patch) {
    const rules = patch.promptRules == null ? [] : cleanPromptRules(patch.promptRules);
    if (!rules) errors.push('promptRules must be an array of rules');
    else out.promptRules = rules;
  }
  if ('model' in patch) {
    if (typeof patch.model !== 'string' || !patch.model.trim()) errors.push('model must be a non-empty string');
    else out.model = patch.model.trim().slice(0, MAX_MODEL);
  }
  if ('stages' in patch) {
    if (!isPlain(patch.stages)) errors.push('stages must be an object');
    else {
      out.stages = {};
      for (const s of STUDIO_STAGES) {
        if (!(s in patch.stages)) continue;
        if (typeof patch.stages[s] !== 'boolean') errors.push(`stages.${s} must be a boolean`);
        else out.stages[s] = patch.stages[s];
      }
    }
  }
  if ('scoreWeights' in patch) {
    if (!isPlain(patch.scoreWeights)) errors.push('scoreWeights must be an object');
    else {
      out.scoreWeights = {};
      for (const k of Object.keys(SCORE_WEIGHTS)) {
        if (!(k in patch.scoreWeights)) continue;
        const w = patch.scoreWeights[k];
        if (typeof w !== 'number' || !Number.isFinite(w) || w < 0 || w > 100) errors.push(`scoreWeights.${k} must be a number between 0 and 100`);
        else out.scoreWeights[k] = w;
      }
    }
  }
  return errors.length ? { ok: false, errors } : { ok: true, value: out };
}

function weightsSum(w) {
  return Object.keys(SCORE_WEIGHTS).reduce((a, k) => a + Number(w[k] || 0), 0);
}

const weightsOk = (w) => Math.abs(weightsSum(w) - 100) < 0.001;

/** Stored JSON (string/object/garbage) merged over defaults; invalid fields fall back to defaults. */
function mergeStored(raw) {
  const base = freshDefaults();
  let stored = raw;
  if (typeof raw === 'string') {
    try { stored = JSON.parse(raw); } catch { stored = null; }
  }
  if (!isPlain(stored)) return base;
  const valid = Object.fromEntries(Object.entries(stored).filter(([k, val]) => validateStudioSettings({ [k]: val }).ok));
  const v = validateStudioSettings(valid);
  const value = v.ok ? v.value : {};
  const merged = {
    ...base, ...value,
    stages: { ...base.stages, ...(value.stages || {}) },
    scoreWeights: { ...base.scoreWeights, ...(value.scoreWeights || {}) }
  };
  if (!weightsOk(merged.scoreWeights)) merged.scoreWeights = { ...SCORE_WEIGHTS };
  const at = isPlain(stored) ? stored.autoPublishAuthorizedAt : null;
  merged.autoPublishAuthorizedAt = merged.autoPublish && typeof at === 'string' && !Number.isNaN(Date.parse(at)) ? at : null;
  return merged;
}

const OWNED_SQL = 'SELECT project_id FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1';
const ROW_SQL = 'SELECT settings FROM studio_settings WHERE user_id = ? AND project_id = ? LIMIT 1';

/** Saved settings merged over defaults; null when the user does not own the project. */
export async function getStudioSettings(userId, projectId, { db = defaultDb } = {}) {
  await ready(db);
  const row = await db.queryOne(ROW_SQL, [userId, projectId]);
  if (row) return mergeStored(row.settings);
  const owned = await db.queryOne(OWNED_SQL, [userId, projectId]);
  return owned ? freshDefaults() : null;
}

/** Validate, check ownership, merge over saved settings, require weights to total 100, upsert. */
export async function saveStudioSettings(userId, projectId, patch, { db = defaultDb } = {}) {
  const v = validateStudioSettings(patch);
  if (!v.ok) return { ok: false, errors: v.errors };
  await ready(db);
  const owned = await db.queryOne(OWNED_SQL, [userId, projectId]);
  if (!owned) return { ok: false, errors: ['Project not found'] };
  const row = await db.queryOne(ROW_SQL, [userId, projectId]);
  const existing = row ? mergeStored(row.settings) : freshDefaults();
  const merged = {
    ...existing, ...v.value,
    stages: { ...existing.stages, ...(v.value.stages || {}) },
    scoreWeights: { ...existing.scoreWeights, ...(v.value.scoreWeights || {}) }
  };
  // Authorization is granted only by the transition autoPublish false -> true in THIS (owner-authenticated) call,
  // revoked whenever it is off, and otherwise carried over. It is never taken from the request body.
  if (!merged.autoPublish) merged.autoPublishAuthorizedAt = null;
  else if (!existing.autoPublish) merged.autoPublishAuthorizedAt = new Date().toISOString();
  else merged.autoPublishAuthorizedAt = existing.autoPublishAuthorizedAt || null;
  if (!weightsOk(merged.scoreWeights)) {
    return { ok: false, errors: [`scoreWeights must sum to 100 (got ${weightsSum(merged.scoreWeights)})`] };
  }
  await db.insert(
    `INSERT INTO studio_settings (user_id, project_id, settings, updated_at)
     VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE settings = VALUES(settings), updated_at = VALUES(updated_at)`,
    [userId, projectId, JSON.stringify(merged), toSqlUtc(new Date())]
  );
  return { ok: true, settings: merged };
}
