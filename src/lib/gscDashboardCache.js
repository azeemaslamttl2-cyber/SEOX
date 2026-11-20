// Browser-side snapshot of the dashboard's Search Console numbers.
//
// Layers, fastest first:
//   1. projectDataStore (memory)  - instant while the tab lives; lost on reload.
//   2. this cache (localStorage)  - read synchronously, so the first paint after
//                                   a reload or project switch already has data.
//   3. MySQL tool_results ("gsc") - durable and shared across browsers.
//
// The payload is a few KB (28 daily points, 5 queries, 5 pages) so a write is a
// sub-millisecond JSON.stringify. Only aggregate numbers are stored - never
// tokens or sessions - and entries are keyed by user so accounts never mix.

const PREFIX = "seox.gscDashboard.v1.";

/** How long a stored value is shown without re-asking Google. */
export const GSC_FRESH_MS = 15 * 60 * 1000;
/** "No matching property" / "Connect GSC" can change as soon as the user connects. */
export const GSC_SKIPPED_FRESH_MS = 3 * 60 * 1000;

function keyFor(userId, projectId) {
  return userId && projectId ? `${PREFIX}${userId}.${projectId}` : "";
}

export function readGscDashboardCache(userId, projectId) {
  const key = keyFor(userId, projectId);
  if (!key) return null;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.data || !Number.isFinite(parsed.savedAt)) return null;
    return parsed; // { savedAt, data }
  } catch {
    return null;
  }
}

export function writeGscDashboardCache(userId, projectId, data) {
  const key = keyFor(userId, projectId);
  // Errors are never cached: a transient failure must not stick.
  if (!key || !data || (data.status !== "complete" && data.status !== "skipped")) return;
  try {
    localStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), data }));
  } catch {
    // Quota or private mode: the memory store and MySQL still have it.
  }
}

export function isGscDashboardCacheFresh(entry) {
  if (!entry) return false;
  const ttl = entry.data?.status === "complete" ? GSC_FRESH_MS : GSC_SKIPPED_FRESH_MS;
  return Date.now() - entry.savedAt < ttl;
}

/** Drops every stored snapshot for a user, e.g. right after (re)connecting GSC. */
export function clearGscDashboardCache(userId) {
  if (!userId) return;
  try {
    const prefix = `${PREFIX}${userId}.`;
    for (let i = localStorage.length - 1; i >= 0; i -= 1) {
      const key = localStorage.key(i);
      if (key && key.startsWith(prefix)) localStorage.removeItem(key);
    }
  } catch {
    // Storage unavailable: nothing was cached either.
  }
}
