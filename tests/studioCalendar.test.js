import test from 'node:test';
import assert from 'node:assert/strict';
import { createArticleDb } from './helpers/studio-article-db.js';
import {
  handleStudioCalendarRequest, orderForScheduling, buildSchedule, plannedDateError, validateRange
} from '../functions/api/studio/calendar.js';

const NOW = new Date('2026-11-11T10:00:00Z');
const A1 = '11111111-1111-1111-1111-111111111111';
const A2 = '22222222-2222-2222-2222-222222222222';

function makeDb() {
  const db = createArticleDb();
  const wrap = (kind) => (sql, p) => {
    const s = String(sql).replace(/\s+/g, ' ').trim();
    if (s.startsWith('SELECT article_id, MIN(created_at) AS first_at FROM studio_article_versions')) {
      const out = [];
      for (const id of p) {
        const vs = db.t.versions.filter((v) => v.article_id === id).map((v) => v.created_at).sort();
        if (vs.length) out.push({ article_id: id, first_at: vs[0] });
      }
      return Promise.resolve(out);
    }
    return db[kind](sql, p);
  };
  const raw = { query: db.query, queryOne: db.queryOne, insert: db.insert, update: db.update };
  const wrapped = { t: db.t, query: (s, p) => wrap('query')(s, p), queryOne: raw.queryOne, insert: raw.insert, update: raw.update };
  wrapped.ownedBy = db;
  return wrapped;
}

let seq = 0;
function topic(db, o = {}) {
  const id = o.id ?? ++seq + 100;
  db.t.topics.push({
    id, user_id: 1, project_id: 'p1', parent_id: null, kind: 'main', name: `Topic ${id}`, primary_keyword: `kw ${id}`,
    priority: 50, recommended_action: 'create', approval: 'approved', planned_date: null, coverage: {}, secondary_keywords: [], related_queries: [], opportunity: {},
    ...o
  });
  return id;
}

const call = (db, method, { query = '', body, user = { uid: 1 } } = {}) => handleStudioCalendarRequest(
  { request: new Request(`http://x/api/studio/calendar${query}`, { method, body: body ? JSON.stringify(body) : undefined, headers: body ? { 'Content-Type': 'application/json' } : {} }), env: {} },
  { db, requireUser: async () => user, now: () => NOW }
);
const get = (db, q) => call(db, 'GET', { query: q });

test('pure helpers: range, planned-date bounds, ordering, schedule spread', () => {
  assert.equal(validateRange('2026-11-01', '2026-11-30'), null);
  assert.match(validateRange('2026-02-30', '2026-03-01'), /from/);
  assert.match(validateRange('2026-11-05', '2026-11-01'), /before/);
  assert.equal(validateRange('2026-01-01', '2026-12-31'), null); // 365 days
  assert.equal(validateRange('2028-01-01', '2028-12-31'), null); // 366 days, leap
  assert.match(validateRange('2026-01-01', '2027-01-02'), /366/);
  assert.equal(plannedDateError('2026-11-11', '2026-11-11'), null);
  assert.match(plannedDateError('2024-11-10', '2026-11-11'), /past/);
  assert.match(plannedDateError('2028-11-12', '2026-11-11'), /future/);
  assert.match(plannedDateError('2026-13-01', '2026-11-11'), /valid/);
  const order = orderForScheduling([
    { id: 3, parentId: 1, priority: 90 }, { id: 1, parentId: null, priority: 10 }, { id: 2, parentId: null, priority: 60 }
  ]).map((t) => t.id);
  assert.deepEqual(order, [1, 3, 2]); // a parent is pulled ahead of its higher-priority child
  assert.deepEqual(buildSchedule('2026-11-02', 2, 5), ['2026-11-02', '2026-11-05', '2026-11-09', '2026-11-12', '2026-11-16']);
  assert.deepEqual(buildSchedule('2026-11-02', 14, 3), ['2026-11-02', '2026-11-02', '2026-11-03']);
});

