import test from 'node:test';
import assert from 'node:assert/strict';
import { createEntityExtractionsStore } from './entityExtractionsStore.js';

const CTX = { uid: 'u1', projectId: 'p1' };
const row = (id, updatedAt = '2026-11-30T10:00:00.000Z', extra = {}) => ({ id, sourceUrl: `https://r.test/${id}`, updatedAt, entityCount: 1, entities: [], form: { articleDescription: `d${id}` }, ...extra });

function memoryStorage() {
  const map = new Map();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: (k) => map.delete(k) };
}
function fakeApi(rows = []) {
  const api = {
    rows, calls: [], down: false,
    list: async (projectId, { page, pageSize }) => { api.guard('list'); return { items: [...api.rows].reverse().slice((page - 1) * pageSize, page * pageSize), total: api.rows.length }; },
    get: async (projectId, id) => { api.guard('get'); const found = api.rows.find((r) => r.id === id); if (!found) throw Object.assign(new Error('gone'), { status: 404 }); return found; },
    extract: async (projectId, body) => { api.guard('extract'); const next = row(api.rows.length + 1, '2026-11-30T11:00:00.000Z', { sourceUrl: body.url || '' }); api.rows.push(next); return next; },
    save: async (projectId, id, form) => { api.guard('save'); const found = api.rows.find((r) => r.id === id); Object.assign(found, { form, updatedAt: '2026-11-30T12:00:00.000Z' }); return { ...found }; },
    remove: async (projectId, id) => { api.guard('remove'); api.rows.splice(api.rows.findIndex((r) => r.id === id), 1); },
    guard(name) { api.calls.push(name); if (api.down) throw new Error('offline'); },
  };
  return api;
}

test('an extraction reaches the screen and localStorage only after the database saved it', async () => {
  const storage = memoryStorage();
  const api = fakeApi();
  const store = createEntityExtractionsStore({ storage, api });
  const running = store.extract(CTX, { url: 'https://r.test/a' });
  assert.equal(store.getSnapshot(CTX).busy, true);
  await running;
  assert.equal(store.getSnapshot(CTX).busy, false);
  assert.equal(store.getSnapshot(CTX).current.id, 1);
  assert.equal(store.getSnapshot(CTX).list.total, 1);
  assert.match([...storage.map.values()][0], /r\.test\/a/);
  api.down = true;
  await store.extract(CTX, { url: 'https://r.test/b' });
  assert.equal(store.getSnapshot(CTX).current.id, 1, 'a failed run keeps the earlier result');
  assert.match(store.getSnapshot(CTX).error, /offline/);
});

test('a reload shows the cached copy at once, then the database copy', async () => {
  const storage = memoryStorage();
  const api = fakeApi();
  await createEntityExtractionsStore({ storage, api }).extract(CTX, { url: 'https://r.test/a' });
  api.rows[0] = { ...api.rows[0], form: { articleDescription: 'changed elsewhere' }, updatedAt: '2026-11-30T13:00:00.000Z' };
  const store = createEntityExtractionsStore({ storage, api });
  assert.equal(store.getSnapshot(CTX).current.form.articleDescription, 'd1');
  await store.open(CTX);
  assert.equal(store.getSnapshot(CTX).current.form.articleDescription, 'changed elsewhere');
});

test('on a new computer the latest saved extraction is restored', async () => {
  const store = createEntityExtractionsStore({ storage: memoryStorage(), api: fakeApi([row(1), row(2)]) });
  await store.open(CTX);
  assert.equal(store.getSnapshot(CTX).current.id, 2);
});

test('an extraction deleted elsewhere is dropped from the cache', async () => {
  const storage = memoryStorage();
  const api = fakeApi();
  await createEntityExtractionsStore({ storage, api }).extract(CTX, { url: 'https://r.test/a' });
  api.rows.length = 0;
  const store = createEntityExtractionsStore({ storage, api });
  await store.open(CTX);
  assert.equal(store.getSnapshot(CTX).current, null);
});

test('saving the form and deleting update screen, cache and list', async () => {
  const storage = memoryStorage();
  const store = createEntityExtractionsStore({ storage, api: fakeApi([row(1), row(2)]) });
  await store.open(CTX);
  await store.save(CTX, { articleDescription: 'mine' });
  assert.equal(store.getSnapshot(CTX).current.form.articleDescription, 'mine');
  assert.match([...storage.map.values()][0], /mine/);
  await store.remove(CTX, 2);
  assert.equal(store.getSnapshot(CTX).current, null);
  assert.deepEqual(store.getSnapshot(CTX).list.items.map((r) => r.id), [1]);
});

test('websites do not share records, and nothing happens without a website', async () => {
  const api = fakeApi();
  const store = createEntityExtractionsStore({ storage: memoryStorage(), api });
  await store.extract(CTX, { url: 'https://r.test/a' });
  assert.equal(store.getSnapshot({ ...CTX, projectId: 'p2' }).current, null);
  const calls = api.calls.length;
  await store.open({ uid: 'u1', projectId: '' });
  assert.equal(api.calls.length, calls);
});
