import test from 'node:test';
import assert from 'node:assert/strict';
import { runProjectSync, runSyncTick, SOURCES, SYNC_SOURCE_KEYS, __resetPruneTimerForTests } from '../functions/_lib/sync-runner.js';

const NOW = new Date('2026-06-01T10:00:00Z');
const baseSettings = {
  enabled: true, gscEnabled: true, integrations: [], frequency: 'daily', customIntervalMinutes: null,
  startAt: null, timezone: 'UTC', mode: 'incremental', lastRunAt: null,
  includePatterns: [], excludePatterns: []
};

function fakeStore(overrides = {}) {
  const log = { runs: [], finishedRuns: [], sourceRuns: [], finishedSources: [], releases: [] };
  const store = {
    log,
    getSyncSettings: async () => ({ ...baseSettings }),
    createRun: async (a) => { log.runs.push(a); return 7; },
    finishRun: async (id, a) => { log.finishedRuns.push({ id, ...a }); },
    createSourceRun: async (runId, source) => { log.sourceRuns.push(source); return log.sourceRuns.length; },
    finishSourceRun: async (id, a) => { log.finishedSources.push({ id, ...a }); },
    releaseLease: async (u, p, t, o) => { log.releases.push({ u, p, t, ...o }); },
    claimDueProjects: async () => [],
    extendLease: async () => true,
    ...overrides
  };
  return store;
}
const src = (key, run, enabled = () => true) => ({ key, enabled, run });
const deps = (store, sources) => ({
  store, sources, now: () => NOW,
  loadProject: async () => ({ user_id: 1, project_id: 'p1', domain: 'a.com' })
});
const args = { userId: 1, projectId: 'p1', trigger: 'scheduled', token: 't' };

test('registry has gsc, crawl, pagespeed in order', () => {
  assert.deepEqual(SOURCES.map((s) => s.key), ['gsc', 'crawl', 'pagespeed']);
  assert.deepEqual(SYNC_SOURCE_KEYS, ['gsc', 'crawl', 'pagespeed']);
});

test('one failure + one success => completed_with_errors, both rows', async () => {
  const store = fakeStore();
  const r = await runProjectSync({}, args, deps(store, [
    src('a', async () => { throw new Error('boom Bearer abc123'); }),
    src('b', async () => ({ status: 'completed', recordsProcessed: 3, recordsChanged: 2, summary: {} }))
  ]));
  assert.equal(r.status, 'completed_with_errors');
  assert.equal(store.log.sourceRuns.length, 2);
  assert.equal(store.log.finishedSources[0].status, 'failed');
  assert.ok(!JSON.stringify(store.log.finishedSources[0]).includes('abc123'));
  assert.equal(store.log.releases[0].failed, true);
  assert.ok(store.log.releases[0].nextRunAt instanceof Date);
});

test('all failing => failed and lease failed flag', async () => {
  const store = fakeStore();
  const r = await runProjectSync({}, args, deps(store, [
    src('a', async () => { throw new Error('x'); }),
    src('b', async () => ({ status: 'needs_reauth', error: 'reauth' }))
  ]));
  assert.equal(r.status, 'failed');
  assert.equal(store.log.releases[0].failed, true);
});

test('needs_reauth with a success => completed_with_errors, called once', async () => {
  const store = fakeStore();
  let calls = 0;
  const r = await runProjectSync({}, args, deps(store, [
    src('a', async () => { calls += 1; return { status: 'needs_reauth', error: 'x' }; }),
    src('b', async () => ({ status: 'completed' }))
  ]));
  assert.equal(r.status, 'completed_with_errors');
  assert.equal(calls, 1);
});

test('skipped sources are not errors', async () => {
  const store = fakeStore();
  const r = await runProjectSync({}, args, deps(store, [
    src('a', async () => ({ status: 'completed', summary: { skipped: 'not_connected' } }))
  ]));
  assert.equal(r.status, 'completed');
  assert.equal(store.log.finishedSources[0].status, 'skipped');
});

