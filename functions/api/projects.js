import { configureMysqlConnection, query, queryOne, insert, update, deleteQuery } from "../_lib/mysql.js";
import { requireUser } from "../_lib/auth-token.js";
import {
  corsHeaders,
  emptyResponse,
  errorResponse,
  jsonResponse,
  readJson,
} from "../_lib/http.js";
import { processModulesSequentially, acquireProcessingLock, releaseProcessingLock } from "../_lib/module-processor.js";
import { maybeStartStudioRun } from "../_lib/studio-kickoff.js";
import { kickoffInitialSync } from "../_lib/sync-kickoff.js";
import { queueInitialMalwareScan } from "../_lib/malware-kickoff.js";
import { autoGenerateSuggestions } from "../_lib/ai-suggestions/autorun.js";
import { runProjectAuditChecks } from "../_lib/project-audit-autorun.js";
import { mergeW3CValidationReport } from "./tech-seo/w3c/validate.js";
import { withRunTime } from "../_lib/tool-run-time.js";
import { compactDuplicateResult, duplicateSignature } from "../../src/lib/duplicateResult.js";
import {
  applyProjectDataWrites,
  dropUnchangedWrites,
  isLightValue,
  keyPath,
  loadShapedProjectData,
  prepareKeyWrite,
  serializeForStorage,
  wholeKeyWrite,
} from "../_lib/project-data-guard.js";

// Size-guarded project_data access (functions/_lib/project-data-guard.js):
// the list leaves large keys on the server, and every write is a per-key
// JSON_SET so a save never reads, re-sends or shrinks keys it did not name.
const projectDataDb = { query, update };

// Authentication helper for MySQL-backed auth
const verifyUser = requireUser;

const TOOL_RESULT_KEYS = new Set([
  "dashboardChecks",
  "eeat",
  "semantic",
  "semanticCompetitors",
  "robots",
  "crawlOptimization",
  "speed",
  "duplicate",
  "gsc",
  "bing",
  "backlinks",
  "plagiarism",
  "ai-content-helper",
  "content-outline",
  "content-entities-extractor",
  "content-entities-generator",
  "content-ngrams",
  "content-nlp",
  "content-grammar",
  "content-unique-ngrams",
  "content-skip-gram",
  "content-optimization",
  "speed_test",
  "sitemap",
  "llmsTxt",
  "w3c",
  "w3c-validation",
  "auditor",
  "crawlState",
  "competitorSchema",
]);

/**
 * Maps tool keys to their storage paths in project_data
 * All module results are stored directly at project_data.{toolKey}
 * No toolResults wrapper used
 */
function getToolResultPaths(toolKey) {
  if (toolKey === "llmsTxt") return ["$.llmsTxt"];
  
  // Store directly under project_data without toolResults wrapper
  return [`$.${toolKey}`];
}

function cleanFields(fields) {
  return Object.fromEntries(
    Object.entries(fields || {}).filter(([, value]) => value !== undefined && value !== null)
  );
}

