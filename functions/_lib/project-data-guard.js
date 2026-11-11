/**
 * Size guards for user_projects.project_data.
 *
 * project_data is one JSON document per project that every tool writes into.
 * A single crawl can push it past 50 MB (crawlState.stats.latestUrls with
 * per-page link lists), which made GET /api/projects return 80+ MB and stall
 * the whole app. This module keeps the project LIST small and keeps WRITES
 * from clobbering data the client never received:
 *
 *  - List shaping: every top-level key larger than LIST_KEY_LIMIT is left out
 *    of the list and named in `project_data_omitted` ({key: bytes}) so the
 *    client can lazy-load it (GET /api/projects?action=projectDataKey).
 *    Crawl-shaped keys (crawlState/auditor/auditState) are NEVER left out:
 *    they are replaced by a LIGHT copy (same status/stats, newest
 *    LIGHT_LATEST_URLS rows reduced to scalar fields, long non-row parts
 *    trimmed), flagged `latestUrlsTruncated: true`. The client must always see
 *    that the server holds a crawl, or a stale browser copy could win.
 *
 *  - Light values are never persisted: a write carrying the flag keeps the
 *    stored latestUrls (SQL-side, nothing is pulled over the wire) and only
 *    updates the other fields.
 *
 *  - Crawl writes keep every row; only per-row `outlinks` ARRAYS are reduced
 *    to their count (every reader treats `outlinks` as a number - see
 *    normalizeCrawlValueForStorage). Values over MAX_VALUE_BYTES get a 413.
 *
 *  - Writes use JSON_SET/JSON_REMOVE per key, so a save never has to read or
 *    re-send the other (possibly huge) keys.
 */

export const LIST_KEY_LIMIT = 128 * 1024;
export const LIGHT_LATEST_URLS = 100;
export const LIGHT_VALUE_LIMIT = 512 * 1024;
export const LIGHT_STRING_LIMIT = 2048;
export const LIGHT_ISSUE_URLS = 20;
export const LIGHT_PER_MINUTE = 120;
// Above this the non-row part is not fetched for a light copy; only its
// scalar members (and byStatus) are.
export const REST_FETCH_LIMIT = 4 * 1024 * 1024;
export const MAX_VALUE_BYTES = 32 * 1024 * 1024;
export const SQL_SHAPING_RETRY_MS = 5 * 60 * 1000;
export const CRAWL_LIKE_KEYS = Object.freeze(["crawlState", "auditor", "auditState"]);
export const LIGHT_FLAG = "latestUrlsTruncated";
export const LIGHT_TOTAL = "latestUrlsTotal";

// Where a crawl-shaped value keeps its row list. `auditor` written by the
// client is {status, stats:{latestUrls}}; some legacy auditor copies are the
// stats object itself, with latestUrls at the top.
const LIST_LOCATIONS = Object.freeze([["stats"], []]);

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

export function isCrawlLikeKey(key) {
  return CRAWL_LIKE_KEYS.includes(String(key));
}