test('GET validates projectId and the range', async () => {
  const db = makeDb();
  assert.equal((await get(db, '?from=2026-11-01&to=2026-11-30')).status, 400);
  assert.equal((await get(db, '?projectId=p1')).status, 400);
  assert.equal((await get(db, '?projectId=p1&from=2026-11-01&to=nope')).status, 400);
  assert.equal((await get(db, '?projectId=p1&from=2026-11-10&to=2026-11-01')).status, 400);
  assert.equal((await get(db, '?projectId=p1&from=2026-01-01&to=2027-06-01')).status, 400);
  assert.equal((await call(db, 'DELETE', { query: '?projectId=p1' })).status, 405);
  assert.equal((await call(db, 'GET', { query: '?projectId=p1&from=2026-11-01&to=2026-11-30', user: {} })).status, 401);
});

test('GET returns real items, unscheduled list and article events', async () => {
  const db = makeDb();
  const parent = topic(db, { name: 'Parent', priority: 20, planned_date: '2026-11-12' });
  const child = topic(db, { name: 'Child', kind: 'supporting', parent_id: parent, priority: 80, planned_date: '2026-11-20' });
  topic(db, { name: 'Outside', planned_date: '2027-03-01' });
  const unHigh = topic(db, { name: 'UnHigh', priority: 90 });
  topic(db, { name: 'UnProposed', approval: 'proposed' });
  const unKid = topic(db, { name: 'UnKid', kind: 'supporting', parent_id: unHigh, priority: 95 });
  db.t.articles.push({ id: A1, user_id: 1, project_id: 'p1', topic_id: parent, status: 'ready_to_publish', score: '82.50', validation: JSON.stringify({ approval: { approved: true, approvedAt: '2026-11-14T08:00:00Z', versionId: 1 } }), created_at: '2026-11-05 09:00:00', updated_at: '2026-11-14 08:00:00' });
  db.t.versions.push({ id: 1, article_id: A1, version: 1, created_at: '2026-11-13 10:00:00' }, { id: 2, article_id: A1, version: 2, created_at: '2026-11-18 10:00:00' });
  db.t.articles.push({ id: A2, user_id: 1, project_id: 'p1', topic_id: child, status: 'published', score: null, validation: null, created_at: '2026-11-06 09:00:00', updated_at: '2026-11-21 08:00:00' });
  db.t.publications.push({ article_id: A2, user_id: 1, project_id: 'p1', status: 'published', created_at: '2026-11-21 12:00:00' }, { article_id: A2, user_id: 1, project_id: 'p1', status: 'error', created_at: '2026-11-19 12:00:00' });

  const res = await get(db, '?projectId=p1&from=2026-11-01&to=2026-11-30');
  assert.equal(res.status, 200);
  const j = await res.json();
  assert.deepEqual(j.items.map((i) => i.name), ['Parent', 'Child']);
  assert.deepEqual(j.items[0].article, { id: A1, status: 'ready_to_publish', score: 82.5 });
  assert.equal(j.items[0].publishPlanned, true);
  assert.equal(j.items[1].publishPlanned, false);
  assert.equal(j.items[1].kind, 'supporting');
  assert.equal(j.items[1].primaryKeyword, `kw ${child}`);
  assert.deepEqual(j.unscheduled.map((u) => u.name), ['UnHigh', 'UnKid']); // parent first even though child priority is higher
  assert.ok(!j.unscheduled.some((u) => u.topicId === unKid && u.plannedDate));
  const ev = (type) => j.events.filter((e) => e.type === type).map((e) => `${e.date}:${e.topicId}`);
  assert.deepEqual(ev('planned'), [`2026-11-12:${parent}`, `2026-11-20:${child}`]);
  assert.deepEqual(ev('generated'), [`2026-11-13:${parent}`]);
  assert.deepEqual(ev('reviewed'), [`2026-11-14:${parent}`]);
  assert.deepEqual(ev('published'), [`2026-11-21:${child}`]);
  assert.equal(j.events.find((e) => e.type === 'published').articleId, A2);

  const narrow = await (await get(db, '?projectId=p1&from=2026-11-15&to=2026-11-19')).json();
  assert.deepEqual(narrow.items, []);
  assert.deepEqual(narrow.events.map((e) => e.type), []);
});

