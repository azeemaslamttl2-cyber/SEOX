import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  getToolResult, getLatestAnalysis, saveAnalysis, listHistory, getStatuses, setStatus,
} from './repository.js';

function fakeDb({ rows = [], one = null, insertResult = { insertId: 42, affectedRows: 1 } } = {}) {
  const calls = [];
  return {
    calls,
    async query(sql, params) { calls.push({ fn: 'query', sql, params }); return rows; },
    async queryOne(sql, params) { calls.push({ fn: 'queryOne', sql, params }); return one; },
    async insert(sql, params) { calls.push({ fn: 'insert', sql, params }); return insertResult; },
  };
}

test('getToolResult filters by userId and parses string JSON', async () => {
  const db = fakeDb({ one: { result: '{"a":1}', updated_at: 'T' } });
  const r = await getToolResult(db, 7, 'p1', 'seo');
  assert.deepEqual(r, { result: { a: 1 }, updatedAt: 'T' });
  assert.ok(db.calls[0].params.includes(7));
  assert.match(db.calls[0].sql, /user_id = \?/);
});

test('getToolResult passes objects through and returns null when missing', async () => {
  const obj = { a: 1 };
  assert.deepEqual((await getToolResult(fakeDb({ one: { result: obj, updated_at: 'T' } }), 7, 'p', 't')).result, obj);
  assert.equal(await getToolResult(fakeDb(), 7, 'p', 't'), null);
});

test('getLatestAnalysis orders newest first, scoped by userId', async () => {
  const db = fakeDb({ one: { id: 3, data_fingerprint: 'f', response_json: '{"x":1}', model: 'm', created_at: 'C' } });
  const r = await getLatestAnalysis(db, 7, 'p', 'mod');
  assert.deepEqual(r, { id: 3, fingerprint: 'f', response: { x: 1 }, model: 'm', createdAt: 'C' });
  assert.match(db.calls[0].sql, /ORDER BY created_at DESC, id DESC LIMIT 1/);
  assert.ok(db.calls[0].params.includes(7));
  assert.equal(await getLatestAnalysis(fakeDb(), 7, 'p', 'mod'), null);
});

test('getLatestAnalysis accepts object response_json', async () => {
  const db = fakeDb({ one: { id: 3, data_fingerprint: 'f', response_json: { x: 1 }, model: 'm', created_at: 'C' } });
  assert.deepEqual((await getLatestAnalysis(db, 7, 'p', 'mod')).response, { x: 1 });
});

test('saveAnalysis inserts with userId and stringified response, returns insertId', async () => {
  const db = fakeDb();
  const id = await saveAnalysis(db, {
    userId: 7, projectId: 'p', category: 'c', moduleId: 'm', fingerprint: 'f', response: { a: 1 }, model: 'mod',
  });
  assert.equal(id, 42);
  assert.ok(db.calls[0].params.includes(7));
  assert.ok(db.calls[0].params.includes('{"a":1}'));
});

test('listHistory scopes by userId and maps rows', async () => {
  const db = fakeDb({ rows: [{ id: 1, created_at: 'C' }] });
  assert.deepEqual(await listHistory(db, 7, 'p', 'm', 5), [{ id: 1, createdAt: 'C' }]);
  assert.ok(db.calls[0].params.includes(7));
  assert.match(db.calls[0].sql, /LIMIT 5$/); // sanitised integer, not caller text
});

test('getStatuses scopes by userId and maps to record', async () => {
  const db = fakeDb({ rows: [{ recommendation_id: 'r1', status: 'Resolved' }] });
  assert.deepEqual(await getStatuses(db, 7, 9), { r1: 'Resolved' });
  assert.ok(db.calls[0].params.includes(7));
});

test('setStatus returns false and writes nothing when analysis is not the users', async () => {
  const db = fakeDb({ one: null });
  assert.equal(await setStatus(db, { userId: 7, analysisId: 9, recommendationId: 'r1', status: 'Resolved' }), false);
  assert.ok(db.calls[0].params.includes(7));
  assert.equal(db.calls.filter((c) => c.fn === 'insert').length, 0);
});