/** JSON path for one top-level key, quoted so keys like "new-keywords" work. */
export function keyPath(key) {
  return `$."${String(key).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function locationPath(location) {
  return `$${location.map((part) => `.${part}`).join("")}.latestUrls`;
}

export function jsonByteSize(value) {
  if (value === undefined) return 0;
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

function holderAt(value, location) {
  let node = value;
  for (const part of location) {
    if (!isObject(node)) return null;
    node = node[part];
  }
  return isObject(node) ? node : null;
}

/** True when a value is a light (list-only) copy that must never be stored. */
export function isLightValue(value) {
  if (!isObject(value)) return false;
  return LIST_LOCATIONS.some((location) => holderAt(value, location)?.[LIGHT_FLAG] === true);
}

/**
 * Row fields kept in a light copy (the scalar fields crawl rows carry - see
 * src/lib/siteCrawler.js crawlResultToRow/errorToRow). Heavy per-row data
 * (links, resources, headings, audit, contentText) is only in the full value.
 */
export const LIGHT_ENTRY_FIELDS = Object.freeze([
  "id", "url", "time", "status", "contentType", "loadTime", "sizeKb", "outlinks",
  "title", "metaDescription", "h1", "canonicalUrl", "robotsMeta", "xRobotsTag",
]);

/** A small scalar: kept in skeleton copies. */
function isSmallScalar(value) {
  return (
    value === null ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    (typeof value === "string" && value.length <= LIGHT_STRING_LIMIT)
  );
}

/** A crawl row reduced to LIGHT_ENTRY_FIELDS scalars; `outlinks` arrays become a count. */
export function lightEntry(entry) {
  if (!isObject(entry)) return entry;
  const out = {};
  for (const field of LIGHT_ENTRY_FIELDS) {
    const raw = entry[field];
    if (field === "outlinks") {
      if (typeof raw === "number") out.outlinks = raw;
      else if (Array.isArray(raw)) out.outlinks = raw.length;
      continue;
    }
    if (typeof raw === "number" || typeof raw === "boolean") out[field] = raw;
    else if (typeof raw === "string" && raw.length <= LIGHT_STRING_LIMIT) out[field] = raw;
  }
  return out;
}

/** Light trim of a stats-shaped object: issue evidence and the minute series are capped. */
function trimStatsObject(stats) {
  if (!isObject(stats)) return stats;
  const out = { ...stats };
  if (isObject(out.auditIssues)) {
    out.auditIssues = Object.fromEntries(
      Object.entries(out.auditIssues).map(([slug, issue]) => [
        slug,
        // `count` is the real total; only the evidence list is shortened.
        isObject(issue) && Array.isArray(issue.urls) && issue.urls.length > LIGHT_ISSUE_URLS
          ? { ...issue, urls: issue.urls.slice(0, LIGHT_ISSUE_URLS) }
          : issue,
      ])
    );
  }
  if (Array.isArray(out.perMinute) && out.perMinute.length > LIGHT_PER_MINUTE) {
    out.perMinute = out.perMinute.slice(-LIGHT_PER_MINUTE);
  }
  return out;
}

/** The non-row part with its known growing members capped (both stats locations). */
export function trimRest(rest) {
  if (!isObject(rest)) return rest;
  const out = trimStatsObject(rest);
  if (isObject(out.stats)) out.stats = trimStatsObject(out.stats);
  return out;
}

function scalarMembers(object, keepObjects = []) {
  const out = {};
  for (const [name, value] of Object.entries(object)) {
    if (isSmallScalar(value)) out[name] = value;
    else if (keepObjects.includes(name) && isObject(value)) {
      out[name] = Object.fromEntries(Object.entries(value).filter(([, inner]) => isSmallScalar(inner)));
    }
  }
  return out;
}

/** Bounded fallback: scalar members and byStatus only, at both levels. */
export function skeletonRest(rest) {
  if (!isObject(rest)) return rest;
  const out = scalarMembers(rest, ["byStatus"]);
  if (isObject(rest.stats)) out.stats = scalarMembers(rest.stats, ["byStatus"]);
  return out;
}

/**
 * Builds the light copy from the value without its row lists (`rest`) plus,
 * per list location, the head rows and the total. A value without any row
 * list is still flagged (at `stats` if it has one, else at the top) so the
 * client knows the full value lives on the server.
 */
export function assembleLightValue(rest, lists) {
  if (!isObject(rest)) return null;
  const light = { ...rest };
  let found = false;
  const place = (location, list) => {
    let holder = light;
    for (const part of location) {
      holder[part] = isObject(holder[part]) ? { ...holder[part] } : {};
      holder = holder[part];
    }
    holder.latestUrls = (Array.isArray(list.head) ? list.head : []).slice(0, LIGHT_LATEST_URLS).map(lightEntry);
    holder[LIGHT_FLAG] = true;
    holder[LIGHT_TOTAL] = Number(list.total) || 0;
  };
  LIST_LOCATIONS.forEach((location, index) => {
    if (!lists[index]) return;
    found = true;
    place(location, lists[index]);
  });
  if (!found) place(isObject(rest.stats) ? ["stats"] : [], { head: [], total: 0 });
  return light;
}

/**
 * The one rule both list paths use: trimmed copy if it fits LIGHT_VALUE_LIMIT,
 * else a scalar skeleton with the row heads, else the skeleton alone.
 * `restSize` is the size of the non-row part (above REST_FETCH_LIMIT the
 * skeleton is used directly; the SQL path then fetches only those members).
 */
export function finalizeLight(rest, lists, restSize) {
  if (!isObject(rest)) return null;
  if (restSize <= REST_FETCH_LIMIT) {
    const trimmed = assembleLightValue(trimRest(rest), lists);
    if (jsonByteSize(trimmed) <= LIGHT_VALUE_LIMIT) return trimmed;
  }
  const skeleton = skeletonRest(rest);
  const withRows = assembleLightValue(skeleton, lists);
  if (jsonByteSize(withRows) <= LIGHT_VALUE_LIMIT) return withRows;
  return assembleLightValue(skeleton, lists.map((list) => list && { head: [], total: list.total }));
}

function withoutLists(value) {
  const rest = { ...value };
  LIST_LOCATIONS.forEach((location) => {
    if (!location.length) {
      delete rest.latestUrls;
      return;
    }
    let holder = rest;
    for (const part of location) {
      if (!isObject(holder[part])) return;
      holder[part] = { ...holder[part] };
      holder = holder[part];
    }
    delete holder.latestUrls;
  });
  return rest;
}

/** Light copy of a crawl-shaped object (never null for an object). */
export function lightenCrawlValue(value) {
  if (!isObject(value)) return null;
  const lists = LIST_LOCATIONS.map((location) => {
    const list = holderAt(value, location)?.latestUrls;
    return Array.isArray(list) ? { head: list.slice(0, LIGHT_LATEST_URLS), total: list.length } : null;
  });
  const rest = withoutLists(value);
  return finalizeLight(rest, lists, jsonByteSize(rest));
}

/**
 * Pure, in-Node list shaping of one project's project_data.
 * Returns { projectData, omitted, omittedTotal }.
 */
export function shapeProjectDataForList(projectData, { sizeOf = jsonByteSize } = {}) {
  const source = isObject(projectData) ? projectData : {};
  const shaped = {};
  const omitted = {};
  for (const key of Object.keys(source)) {
    const value = source[key];
    const size = sizeOf(value);
    if (size <= LIST_KEY_LIMIT) {
      shaped[key] = value;
      continue;
    }
    omitted[key] = size;
    // Crawl objects are always present (as a light copy), never just omitted.
    if (isCrawlLikeKey(key) && isObject(value)) shaped[key] = lightenCrawlValue(value);
  }
  return finishShape(shaped, omitted);
}

function finishShape(projectData, omitted) {
  const omittedTotal = Object.values(omitted).reduce((sum, bytes) => sum + bytes, 0);
  return { projectData, omitted, omittedTotal };
}

/* ------------------------------------------------------------------ *
 * SQL list loader
 * ------------------------------------------------------------------ */

// When the SQL path fails (JSON_TABLE/JSON_STORAGE_SIZE missing, or a
// transient error) the Node path is used until this time, then SQL is retried.
let sqlShapingRetryAt = 0;

/** Test hook. */
export function resetListShapingFallback() {
  sqlShapingRetryAt = 0;
}

function parseJsonValue(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/**
 * Loads shaped project_data for the given user_projects.id values.
 * Returns Map(String(id) -> { projectData, omitted, omittedTotal }).
 *
 * Preferred path: MySQL measures each key (JSON_TABLE over JSON_KEYS) and the
 * large values never leave the server. If that fails (MySQL < 8.0.4, MariaDB)
 * it shapes one row at a time in Node for SQL_SHAPING_RETRY_MS, then retries
 * SQL. Each switch is logged once.
 */
export async function loadShapedProjectData(db, ids, { log = console, now = Date.now } = {}) {
  const result = new Map();
  if (!ids.length) return result;
  if (now() >= sqlShapingRetryAt) {
    try {
      const shaped = await loadShapedViaSql(db, ids);
      if (sqlShapingRetryAt) log?.warn?.("[projects] SQL list shaping available again");
      sqlShapingRetryAt = 0;
      return shaped;
    } catch (error) {
      if (!sqlShapingRetryAt) {
        log?.warn?.(`[projects] SQL list shaping unavailable (${error?.code || error?.message}); shaping in Node, retrying SQL in ${SQL_SHAPING_RETRY_MS / 60000} min`);
      }
      sqlShapingRetryAt = now() + SQL_SHAPING_RETRY_MS;
    }
  }
  for (const id of ids) {
    const row = (await db.query(`SELECT id, project_data FROM user_projects WHERE id = ?`, [id]))[0];
    if (!row) continue;
    result.set(String(row.id), shapeProjectDataForList(parseObjectJson(row.project_data)));
  }
  return result;
}

function parseObjectJson(value) {
  const parsed = parseJsonValue(value);
  return isObject(parsed) ? parsed : {};
}

function childPath(path, key) {
  return `${path}."${String(key).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function parseKeyList(value) {
  const parsed = parseJsonValue(value);
  return Array.isArray(parsed) ? parsed.map(String) : null;
}

