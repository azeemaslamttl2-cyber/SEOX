// Brand Radar client cache: a global in-memory layer in front of localStorage, both scoped to user + project.
// The database stays the source of truth; this only lets a page paint saved data before the request returns.
// Rules: a project never reads another project's entry; an empty or failed answer never replaces a good one.

const PREFIX = "seox.brandradar.v1";
const MAX_ENTRIES_PER_PROJECT = 40;
// A cached answer younger than this is shown without asking the server again.
export const CLIENT_FRESH_MS = 10 * 60 * 1000;

const memory = new Map();
const listeners = new Set();

function hash(text) {
  let h = 5381;
  for (let i = 0; i < text.length; i += 1) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

export function scopeKey(userId, projectId) {
  return `${PREFIX}:${userId || "anon"}:${projectId || "none"}`;
}

/** Same request body -> same key, regardless of property order. */
export function entryKey(userId, projectId, body) {
  const { retry, ...rest } = body || {};
  const stable = JSON.stringify(rest, Object.keys(rest).sort());
  return `${scopeKey(userId, projectId)}:${hash(stable)}`;
}

/** Whether a DataForSEO answer carries records (an empty one must not replace saved data). */
export function hasRecords(payload) {
  if (!payload || typeof payload !== "object") return false;
  if (Array.isArray(payload.brands) && payload.brands.length) return true;
  if (Array.isArray(payload.results) && payload.results.length) return true;
  return false;
}

function storage() {
  try { return typeof window !== "undefined" ? window.localStorage : null; } catch { return null; }
}

export function readEntry(key) {
  if (memory.has(key)) return memory.get(key);
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(key);
    if (!raw) return null;
    const entry = JSON.parse(raw);
    if (!entry || typeof entry !== "object" || !entry.data) return null;
    memory.set(key, entry);
    return entry;
  } catch {
    return null;
  }
}

function prune(store, scope) {
  const rows = [];
  for (let i = 0; i < store.length; i += 1) {
    const key = store.key(i);
    if (key && key.startsWith(`${scope}:`)) {
      try { rows.push({ key, at: JSON.parse(store.getItem(key))?.cachedAt || 0 }); } catch { rows.push({ key, at: 0 }); }
    }
  }
  rows.sort((a, b) => a.at - b.at);
  rows.slice(0, Math.max(0, rows.length - MAX_ENTRIES_PER_PROJECT + 1)).forEach((row) => { store.removeItem(row.key); memory.delete(row.key); });
}

/** Stores a good answer in memory and localStorage. Returns the entry, or null when the answer was not worth keeping. */
export function writeEntry(key, scope, payload) {
  if (!hasRecords(payload)) return null;
  const entry = {
    data: payload,
    collectedAt: payload.collected_at || null,
    source: payload.source || "",
    cachedAt: Date.now(),
  };
  memory.set(key, entry);
  const store = storage();
  if (store) {
    try {
      prune(store, scope);
      store.setItem(key, JSON.stringify(entry));
    } catch {
      // Quota or private mode: the in-memory copy still serves this session.
    }
  }
  listeners.forEach((fn) => { try { fn(key, entry); } catch { /* listener errors must not break a write */ } });
  return entry;
}

export function isFresh(entry, now = Date.now()) {
  return Boolean(entry) && now - Number(entry.cachedAt || 0) < CLIENT_FRESH_MS;
}

/** Most recent collection time held for a project, across all of its Brand Radar requests. */
export function latestCollectedAt(userId, projectId) {
  const scope = `${scopeKey(userId, projectId)}:`;
  let best = null;
  const consider = (entry) => {
    const at = entry?.collectedAt || (entry?.cachedAt ? new Date(entry.cachedAt).toISOString() : null);
    if (at && (!best || at > best)) best = at;
  };
  memory.forEach((entry, key) => { if (key.startsWith(scope)) consider(entry); });
  const store = storage();
  if (store) {
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i);
      if (key && key.startsWith(scope) && !memory.has(key)) {
        try { consider(JSON.parse(store.getItem(key))); } catch { /* skip a corrupt entry */ }
      }
    }
  }
  return best;
}

/** Drops one project's cached answers (project removed). Other projects and the database are untouched. */
export function clearProjectCache(projectId) {
  if (!projectId) return;
  const marker = `:${projectId}:`;
  const match = (key) => key.startsWith(`${PREFIX}:`) && `${key}:`.includes(marker);
  Array.from(memory.keys()).filter(match).forEach((key) => memory.delete(key));
  const store = storage();
  if (!store) return;
  const doomed = [];
  for (let i = 0; i < store.length; i += 1) {
    const key = store.key(i);
    if (key && match(key)) doomed.push(key);
  }
  doomed.forEach((key) => store.removeItem(key));
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// Per-project Brand Radar setup (brand, domain, competitors) the person typed on the landing page.
export function readProjectConfig(userId, projectId) {
  const store = storage();
  if (!store || !projectId) return null;
  try { return JSON.parse(store.getItem(`seox.brandradar.config.v1:${userId || "anon"}:${projectId}`) || "null"); } catch { return null; }
}

export function writeProjectConfig(userId, projectId, config) {
  const store = storage();
  if (!store || !projectId) return;
  try { store.setItem(`seox.brandradar.config.v1:${userId || "anon"}:${projectId}`, JSON.stringify(config)); } catch { /* quota */ }
}