test('setStatus upserts when owned', async () => {
  const db = fakeDb({ one: { id: 9 } });
  assert.equal(await setStatus(db, { userId: 7, analysisId: 9, recommendationId: 'r1', status: 'Ignored' }), true);
  const w = db.calls.find((c) => c.fn === 'insert');
  assert.ok(w.params.includes(7) && w.params.includes('Ignored'));
  assert.match(w.sql, /ON DUPLICATE KEY UPDATE/);
});

test('setStatus rejects invalid status before touching db', async () => {
  const db = fakeDb({ one: { id: 9 } });
  await assert.rejects(() => setStatus(db, { userId: 7, analysisId: 9, recommendationId: 'r1', status: 'Bogus' }));
  assert.equal(db.calls.length, 0);
});

// Router-style fake: answers by table name so resolution order is observable.
function routedDb({ toolResults = null, userProjects = null } = {}) {
  const calls = [];
  return {
    calls,
    async query() { return []; },
    async insert() { return {}; },
    async queryOne(sql, params) {
      calls.push({ sql, params });
      if (/FROM tool_results/.test(sql)) return toolResults;
      if (/FROM user_projects/.test(sql)) {
        if (!userProjects) return null;
        // Only the owning user's row is visible.
        return String(params[0]) === String(userProjects.user_id) ? userProjects : null;
      }
      return null;
    },
  };
}

test('getToolResult: tool_results hit does not need project_data', async () => {
  const db = routedDb({ toolResults: { result: '{"a":1}', updated_at: 'T' } });
  assert.deepEqual(await getToolResult(db, 7, 'p', 'eeat'), { result: { a: 1 }, updatedAt: 'T' });
});

test('getToolResult: falls back to project_data[toolKey] when tool_results is empty', async () => {
  const db = routedDb({ userProjects: { user_id: '7', project_data: '{"eeat":{"score":5}}', updated_at: 'U' } });
  const r = await getToolResult(db, 7, 'p', 'eeat');
  assert.deepEqual(r.result, { score: 5 });
  const up = db.calls.find((c) => /FROM user_projects/.test(c.sql));
  assert.match(up.sql, /user_id = \? AND project_id = \?/);
  assert.equal(up.params[0], '7'); // bound as string
  assert.equal(up.params[1], 'p');
});

test('getToolResult: speed prefers project_data.speed over tool_results', async () => {
  const db = routedDb({
    toolResults: { result: '{"old":true}', updated_at: 'T' },
    userProjects: { user_id: '7', project_data: { speed: { fresh: true } }, updated_at: 'U' },
  });
  const r = await getToolResult(db, 7, 'p', 'speed');
  assert.deepEqual(r.result, { fresh: true });
  assert.equal(r.updatedAt, 'U');
});

test('getToolResult: speed falls back to tool_results when project_data.speed missing', async () => {
  const db = routedDb({
    toolResults: { result: '{"old":true}', updated_at: 'T' },
    userProjects: { user_id: '7', project_data: {}, updated_at: 'U' },
  });
  assert.deepEqual((await getToolResult(db, 7, 'p', 'speed')).result, { old: true });
});

test('getToolResult: another user project_data is never returned', async () => {
  const db = routedDb({ userProjects: { user_id: '8', project_data: { eeat: { x: 1 } }, updated_at: 'U' } });
  assert.equal(await getToolResult(db, 7, 'p', 'eeat'), null);
});

test('getToolResult: empty / {} / null values -> null', async () => {
  for (const v of [null, '', '{}', {}, 'null', '[]']) {
    const db = routedDb({
      toolResults: { result: v, updated_at: 'T' },
      userProjects: { user_id: '7', project_data: { eeat: v }, updated_at: 'U' },
    });
    assert.equal(await getToolResult(db, 7, 'p', 'eeat'), null, `value ${JSON.stringify(v)}`);
  }
});