test('lease released in finally even when createRun throws; error not masked', async () => {
  const store = fakeStore({ createRun: async () => { throw new Error('db down'); } });
  await assert.rejects(runProjectSync({}, args, deps(store, [src('a', async () => ({ status: 'completed' }))])), /db down/);
  assert.equal(store.log.releases.length, 1);
});

test('a throwing releaseLease does not mask the result', async () => {
  const store = fakeStore({ releaseLease: async () => { throw new Error('release broke'); } });
  const orig = console.error; console.error = () => {};
  try {
    const r = await runProjectSync({}, args, deps(store, [src('a', async () => ({ status: 'completed' }))]));
    assert.equal(r.status, 'completed');
  } finally { console.error = orig; }
});

test('scope filters sources', async () => {
  const store = fakeStore();
  const ran = [];
  await runProjectSync({}, { ...args, scope: 'gsc' }, deps(store, [
    src('gsc', async () => { ran.push('gsc'); return { status: 'completed' }; }),
    src('other', async () => { ran.push('other'); return { status: 'completed' }; })
  ]));
  assert.deepEqual(ran, ['gsc']);
});

test('no applicable source => no run row, lease released, skipped', async () => {
  const store = fakeStore();
  const r = await runProjectSync({}, args, deps(store, [src('a', async () => ({}), () => false)]));
  assert.deepEqual(r, { runId: null, status: 'skipped' });
  assert.equal(store.log.runs.length, 0);
  assert.equal(store.log.releases.length, 1);
});

test('invalid settings still release with a valid Date', async () => {
  const store = fakeStore({ getSyncSettings: async () => ({ ...baseSettings, frequency: 'bogus' }) });
  await runProjectSync({}, args, deps(store, [src('a', async () => ({ status: 'completed' }))]));
  assert.ok(store.log.releases[0].nextRunAt instanceof Date);
  assert.ok(!Number.isNaN(store.log.releases[0].nextRunAt.getTime()));
});

test('tick claims, runs sequentially, heartbeats, isolates errors', async () => {
  const store = fakeStore({
    claimDueProjects: async (token, limit) => {
      assert.equal(limit, 1); // always one project per tick, whatever the caller asks
      assert.ok(token);
      return [
        { userId: 1, projectId: 'p1', settings: { ...baseSettings } },
        { userId: 2, projectId: 'p2', settings: { ...baseSettings } }
      ];
    }
  });
  let n = 0;
  const beats = [];
  const d = {
    ...deps(store, [src('a', async () => { n += 1; if (n === 1) throw new Error('x'); return { status: 'completed' }; })]),
    loadProject: async (u, p) => { if (p === 'p2') throw new Error('gone'); return { user_id: u, project_id: p }; },
    recordHeartbeat: async (w, o) => { beats.push({ w, o }); }
  };
  const orig = console.error; console.error = () => {};
  let out;
  try { out = await runSyncTick({}, { limit: 2 }, d); } finally { console.error = orig; }
  assert.equal(out.claimed, 2);
  assert.equal(out.results.length, 2);
  assert.equal(beats[0].w, 'sync');
  assert.equal(store.log.releases.length, 2);
});

test('reauth-only run: status failed but release failed:false', async () => {
  const store = fakeStore();
  const r = await runProjectSync({}, args, deps(store, [src('a', async () => ({ status: 'needs_reauth', error: 'x' }))]));
  assert.equal(r.status, 'failed');
  assert.equal(store.log.releases[0].failed, false);
});

test('throw-only run releases failed:true; mixed reauth+thrown too', async () => {
  let store = fakeStore();
  await runProjectSync({}, args, deps(store, [src('a', async () => { throw new Error('x'); })]));
  assert.equal(store.log.releases[0].failed, true);
  store = fakeStore();
  await runProjectSync({}, args, deps(store, [
    src('a', async () => ({ status: 'needs_reauth' })),
    src('b', async () => { throw new Error('x'); })
  ]));
  assert.equal(store.log.releases[0].failed, true);
});

