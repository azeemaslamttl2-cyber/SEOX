import test from 'node:test';
import assert from 'node:assert/strict';
import { runProjectAuditChecks, measureSpeed, isTransient, hasRealSpeed, hasW3c } from '../functions/_lib/project-audit-autorun.js';

const project = (data = {}) => ({ full_url: 'https://example.com', project_data: JSON.stringify(data) });
const mk = (data, over = {}) => {
  const saved = [];
  const calls = { speed: 0, w3c: 0, sleeps: [] };
  const deps = {
    loadProject: async () => project(data),
    save: async (field, value) => { saved.push([field, value]); },
    sleep: async (ms) => { calls.sleeps.push(ms); },
    measureSpeed: async () => { calls.speed += 1; return { mobile: { score: 61 }, desktop: { score: 80 } }; },
    measureW3c: async () => { calls.w3c += 1; return { status: 'warning', totalErrors: 0, totalWarnings: 2 }; },
    ...over
  };
  return { deps, saved, calls };
};

test('new project: both speed and W3C run and are saved under the keys the pages read', async () => {
  const { deps, saved, calls } = mk({ speed: { url: 'x', error: 'Speed calculation requires PageSpeed API configuration', pageSpeedScore: null } });
  const res = await runProjectAuditChecks({ userId: 1, projectId: 'p1', env: {}, deps });
  assert.deepEqual(res, { speed: 'saved', w3c: 'saved' });
  assert.deepEqual(saved.map((s) => s[0]).sort(), ['speed', 'w3c']);
  assert.equal(calls.speed, 1);
  assert.equal(calls.w3c, 1);
});

test('the error placeholder is not a real speed result; real saved results are never re-run', async () => {
  assert.equal(hasRealSpeed({ speed: { error: 'x', pageSpeedScore: null } }), false);
  assert.equal(hasRealSpeed({ speed: { mobile: { score: 40 } } }), true);
  assert.equal(hasW3c({ 'w3c-validation': { status: 'valid' } }), true);
  assert.equal(hasW3c({}), false);
  const { deps, saved, calls } = mk({ speed: { mobile: { score: 40 } }, 'w3c-validation': { status: 'valid' } });
  const res = await runProjectAuditChecks({ userId: 1, projectId: 'p2', env: {}, deps });
  assert.deepEqual(res, { speed: 'exists', w3c: 'exists' });
  assert.equal(saved.length, 0);
  assert.equal(calls.speed + calls.w3c, 0);
});

test('transient failures are retried with a pause and then saved', async () => {
  let n = 0;
  const { deps, saved, calls } = mk({}, {
    measureW3c: async () => { n += 1; if (n < 3) throw Object.assign(new Error('Too Many Requests'), { status: 429 }); return { status: 'valid' }; }
  });
  const res = await runProjectAuditChecks({ userId: 1, projectId: 'p3', env: {}, deps });
  assert.equal(res.w3c, 'saved');
  assert.equal(n, 3);
  assert.deepEqual(calls.sleeps.filter((ms) => ms >= 10000), [10000, 45000]);
  assert.ok(saved.some((s) => s[0] === 'w3c'));
});

test('a missing PageSpeed key is reported once, not retried, and one failing check does not stop the other', async () => {
  const { deps, saved, calls } = mk({}, {
    measureSpeed: async () => { calls.speed += 1; throw Object.assign(new Error('PageSpeed API key not configured'), { permanent: true }); }
  });
  const res = await runProjectAuditChecks({ userId: 1, projectId: 'p4', env: {}, deps });
  assert.match(res.speed, /^failed: PageSpeed API key not configured/);
  assert.equal(res.w3c, 'saved');
  assert.equal(calls.speed, 1);
  assert.deepEqual(saved.map((s) => s[0]), ['w3c']);
});

test('measureSpeed never invents a score: no Lighthouse data means failure, key missing means permanent', async () => {
  const good = { lighthouseResult: { categories: { performance: { score: 0.5 } }, audits: {} } };
  const noKey = { error: 'PageSpeed API key not configured. Add it in Settings > General.' };
  await assert.rejects(measureSpeed('https://example.com', {}, { pageSpeed: async () => noKey, crawlTarget: async () => null }), (e) => e.permanent === true);
  await assert.rejects(measureSpeed('https://example.com', {}, { pageSpeed: async () => ({ error: 'PageSpeed API error: 500', status: 500 }), crawlTarget: async () => null }), (e) => isTransient(e));
  await assert.rejects(measureSpeed('https://example.com', {}, { pageSpeed: async (u, s) => (s === 'mobile' ? good : { error: 'x' }), crawlTarget: async () => null }), /x|no data/i);
  const ok = await measureSpeed('https://example.com', {}, { pageSpeed: async () => good, crawlTarget: async () => null });
  assert.equal(ok.mobile.score, 50);
});

