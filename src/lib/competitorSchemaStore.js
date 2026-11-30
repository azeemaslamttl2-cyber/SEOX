// Competitor Schema page data, kept per user and website in three places:
//   memory (shared by every visit to the page), localStorage (survives a reload) and the database (the record).
// The page shows the memory / localStorage copy at once, then checks the database in the background.

export const COMPETITOR_SCHEMA_TOOL = "competitorSchema";
export const EMPTY_COMPETITOR_SCHEMA = Object.freeze({
  urls: Object.freeze([""]),
  results: Object.freeze([]),
  aiRecommendations: null,
  generatedTemplate: null,
});
const FIELDS = Object.keys(EMPTY_COMPETITOR_SCHEMA);
const STORAGE_PREFIX = "seox.competitorSchema.v1.";

const pick = (source, skip) =>
  Object.fromEntries(FIELDS.filter((field) => source?.[field] !== undefined && !skip?.has(field)).map((field) => [field, source[field]]));
const hasContent = (data) => data.results.length > 0 || data.urls.some((url) => url.trim());
const time = (stamp) => Date.parse(stamp || "") || 0;

/** deps: storage (localStorage-like or null), load / save (the tool result API), delay before a database write. */
export function createCompetitorSchemaStore({ storage = null, load, save, delay = 1200 }) {
  const entries = new Map();
  const listeners = new Set();
  const persistable = (ctx) => Boolean(ctx.uid && ctx.projectId);
  const storageKey = (ctx) => `${STORAGE_PREFIX}${ctx.uid}.${ctx.projectId}`;

  function readStorage(ctx) {
    if (!storage || !persistable(ctx)) return null;
    try {
      const stored = JSON.parse(storage.getItem(storageKey(ctx)));
      return stored?.data ? stored : null;
    } catch {
      return null;
    }
  }

  function writeStorage(entry) {
    if (!storage || !persistable(entry.ctx)) return;
    const key = storageKey(entry.ctx);
    try {
      storage.setItem(key, JSON.stringify({ data: entry.data, savedAt: entry.savedAt, pending: entry.pending }));
    } catch {
      // Too large for the browser: drop the older copy rather than show it later. The database still has the data.
      try { storage.removeItem(key); } catch { /* storage unavailable */ }
    }
  }

  function entryFor(ctx) {
    const id = `${ctx.uid || ""}|${ctx.projectId || ""}`;
    let entry = entries.get(id);
    if (!entry) {
      const stored = readStorage(ctx);
      entry = {
        ctx,
        data: { ...EMPTY_COMPETITOR_SCHEMA, ...pick(stored?.data) },
        savedAt: stored?.savedAt || "",
        pending: Boolean(stored?.pending),
        cached: Boolean(stored),
        touched: new Set(),
        readable: false,
        syncing: null,
        timer: null,
        error: "",
      };
      entry.snapshot = { data: entry.data, error: "" };
      entries.set(id, entry);
    }
    entry.ctx = ctx;
    return entry;
  }

  function emit(entry) {
    entry.snapshot = { data: entry.data, error: entry.error };
    listeners.forEach((listener) => listener());
  }

  function schedule(entry) {
    if (!persistable(entry.ctx)) return;
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => flush(entry), delay);
  }

  async function flush(entry) {
    if (entry.syncing) await entry.syncing;
    // Never write before the stored record has been read. A successful read schedules the write itself.
    if (!entry.readable) {
      await open(entry.ctx);
      return;
    }
    if (!entry.pending) return;
    const { uid, projectId, projectUrl } = entry.ctx;
    const version = entry.savedAt;
    try {
      await save(uid, { projectId, projectUrl, toolKey: COMPETITOR_SCHEMA_TOOL, result: { ...entry.data, syncedAt: version } });
      if (entry.savedAt === version) entry.pending = false;
      entry.error = "";
      writeStorage(entry);
    } catch (error) {
      entry.error = `Not saved to the database: ${error?.message || "request failed"}. It stays in this browser and is sent again on your next visit.`;
    }
    emit(entry);
  }

  /** Brings the cached copy and the database record in line. Safe to call on every visit. */
  function open(ctx) {
    const entry = entryFor(ctx);
    if (!persistable(ctx)) return Promise.resolve();
    if (entry.syncing) return entry.syncing;
    const before = { cached: entry.cached, pending: entry.pending, savedAt: entry.savedAt };
    entry.touched = new Set();
    entry.syncing = Promise.resolve()
      .then(() => load(ctx.uid, { projectId: ctx.projectId, toolKey: COMPETITOR_SCHEMA_TOOL }))
      .then((remote) => {
        entry.readable = true;
        entry.error = "";
        // Unsaved changes from an earlier visit win. Otherwise the newer copy does, field by field around anything
        // typed while the database was answering.
        if (remote && !before.pending && (!before.cached || time(remote.syncedAt) > time(before.savedAt))) {
          entry.data = { ...entry.data, ...pick(remote, entry.touched) };
          if (!entry.pending) entry.savedAt = remote.syncedAt || "";
          entry.cached = true;
          writeStorage(entry);
        }
        if (entry.pending || (!remote && hasContent(entry.data))) {
          entry.pending = true;
          entry.savedAt = entry.savedAt || new Date().toISOString();
          schedule(entry);
        }
        emit(entry);
      })
      .catch((error) => {
        entry.readable = false;
        entry.error = `Could not read the saved data: ${error?.message || "request failed"}.`;
        emit(entry);
      })
      .finally(() => {
        entry.syncing = null;
      });
    return entry.syncing;
  }

  /** value may be a function of the field's current value, like a React state setter. */
  function update(ctx, field, value) {
    const entry = entryFor(ctx);
    const next = typeof value === "function" ? value(entry.data[field]) : value;
    entry.data = { ...entry.data, [field]: next };
    entry.savedAt = new Date().toISOString();
    entry.pending = true;
    entry.cached = true;
    entry.touched.add(field);
    writeStorage(entry);
    emit(entry);
    schedule(entry);
  }

  return {
    open,
    update,
    getSnapshot: (ctx) => entryFor(ctx).snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