test('lease lost between sources stops the run', async () => {
  let n = 0;
  const store = fakeStore({ extendLease: async () => { n += 1; return n < 2; } });
  const ran = [];
  const r = await runProjectSync({}, args, deps(store, [
    src('a', async () => { ran.push('a'); return { status: 'completed' }; }),
    src('b', async () => { ran.push('b'); return { status: 'completed' }; })
  ]));
  assert.deepEqual(ran, ['a']);
  assert.equal(r.status, 'completed_with_errors');
  assert.equal(store.log.finishedRuns[0].summary.leaseLost, true);
});

test('tick skips a project whose lease was lost', async () => {
  const store = fakeStore({
    claimDueProjects: async () => [
      { userId: 1, projectId: 'p1', settings: { ...baseSettings } },
      { userId: 2, projectId: 'p2', settings: { ...baseSettings } }
    ],
    extendLease: async (u) => u !== 2
  });
  const orig = console.error; console.error = () => {};
  let out;
  try {
    out = await runSyncTick({}, {}, { ...deps(store, [src('a', async () => ({ status: 'completed' }))]), recordHeartbeat: async () => {} });
  } finally { console.error = orig; }
  assert.equal(out.results[1].status, 'skipped_lease_lost');
});

test('manual explicit scope ignores source enabled; scope all honours it', async () => {
  const mkSrc = (ran) => [src('gsc', async () => { ran.push(1); return { status: 'completed' }; }, () => false)];
  let ran = [];
  await runProjectSync({}, { ...args, trigger: 'manual', scope: 'gsc' }, deps(fakeStore(), mkSrc(ran)));
  assert.equal(ran.length, 1);
  ran = [];
  const r = await runProjectSync({}, { ...args, trigger: 'manual', scope: 'all' }, deps(fakeStore(), mkSrc(ran)));
  assert.equal(ran.length, 0);
  assert.equal(r.status, 'skipped');
});

test('late start keeps the grid: next slot is claimed slot + 1 period', async () => {
  const claimed = '2026-06-01T09:58:30.000Z';
  const store = fakeStore({ getSyncSettings: async () => ({ ...baseSettings, nextRunAt: claimed }) });
  await runProjectSync({}, args, deps(store, [src('a', async () => ({ status: 'completed' }))]));
  assert.equal(store.log.releases[0].nextRunAt.toISOString(), '2026-06-02T09:58:30.000Z');
});

test('after multi-day downtime: exactly one future slot on the claimed grid', async () => {
  const claimed = '2026-05-27T09:58:30.000Z';
  const store = fakeStore({ getSyncSettings: async () => ({ ...baseSettings, nextRunAt: claimed }) });
  await runProjectSync({}, args, deps(store, [src('a', async () => ({ status: 'completed' }))]));
  assert.equal(store.log.releases[0].nextRunAt.toISOString(), '2026-06-02T09:58:30.000Z');
});

test('applicableSources respects scope, enabled and manual explicit scope', async () => {
  const { applicableSources } = await import('../functions/_lib/sync-runner.js');
  const off = [src('gsc', async () => ({}), () => false)];
  assert.equal(applicableSources({}, 'all', 'manual', off).length, 0);
  assert.equal(applicableSources({}, 'gsc', 'manual', off).length, 1);
  assert.equal(applicableSources({}, 'gsc', 'scheduled', off).length, 0);
});

const MIN5 = 5 * 60000;
const ok = (summary) => async () => ({ status: 'completed', summary });