test('the same project is never audited twice at once', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const { deps } = mk({}, { measureW3c: async () => { await gate; return { status: 'valid' }; } });
  const first = runProjectAuditChecks({ userId: 1, projectId: 'p5', env: {}, deps });
  const second = await runProjectAuditChecks({ userId: 1, projectId: 'p5', env: {}, deps });
  assert.deepEqual(second, { skipped: 'in_flight' });
  release();
  await first;
});

test('never throws: unknown project and loader errors are contained', async () => {
  assert.deepEqual(await runProjectAuditChecks({ userId: 1, projectId: 'p6', env: {}, deps: { loadProject: async () => null } }), { skipped: 'not_found' });
  assert.deepEqual(await runProjectAuditChecks({ userId: 1, projectId: 'p7', env: {}, deps: { loadProject: async () => { throw new Error('db down'); } } }), { error: 'unexpected' });
});

test('a throttled validator is waited out: the Retry-After the service sends is honoured (capped), never bypassed', async () => {
  let n = 0;
  const { deps, calls } = mk({ speed: { mobile: { score: 40 } } }, {
    measureW3c: async () => { n += 1; if (n === 1) throw Object.assign(new Error('Too Many Requests'), { status: 429, retryAfterMs: 60000 }); return { status: 'valid' }; }
  });
  const res = await runProjectAuditChecks({ userId: 1, projectId: 'p8', env: {}, deps });
  assert.equal(res.w3c, 'saved');
  assert.deepEqual(calls.sleeps, [60000]); // max(10 s planned, 60 s requested)
  // a still-throttled validator ends as a recorded failure after the planned retries, not an endless loop
  const { deps: d2, calls: c2 } = mk({ speed: { mobile: { score: 40 } } }, { measureW3c: async () => { throw Object.assign(new Error('Too Many Requests'), { status: 429, retryAfterMs: 500000 }); } });
  const r2 = await runProjectAuditChecks({ userId: 1, projectId: 'p9', env: {}, deps: d2 });
  assert.match(r2.w3c, /^failed: Too Many Requests/);
  assert.equal(c2.sleeps.length, 3);
  assert.ok(c2.sleeps.every((ms) => ms <= 120000));
});

test('backfill: audits one recent project that still lacks a result, at most once an hour, and never throws', async () => {
  const { backfillMissingAuditChecks, _resetBackfillForTests, BACKFILL_RETRY_MS } = await import('../functions/_lib/project-audit-autorun.js');
  _resetBackfillForTests();
  const ran = [];
  const deps = { listCandidates: async () => [{ user_id: 2, project_id: 'a' }, { user_id: 2, project_id: 'b' }], run: async (a) => { ran.push(a.projectId); return { speed: 'saved', w3c: 'saved' }; } };
  const t0 = 1_000_000_000;
  assert.deepEqual(await backfillMissingAuditChecks({ env: {}, deps, now: t0 }), { projectId: 'a', speed: 'saved', w3c: 'saved' });
  assert.equal((await backfillMissingAuditChecks({ env: {}, deps, now: t0 + 1000 })).projectId, 'b'); // next tick takes the next project
  assert.deepEqual(await backfillMissingAuditChecks({ env: {}, deps, now: t0 + 2000 }), { skipped: 'recently_tried' });
  assert.equal((await backfillMissingAuditChecks({ env: {}, deps, now: t0 + BACKFILL_RETRY_MS + 5000 })).projectId, 'a'); // an hour later: retried
  assert.deepEqual(ran, ['a', 'b', 'a']);
  assert.deepEqual(await backfillMissingAuditChecks({ env: {}, deps: { listCandidates: async () => [] }, now: t0 }), { skipped: 'nothing_missing' });
  assert.deepEqual(await backfillMissingAuditChecks({ env: {}, deps: { listCandidates: async () => { throw new Error('db down'); } }, now: t0 }), { error: 'unexpected' });
});