/** `JSON_OBJECT(k1, JSON_EXTRACT(project_data, p1), ...)` for the given keys. */
function jsonObjectOf(entries, params) {
  if (!entries.length) return "JSON_OBJECT()";
  const parts = entries.map(({ name, expr, exprParams }) => {
    params.push(name, ...exprParams);
    return `?, ${expr}`;
  });
  return `JSON_OBJECT(${parts.join(", ")})`;
}

const extractEntry = (name, path) => ({ name, expr: "JSON_EXTRACT(project_data, ?)", exprParams: [path] });

/*
 * Cost notes (MySQL 9.1, 112 MB seed): JSON_STORAGE_SIZE(JSON_EXTRACT()) per
 * key ~90 ms for all rows, LENGTH(JSON_EXTRACT()) ~760 ms (it serializes);
 * JSON_REMOVE on a 60 MB document ~1.5 s (it rebuilds it). So sizes use
 * JSON_STORAGE_SIZE and kept values are picked out with JSON_EXTRACT rather
 * than cutting the big ones away.
 */
async function loadShapedViaSql(db, ids) {
  const placeholders = ids.map(() => "?").join(", ");
  // No ORDER BY / GROUP BY: nothing here touches the sort buffer.
  const sizeRows = await db.query(
    `SELECT p.id AS id, jt.k AS k,
            JSON_STORAGE_SIZE(JSON_EXTRACT(p.project_data, CONCAT('$.', JSON_QUOTE(jt.k)))) AS bytes
       FROM user_projects p,
            JSON_TABLE(
              JSON_KEYS(CASE WHEN JSON_TYPE(p.project_data) = 'OBJECT' THEN p.project_data ELSE JSON_OBJECT() END),
              '$[*]' COLUMNS (k VARCHAR(1024) PATH '$')
            ) AS jt
      WHERE p.id IN (${placeholders})`,
    ids
  );

  const plans = new Map(ids.map((id) => [String(id), { keep: [], big: [] }]));
  for (const row of sizeRows) {
    const plan = plans.get(String(row.id));
    if (!plan) continue;
    const bytes = Number(row.bytes) || 0;
    if (bytes > LIST_KEY_LIMIT) plan.big.push({ key: row.k, bytes });
    else plan.keep.push(row.k);
  }

  const result = new Map();
  const smallIds = [...plans.entries()].filter(([, plan]) => !plan.big.length).map(([id]) => id);
  if (smallIds.length) {
    const rows = await db.query(
      `SELECT id, project_data FROM user_projects WHERE id IN (${smallIds.map(() => "?").join(", ")})`,
      smallIds
    );
    rows.forEach((row) => result.set(String(row.id), finishShape(parseObjectJson(row.project_data), {})));
  }

  const bigIds = [...plans.entries()].filter(([, plan]) => plan.big.length).map(([id]) => id);
  const shapes = await loadCrawlShapes(
    db,
    bigIds.filter((id) => plans.get(id).big.some(({ key }) => isCrawlLikeKey(key)))
  );

  for (const id of bigIds) {
    const plan = plans.get(id);
    const lightKeys = plan.big
      .map(({ key }) => key)
      .filter((key) => isCrawlLikeKey(key) && isLightenable(shapes.get(id)?.[key]));

    // A huge non-row part is not fetched: only its scalar members (and
    // byStatus) are, which is all the skeleton copy keeps anyway.
    const memberTypes = await loadMemberTypes(
      db,
      id,
      lightKeys.filter((key) => restSizeOf(shapes.get(id)[key]) > REST_FETCH_LIMIT).map((key) => [key, shapes.get(id)[key]])
    );

    // One row: the kept keys plus, per light key, its value without row lists.
    const params = [];
    const selects = [`${jsonObjectOf(plan.keep.map((key) => extractEntry(key, keyPath(key))), params)} AS project_data`];
    lightKeys.forEach((key, index) => {
      selects.push(`${restExpression(key, shapes.get(id)[key], params, memberTypes.get(key))} AS rest${index}`);
    });
    const row = (await db.query(`SELECT ${selects.join(", ")} FROM user_projects WHERE id = ?`, [...params, id]))[0];
    if (!row) continue;

    const heads = await loadListHeads(db, id, lightKeys.map((key) => [key, shapes.get(id)[key]]));
    const projectData = parseObjectJson(row.project_data);
    const omitted = {};
    for (const { key, bytes } of plan.big) {
      omitted[key] = bytes;
      const index = lightKeys.indexOf(key);
      if (index < 0) continue;
      const shape = shapes.get(id)[key];
      const lists = LIST_LOCATIONS.map((_, loc) =>
        shape.lists[loc].type === "ARRAY" ? { head: heads.get(JSON.stringify([key, loc])) || [], total: shape.lists[loc].length } : null
      );
      const light = finalizeLight(parseJsonValue(row[`rest${index}`]), lists, restSizeOf(shape));
      if (light) projectData[key] = light;
    }
    result.set(id, finishShape(projectData, omitted));
  }
  return result;
}

