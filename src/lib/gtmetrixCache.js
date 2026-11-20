// Browser cache for the GTmetrix dashboard (localStorage).
//
// Purpose: paint the last viewed report instantly. The database stays the source of truth - every successful backend
// read overwrites this cache, and nothing here is trusted past its TTL. Isolation: one key per signed-in user AND
// project. Security: only a slim, non-sensitive summary is stored - never the API key, never the raw GTmetrix payloads.

const PREFIX = "gtmetrix_cache";
const VERSION = 1;
export const GTMETRIX_CACHE_TTL_MS = 30 * 60 * 1000;

const keyFor = (userId, projectId) => (userId && projectId ? `${PREFIX}_v${VERSION}_${userId}_${projectId}` : "");

/** Reduces a dashboard payload to what the first paint needs. */
export function slimDashboard(data) {
  if (!data) return null;
  const latest = data.latest
    ? {
        id: data.latest.id, url: data.latest.url, grade: data.latest.grade, gtmetrixScore: data.latest.gtmetrixScore,
        performanceScore: data.latest.performanceScore, structureScore: data.latest.structureScore,
        metrics: data.latest.metrics, summary: data.latest.summary, resources: data.latest.resources,
        config: data.latest.config, reportCreated: data.latest.reportCreated, createdAt: data.latest.createdAt, notes: null,
      }
    : null;
  return {
    latest,
    history: (data.history || []).slice(0, 50),
    recommendations: (data.recommendations || []).slice(0, 25).map((r) => ({ ...r, evidence: { displayValue: r.evidence?.displayValue || null, items: [] }, description: String(r.description || "").slice(0, 300) })),
    tests: (data.tests || []).slice(0, 5),
    inFlight: data.inFlight || null,
    insights: (data.insights || []).slice(0, 8),
  };
}

export function readGtmetrixCache(userId, projectId) {
  const key = keyFor(userId, projectId);
  if (!key) return null;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?.version !== VERSION || parsed.userId !== userId || parsed.projectId !== projectId || !Number.isFinite(parsed.fetchedAt)) return null;
    if (!parsed.data || typeof parsed.data !== "object") return null;
    return { data: parsed.data, fetchedAt: parsed.fetchedAt, expired: Date.now() - parsed.fetchedAt > GTMETRIX_CACHE_TTL_MS };
  } catch {
    // Corrupted entry: drop it so it cannot keep failing.
    try { localStorage.removeItem(key); } catch { /* ignore */ }
    return null;
  }
}

export function writeGtmetrixCache(userId, projectId, dashboard) {
  const key = keyFor(userId, projectId);
  const data = slimDashboard(dashboard);
  if (!key || !data) return;
  try {
    localStorage.setItem(key, JSON.stringify({ version: VERSION, userId, projectId, fetchedAt: Date.now(), data }));
  } catch {
    // Quota / private mode: the dashboard still works from the backend.
  }
}

export function clearGtmetrixCache(userId, projectId) {
  try {
    if (projectId) {
      const key = keyFor(userId, projectId);
      if (key) localStorage.removeItem(key);
      return;
    }
    const prefix = `${PREFIX}_v${VERSION}_${userId}_`;
    for (let i = localStorage.length - 1; i >= 0; i -= 1) {
      const k = localStorage.key(i);
      if (k && k.startsWith(prefix)) localStorage.removeItem(k);
    }
  } catch { /* nothing cached */ }
}