test('GET isolation: foreign user/project is 404 and other projects never leak', async () => {
  const db = makeDb();
  topic(db, { name: 'Mine', planned_date: '2026-11-12' });
  topic(db, { name: 'Other project', project_id: 'p2', planned_date: '2026-11-12' });
  topic(db, { name: 'Other user', user_id: 2, planned_date: '2026-11-12' });
  const own = await (await get(db, '?projectId=p1&from=2026-11-01&to=2026-11-30')).json();
  assert.deepEqual(own.items.map((i) => i.name), ['Mine']);
  assert.equal((await get(db, '?projectId=nope&from=2026-11-01&to=2026-11-30')).status, 404);
  assert.equal((await call(db, 'GET', { query: '?projectId=p1&from=2026-11-01&to=2026-11-30', user: { uid: 9 } })).status, 404);
});

test('PUT reschedules, unschedules, sets priority and validates', async () => {
  const db = makeDb();
  const id = topic(db, { planned_date: '2026-11-12' });
  const put = (body) => call(db, 'PUT', { body: { projectId: 'p1', ...body } });
  let res = await put({ topicId: id, plannedDate: '2026-12-01', priority: 70 });
  assert.equal(res.status, 200);
  const j = await res.json();
  assert.equal(j.item.plannedDate, '2026-12-01');
  assert.equal(db.t.topics[0].planned_date, '2026-12-01');
  assert.equal(db.t.topics[0].priority, 70);
  res = await put({ topicId: id, plannedDate: null });
  assert.equal(res.status, 200);
  assert.equal(db.t.topics[0].planned_date, null);

  for (const bad of [{ topicId: id }, { topicId: id, plannedDate: '12/01/2026' }, { topicId: id, plannedDate: '2026-02-31' },
    { topicId: id, plannedDate: '2020-01-01' }, { topicId: id, plannedDate: '2031-01-01' }, { topicId: id, priority: 101 },
    { topicId: 'x', plannedDate: '2026-12-01' }, { topicId: id, plannedDate: '2026-12-01', force: 'yes' }]) {
    assert.equal((await put(bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal(db.t.topics[0].planned_date, null);
});

test('PUT ownership / isolation 404 and no write', async () => {
  const db = makeDb();
  const foreignProject = topic(db, { project_id: 'p2' });
  const foreignUser = topic(db, { user_id: 2 });
  const body = (o) => ({ projectId: 'p1', plannedDate: '2026-12-01', ...o });
  assert.equal((await call(db, 'PUT', { body: body({ topicId: foreignProject }) })).status, 404);
  assert.equal((await call(db, 'PUT', { body: body({ topicId: foreignUser }) })).status, 404);
  assert.equal((await call(db, 'PUT', { body: body({ topicId: 99999 }) })).status, 404);
  assert.equal((await call(db, 'PUT', { body: body({ topicId: foreignProject, projectId: 'p2' }) })).status, 404); // user 1 does not own p2
  assert.ok(db.t.topics.every((t) => t.planned_date == null));
});

test('PUT duplicate guard: consolidation needs force; rejected and published topics are refused', async () => {
  const db = makeDb();
  const cons = topic(db, { recommended_action: 'consolidate' });
  const canni = topic(db, { recommended_action: 'review_cannibalization' });
  const rej = topic(db, { approval: 'rejected' });
  const pub = topic(db, {});
  db.t.articles.push({ id: A1, user_id: 1, project_id: 'p1', topic_id: pub, status: 'published', score: null, validation: null, created_at: '2026-11-01 00:00:00', updated_at: '2026-11-01 00:00:00' });
  const put = (body) => call(db, 'PUT', { body: { projectId: 'p1', plannedDate: '2026-12-01', ...body } });
  let res = await put({ topicId: cons });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, 'duplicate_guard');
  assert.equal((await put({ topicId: canni })).status, 409);
  assert.equal(db.t.topics.find((t) => t.id === cons).planned_date, null);
  assert.equal((await put({ topicId: cons, force: true })).status, 200);
  assert.equal(db.t.topics.find((t) => t.id === cons).planned_date, '2026-12-01');
  assert.equal((await put({ topicId: rej })).status, 409);
  assert.equal((await put({ topicId: pub })).status, 409);
  // unscheduling is always allowed
  assert.equal((await call(db, 'PUT', { body: { projectId: 'p1', topicId: cons, plannedDate: null } })).status, 200);
});

test('POST auto-schedule: priority order, parents first, perWeek spread, only undated approved topics', async () => {
  const db = makeDb();
  const low = topic(db, { name: 'Low', priority: 10 });
  const kid = topic(db, { name: 'Kid', kind: 'supporting', parent_id: low, priority: 99 });
  const high = topic(db, { name: 'High', priority: 70 });
  const mid = topic(db, { name: 'Mid', priority: 40 });
  topic(db, { name: 'Dated', priority: 100, planned_date: '2026-11-15' });
  topic(db, { name: 'Proposed', approval: 'proposed', priority: 100 });
  topic(db, { name: 'Dup', recommended_action: 'consolidate', priority: 100 });
  topic(db, { name: 'Foreign', project_id: 'p2', priority: 100 });
  const res = await call(db, 'POST', { body: { action: 'auto-schedule', projectId: 'p1', startDate: '2026-11-16', perWeek: 2 } });
  assert.equal(res.status, 200);
  const j = await res.json();
  assert.deepEqual(j.assigned.map((a) => a.name), ['Low', 'Kid', 'High', 'Mid']);
  assert.deepEqual(j.assigned.map((a) => a.plannedDate), ['2026-11-16', '2026-11-19', '2026-11-23', '2026-11-26']);
  assert.deepEqual(j.skipped.map((s) => [s.name, s.reason]), [['Dup', 'duplicate_guard']]);
  assert.equal(db.t.topics.find((t) => t.id === high).planned_date, '2026-11-23');
  assert.equal(db.t.topics.find((t) => t.name === 'Dated').planned_date, '2026-11-15');
  assert.equal(db.t.topics.find((t) => t.name === 'Proposed').planned_date, null);
  assert.equal(db.t.topics.find((t) => t.name === 'Foreign').planned_date, null);
  assert.ok(mid && kid);
  const again = await (await call(db, 'POST', { body: { action: 'auto-schedule', projectId: 'p1', startDate: '2026-11-16', perWeek: 2 } })).json();
  assert.deepEqual(again.assigned, []); // idempotent: nothing left to fill
});

test('POST auto-schedule validation, bounds and isolation', async () => {
  const db = makeDb();
  topic(db, {});
  const post = (o, extra = {}) => call(db, 'POST', { body: { action: 'auto-schedule', projectId: 'p1', startDate: '2026-11-16', perWeek: 3, ...o }, ...extra });
  for (const bad of [{ perWeek: 0 }, { perWeek: 15 }, { perWeek: 2.5 }, { perWeek: '3' }, { startDate: 'tomorrow' }, { startDate: undefined }, { startDate: '2031-01-01' }]) {
    assert.equal((await post(bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await call(db, 'POST', { body: { action: 'nope', projectId: 'p1' } })).status, 400);
  assert.equal((await post({}, { user: { uid: 9 } })).status, 404);
  assert.equal((await post({ projectId: 'p2' })).status, 404);
  assert.equal((await post({ perWeek: 14 })).status, 200);
  assert.equal(db.t.topics[0].planned_date, '2026-11-16');
});