/** Every crawl-shaped object gets a light copy (only non-objects are omitted). */
function isLightenable(shape) {
  return Boolean(shape && shape.type === "OBJECT");
}

function restSizeOf(shape) {
  return Math.max(0, shape.size - shape.listSize);
}

const SCALAR_JSON_TYPES = new Set(["NULL", "BOOLEAN", "INTEGER", "UNSIGNED INTEGER", "DOUBLE", "DECIMAL", "STRING"]);

/**
 * JSON types of the top-level and stats members of the given keys (one
 * query). Returns Map(key -> { top: {name: type}, stats: {name: type} }).
 */
async function loadMemberTypes(db, id, keyShapes) {
  const types = new Map();
  if (!keyShapes.length) return types;
  const params = [];
  const columns = [];
  const slots = [];
  for (const [key, shape] of keyShapes) {
    const base = keyPath(key);
    const statsPath = childPath(base, "stats");
    const entry = { top: {}, stats: {} };
    types.set(key, entry);
    shape.topKeys.forEach((name) => {
      params.push(childPath(base, name));
      slots.push([entry.top, name]);
      columns.push(`JSON_TYPE(JSON_EXTRACT(project_data, ?)) AS m${columns.length}`);
    });
    if (shape.statsType === "OBJECT") {
      shape.statsKeys.forEach((name) => {
        params.push(childPath(statsPath, name));
        slots.push([entry.stats, name]);
        columns.push(`JSON_TYPE(JSON_EXTRACT(project_data, ?)) AS m${columns.length}`);
      });
    }
  }
  if (!columns.length) return types;
  const row = (await db.query(`SELECT ${columns.join(", ")} FROM user_projects WHERE id = ?`, [...params, id]))[0] || {};
  slots.forEach(([target, name], index) => {
    target[name] = row[`m${index}`];
  });
  return types;
}

/** One query: type, keys and sizes of every crawl-shaped key of the given rows. */
async function loadCrawlShapes(db, ids) {
  const shapes = new Map();
  if (!ids.length) return shapes;
  const params = [];
  const columns = CRAWL_LIKE_KEYS.flatMap((key, k) => {
    const base = keyPath(key);
    const statsPath = childPath(base, "stats");
    const listPaths = LIST_LOCATIONS.map((location) => `${base}${locationPath(location).slice(1)}`);
    params.push(base, base, statsPath, statsPath, base, ...listPaths);
    const listColumns = listPaths.map((listPath, loc) => {
      params.push(listPath, listPath);
      return `JSON_TYPE(JSON_EXTRACT(project_data, ?)) AS lt${k}_${loc}, JSON_LENGTH(project_data, ?) AS ln${k}_${loc}`;
    });
    return [
      `JSON_TYPE(JSON_EXTRACT(project_data, ?)) AS t${k}`,
      `JSON_KEYS(project_data, ?) AS top${k}`,
      `JSON_TYPE(JSON_EXTRACT(project_data, ?)) AS st${k}`,
      `JSON_KEYS(project_data, ?) AS sk${k}`,
      `JSON_STORAGE_SIZE(JSON_EXTRACT(project_data, ?)) AS size${k}`,
      `${listPaths.map(() => "COALESCE(JSON_STORAGE_SIZE(JSON_EXTRACT(project_data, ?)), 0)").join(" + ")} AS lsize${k}`,
      ...listColumns,
    ];
  });
  const rows = await db.query(
    `SELECT id, ${columns.join(", ")} FROM user_projects WHERE id IN (${ids.map(() => "?").join(", ")})`,
    [...params, ...ids]
  );
  for (const row of rows) {
    const byKey = {};
    CRAWL_LIKE_KEYS.forEach((key, k) => {
      byKey[key] = {
        type: row[`t${k}`],
        topKeys: parseKeyList(row[`top${k}`]) || [],
        statsType: row[`st${k}`],
        statsKeys: parseKeyList(row[`sk${k}`]) || [],
        size: Number(row[`size${k}`]) || 0,
        listSize: Number(row[`lsize${k}`]) || 0,
        lists: LIST_LOCATIONS.map((_, loc) => ({ type: row[`lt${k}_${loc}`], length: Number(row[`ln${k}_${loc}`]) || 0 })),
      };
    });
    shapes.set(String(row.id), byKey);
  }
  return shapes;
}

