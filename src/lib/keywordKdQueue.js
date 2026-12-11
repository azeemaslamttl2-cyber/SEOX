// Per-keyword KD lookups for the Content Writer's keyword step.
//
// A selected keyword is looked up once (by its normalized key) through the app's configured KD provider
// (Ubersuggest MCP, via /api/ubersuggest-mcp), with a small number of requests in flight at a time. Results are cached
// on the server (database); this queue only tracks state: nothing here ever produces a score by itself.
//
//   pending -> loading -> done | failed | unavailable | quota
//
// "unavailable" = the provider is not connected / signed in / permitted (nothing to retry per keyword) and "quota" =
// the provider's limit was reached: both pause the queue so no further paid requests are made until resume().
// A keyword that was looked up before (this session or the database) is shown at once and costs nothing.

export const DEFAULT_CONCURRENCY = 5;
export const TERMINAL = new Set(['done', 'failed', 'unavailable', 'quota']);
const PAUSING = new Set(['not_connected', 'reauth_required', 'plan', 'quota']);

export function createKdQueue({ fetcher, concurrency = DEFAULT_CONCURRENCY, onUpdate = () => {} }) {
  const items = new Map(); // key -> entry
  let running = 0;
  let paused = null; // { status, message } while the provider refuses everything

  const set = (key, patch) => {
    const next = { ...items.get(key), ...patch };
    items.set(key, next);
    onUpdate(key, next);
  };

  const pump = () => {
    if (paused) return;
    for (const [key, entry] of items) {
      if (running >= concurrency) return;
      if (entry.status !== 'pending') continue;
      running += 1;
      set(key, { status: 'loading', startedAt: Date.now() });
      let call;
      try { call = Promise.resolve(fetcher(entry.keyword, { fresh: Boolean(entry.fresh) })); } catch (error) { call = Promise.reject(error); }
      call
        .then((result) => {
          set(key, { fresh: false });
          const data = result?.data || null;
          if (result?.status === 'ok' && data) set(key, { status: 'done', ...data, cached: Boolean(result.cached), message: null, provider: result.provider || 'Ubersuggest' });
          else if (PAUSING.has(result?.status)) {
            paused = { status: result.status, message: result.message || 'The KD provider is not available.' };
            // an older successful value, if the server kept one, is still shown rather than discarded
            set(key, { status: result.status === 'quota' ? 'quota' : 'unavailable', ...(data || {}), retained: Boolean(data), message: paused.message, provider: result.provider || 'Ubersuggest' });
          } else set(key, { status: 'failed', ...(data || {}), retained: Boolean(data), message: result?.message || 'The request failed.', provider: result?.provider || 'Ubersuggest' });
        })
        .catch((error) => set(key, { status: 'failed', message: String(error?.message || 'The request failed.').slice(0, 200) }))
        .finally(() => { running -= 1; pump(); });
    }
  };

  return {
    /** Ask for a keyword. Known keys are not asked again (unless retry / cleared). */
    request(key, keyword) {
      if (!key || items.has(key)) return;
      set(key, { status: 'pending', keyword });
      pump();
    },
    /** Ask the provider again for a keyword that is already known (Refresh KD). A lookup in flight is not repeated. */
    refresh(key, keyword) {
      const entry = items.get(key);
      if (entry && (entry.status === 'pending' || entry.status === 'loading')) return;
      paused = null;
      set(key, { ...(entry || {}), keyword: keyword || entry?.keyword, status: 'pending', fresh: true, message: null });
      pump();
    },
    /** Values already known (from the database): shown without a provider call. */
    seed(key, keyword, data) {
      if (!key || items.has(key)) return;
      set(key, { status: 'done', keyword, ...data, cached: true, provider: data.provider || 'Ubersuggest' });
    },
    /** Deselected: drop it if it has not started. A request already in flight finishes and is kept in the cache. */
    cancel(key) {
      if (items.get(key)?.status === 'pending') { items.delete(key); onUpdate(key, null); }
    },
    retry(key) {
      const entry = items.get(key);
      if (!entry || !['failed', 'unavailable', 'quota'].includes(entry.status)) return;
      paused = null;
      set(key, { status: 'pending', message: null });
      pump();
    },
    /** After the provider is available again: re-queue everything that was refused and carry on. */
    resume() {
      paused = null;
      for (const [key, entry] of items) if (['unavailable', 'quota'].includes(entry.status) && entry.retained !== true) set(key, { status: 'pending', message: null });
      pump();
    },
    get(key) { return items.get(key) || null; },
    get paused() { return paused; },
    stats(keys) {
      const list = keys ? keys.map((k) => items.get(k)).filter(Boolean) : [...items.values()];
      const count = (...s) => list.filter((e) => s.includes(e.status)).length;
      const done = count('done');
      const failed = count('failed', 'unavailable', 'quota');
      return { total: list.length, done, failed, pending: count('pending'), loading: count('loading'), finished: done + failed, active: count('pending', 'loading') };
    },
  };
}

// ---------------------------------------------------------------------------------------------------- API client

async function post(body) {
  const response = await fetch('/api/ubersuggest-mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data?.error || `Request failed (HTTP ${response.status}).`);
  return data;
}

export const fetchKeywordKd = ({ keyword, country, projectId, fresh = false }) => post({ action: 'keyword-kd', keyword, country, projectId, ...(fresh ? { refresh: true } : {}) });
export const lookupCachedKd = async ({ keywords, country }) => (await post({ action: 'keyword-kd-lookup', keywords, country })).results || {};

/** What is shown after the keyword: "KD: 42", "Fetching KD...", "Failed - Retry"... Never a made-up number. */
export function kdLabel(entry) {
  if (!entry) return null;
  switch (entry.status) {
    case 'pending': return 'KD: Pending';
    case 'loading': return 'Fetching KD...';
    case 'done': return entry.externalKd == null ? 'KD: Not available' : `${entry.cached ? 'Cached - ' : ''}KD: ${entry.externalKd}`;
    case 'quota': return entry.externalKd == null ? 'KD: Quota reached' : `KD: ${entry.externalKd} (last result)`;
    case 'unavailable': return entry.externalKd == null ? 'KD: Not available' : `KD: ${entry.externalKd} (last result)`;
    case 'failed': return entry.externalKd == null ? 'KD: Failed - Retry' : `KD: ${entry.externalKd} (last result)`;
    default: return null;
  }
}