test('hasMore => next slot is now + 5 minutes; finished => normal slot', async () => {
  let store = fakeStore();
  await runProjectSync({}, args, deps(store, [src('a', ok({ hasMore: true })), src('b', ok({}))]));
  assert.equal(store.log.releases[0].nextRunAt.getTime(), NOW.getTime() + MIN5);
  assert.equal(store.log.releases[0].failed, false);
  store = fakeStore();
  await runProjectSync({}, args, deps(store, [src('a', ok({ hasMore: false }))]));
  assert.equal(store.log.releases[0].nextRunAt.getTime(), NOW.getTime() + 86400000);
});

test('hasMore plus failed source: 5 minute slot, failed flag follows Stage 1 rule', async () => {
  let store = fakeStore();
  const r = await runProjectSync({}, args, deps(store, [
    src('a', async () => { throw new Error('x'); }), src('b', ok({ hasMore: true }))
  ]));
  assert.equal(r.status, 'completed_with_errors');
  assert.equal(store.log.releases[0].nextRunAt.getTime(), NOW.getTime() + MIN5);
  assert.equal(store.log.releases[0].failed, true);
  store = fakeStore();
  await runProjectSync({}, args, deps(store, [
    src('a', async () => ({ status: 'needs_reauth', error: 'r' })), src('b', ok({ hasMore: true }))
  ]));
  assert.equal(store.log.releases[0].failed, false);
});

test('robotsUnavailable is a warning: completed_with_errors, recorded in source summary', async () => {
  const store = fakeStore();
  const r = await runProjectSync({}, args, deps(store, [src('crawl', ok({ robotsUnavailable: true }))]));
  assert.equal(r.status, 'completed_with_errors');
  assert.equal(store.log.finishedSources[0].status, 'completed');
  assert.deepEqual(store.log.finishedSources[0].summary.warnings, ['robots_unavailable']);
  assert.equal(store.log.releases[0].failed, false);
});

test('tick defaults to claiming 1 project, reaps first, prunes at most hourly', async () => {
  __resetPruneTimerForTests();
  const order = [];
  let clock = NOW.getTime();
  const store = fakeStore({ claimDueProjects: async (t, limit) => { order.push('claim'); assert.equal(limit, 1); return []; } });
  const d = {
    ...deps(store, []), now: () => new Date(clock), recordHeartbeat: async () => {},
    reapStaleRuns: async (o) => { order.push('reap'); assert.deepEqual(o, { olderThanMinutes: 30, now: new Date(clock) }); },
    pruneOldRuns: async (o) => { order.push('prune'); assert.deepEqual(o, { olderThanDays: 90, now: new Date(clock) }); }
  };
  await runSyncTick({}, {}, d);
  assert.deepEqual(order, ['reap', 'prune', 'claim']);
  clock += 30 * 60000;
  await runSyncTick({}, {}, d);
  assert.deepEqual(order.slice(3), ['reap', 'claim']);
  clock += 31 * 60000;
  await runSyncTick({}, {}, d);
  assert.deepEqual(order.slice(5), ['reap', 'prune', 'claim']);
});

test('reapStaleRuns / pruneOldRuns failure does not fail the tick', async () => {
  __resetPruneTimerForTests();
  const store = fakeStore();
  const orig = console.error; console.error = () => {};
  try {
    const out = await runSyncTick({}, {}, {
      ...deps(store, []), recordHeartbeat: async () => {},
      reapStaleRuns: async () => { throw new Error('db down Bearer abc123'); },
      pruneOldRuns: async () => { throw new Error('nope'); }
    });
    assert.equal(out.claimed, 0);
  } finally { console.error = orig; }
});

test('tick passes per-source budgets bounded by the 100s tick deadline', async () => {
  __resetPruneTimerForTests();
  const seen = [];
  const store = fakeStore({ claimDueProjects: async () => [{ userId: 1, projectId: 'p1', settings: { ...baseSettings } }] });
  await runSyncTick({}, {}, {
    ...deps(store, [src('a', async (ctx) => { seen.push(ctx.options.budgetMs); return { status: 'completed' }; })]),
    recordHeartbeat: async () => {}, reapStaleRuns: async () => {}, pruneOldRuns: async () => {}
  });
  assert.deepEqual(seen, [60000]);
});