/**
 * SQL for the value at `key` minus its row lists, rebuilt from its members.
 * With `memberTypes` (huge non-row part) only scalar members, byStatus and
 * the stats object (likewise filtered) are included - what skeletonRest keeps.
 */
function restExpression(key, shape, params, memberTypes = null) {
  const base = keyPath(key);
  const statsPath = childPath(base, "stats");
  const wanted = (types, name) =>
    !memberTypes || name === "byStatus" || SCALAR_JSON_TYPES.has(types[name]);
  const entries = shape.topKeys
    .filter((name) => name !== "latestUrls")
    .filter((name) => (name === "stats" && shape.statsType === "OBJECT") || wanted(memberTypes?.top || {}, name))
    .map((name) => {
      if (name !== "stats" || shape.statsType !== "OBJECT") return extractEntry(name, childPath(base, name));
      const statsParams = [];
      const statsExpr = jsonObjectOf(
        shape.statsKeys
          .filter((statKey) => statKey !== "latestUrls" && wanted(memberTypes?.stats || {}, statKey))
          .map((statKey) => extractEntry(statKey, childPath(statsPath, statKey))),
        statsParams
      );
      return { name, expr: statsExpr, exprParams: statsParams };
    });
  return jsonObjectOf(entries, params);
}

/** Single-quoted SQL literal (used only for JSON_TABLE row paths, which must be literals). */
function sqlLiteral(text) {
  return `'${String(text).replace(/\\/g, "\\\\").replace(/'/g, "''")}'`;
}

const NUMERIC_JSON_TYPES = new Set(["INTEGER", "UNSIGNED INTEGER", "DOUBLE", "DECIMAL"]);

/**
 * Newest LIGHT_LATEST_URLS rows of each list, projected server-side to
 * LIGHT_ENTRY_FIELDS; an outlinks array is counted, never sent. JSON_TABLE
 * runs over the stored document with a literal range row path, which is far
 * cheaper than extracting the head first. Returns
 * Map(JSON.stringify([key, loc]) -> rows in list order).
 */
async function loadListHeads(db, id, keyShapes) {
  const heads = new Map();
  const parts = [];
  const params = [];
  const scalarFields = LIGHT_ENTRY_FIELDS.filter((field) => field !== "outlinks");
  const columns = scalarFields.map((field, i) => `f${i} JSON PATH ${sqlLiteral(`$."${field}"`)}`).join(", ");
  const outlinksPath = "CONCAT(?, '[', jt.ord - 1, '].outlinks')";
  for (const [key, shape] of keyShapes) {
    LIST_LOCATIONS.forEach((location, loc) => {
      if (shape.lists[loc].type !== "ARRAY" || !shape.lists[loc].length) return;
      const listPath = `${keyPath(key)}${locationPath(location).slice(1)}`;
      parts.push(
        `SELECT ? AS list_key, jt.ord AS ord, ${scalarFields.map((_, i) => `jt.f${i} AS f${i}`).join(", ")},
                JSON_TYPE(JSON_EXTRACT(p.project_data, ${outlinksPath})) AS ot,
                JSON_LENGTH(p.project_data, ${outlinksPath}) AS olen,
                IF(JSON_TYPE(JSON_EXTRACT(p.project_data, ${outlinksPath})) IN ('INTEGER', 'UNSIGNED INTEGER', 'DOUBLE', 'DECIMAL'),
                   JSON_EXTRACT(p.project_data, ${outlinksPath}), NULL) AS oval
           FROM user_projects p,
                JSON_TABLE(p.project_data, ${sqlLiteral(`${listPath}[0 to ${LIGHT_LATEST_URLS - 1}]`)}
                  COLUMNS (ord FOR ORDINALITY, ${columns})) AS jt
          WHERE p.id = ?`
      );
      // list_key, the four outlinks path placeholders (ot, olen, IF test, IF value), id.
      params.push(JSON.stringify([key, loc]), listPath, listPath, listPath, listPath, id);
    });
  }
  if (!parts.length) return heads;
  const rows = await db.query(parts.join(" UNION ALL "), params);
  for (const row of rows) {
    const entry = {};
    for (const field of LIGHT_ENTRY_FIELDS) {
      if (field === "outlinks") {
        if (row.ot === "ARRAY") entry.outlinks = Number(row.olen);
        else if (NUMERIC_JSON_TYPES.has(row.ot)) entry.outlinks = Number(row.oval);
        continue;
      }
      // mysql2 already decodes JSON columns; a JSON string arrives as a JS string.
      const value = row[`f${scalarFields.indexOf(field)}`];
      if (value !== null && value !== undefined) entry[field] = value;
    }
    if (!heads.has(row.list_key)) heads.set(row.list_key, []);
    heads.get(row.list_key).push({ ord: Number(row.ord), entry });
  }
  // Ordered in Node: no ORDER BY, so no sort buffer is involved.
  for (const [listKey, list] of heads) {
    heads.set(listKey, list.sort((x, y) => x.ord - y.ord).map(({ entry }) => entry));
  }
  return heads;
}

