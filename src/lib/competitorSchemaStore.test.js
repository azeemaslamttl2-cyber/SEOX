import test from 'node:test';
import assert from 'node:assert/strict';
import { createCompetitorSchemaStore, EMPTY_COMPETITOR_SCHEMA } from './competitorSchemaStore.js';

const CTX = { uid: 'u1', projectId: 'p1', projectUrl: 'https://mine.test' };
const RESULT = { url: 'https://rival.test', title: 'Rival', schemas: [], schemaCount: 0, schemaTypes: [], avgScore: 0 };

function memoryStorage() {
  const map = new Map();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: (k) => map.delete(k) };
}

function setup({ storage = memoryStorage(), remote = null, loadFails = false, saveFails = false } = {}) {
  const db = { value: remote, saves: [], loads: 0, loadFails, saveFails };
  const store = createCompetitorSchemaStore({
    storage,
    delay: 0,
    load: async () => { db.loads += 1; if (db.loadFails) throw new Error('offline'); return db.value; },
    save: async (uid, body) => { if (db.saveFails) throw new Error('db down'); db.saves.push(body); db.value = body.result; },
  });
  return { store, db, storage };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test('a change is kept in memory, in localStorage and in the database', async () => {
  const { store, db, storage } = setup();
  await store.open(CTX);
  store.update(CTX, 'urls', ['https://rival.test']);
  store.update(CTX, 'results', (prev) => [...prev, RESULT]);
  assert.deepEqual(store.getSnapshot(CTX).data.results, [RESULT]);
  assert.match([...storage.map.values()][0], /rival\.test/);
  await settle();
  assert.equal(db.saves.length, 1);
  assert.equal(db.saves[0].toolKey, 'competitorSchema');
  assert.equal(db.saves[0].projectId, 'p1');
  assert.deepEqual(db.saves[0].result.urls, ['https://rival.test']);
  assert.deepEqual(db.saves[0].result.results, [RESULT]);
});

test('opening again shows the cached copy at once, before the database answers', async () => {
  const first = setup();
  await first.store.open(CTX);
  first.store.update(CTX, 'urls', ['https://rival.test']);
  await settle();
  // a page reload: new memory, same localStorage
  const second = setup({ storage: first.storage, remote: first.db.value });
  assert.deepEqual(second.store.getSnapshot(CTX).data.urls, ['https://rival.test']);
});

test('on a new computer the database record is shown and cached, without being rewritten', async () => {
  const { store, db, storage } = setup({ remote: { urls: ['https://saved.test'], results: [RESULT], syncedAt: '2026-11-01T00:00:00.000Z' } });
  await store.open(CTX);
  await settle();
  assert.deepEqual(store.getSnapshot(CTX).data.urls, ['https://saved.test']);
  assert.equal(storage.map.size, 1);
  assert.equal(db.saves.length, 0);
});

test('opening an untouched project writes nothing', async () => {
  const { store, db } = setup();
  await store.open(CTX);
  await settle();
  assert.equal(db.saves.length, 0);
  assert.deepEqual(store.getSnapshot(CTX).data, EMPTY_COMPETITOR_SCHEMA);
});

test('a newer database record replaces an older cached copy', async () => {
  const first = setup();
  await first.store.open(CTX);
  first.store.update(CTX, 'urls', ['https://old.test']);
  await settle();
  const second = setup({ storage: first.storage, remote: { urls: ['https://newer.test'], syncedAt: '2999-01-01T00:00:00.000Z' } });
  await second.store.open(CTX);
  assert.deepEqual(second.store.getSnapshot(CTX).data.urls, ['https://newer.test']);
});

test('a save that failed is sent again the next time the page is opened', async () => {
  const first = setup({ saveFails: true });
  await first.store.open(CTX);
  first.store.update(CTX, 'urls', ['https://rival.test']);
  await settle();
  assert.match(first.store.getSnapshot(CTX).error, /Not saved to the database/);
  const second = setup({ storage: first.storage });
  await second.store.open(CTX);
  await settle();
  assert.deepEqual(second.db.value.urls, ['https://rival.test']);
});

test('when the database cannot be read, nothing is written over it', async () => {
  const { store, db } = setup({ loadFails: true });
  await store.open(CTX);
  store.update(CTX, 'urls', ['https://rival.test']);
  await settle();
  assert.equal(db.saves.length, 0);
  assert.deepEqual(store.getSnapshot(CTX).data.urls, ['https://rival.test']);
});

test('typing before the database answers does not wipe the saved results', async () => {
  const { store, db } = setup({ remote: { urls: ['https://saved.test'], results: [RESULT], syncedAt: '2026-11-01T00:00:00.000Z' } });
  const opening = store.open(CTX);
  store.update(CTX, 'urls', ['https://typed.test']);
  await opening;
  await settle();
  assert.deepEqual(db.value.urls, ['https://typed.test']);
  assert.deepEqual(db.value.results, [RESULT]);
});

test('websites and users do not see each other\'s data, and no website means no saving', async () => {
  const { store, db, storage } = setup();
  await store.open(CTX);
  store.update(CTX, 'urls', ['https://rival.test']);
  assert.deepEqual(store.getSnapshot({ ...CTX, projectId: 'p2' }).data.urls, ['']);
  assert.deepEqual(store.getSnapshot({ ...CTX, uid: 'u2' }).data.urls, ['']);
  await settle();
  const none = { uid: 'u1', projectId: '', projectUrl: '' };
  await store.open(none);
  store.update(none, 'urls', ['https://loose.test']);
  await settle();
  assert.equal(db.saves.length, 1);
  assert.equal(storage.map.size, 1);
});