// ---- resume chain ----
const T0 = NOW.getTime();
function chain(over = {}) {
  const st = {
    ...baseSettings, crawlEnabled: true, integrations: ['pagespeed'], nextRunAt: NOW.toISOString(),
    resumeScope: [], normalNextRunAt: null, ...over
  };
  const calls = { gsc: 0, crawl: 0, pagespeed: 0 };
  const crawlResults = [];
  const store = fakeStore({ getSyncSettings: async () => ({ ...st }) });
  const sources = [
    src('gsc', async () => { calls.gsc += 1; return { status: 'completed' }; }, (s) => s.gscEnabled),
    src('crawl', async () => { calls.crawl += 1; const r = crawlResults.shift(); if (r instanceof Error) throw r; return { status: 'completed', summary: r || {} }; }, (s) => s.crawlEnabled),
    src('pagespeed', async () => { calls.pagespeed += 1; return { status: 'completed' }; }, (s) => s.integrations.includes('pagespeed'))
  ];
  // Claim at `at`, run, then apply the release to the saved settings like the real store.
  const slice = async (at, extra = {}) => {
    const n = store.log.releases.length;
    await runProjectSync({}, { ...args, settings: { ...st }, ...extra }, {
      store, sources, now: () => new Date(at), deps: undefined,
      loadProject: async () => ({ user_id: 1, project_id: 'p1', domain: 'a.com' })
    });
    const rel = store.log.releases[n];
    st.nextRunAt = new Date(Math.max(rel.nextRunAt.getTime(), at + 60000)).toISOString();
    if (rel.resume === null) { st.resumeScope = []; st.normalNextRunAt = null; }
    else if (rel.resume) { st.resumeScope = rel.resume.scope; st.normalNextRunAt = rel.resume.normalNextRunAt.toISOString(); }
    st.lastRunAt = new Date(at).toISOString();
    return rel;
  };
  return { st, calls, crawlResults, slice, store };
}

test('resume chain: crawl-only slices, GSC/PSI run once, normal grid unchanged, full run at the normal slot', async () => {
  const c = chain();
  c.crawlResults.push({ hasMore: true }, { hasMore: true }, { hasMore: true }, {});
  const r0 = await c.slice(T0);
  const normal = r0.resume.normalNextRunAt.getTime();
  assert.deepEqual(r0.resume.scope, ['crawl']);
  assert.equal(r0.nextRunAt.getTime(), T0 + MIN5);
  assert.deepEqual(c.calls, { gsc: 1, crawl: 1, pagespeed: 1 });
  const r1 = await c.slice(T0 + MIN5);
  assert.deepEqual(c.calls, { gsc: 1, crawl: 2, pagespeed: 1 });
  assert.equal(r1.resume.normalNextRunAt.getTime(), normal);
  assert.equal(r1.nextRunAt.getTime(), T0 + 2 * MIN5);
  const r2 = await c.slice(T0 + 2 * MIN5);
  assert.equal(r2.resume.normalNextRunAt.getTime(), normal);
  const r3 = await c.slice(T0 + 3 * MIN5);
  assert.deepEqual(c.calls, { gsc: 1, crawl: 4, pagespeed: 1 });
  assert.equal(r3.resume, null);
  assert.equal(r3.nextRunAt.getTime(), normal);
  assert.equal(normal, T0 + 86400000);
  // normal slot arrives: everything runs again and the grid advances by exactly one period
  const r4 = await c.slice(normal);
  assert.deepEqual(c.calls, { gsc: 2, crawl: 5, pagespeed: 2 });
  assert.equal(r4.nextRunAt.getTime(), normal + 86400000);
});