/* ------------------------------------------------------------------ *
 * Write guards
 * ------------------------------------------------------------------ */

let outlinksLogged = false;

/**
 * Normalizes a crawl value before it is stored. Every row is kept. Per-row
 * `outlinks` that is not a number becomes its count (an array) or is dropped:
 * every reader treats it as a count (CrawlLog renders it, InternalLinks /
 * LinkExplorer / StructureExplorer use it as `inlinks`); link URLs come from
 * the row's `links`/`resources`, which are untouched. Other fields are
 * untouched.
 *
 * `rowCap` is for the manual maintenance script only (it DROPS older rows);
 * the API never passes it.
 */
export function normalizeCrawlValueForStorage(value, { log = console, rowCap = Infinity } = {}) {
  if (!isObject(value)) return { value, changed: false };
  let changed = false;
  let next = value;
  LIST_LOCATIONS.forEach((location) => {
    const holder = holderAt(next, location);
    if (!holder || !Array.isArray(holder.latestUrls)) return;
    const list = holder.latestUrls;
    const needsCap = list.length > rowCap;
    const needsStrip = list.some((row) => isObject(row) && row.outlinks !== undefined && typeof row.outlinks !== "number");
    if (!needsCap && !needsStrip) return;
    changed = true;
    const rows = (needsCap ? list.slice(0, rowCap) : list).map((row) => {
      if (!isObject(row) || row.outlinks === undefined || typeof row.outlinks === "number") return row;
      const { outlinks, ...restRow } = row;
      return Array.isArray(outlinks) ? { ...restRow, outlinks: outlinks.length } : restRow;
    });
    next = replaceAt(next, location, { ...holder, latestUrls: rows });
  });
  if (changed && !outlinksLogged && rowCap === Infinity) {
    outlinksLogged = true;
    log?.warn?.("[projects] crawl row outlinks lists reduced to counts before saving");
  }
  return { value: next, changed };
}

function replaceAt(value, location, holder) {
  if (!location.length) return holder;
  const [head, ...tail] = location;
  return { ...value, [head]: replaceAt(value[head], tail, holder) };
}

/** Removes the light flags (and the truncated list) wherever they appear. */
function stripLightList(value) {
  let next = value;
  const flaggedPaths = [];
  LIST_LOCATIONS.forEach((location) => {
    const holder = holderAt(next, location);
    if (!holder || holder[LIGHT_FLAG] !== true) return;
    const { [LIGHT_FLAG]: _flag, [LIGHT_TOTAL]: _total, latestUrls: _list, ...restHolder } = holder;
    next = replaceAt(next, location, restHolder);
    flaggedPaths.push(locationPath(location));
  });
  return { value: next, flaggedPaths };
}

/** Removes only the flags, keeping the (truncated) list. */
function stripLightFlagsOnly(value) {
  let next = value;
  LIST_LOCATIONS.forEach((location) => {
    const holder = holderAt(next, location);
    if (!holder || !(LIGHT_FLAG in holder || LIGHT_TOTAL in holder)) return;
    const { [LIGHT_FLAG]: _flag, [LIGHT_TOTAL]: _total, ...restHolder } = holder;
    next = replaceAt(next, location, restHolder);
  });
  return next;
}

/**
 * Plans the write of one crawl-shaped key.
 *
 * @param incoming        value sent by the client
 * @param existingRest    stored value without its row lists (auditor merge only)
 * @param storedListPaths list locations that exist in the stored value
 * @param mergeExisting   true for `auditor` (shallow merge of value and stats)
 * @returns { value, preservePaths } - preservePaths are value-relative JSON
 *          paths whose stored content must be kept SQL-side.
 */
export function planCrawlKeyWrite({ incoming, existingRest = null, storedListPaths = [], mergeExisting = false, log } = {}) {
  if (!isObject(incoming)) return { value: incoming, preservePaths: [] };
  const { value: unflagged, flaggedPaths } = stripLightList(incoming);
  let value = unflagged;
  if (mergeExisting && isObject(existingRest)) {
    value = {
      ...existingRest,
      ...value,
      stats: { ...(isObject(existingRest.stats) ? existingRest.stats : {}), ...(isObject(value.stats) ? value.stats : {}) },
    };
  }
  const preservePaths = [];
  for (const path of storedListPaths) {
    const location = LIST_LOCATIONS.find((loc) => locationPath(loc) === path);
    if (!location) continue;
    const holder = holderAt(value, location);
    const hasIncomingList = holder && Array.isArray(holder.latestUrls);
    // A light write never replaces the stored list; a merging write without a
    // list keeps the stored one (old `{...existing.stats, ...incoming.stats}`).
    if (flaggedPaths.includes(path) || (mergeExisting && !hasIncomingList)) preservePaths.push(path);
  }
  // A flagged list with nothing stored to preserve is all there is: keep it.
  if (flaggedPaths.some((path) => !preservePaths.includes(path))) {
    value = stripLightFlagsOnly(restoreLightLists(value, incoming, flaggedPaths.filter((p) => !preservePaths.includes(p))));
  }
  value = normalizeCrawlValueForStorage(value, { log }).value;
  return { value, preservePaths };
}

