// Entity Schema extractions per user and website: global state, mirrored to localStorage. The database is the source of
// truth; the cache is only shown until the database answers, and nothing reaches it before the database has saved it.

const PREFIX = "seox.entityExtractions.v1.";

export function createEntityExtractionsStore({ storage = null, api }) {
  const states = new Map();
  const listeners = new Set();
  const usable = (ctx) => Boolean(ctx.uid && ctx.projectId);
  const keyOf = (ctx) => `${ctx.uid || ""}|${ctx.projectId || ""}`;

  function readCache(ctx) {
    if (!storage || !usable(ctx)) return null;
    try {
      return JSON.parse(storage.getItem(PREFIX + keyOf(ctx)));
    } catch {
      return null;
    }
  }

  function state(ctx) {
    const key = keyOf(ctx);
    let entry = states.get(key);
    if (!entry) {
      const cached = readCache(ctx);
      entry = {
        view: {
          current: cached?.current || null,
          list: { items: cached?.list?.items || [], total: cached?.list?.total || 0, page: 1, pageSize: cached?.list?.pageSize || 10 },
          busy: false,
          loading: false,
          error: "",
        },
        turn: 0, // answers to older requests for `current` are ignored
      };
      states.set(key, entry);
    }
    return entry;
  }

  function set(ctx, patch) {
    const entry = state(ctx);
    entry.view = { ...entry.view, ...patch };
    if (storage && usable(ctx) && ("current" in patch || "list" in patch)) {
      const { current, list } = entry.view;
      try {
        storage.setItem(PREFIX + keyOf(ctx), JSON.stringify({ current, list: list.page === 1 ? list : { ...list, items: [], page: 1 } }));
      } catch {
        // too large for the browser: remove the older copy rather than restore it later
        try { storage.removeItem(PREFIX + keyOf(ctx)); } catch { /* storage unavailable */ }
      }
    }
    listeners.forEach((listener) => listener());
  }

  const message = (error) => error?.message || "The request failed.";

  async function loadList(ctx, { page, pageSize } = state(ctx).view.list) {
    if (!usable(ctx)) return;
    set(ctx, { loading: true });
    try {
      const data = await api.list(ctx.projectId, { page, pageSize });
      const lastPage = Math.max(1, Math.ceil(data.total / pageSize));
      if (page > lastPage) {
        await loadList(ctx, { page: lastPage, pageSize });
        return;
      }
      set(ctx, { list: { items: data.items, total: data.total, page, pageSize }, loading: false });
    } catch (error) {
      set(ctx, { loading: false, error: message(error) });
    }
  }

  async function view(ctx, id) {
    if (!usable(ctx)) return;
    const turn = (state(ctx).turn += 1);
    try {
      const current = await api.get(ctx.projectId, id);
      if (state(ctx).turn === turn) set(ctx, { current, error: "" });
    } catch (error) {
      if (state(ctx).turn !== turn) return;
      if (error?.status === 404) set(ctx, { current: null });
      else set(ctx, { error: message(error) });
    }
  }

  /** On every visit: refresh the list and the open record; with none open, restore the latest one. */
  async function open(ctx) {
    if (!usable(ctx)) return;
    set(ctx, { error: "" });
    await loadList(ctx, { ...state(ctx).view.list, page: 1 });
    const { current, list, busy } = state(ctx).view;
    if (busy) return;
    const id = current?.id || list.items[0]?.id;
    if (id) await view(ctx, id);
  }

  async function change(ctx, request) {
    if (!usable(ctx) || state(ctx).view.busy) return false;
    state(ctx).turn += 1;
    set(ctx, { busy: true, error: "" });
    try {
      const current = await request();
      state(ctx).turn += 1;
      set(ctx, { current, busy: false });
      await loadList(ctx, { ...state(ctx).view.list, page: 1 });
      return true;
    } catch (error) {
      set(ctx, { busy: false, error: message(error) });
      return false;
    }
  }

  return {
    open,
    view,
    setPage: (ctx, page) => loadList(ctx, { ...state(ctx).view.list, page }),
    setPageSize: (ctx, pageSize) => loadList(ctx, { page: 1, pageSize }),
    extract: (ctx, body) => change(ctx, () => api.extract(ctx.projectId, body)),
    save(ctx, form) {
      const { current } = state(ctx).view;
      return current ? change(ctx, () => api.save(ctx.projectId, current.id, form)) : Promise.resolve(false);
    },
    async remove(ctx, id) {
      if (!usable(ctx)) return;
      try {
        await api.remove(ctx.projectId, id);
      } catch (error) {
        set(ctx, { error: message(error) });
        return;
      }
      if (state(ctx).view.current?.id === id) {
        state(ctx).turn += 1;
        set(ctx, { current: null });
      }
      await loadList(ctx);
    },
    getSnapshot: (ctx) => state(ctx).view,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