test('resume: normal slot arriving mid-chain runs everything and anchors on the normal slot', async () => {
  const normal = T0 + 3 * 60000;
  const c = chain({ resumeScope: ['crawl'], normalNextRunAt: new Date(normal).toISOString(), nextRunAt: new Date(T0 - 1000).toISOString() });
  const rel = await c.slice(T0 + MIN5);
  assert.deepEqual(c.calls, { gsc: 1, crawl: 1, pagespeed: 1 });
  assert.equal(rel.resume, null);
  assert.equal(rel.nextRunAt.getTime(), normal + 86400000);
});

test('resume slice: failed crawl keeps the chain, failed flag set, never later than the normal slot, GSC untouched', async () => {
  const normal = T0 + 3 * 60000;
  const c = chain({ resumeScope: ['crawl'], normalNextRunAt: new Date(normal).toISOString() });
  c.crawlResults.push(new Error('boom'));
  const rel = await c.slice(T0);
  assert.equal(rel.failed, true);
  assert.deepEqual(c.calls, { gsc: 0, crawl: 1, pagespeed: 0 });
  assert.deepEqual(rel.resume.scope, ['crawl']);
  assert.equal(rel.nextRunAt.getTime(), normal);
});

test('slow first source exhausts the tick deadline: later sources skipped:deadline and resumed', async () => {
  let clock = T0;
  const store = fakeStore();
  const seen = [];
  const sources = [
    src('gsc', async (ctx) => { seen.push(ctx.options.budgetMs); clock += 85000; return { status: 'completed' }; }),
    src('crawl', async () => { throw new Error('must not run'); }),
    src('pagespeed', async () => { throw new Error('must not run'); })
  ];
  const r = await runProjectSync({}, { ...args, deadlineMs: T0 + 100000 }, {
    store, sources, now: () => new Date(clock), loadProject: async () => ({ user_id: 1, project_id: 'p1' })
  });
  assert.equal(r.status, 'completed');
  assert.deepEqual(seen, [60000]);
  assert.deepEqual(store.log.finishedSources.map((x) => x.status), ['completed', 'skipped', 'skipped']);
  assert.deepEqual(store.log.finishedSources[1].summary, { skipped: 'deadline' });
  const rel = store.log.releases[0];
  assert.deepEqual(rel.resume.scope, ['crawl', 'pagespeed']);
  assert.equal(rel.failed, false);
  assert.equal(rel.nextRunAt.getTime(), T0 + MIN5);
});

test('budgets: min(cap, remaining); pagespeed needs 35s; manual runs use the caps', async () => {
  const seen = [];
  const mk = (k) => src(k, async (ctx) => { seen.push([k, ctx.options.budgetMs]); return { status: 'completed' }; });
  // remaining = 100000 - 55000 - 10000 = 35000: crawl gets 35000 (cap 60000), pagespeed exactly its minimum
  await runProjectSync({}, { ...args, deadlineMs: T0 + 55000 + 45000 }, {
    store: fakeStore(), sources: [mk('crawl'), mk('pagespeed')], now: () => new Date(T0 + 55000),
    loadProject: async () => ({ user_id: 1, project_id: 'p1' })
  });
  assert.deepEqual(seen, [['crawl', 35000], ['pagespeed', 35000]]);
  seen.length = 0;
  const store = fakeStore();
  await runProjectSync({}, { ...args, deadlineMs: T0 + 40000 }, deps(store, [mk('crawl'), mk('pagespeed')]));
  assert.deepEqual(seen, [['crawl', 30000]]);
  assert.deepEqual(store.log.finishedSources.map((x) => x.status), ['completed', 'skipped']);
  seen.length = 0;
  await runProjectSync({}, { ...args, trigger: 'manual', scope: 'crawl' }, deps(fakeStore(), [mk('crawl')]));
  assert.deepEqual(seen, [['crawl', 60000]]);
});

test('budgetExhausted joins the resume set', async () => {
  const store = fakeStore();
  await runProjectSync({}, args, deps(store, [src('gsc', ok({ budgetExhausted: true }))]));
  assert.deepEqual(store.log.releases[0].resume.scope, ['gsc']);
});