function restoreLightLists(value, incoming, paths) {
  let next = value;
  for (const path of paths) {
    const location = LIST_LOCATIONS.find((loc) => locationPath(loc) === path);
    const source = holderAt(incoming, location);
    const holder = holderAt(next, location) || {};
    next = replaceAt(next, location, { ...holder, latestUrls: source?.latestUrls || [] });
  }
  return next;
}

/** Rejects a single value that cannot be written in one MySQL packet. */
export function serializeForStorage(value, label = "value") {
  const json = JSON.stringify(value === undefined ? null : value);
  const bytes = Buffer.byteLength(json, "utf8");
  if (bytes > MAX_VALUE_BYTES) {
    const error = new Error(
      `${label} is too large to save (${(bytes / 1048576).toFixed(1)} MB, limit ${MAX_VALUE_BYTES / 1048576} MB)`
    );
    error.status = 413;
    throw error;
  }
  return json;
}

/** JSON with object keys sorted, so equal documents compare equal. */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .filter((key) => value[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value === undefined ? null : value);
}

/*
 * Write cost notes (MySQL 9.1, 60 MB document): `project_data =
 * JSON_SET(project_data, path, small)` replacing an existing value is an
 * in-place partial update (~230 ms). Wrapping the column (CASE/IF/COALESCE),
 * adding a new key or growing a value forces a full rebuild (2-5 s). So
 * patches keep the bare `JSON_SET(JSON_REMOVE(project_data, ...), ...)` form,
 * a separate statement handles a NULL/non-object document, and crawl writes
 * that keep the stored rows touch only the fields that changed.
 */

/**
 * Builds `project_data = JSON_SET(JSON_REMOVE(project_data, ...), ...)` from
 * path-level writes. `sets` are { path, json }, `removes` are paths.
 * Returns null when there is nothing to write.
 */
export function buildProjectDataPatch({ sets = [], removes = [], base = "project_data" } = {}) {
  if (!sets.length && !removes.length) return null;
  let expr = base;
  const params = [];
  if (removes.length) {
    expr = `JSON_REMOVE(${expr}, ${removes.map(() => "?").join(", ")})`;
    params.push(...removes);
  }
  if (sets.length) {
    expr = `JSON_SET(${expr}, ${sets.map(() => "?, CAST(? AS JSON)").join(", ")})`;
    sets.forEach(({ path, json }) => params.push(path, json));
  }
  return { sql: `project_data = ${expr}`, params };
}

/**
 * Applies prepared key writes (see prepareKeyWrite) plus whole-key removals to
 * the rows matching `where`. Only the named paths change.
 */
// Base document for the fallback statement: NULL or a non-object becomes {}.
const OBJECT_OR_EMPTY = "CASE WHEN JSON_TYPE(project_data) = 'OBJECT' THEN project_data ELSE JSON_OBJECT() END";

export async function applyProjectDataWrites(db, { where, whereParams, writes = [], removeKeys = [] }) {
  const sets = writes.flatMap((write) => write.sets || []);
  const removes = [...removeKeys.map(keyPath), ...writes.flatMap((write) => write.removes || [])];
  const patch = buildProjectDataPatch({ sets, removes });
  if (!patch) return { written: false };
  // Fast path: the bare column form, which MySQL can update in place.
  const result = await db.update(
    `UPDATE user_projects SET ${patch.sql}, updated_at = NOW()
      WHERE ${where} AND JSON_TYPE(project_data) = 'OBJECT'`,
    [...patch.params, ...whereParams]
  );
  if (Number(result?.affectedRows) > 0) return { written: true };
  // No object row matched: the document is NULL/non-object (or the row is
  // gone). One statement with an object-or-{} base covers that and any
  // concurrent writer that made it an object meanwhile - never a lost write.
  const fallback = buildProjectDataPatch({ sets, removes, base: OBJECT_OR_EMPTY });
  await db.update(`UPDATE user_projects SET ${fallback.sql}, updated_at = NOW() WHERE ${where}`, [
    ...fallback.params,
    ...whereParams,
  ]);
  return { written: true };
}

/**
 * Reads what planCrawlKeyWrite needs - the stored value without its row
 * lists, rebuilt from its members so a 50 MB crawl never crosses the wire.
 */
export async function probeCrawlKey(db, { where, whereParams, key }) {
  const base = keyPath(key);
  const statsPath = childPath(base, "stats");
  const listPaths = LIST_LOCATIONS.map((location) => `${base}${locationPath(location).slice(1)}`);
  const shapeRow = (await db.query(
    `SELECT JSON_TYPE(JSON_EXTRACT(project_data, ?)) AS type,
            JSON_KEYS(project_data, ?) AS topKeys,
            JSON_TYPE(JSON_EXTRACT(project_data, ?)) AS statsType,
            JSON_KEYS(project_data, ?) AS statsKeys,
            ${listPaths.map((_, i) => `JSON_TYPE(JSON_EXTRACT(project_data, ?)) AS list${i}`).join(", ")}
       FROM user_projects WHERE ${where} LIMIT 1`,
    [base, base, statsPath, statsPath, ...listPaths, ...whereParams]
  ))[0];
  if (!shapeRow) return null;
  const storedListPaths = LIST_LOCATIONS.map(locationPath).filter((_, i) => shapeRow[`list${i}`] === "ARRAY");
  if (shapeRow.type !== "OBJECT") return { existingRest: null, storedListPaths };
  const shape = {
    topKeys: parseKeyList(shapeRow.topKeys) || [],
    statsType: shapeRow.statsType,
    statsKeys: parseKeyList(shapeRow.statsKeys) || [],
  };
  const params = [];
  const expr = restExpression(key, shape, params);
  const row = (await db.query(`SELECT ${expr} AS rest FROM user_projects WHERE ${where} LIMIT 1`, [...params, ...whereParams]))[0];
  return { existingRest: parseJsonValue(row?.rest), storedListPaths };
}