function parseJsonField(value, fallback) {
  if (value == null || value === "") return fallback;
  if (typeof value === "object") return value;

  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function parseObjectField(value) {
  const parsed = parseJsonField(value, {});
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
}

function parseArrayField(value) {
  const parsed = parseJsonField(value, []);
  return Array.isArray(parsed) ? parsed : [];
}

function stripToolResultsFromProjectData(value) {
  const base = parseObjectField(value);
  // Remove the toolResults wrapper completely
  // Module results are now stored directly at the root level
  const { toolResults: _toolResults, ...rest } = base;
  return rest;
}

export function mergeProjectDataForKey(existingProjectData, key, value) {
  const base = stripToolResultsFromProjectData(existingProjectData);
  const normalizedKey = String(key || "").trim();
  if (!normalizedKey) return base;

  return {
    ...base,
    [normalizedKey]: value,
  };
}

export function mergeProjectDataPreservingKeys(existingProjectData, key, value) {
  const base = parseObjectField(existingProjectData);
  const normalizedKey = String(key || "").trim();
  if (!normalizedKey) return base;

  return {
    ...base,
    [normalizedKey]: value,
  };
}

export function mergeProjectDataWithToolResult(existingProjectData, toolKey, resultData) {
  return mergeProjectDataForKey(existingProjectData, toolKey, resultData);
}

function normalizeProjectDomain(value) {
  const raw = String(value || "").trim();
  if (!raw) {
    const error = new Error("A valid domain is required");
    error.status = 400;
    throw error;
  }

  const candidate = raw.replace(/^(?:https?:)?\/\//i, "");
  try {
    const url = new URL(`https://${candidate}`);
    if (!url.hostname || !url.hostname.includes(".")) throw new Error("Invalid domain");
    return url.hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    const error = new Error("Enter a valid domain, such as example.com");
    error.status = 400;
    throw error;
  }
}

// user_projects.crawled_on is a DATE column; clients send ISO timestamps
// ("2026-10-26T19:00:00.000Z"), which MySQL rejects with ER_TRUNCATED_WRONG_VALUE.
function toSqlDate(value) {
  if (!value) return null;
  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return null;
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function sanitizeProject(project, decoded) {
  if (!project?.id) {
    const error = new Error("Project id is required");
    error.status = 400;
    throw error;
  }

  const {
    stats: _stats,
    latestUrls: _latestUrls,
    auditIssues: _auditIssues,
    ...safe
  } = project;

  const domain = normalizeProjectDomain(project.domain || project.full_url || project.fullUrl || project.url);

  return cleanFields({
    ...safe,
    owner_uid: decoded.uid,
    owner_email: decoded.email || safe.owner || "",
    updated_at: new Date().toISOString().replace('T', ' ').replace('Z', ''),
    project_id: project.id,
    project_name: project.name || project.project_name || 'Untitled',
    domain,
    full_url: project.full_url || project.fullUrl || project.url || '',
    protocol: project.protocol || 'https-http',
    scope: project.scope || 'subdomains',
    folder: project.folder || 'none',
    schedule: project.schedule || 'weekly',
    user_agent: project.user_agent || 'seox-desktop',
    url_limit: project.url_limit || 10000,
    total_urls: project.total_urls || 0,
    compare_to: project.compare_to || null,
    crawled_on: toSqlDate(project.crawled_on),
    render_js: project.render_js ? 1 : 0,
    respect_robots: project.respect_robots !== undefined ? (project.respect_robots ? 1 : 0) : 1,
    notify_email: project.notify_email !== undefined ? (project.notify_email ? 1 : 0) : 1,
    owner: project.owner || null,
    owner_email: project.owner_email || null,
    project_data: JSON.stringify(project.project_data || {}),
    selected_project_id: project.selected_project_id || null,
    deleted_project_ids: JSON.stringify(project.deleted_project_ids || []),
  });
}

function normalizeDeletedProjectIds(value) {
  return Array.isArray(value) ? value.filter(Boolean).map(String) : [];
}

function normalizeDocumentId(value, label) {
  const id = String(value || "").trim();
  if (!id || id.includes("/")) {
    const error = new Error(`${label} is required`);
    error.status = 400;
    throw error;
  }
  return id;
}

function normalizeToolKey(value) {
  const key = String(value || "").trim();
  if (!TOOL_RESULT_KEYS.has(key)) {
    const error = new Error("Tool key is not supported");
    error.status = 400;
    throw error;
  }
  return key;
}

function sanitizeToolResult(body, decoded) {
  const projectId = normalizeDocumentId(body?.projectId, "Project id");
  const toolKey = normalizeToolKey(body?.toolKey);
  const result = body?.result;

  if (!result || typeof result !== "object" || Array.isArray(result)) {
    const error = new Error("Tool result is required");
    error.status = 400;
    throw error;
  }

  return {
    projectId,
    toolKey,
    data: {
      owner_uid: decoded.uid,
      owner_email: decoded.email || "",
      project_id: projectId,
      project_url: String(body?.projectUrl || result?.url || ""),
      tool_key: toolKey,
      result,
      updated_at: new Date().toISOString().replace('T', ' ').replace('Z', ''),
    },
  };
}

// Load user's meta data (selectedProjectId, deletedProjectIds)
async function loadUserMeta(userId) {
  // Since meta is stored as JSON in the user_projects table,
  // we'll aggregate it from the project data
  // project_data is not needed here; selecting it pulled every project's full
  // JSON (tens of MB) a second time on each list request.
  const rows = await query(
    `SELECT project_id, selected_project_id, deleted_project_ids 
     FROM user_projects 
     WHERE user_id = ?`,
    [userId]
  );

  let selectedProjectId = null;
  let deletedProjectIds = [];

  // Get the most recent project's meta data, or aggregate from all
  if (rows.length > 0) {
    // Find a project that has meta data
    const metaRow = rows.find(row => row.selected_project_id || row.deleted_project_ids);
    if (metaRow) {
      selectedProjectId = metaRow.selected_project_id || null;
      deletedProjectIds = metaRow.deleted_project_ids ? 
        normalizeDeletedProjectIds(parseArrayField(metaRow.deleted_project_ids)) : [];
    }
  }

  return { selectedProjectId, deletedProjectIds };
}

export async function loadProjects(userId, { includeAllUsers = false } = {}) {
  // Select only necessary columns to avoid sort buffer issues with large JSON fields.
  // project_data is fetched separately, size-shaped (see project-data-guard.js).
  const columnList = `project_id, project_name, domain, full_url, protocol, scope, folder, schedule, 
    user_agent, url_limit, total_urls, compare_to, crawled_on, render_js, respect_robots, notify_email,
    owner, owner_email, owner_uid, selected_project_id, deleted_project_ids, created_at, updated_at`;
  
  // Sort only the narrow (id, created_at) pairs, then fetch the wide rows by
  // id. Sorting rows that carry project_data makes MySQL fail with "Out of
  // sort memory" once one row outgrows sort_buffer_size (256K by default).
  const orderedIds = (await query(
    includeAllUsers
      ? `SELECT id FROM user_projects ORDER BY created_at DESC, id DESC LIMIT 1000`
      : `SELECT id FROM user_projects WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 1000`,
    includeAllUsers ? [] : [userId]
  )).map(row => row.id);

  const rowsById = new Map();
  if (orderedIds.length > 0) {
    const fetched = await query(
      `SELECT id, ${columnList} FROM user_projects WHERE id IN (${orderedIds.map(() => '?').join(', ')})`,
      orderedIds
    );
    fetched.forEach(row => rowsById.set(String(row.id), row));
  }
  const rows = orderedIds.map(id => rowsById.get(String(id))).filter(Boolean);

  // Large keys stay on the server; the client lazy-loads them by name
  // (action=projectDataKey) when a page needs them.
  const shapedById = await loadShapedProjectData(projectDataDb, rows.map(row => row.id));

  // Transform MySQL rows to match expected format
  const projects = rows.map(row => ({
    id: row.project_id,
    name: row.project_name,
    project_name: row.project_name,
    domain: row.domain,
    full_url: row.full_url,
    url: row.full_url,
    protocol: row.protocol,
    scope: row.scope,
    folder: row.folder,
    schedule: row.schedule,
    user_agent: row.user_agent,
    url_limit: row.url_limit,
    total_urls: row.total_urls,
    compare_to: row.compare_to,
    crawled_on: row.crawled_on,
    render_js: Boolean(row.render_js),
    respect_robots: Boolean(row.respect_robots),
    notify_email: Boolean(row.notify_email),
    owner: row.owner,
    owner_email: row.owner_email,
    owner_uid: row.owner_uid,
    project_data: shapedById.get(String(row.id))?.projectData || {},
    project_data_omitted: shapedById.get(String(row.id))?.omitted || {},
    project_data_omitted_total: shapedById.get(String(row.id))?.omittedTotal || 0,
    selected_project_id: row.selected_project_id,
    deleted_project_ids: parseArrayField(row.deleted_project_ids),
    created_at: row.created_at,
    updated_at: row.updated_at,
  }));

  const meta = await loadUserMeta(userId);
  
  return {
    projects,
    selectedProjectId: meta.selectedProjectId,
    deletedProjectIds: meta.deletedProjectIds,
  };
}

async function loadProject(userId, projectId) {
  const row = await queryOne(
    `SELECT * FROM user_projects 
     WHERE user_id = ? AND project_id = ? LIMIT 1`,
    [userId, projectId]
  );

  if (!row) return null;

  return {
    id: row.project_id,
    name: row.project_name,
    project_name: row.project_name,
    domain: row.domain,
    full_url: row.full_url,
    url: row.full_url,
    protocol: row.protocol,
    scope: row.scope,
    folder: row.folder,
    schedule: row.schedule,
    user_agent: row.user_agent,
    url_limit: row.url_limit,
    total_urls: row.total_urls,
    compare_to: row.compare_to,
    crawled_on: row.crawled_on,
    render_js: Boolean(row.render_js),
    respect_robots: Boolean(row.respect_robots),
    notify_email: Boolean(row.notify_email),
    owner: row.owner,
    owner_email: row.owner_email,
    owner_uid: row.owner_uid,
    project_data: parseObjectField(row.project_data),
    selected_project_id: row.selected_project_id,
    deleted_project_ids: parseArrayField(row.deleted_project_ids),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/**
 * Persists a tool result to project_data.toolResults
 * Called after tool execution or when syncing results from tool_results table
 */
async function persistToolResultToProjectData(userId, projectId, toolKey, resultData, projectUrl) {
  try {
    // Same result as mergeProjectDataWithToolResult (set the key, drop the
    // legacy toolResults wrapper) without reading/re-sending the other keys.
    await applyProjectDataWrites(projectDataDb, {
      where: "user_id = ? AND project_id = ?",
      whereParams: [userId, projectId],
      writes: [wholeKeyWrite(toolKey, resultData)],
      removeKeys: ["toolResults"],
    });
  } catch (err) {
    // Log but don't throw - persistence to project_data should not break the API response
    console.warn(`Failed to persist ${toolKey} result to project_data:`, err?.message);
  }
}

/** True when user_projects.project_data already holds this saved state of the duplicate result. */
async function duplicateMirrorIsCurrent(userId, projectId, result) {
  const signature = duplicateSignature(result);
  if (!signature) return false;
  const row = await queryOne(
    `SELECT CONCAT_WS('|',
              JSON_UNQUOTE(JSON_EXTRACT(project_data, '$.duplicate.syncedAt')),
              JSON_UNQUOTE(JSON_EXTRACT(project_data, '$.duplicate.scannedAt')),
              JSON_UNQUOTE(JSON_EXTRACT(project_data, '$.duplicate.lastFailure.at'))) AS signature
     FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1`,
    [userId, projectId]
  ).catch(() => null);
  return row?.signature === signature;
}

export async function loadToolResult(userId, projectId, toolKey, { knownVersion = "" } = {}) {
  // The browser already holds this saved copy: confirm it without reading or sending the JSON.
  if (toolKey === "duplicate" && knownVersion) {
    const current = await queryOne(
      "SELECT UNIX_TIMESTAMP(updated_at) AS saved_epoch FROM tool_results WHERE user_id = ? AND project_id = ? AND tool_key = ? LIMIT 1",
      [userId, projectId, toolKey]
    );
    if (current && String(current.saved_epoch) === knownVersion) {
      return { result: null, notModified: true, version: knownVersion };
    }
  }

  // The speed endpoint writes directly to user_projects.project_data.speed.
  // Read that canonical value first so a prior tool_results row cannot mask a
  // newer API result after the page is refreshed.
  if (toolKey === "speed") {
    const row = await queryOne(
      `SELECT JSON_EXTRACT(project_data, '$.speed') AS speed, full_url, updated_at
       FROM user_projects
       WHERE user_id = ? AND project_id = ? LIMIT 1`,
      [userId, projectId]
    );
    const result = parseJsonField(row?.speed, null);
    if (result && typeof result === "object" && !Array.isArray(result)) {
      return {
        result,
        projectUrl: row.full_url || result.url || "",
        updatedAt: row.updated_at || null,
      };
    }
  }

  // Tool results have their own table so each analysis can be loaded without
  // rewriting the entire project's JSON payload.
  const stored = await queryOne(
    `SELECT result, project_url, updated_at, UNIX_TIMESTAMP(updated_at) AS saved_epoch
     FROM tool_results
     WHERE user_id = ? AND project_id = ? AND tool_key = ?
     LIMIT 1`,
    [userId, projectId, toolKey]
  );

  if (stored) {
    // Sync result to project_data for consistency
    // This ensures project_data stays in sync even if it was cleared or out of sync
    let parsedResult = parseObjectField(stored.result);
    // Rows saved before crawl source was dropped still carry it: never send or copy it again.
    if (toolKey === "duplicate") parsedResult = compactDuplicateResult(parsedResult);
    // Rewriting an unchanged multi-megabyte copy on every page visit is wasted work.
    if (toolKey !== "duplicate" || !(await duplicateMirrorIsCurrent(userId, projectId, parsedResult))) {
      await persistToolResultToProjectData(userId, projectId, toolKey, parsedResult, stored.project_url);
    }
    
    return {
      result: withRunTime(parsedResult, stored.saved_epoch),
      projectUrl: stored.project_url || "",
      updatedAt: stored.updated_at || null,
      version: String(stored.saved_epoch || ""),
    };
  }

  // Retain access to results saved by earlier releases, which stored them in
  // user_projects.project_data before the dedicated table was used.
  const row = await queryOne(
    `SELECT JSON_EXTRACT(project_data, ?) AS value FROM user_projects 
     WHERE user_id = ? AND project_id = ? AND owner_uid = ?`,
    [keyPath(toolKey), userId, projectId, userId]
  );

  if (row && row.value != null) {
    const result = parseJsonField(row.value, null);
    if (result && typeof result === "object" && !Array.isArray(result)) {
      return {
        result,
        projectUrl: result.url || "",
        updatedAt: null,
      };
    }
  }
  return null;
}

function normalizeProjectDataKey(value) {
  const key = String(value || "").trim();
  if (!key || key.length > 200 || /[\u0000-\u001f]/.test(key)) {
    const error = new Error("Project data key is invalid");
    error.status = 400;
    throw error;
  }
  return key;
}

/**
 * Full value of one project_data key, exactly as stored. The project list
 * leaves large keys out (project_data_omitted) and the client fetches them
 * here on demand.
 */
export async function loadProjectDataKey(userId, projectId, key) {
  const path = keyPath(key);
  const row = await queryOne(
    `SELECT JSON_EXTRACT(project_data, ?) AS value,
            JSON_CONTAINS_PATH(COALESCE(project_data, JSON_OBJECT()), 'one', ?) AS present
       FROM user_projects
      WHERE user_id = ? AND project_id = ? LIMIT 1`,
    [path, path, userId, projectId]
  );
  if (!row) {
    const error = new Error("Project was not found");
    error.status = 404;
    throw error;
  }
  // mysql2 already decodes JSON-typed results; a JSON string stays a string.
  return { key, exists: Boolean(Number(row.present)), value: row.value === undefined ? null : row.value };
}

async function saveMeta(userId, { selectedProjectId, deletedProjectIds }) {
  // Update the most recent project or all projects with meta data
  const deletedIds = normalizeDeletedProjectIds(deletedProjectIds);
  const deletedJson = JSON.stringify(deletedIds);
  
  // Update all projects for this user with the meta data
  await update(
    `UPDATE user_projects 
     SET selected_project_id = ?, deleted_project_ids = ?, updated_at = NOW()
     WHERE user_id = ? AND owner_uid = ?`,
    [selectedProjectId || null, deletedJson, userId, userId]
  );
  
  return { success: true };
}

export async function saveProjectWithMeta(project, userId, { selectedProjectId, deletedProjectIds, env = null }) {
  const sanitized = sanitizeProject(project, { uid: userId, email: project.owner_email || '' });
  
  // Check if project exists
  const existing = await queryOne(
    `SELECT project_id FROM user_projects 
     WHERE user_id = ? AND project_id = ?`,
    [userId, sanitized.project_id]
  );

  const duplicate = await queryOne(
    `SELECT project_id FROM user_projects
     WHERE user_id = ? AND LOWER(REPLACE(domain, 'www.', '')) = ?
       AND project_id <> ?
     LIMIT 1`,
    [userId, sanitized.domain, sanitized.project_id]
  );

  if (duplicate) {
    const error = new Error(`A project for ${sanitized.domain} already exists`);
    error.status = 409;
    throw error;
  }

  const fields = [
    'user_id', 'project_id', 'project_name', 'domain', 'full_url',
    'protocol', 'scope', 'folder', 'schedule', 'user_agent',
    'url_limit', 'total_urls', 'compare_to', 'crawled_on',
    'render_js', 'respect_robots', 'notify_email',
    'owner', 'owner_email', 'owner_uid', 'project_data',
    'selected_project_id', 'deleted_project_ids'
  ];

  const values = fields.map((field) =>
    field === 'user_id' ? userId : sanitized[field] ?? null
  );

  let sql;
  let projectSaveResult = null;
  let isNewProject = false;

  // The client sends back the project_data it got from the (size-shaped) list:
  // large keys are absent and crawl keys are light copies. Light copies are
  // dropped here and every other key is merged per key, so a save can never
  // shrink or erase data the client did not hold.
  const incomingProjectData = parseObjectField(project.project_data);
  const keyWrites = [];
  for (const [key, value] of Object.entries(incomingProjectData)) {
    if (isLightValue(value)) continue;
    keyWrites.push(await prepareKeyWrite(projectDataDb, {
      where: "user_id = ? AND project_id = ?",
      whereParams: [userId, sanitized.project_id],
      key,
      value,
    }));
  }

  if (existing) {
    // Update existing project; project_data is patched key by key.
    const columnFields = fields.filter(field => field !== 'project_data');
    const columnValues = columnFields.map((field) =>
      field === 'user_id' ? userId : sanitized[field] ?? null
    );
    const setClause = columnFields.map(field => `${field} = ?`).join(', ');
    sql = `UPDATE user_projects 
           SET ${setClause}, updated_at = NOW()
           WHERE user_id = ? AND project_id = ?`;
    projectSaveResult = await update(sql, [...columnValues, userId, sanitized.project_id]);
    // Selecting a project re-saves its list copy; unchanged keys are skipped
    // so that writes nothing to project_data.
    const projectWhere = { where: "user_id = ? AND project_id = ?", whereParams: [userId, sanitized.project_id] };
    await applyProjectDataWrites(projectDataDb, {
      ...projectWhere,
      writes: await dropUnchangedWrites(projectDataDb, { ...projectWhere, writes: keyWrites }),
    });
  } else {
    // Insert new project
    const insertData = Object.fromEntries(keyWrites.map(({ key, value }) => [key, value]));
    values[fields.indexOf('project_data')] = serializeForStorage(insertData, 'project_data');
    sql = `INSERT INTO user_projects (${fields.join(', ')}, created_at, updated_at) 
           VALUES (${fields.map(() => '?').join(', ')}, NOW(), NOW())`;
    projectSaveResult = await insert(sql, values);
    isNewProject = true;
  }

  // Save meta data
  const metaSaveResult = await saveMeta(userId, { selectedProjectId, deletedProjectIds });

  // Trigger module processing for new projects
  // This runs asynchronously without blocking the response
  if (isNewProject && acquireProcessingLock(sanitized.project_id)) {
    const fullUrl = sanitized.full_url || "";
    
    // Start module processing in the background
    processModulesSequentially(userId, sanitized.project_id, fullUrl)
      .then((processingResult) => {
        console.log(`[${sanitized.project_id}] Module processing completed:`, processingResult);
      })
      .catch((error) => {
        console.error(`[${sanitized.project_id}] Module processing error:`, error?.message);
      })
      .finally(() => {
        releaseProcessingLock(sanitized.project_id);
      });
  }

  // AI Content Studio kickoff: fire-and-forget, never throws, never delays the response.
  if (isNewProject) {
    // Malware scan setup: best effort, never throws, never blocks registration.
    void queueInitialMalwareScan({ userId, projectId: sanitized.project_id });
    void maybeStartStudioRun({ userId, projectId: sanitized.project_id });
    // First Search Console + keyword sync starts right now (fire-and-forget, never throws), so the dashboard bucket fills on its own.
    void kickoffInitialSync(userId, sanitized.project_id, { env });
    // Real Speed test + W3C validation on the server (the old dashboard checks only ran when a browser had the page open).
    void runProjectAuditChecks({ userId, projectId: sanitized.project_id, env });
  }

  return {
    success: true,
    project: sanitized,
    projectSaveResult,
    metaSaveResult,
  };
}

async function createProjectIfMissing(userId, projectId, projectUrl) {
  const row = await queryOne(
    `SELECT project_id FROM user_projects
     WHERE user_id = ? AND project_id = ? AND owner_uid = ?
     LIMIT 1`,
    [userId, projectId, userId]
  );

  if (row) return;

  let projectName = projectId;
  let domain = projectId;
  let fullUrl = projectUrl || "";

  try {
    const url = new URL(fullUrl);
    domain = url.hostname.replace(/^www\./i, "");
    projectName = domain;
    fullUrl = url.origin;
  } catch {
    // Keep the fallback values if projectUrl is invalid.
  }

  await insert(
    `INSERT IGNORE INTO user_projects
       (user_id, project_id, project_name, domain, full_url, project_data, selected_project_id, deleted_project_ids, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, ?, NOW(), NOW())`,
    [userId, projectId, projectName, domain, fullUrl, JSON.stringify({}), JSON.stringify([])]
  );
}

export async function saveToolResult(userId, projectId, toolKey, data) {
  // Confirm the project belongs to the signed-in user before creating a
  // result row for it. If the user has not yet created a project entry, create
  // a minimal placeholder first so the tool result can be saved.
  await createProjectIfMissing(userId, projectId, data.project_url);

  // A light (list-only) crawl copy is never authoritative: ignore it rather
  // than replace the stored crawl or its tool_results copy.
  if (isLightValue(data.result)) {
    return { success: true, ignored: true, projectId, toolKey, updatedAt: data.updated_at };
  }

  // Stale-response protection: the browser stamps every save with `syncedAt`. When a slower, older save arrives after
  // a newer one for the same project + tool, it is ignored so the newest result always wins.
  const incomingSyncedAt = typeof data.result?.syncedAt === "string" ? Date.parse(data.result.syncedAt) : NaN;
  if (Number.isFinite(incomingSyncedAt)) {
    const current = await queryOne(
      "SELECT JSON_UNQUOTE(JSON_EXTRACT(result, '$.syncedAt')) AS synced_at FROM tool_results WHERE user_id = ? AND project_id = ? AND tool_key = ? LIMIT 1",
      [userId, projectId, toolKey]
    ).catch(() => null);
    const currentSyncedAt = Date.parse(current?.synced_at || "");
    if (Number.isFinite(currentSyncedAt) && currentSyncedAt > incomingSyncedAt) {
      return { success: true, ignored: true, stale: true, projectId, toolKey, updatedAt: data.updated_at };
    }
  }

  if (toolKey === "duplicate") {
    // A failed scan from a tab that had not loaded the saved result yet must not replace a completed one.
    if (data.result?.status === "failed") {
      const current = await queryOne(
        "SELECT JSON_UNQUOTE(JSON_EXTRACT(result, '$.status')) AS status FROM tool_results WHERE user_id = ? AND project_id = ? AND tool_key = ? LIMIT 1",
        [userId, projectId, toolKey]
      );
      if (current?.status === "completed") {
        return { success: true, ignored: true, projectId, toolKey, updatedAt: data.updated_at };
      }
    }
    // Tabs still running an older build send the crawled HTML along.
    data = { ...data, result: compactDuplicateResult(data.result) };
  }

  // Caps crawl rows (crawlState/auditor) and enforces the per-value size limit
  // before anything is written.
  const prepared = await prepareKeyWrite(projectDataDb, {
    where: "user_id = ? AND project_id = ?",
    whereParams: [userId, projectId],
    key: toolKey,
    value: toolKey === "w3c-validation"
      // Old flow: set the key, then mergeW3CValidationReport over the merged
      // document - which resolves to the new report (and drops w3_validation).
      ? mergeW3CValidationReport({ "w3c-validation": data.result }, data.result)["w3c-validation"]
      : data.result,
  });

  // Step 1: Save to tool_results table (dedicated storage for performance)
  const saveResult = await update(
    `INSERT INTO tool_results
       (user_id, project_id, tool_key, project_url, result, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, NOW(), NOW())
     ON DUPLICATE KEY UPDATE
       project_url = VALUES(project_url),
       result = VALUES(result),
       updated_at = NOW()`,
    [userId, projectId, toolKey, data.project_url, prepared.json ?? serializeForStorage(prepared.value, toolKey)]
  );

  if (!saveResult.affectedRows) {
    const error = new Error("Could not save the tool result");
    error.status = 500;
    throw error;
  }

  // Step 2: Persist to project_data.<toolKey> while preserving unrelated
  // project_data. JSON_SET/JSON_REMOVE touch only this key (plus the legacy
  // toolResults wrapper and, for W3C, the legacy w3_validation copy - exactly
  // what the old read-merge-write removed).
  await applyProjectDataWrites(projectDataDb, {
    where: "user_id = ? AND project_id = ?",
    whereParams: [userId, projectId],
    writes: [prepared],
    removeKeys: toolKey === "w3c-validation" ? ["toolResults", "w3_validation"] : ["toolResults"],
  });

  return { success: true, projectId, toolKey, updatedAt: data.updated_at };
}

export async function saveProjectData(userId, projectId, key, value) {
  const payload =
    projectId && typeof projectId === "object" && !Array.isArray(projectId)
      ? projectId
      : { projectId, key, value };

  const normalizedProjectId = normalizeDocumentId(payload.projectId, "Project id");
  const projectDataInput =
    payload.projectData && typeof payload.projectData === "object" && !Array.isArray(payload.projectData)
      ? payload.projectData
      : null;
  const normalizedKey = payload.key ? String(payload.key).trim() : "";
  const normalizedValue = payload.value !== undefined ? payload.value : null;

  const ownedWhere = "user_id = ? AND project_id = ? AND owner_uid = ?";
  const ownedParams = [userId, normalizedProjectId, userId];
  const assertProjectExists = async () => {
    // Existence only: the stored JSON is never pulled for a key write.
    const row = await queryOne(`SELECT 1 AS present FROM user_projects WHERE ${ownedWhere} LIMIT 1`, ownedParams);
    if (!row) {
      const error = new Error("Project was not found");
      error.status = 404;
      throw error;
    }
  };

  if (projectDataInput) {
    await assertProjectExists();

    // Top-level merge ({...stored, ...input}) done per key in SQL. Light crawl
    // copies keep the stored row list (see project-data-guard.js).
    const keyWrites = [];
    for (const [key, value] of Object.entries(projectDataInput)) {
      keyWrites.push(await prepareKeyWrite(projectDataDb, { where: ownedWhere, whereParams: ownedParams, key, value }));
    }
    await applyProjectDataWrites(projectDataDb, { where: ownedWhere, whereParams: ownedParams, writes: keyWrites });

    // Only the written keys are echoed; the full document can be tens of MB.
    return {
      success: true,
      projectId: normalizedProjectId,
      projectData: Object.fromEntries(keyWrites.map(({ key, value }) => [key, value])),
    };
  }

  if (!normalizedKey || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(normalizedKey)) {
    const error = new Error("Project data key is invalid");
    error.status = 400;
    throw error;
  }
  if (normalizedValue === null || normalizedValue === undefined || (typeof normalizedValue !== "object" && !Array.isArray(normalizedValue))) {
    const error = new Error("Project data value is required");
    error.status = 400;
    throw error;
  }

  await assertProjectExists();

  // `auditor` keeps its shallow merge with the stored value
  // ({...stored, ...incoming, stats: {...stored.stats, ...incoming.stats}});
  // the stored row list is merged SQL-side so it never crosses the wire.
  const prepared = await prepareKeyWrite(projectDataDb, {
    where: ownedWhere,
    whereParams: ownedParams,
    key: normalizedKey,
    value: normalizedValue,
    mergeExisting: normalizedKey === "auditor",
  });
  const valueToMerge = prepared.value;
  await applyProjectDataWrites(projectDataDb, { where: ownedWhere, whereParams: ownedParams, writes: [prepared] });

  if (normalizedKey === "auditor" || normalizedKey === "crawlState") {
    const crawledCount = Number(
      valueToMerge?.crawledCount ||
      valueToMerge?.stats?.crawledCount ||
      0
    );
    if (crawledCount > 0) {
      await update(
        `UPDATE user_projects
           SET total_urls = ?, crawled_on = NOW()
         WHERE user_id = ? AND project_id = ? AND owner_uid = ?`,
        [crawledCount, userId, normalizedProjectId, userId]
      );
    }
  }

  return { success: true, projectId: normalizedProjectId, key: normalizedKey, projectData: { [normalizedKey]: valueToMerge } };
}

async function deleteProject(userId, projectId, selectedProjectId, deletedProjectIds) {
  // Delete the project
  await deleteQuery(
    `DELETE FROM user_projects 
     WHERE user_id = ? AND project_id = ? AND owner_uid = ?`,
    [userId, projectId, userId]
  );

  // Update meta if provided
  if (selectedProjectId !== undefined || deletedProjectIds !== undefined) {
    const meta = await loadUserMeta(userId);
    await saveMeta(userId, {
      selectedProjectId: selectedProjectId !== undefined ? selectedProjectId : meta.selectedProjectId,
      deletedProjectIds: deletedProjectIds !== undefined ? deletedProjectIds : meta.deletedProjectIds,
    });
  }

  return { success: true };
}

// Main request handler
export async function onRequest({ request, env }) {
  const headers = {
    ...corsHeaders("GET, POST, DELETE, OPTIONS"),
    "Cache-Control": "no-store",
  };

  if (request.method === "OPTIONS") return emptyResponse(204, headers);

  try {
    // Preview middleware provides the parsed .env values here. Vite itself
    // does not expose them through process.env, which otherwise makes a valid
    // login token appear expired and leaves the project database unconfigured.
    configureMysqlConnection(env);
    const decoded = await verifyUser(request, env);
    const userId = decoded.uid;
    if (request.method === "GET") {
      const url = new URL(request.url);
      if (url.searchParams.get("action") === "toolResult") {
        const projectId = normalizeDocumentId(url.searchParams.get("projectId"), "Project id");
        const toolKey = normalizeToolKey(url.searchParams.get("toolKey"));
        const result = await loadToolResult(userId, projectId, toolKey, { knownVersion: url.searchParams.get("knownVersion") || "" });
        return jsonResponse({
          notModified: result?.notModified || undefined,
          version: result?.version || "",
          result: result?.result || null,
          updatedAt: result?.updatedAt || null,
          projectUrl: result?.projectUrl || "",
        }, 200, headers);
      }

      if (url.searchParams.get("action") === "toolResults") {
        // Several tool results for one project in a single round trip (dashboard synchronisation).
        const projectId = normalizeDocumentId(url.searchParams.get("projectId"), "Project id");
        const keys = [...new Set(String(url.searchParams.get("keys") || "").split(",").map((k) => k.trim()).filter(Boolean))].slice(0, 20);
        const results = {};
        await Promise.all(
          keys.map(async (rawKey) => {
            const toolKey = normalizeToolKey(rawKey);
            const stored = await loadToolResult(userId, projectId, toolKey);
            if (stored?.result) results[toolKey] = { result: stored.result, updatedAt: stored.updatedAt || null };
          })
        );
        return jsonResponse({ results }, 200, headers);
      }

      // Saved Localization data of completed crawls. Read only: nothing here starts a crawl.
      if (["localizationHistory", "localizationCrawl"].includes(url.searchParams.get("action"))) {
        const projectId = normalizeDocumentId(url.searchParams.get("projectId"), "Project id");
        const history = await import("../_lib/localization-history.js");
        return jsonResponse(
          url.searchParams.get("action") === "localizationHistory"
            ? { crawls: await history.listCrawls(userId, projectId) }
            : { crawl: await history.loadCrawl(userId, projectId, url.searchParams.get("crawlId")) },
          200,
          headers
        );
      }

      if (url.searchParams.get("action") === "projectDataKey") {
        const projectId = normalizeDocumentId(url.searchParams.get("projectId"), "Project id");
        const key = normalizeProjectDataKey(url.searchParams.get("key"));
        return jsonResponse(await loadProjectDataKey(userId, projectId, key), 200, headers);
      }

      // Project inventory is scoped to the signed-in user.
      return jsonResponse(
        await loadProjects(userId),
        200,
        headers
      );
    }

    const body = await readJson(request);
    const action = body?.action || "";

    if (request.method === "POST") {
      if (action === "saveProjectWithMeta") {
        const result = await saveProjectWithMeta(
          body.project,
          userId,
          {
            selectedProjectId: body.selectedProjectId || body.project?.id,
            deletedProjectIds: body.deletedProjectIds,
            env,
          }
        );
        return jsonResponse(
          {
            success: true,
            project: result.project,
            projectSaveResult: result.projectSaveResult,
            metaSaveResult: result.metaSaveResult,
          },
          200,
          headers
        );
      }

      if (action === "saveMeta") {
        await saveMeta(userId, {
          selectedProjectId: body.selectedProjectId,
          deletedProjectIds: body.deletedProjectIds,
        });
        return jsonResponse({ success: true }, 200, headers);
      }

      if (action === "saveToolResult") {
        const { projectId, toolKey, data } = sanitizeToolResult(body, decoded);
        const result = await saveToolResult(userId, projectId, toolKey, data);
        // Audit alerts: when a tool result holds findings, notify the responsible person (fire-and-forget; no-op while alerts are off).
        if (!result?.ignored) {
          import("../_lib/alerts-audit.js")
            .then((m) => m.fireToolAudit({ userId, projectId, projectUrl: data.project_url, toolKey, result: data.result }))
            .catch(() => {});
        }
        // First Search Console snapshot for a project: produce its AI suggestions in the background. Skipped
        // once any analysis exists, so later saves never overwrite what the user is looking at.
        if (toolKey === "gsc" && !result?.ignored) {
          void autoGenerateSuggestions({
            user: decoded,
            projectId,
            project: { url: String(data.project_url || "").slice(0, 500), name: "" },
            moduleId: "gsc",
            env,
            db: { query, queryOne, insert },
          });
        }
        return jsonResponse(result, 200, headers);
      }

      if (action === "saveProjectData") {
        const result = await saveProjectData(userId, body);
        // A finished Site Audit crawl is stored under the "crawlState" key: alert the responsible person about its issues.
        if (body?.key === "crawlState" && body?.value?.status === "complete") {
          import("../_lib/alerts-audit.js")
            .then((m) => m.fireCrawlAudit({ userId, projectId: String(body.projectId || ""), crawlState: body.value }))
            .catch(() => {});
          // Keep this crawl's language data: the next crawl overwrites crawlState.
          await import("../_lib/localization-history.js")
            .then((m) => m.recordCrawl(userId, String(body.projectId || ""), body.value))
            .catch((error) => console.warn("Localization history:", error?.message));
        }
        return jsonResponse(result, 200, headers);
      }

      return jsonResponse({ error: "Invalid action" }, 400, headers);
    }

    if (request.method === "DELETE") {
      const projectId = String(body.projectId || "").trim();
      if (!projectId) return jsonResponse({ error: "Project id is required" }, 400, headers);

      const result = await deleteProject(
        userId,
        projectId,
        body.selectedProjectId,
        body.deletedProjectIds
      );
      return jsonResponse(result, 200, headers);
    }

    return jsonResponse({ error: "Method not allowed" }, 405, headers);
  } catch (error) {
    if (error?.code === "ER_NET_PACKET_TOO_LARGE") {
      return errorResponse({ status: 413, message: "Project data is too large to save in one request." }, headers);
    }
    return errorResponse(error, headers);
  }
}