/** A whole-key write with no crawl guard (used to re-sync stored copies). */
export function wholeKeyWrite(key, value) {
  const json = serializeForStorage(value, `project_data.${key}`);
  return { key, value, json, keyLevel: true, sets: [{ path: keyPath(key), json }], removes: [] };
}

/**
 * Field-level diff of a crawl value against the stored remainder (both
 * without the preserved row lists): top-level members, and members of
 * `stats` when both sides have a stats object.
 */
/*
 * For a LIGHT write (lightOnly) only members a light copy carries faithfully
 * are written - small scalars and byStatus. Issue evidence, the minute series
 * and anything a skeleton copy dropped are trimmed or missing in a light copy,
 * so they are never written or removed from it.
 */
function diffCrawlFields(key, next, stored, { lightOnly = false } = {}) {
  const base = keyPath(key);
  const sets = [];
  const removes = [];
  const compare = (path, nextObject, storedObject, skip) => {
    const names = new Set([...Object.keys(nextObject), ...Object.keys(storedObject)]);
    for (const name of names) {
      if (skip(name)) continue;
      const fieldPath = childPath(path, name);
      const faithful = isSmallScalar(nextObject[name]) || name === "byStatus";
      if (lightOnly && !faithful) continue;
      if (!(name in nextObject) || nextObject[name] === undefined) {
        if (name in storedObject) removes.push(fieldPath);
      } else if (!(name in storedObject) || canonicalJson(nextObject[name]) !== canonicalJson(storedObject[name])) {
        sets.push({ path: fieldPath, json: serializeForStorage(nextObject[name], `project_data.${key}.${name}`) });
      }
    }
  };
  const statsBoth = isObject(next.stats) && isObject(stored.stats);
  compare(base, next, stored, (name) => statsBoth && name === "stats");
  if (statsBoth) compare(childPath(base, "stats"), next.stats, stored.stats, () => false);
  return { sets, removes };
}

/**
 * Prepares one key for applyProjectDataWrites.
 *
 * Ordinary keys are written whole. Crawl-shaped keys are capped, and when
 * the stored row list must be kept (a light copy, or an auditor merge that
 * sends no rows) only the changed fields are written - an unchanged echo of
 * the list copy writes nothing at all.
 *
 * Returns { key, value, json, keyLevel, sets, removes }.
 */
export async function prepareKeyWrite(db, { where, whereParams, key, value, mergeExisting = false, log }) {
  const whole = (finalValue) => wholeKeyWrite(key, finalValue);
  if (!isCrawlLikeKey(key) || !isObject(value)) return whole(value);

  const needsProbe = mergeExisting || isLightValue(value);
  const probe = needsProbe ? await probeCrawlKey(db, { where, whereParams, key }) : null;
  const plan = planCrawlKeyWrite({
    incoming: value,
    existingRest: probe?.existingRest ?? null,
    storedListPaths: probe?.storedListPaths ?? [],
    mergeExisting,
    log,
  });
  if (!plan.preservePaths.length || !isObject(probe?.existingRest)) return whole(plan.value);

  const { sets, removes } = diffCrawlFields(key, plan.value, probe.existingRest, { lightOnly: isLightValue(value) });
  return { key, value: plan.value, json: null, keyLevel: false, sets, removes };
}

/**
 * Drops whole-key writes whose value equals what is stored, so re-saving the
 * list copy of a project (every project switch does) writes nothing.
 */
export async function dropUnchangedWrites(db, { where, whereParams, writes }) {
  const candidates = writes.filter((write) => write.keyLevel);
  if (!candidates.length) return writes;
  const params = [];
  const columns = candidates.map((write, i) => {
    params.push(keyPath(write.key), keyPath(write.key));
    return `JSON_EXTRACT(project_data, ?) AS v${i}, JSON_CONTAINS_PATH(project_data, 'one', ?) AS c${i}`;
  });
  const row = (await db.query(
    `SELECT ${columns.join(", ")} FROM user_projects WHERE ${where} AND JSON_TYPE(project_data) = 'OBJECT' LIMIT 1`,
    [...params, ...whereParams]
  ))[0];
  if (!row) return writes;
  const unchanged = new Set(
    candidates
      .filter((write, i) => Number(row[`c${i}`]) === 1 && canonicalJson(row[`v${i}`]) === canonicalJson(write.value))
      .map((write) => write.key)
  );
  return writes.filter((write) => !(write.keyLevel && unchanged.has(write.key)));
}

/** Client-side list artefacts that must never be written back. */
export function stripListArtifactsFromProjectData(projectData) {
  if (!isObject(projectData)) return {};
  const out = {};
  for (const [key, value] of Object.entries(projectData)) {
    if (isLightValue(value)) continue;
    out[key] = value;
  }
  return out;
}
