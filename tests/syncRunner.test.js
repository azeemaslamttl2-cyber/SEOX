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

test('registry has gsc, keywords, crawl, pagespeed in order', () => {
  assert.deepEqual(SOURCES.map((s) => s.key), ['gsc', 'keywords', 'crawl', 'pagespeed', 'eeat', 'semantic', 'crawlOptimization', 'w3c', 'gtmetrix']);
  assert.deepEqual(SYNC_SOURCE_KEYS, ['gsc', 'keywords', 'crawl', 'pagespeed', 'eeat', 'semantic', 'crawlOptimization', 'w3c', 'gtmetrix']);
});

test('keywords: failure does not stop later sources; hasMore joins the resume chain; resume runs only keywords', async () => {
  const store = fakeStore();
  const ran = [];
  const mkSrc = (kwResult) => [
    src('gsc', async () => { ran.push('gsc'); return { status: 'completed' }; }),
    src('keywords', async () => { ran.push('keywords'); return kwResult; }),
    src('crawl', async () => { ran.push('crawl'); return { status: 'completed' }; })
  ];
  let r = await runProjectSync({}, args, deps(store, mkSrc({ status: 'failed', error: 'boom', summary: {} })));
  assert.deepEqual(ran, ['gsc', 'keywords', 'crawl']);
  assert.equal(r.status, 'completed_with_errors');

  const store2 = fakeStore();
  await runProjectSync({}, args, deps(store2, mkSrc({ status: 'completed', summary: { hasMore: true, phase: 'classify' } })));
  assert.deepEqual(store2.log.releases[0].resume.scope, ['keywords']);

  ran.length = 0;
  const store3 = fakeStore({ getSyncSettings: async () => ({ ...baseSettings, resumeScope: ['keywords'], normalNextRunAt: new Date(NOW.getTime() + 3600000).toISOString() }) });
  await runProjectSync({}, args, deps(store3, mkSrc({ status: 'completed', summary: { hasMore: false } })));
  assert.deepEqual(ran, ['keywords']);
  assert.equal(store3.log.releases[0].resume, null);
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

const MIN5 = 270000; // resume delay: 4.5 minutes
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
  // a failed release keeps the normal slot so SQL applies LEAST(slot, now + backoff); chain state kept
  assert.equal(store.log.releases[0].nextRunAt.getTime(), NOW.getTime() + 86400000);
  assert.equal(store.log.releases[0].failed, true);
  assert.deepEqual(store.log.releases[0].resume.scope, ['a', 'b']);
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

test('budgets: min(cap, remaining); crawl reserves PageSpeed minimum; manual runs use the caps', async () => {
  const seen = [];
  const mk = (k) => src(k, async (ctx) => { seen.push([k, ctx.options.budgetMs]); return { status: 'completed' }; });
  // remaining = 90000: crawl gets 90000 - (35000 + 5000 grace + 5000) = 45000, pagespeed min(cap 60000, 90000)
  await runProjectSync({}, { ...args, deadlineMs: T0 + 100000 }, deps(fakeStore(), [mk('crawl'), mk('pagespeed')]));
  assert.deepEqual(seen, [['crawl', 45000], ['pagespeed', 60000]]);
  seen.length = 0;
  // remaining 30000: crawl would leave PageSpeed starved (30000 - 35000 < 20000) => both skipped for deadline
  const store = fakeStore();
  await runProjectSync({}, { ...args, deadlineMs: T0 + 40000 }, deps(store, [mk('crawl'), mk('pagespeed')]));
  assert.deepEqual(seen, []);
  assert.deepEqual(store.log.finishedSources.map((x) => x.status), ['skipped', 'skipped']);
  assert.deepEqual(store.log.releases[0].resume.scope, ['crawl', 'pagespeed']);
  seen.length = 0;
  await runProjectSync({}, { ...args, trigger: 'manual', scope: 'crawl' }, deps(fakeStore(), [mk('crawl')]));
  assert.deepEqual(seen, [['crawl', 60000]]);
});

test('full run: crawl exhausting its capped budget still leaves PageSpeed more than its 35s', async () => {
  let clock = T0;
  const seen = [];
  const sources = [
    src('crawl', async (ctx) => { seen.push(['crawl', ctx.options.budgetMs]); clock += ctx.options.budgetMs; return { status: 'completed', summary: { hasMore: true } }; }),
    src('pagespeed', async (ctx) => { seen.push(['pagespeed', ctx.options.budgetMs]); return { status: 'completed' }; })
  ];
  const store = fakeStore();
  await runProjectSync({}, { ...args, deadlineMs: T0 + 100000 }, { store, sources, now: () => new Date(clock), loadProject: async () => ({ user_id: 1, project_id: 'p1' }) });
  assert.deepEqual(seen, [['crawl', 45000], ['pagespeed', 45000]]);
});

test('budgetExhausted joins the resume set', async () => {
  const store = fakeStore();
  await runProjectSync({}, args, deps(store, [src('gsc', ok({ budgetExhausted: true }))]));
  assert.deepEqual(store.log.releases[0].resume.scope, ['gsc']);
});

// ---- re-review fixes ----
test('N1: failed chained release uses the normal slot (SQL LEAST gives backoff); delays grow 5/10/20 min', async () => {
  const normal = T0 + 86400000;
  const c = chain({ resumeScope: ['crawl'], normalNextRunAt: new Date(normal).toISOString() });
  const delays = [];
  let failures = 0;
  for (let k = 0; k < 3; k += 1) {
    const at = T0 + k * 3600000;
    c.crawlResults.push(new Error('boom'));
    const rel = await c.slice(at);
    assert.equal(rel.failed, true);
    assert.equal(rel.nextRunAt.getTime(), normal);
    assert.deepEqual(rel.resume.scope, ['crawl']);
    // what releaseLease's SQL computes: GREATEST(LEAST(slot, now + min(5*2^n, 360)m), now + 1m)
    const backoff = Math.min(5 * 2 ** failures, 360);
    failures += 1;
    delays.push(Math.max(Math.min(rel.nextRunAt.getTime(), at + backoff * 60000), at + 60000) - at);
  }
  assert.deepEqual(delays, [5, 10, 20].map((m) => m * 60000));
});

test('N2: resume slices always run incremental even when settings.mode is full; first slice honours full', async () => {
  const modes = [];
  const store = fakeStore();
  const sources = [src('gsc', async (ctx) => { modes.push(ctx.mode); return { status: 'completed', summary: { hasMore: true } }; })];
  const mkd = (at) => ({ store, sources, now: () => new Date(at), loadProject: async () => ({ user_id: 1, project_id: 'p1' }) });
  await runProjectSync({}, { ...args, settings: { ...baseSettings, mode: 'full' } }, mkd(T0));
  await runProjectSync({}, { ...args, settings: { ...baseSettings, mode: 'full', resumeScope: ['gsc'], normalNextRunAt: new Date(T0 + 3600000).toISOString() } }, mkd(T0 + MIN5));
  assert.deepEqual(modes, ['full', 'incremental']);
});

test('N3: manual runs keep the schedule and the resume chain (keepSchedule, no resume state)', async () => {
  const store = fakeStore();
  await runProjectSync({}, { ...args, trigger: 'manual', scope: 'all', settings: { ...baseSettings, resumeScope: ['crawl'], normalNextRunAt: new Date(T0 + 3600000).toISOString() } },
    deps(store, [src('gsc', ok({ hasMore: true }))]));
  const rel = store.log.releases[0];
  assert.equal(rel.keepSchedule, true);
  assert.equal(rel.resume, undefined);
  const idle = fakeStore();
  await runProjectSync({}, { ...args, trigger: 'manual' }, deps(idle, [src('gsc', ok({}))]));
  assert.equal(idle.log.releases[0].keepSchedule, true);
  assert.equal(idle.log.releases[0].resume, undefined);
});

test('N4: resume slice success keeps the failure counter; full run with a chain adds failed sources to it', async () => {
  const normal = new Date(T0 + 3600000).toISOString();
  const c = chain({ resumeScope: ['crawl'], normalNextRunAt: normal });
  c.crawlResults.push({});
  const rel = await c.slice(T0);
  assert.equal(rel.keepFailures, true);
  assert.equal(rel.failed, false);
  const full = fakeStore();
  await runProjectSync({}, args, deps(full, [
    src('gsc', async () => { throw new Error('x'); }), src('crawl', ok({ hasMore: true }))
  ]));
  assert.deepEqual(full.log.releases[0].resume.scope, ['gsc', 'crawl']);
  assert.equal(full.log.releases[0].keepFailures, undefined);
  const lone = fakeStore();
  await runProjectSync({}, args, deps(lone, [src('gsc', async () => { throw new Error('x'); })]));
  assert.equal(lone.log.releases[0].resume, null);
});

test('N5: resume slices run PageSpeed first; full runs keep registry order', async () => {
  const order = [];
  const mk = (k) => src(k, async () => { order.push(k); return { status: 'completed' }; });
  const sources = [mk('gsc'), mk('crawl'), mk('pagespeed')];
  const normal = new Date(T0 + 3600000).toISOString();
  await runProjectSync({}, { ...args, settings: { ...baseSettings, crawlEnabled: true, integrations: ['pagespeed'], resumeScope: ['crawl', 'pagespeed'], normalNextRunAt: normal } },
    { store: fakeStore(), sources: sources.map((s) => ({ ...s, enabled: () => true })), now: () => NOW, loadProject: async () => ({ user_id: 1, project_id: 'p1' }) });
  assert.deepEqual(order, ['pagespeed', 'crawl']);
  order.length = 0;
  await runProjectSync({}, args, deps(fakeStore(), sources));
  assert.deepEqual(order, ['gsc', 'crawl', 'pagespeed']);
});

test('PageSpeed-style array summary.skipped is not a skip: failed stays failed, success completed', async () => {
  let store = fakeStore();
  const r = await runProjectSync({}, args, deps(store, [src('pagespeed', async () => ({ status: 'failed', error: 'psi down', summary: { pages: [], skippedPages: [], skipped: ['https://a.com/'] } }))]));
  assert.equal(r.status, 'failed');
  assert.equal(store.log.finishedSources[0].status, 'failed');
  assert.equal(store.log.releases[0].failed, true);
  store = fakeStore();
  await runProjectSync({}, args, deps(store, [src('pagespeed', async () => ({ status: 'completed', summary: { skipped: ['x'] } }))]));
  assert.equal(store.log.finishedSources[0].status, 'completed');
});

test('tick passes its start time so resume slices are due on the next tick', async () => {
  __resetPruneTimerForTests();
  let calls = 0;
  const store = fakeStore({ claimDueProjects: async () => [{ userId: 1, projectId: 'p1', settings: { ...baseSettings } }] });
  await runSyncTick({}, {}, {
    store, sources: [src('a', ok({ hasMore: true }))],
    now: () => new Date(calls++ === 0 ? T0 : T0 + 7000), // later calls (inside the run) see a later clock
    loadProject: async () => ({ user_id: 1, project_id: 'p1' }),
    recordHeartbeat: async () => {}, reapStaleRuns: async () => {}, pruneOldRuns: async () => {}
  });
  assert.equal(store.log.releases[0].nextRunAt.getTime(), T0 + MIN5);
});

test('typical full run (GSC 20s + crawl using its budget plus 5s grace) still gets PageSpeed to run', async () => {
  let clock = T0;
  const seen = [];
  const store = fakeStore();
  const sources = [
    src('gsc', async () => { clock += 20000; return { status: 'completed' }; }),
    src('crawl', async (ctx) => { seen.push(['crawl', ctx.options.budgetMs]); clock += ctx.options.budgetMs + 5000; return { status: 'completed' }; }),
    src('pagespeed', async (ctx) => { seen.push(['pagespeed', ctx.options.budgetMs]); return { status: 'completed' }; })
  ];
  await runProjectSync({}, { ...args, deadlineMs: T0 + 100000 }, { store, sources, now: () => new Date(clock), loadProject: async () => ({ user_id: 1, project_id: 'p1' }) });
  assert.deepEqual(store.log.finishedSources.map((x) => x.status), ['completed', 'completed', 'completed']);
  assert.equal(seen[0][1], 25000);
  assert.ok(seen[1][1] >= 35000);
  assert.equal(store.log.releases[0].resume, null);
});

test('unconfigured PageSpeed (skipped: not_configured) is a skip: no failure, no chain', async () => {
  const store = fakeStore();
  const r = await runProjectSync({}, args, deps(store, [src('pagespeed', async () => ({ status: 'completed', summary: { skipped: 'not_configured', pages: [] } }))]));
  assert.equal(r.status, 'completed');
  assert.equal(store.log.finishedSources[0].status, 'skipped');
  assert.equal(store.log.releases[0].failed, false);
  assert.equal(store.log.releases[0].resume, null);
});

test('resume delay is 4.5 minutes', async () => {
  const store = fakeStore();
  await runProjectSync({}, args, deps(store, [src('a', ok({ hasMore: true }))]));
  assert.equal(store.log.releases[0].nextRunAt.getTime() - NOW.getTime(), 270000);
});

// ---- A5 review fixes ----
const kwSettingsBase = () => ({ ...baseSettings });
const mkClockSources = (seen, clockRef, burn, kwResult = { status: 'completed', summary: { hasMore: false } }) => [
  src('gsc', async (ctx) => { seen.push(['gsc', ctx.options.budgetMs]); clockRef.t += burn.gsc; return { status: 'completed' }; }),
  src('keywords', async (ctx) => { seen.push(['keywords', ctx.options.budgetMs]); clockRef.t += burn.keywords; return kwResult; }),
  src('crawl', async (ctx) => { seen.push(['crawl', ctx.options.budgetMs]); clockRef.t += burn.crawl || 0; return { status: 'completed' }; }),
  src('pagespeed', async (ctx) => { seen.push(['pagespeed', ctx.options.budgetMs]); return { status: 'completed' }; })
];

test('A5 I1: full run with crawl behind keywords keeps the crawl minimum; keywords gets the remainder', async () => {
  const clockRef = { t: T0 };
  const seen = [];
  const sources = mkClockSources(seen, clockRef, { gsc: 20000, keywords: 50000 }).filter((s) => s.key !== 'pagespeed');
  const store = fakeStore();
  await runProjectSync({}, { ...args, deadlineMs: T0 + 100000 }, { store, sources, now: () => new Date(clockRef.t), loadProject: async () => ({ user_id: 1, project_id: 'p1' }) });
  assert.deepEqual(seen, [['gsc', 60000], ['keywords', 50000], ['crawl', 20000]]);
});

test('A5 I1: with PageSpeed also pending, keywords is deadline-skipped into the resume set; crawl and PageSpeed run', async () => {
  const clockRef = { t: T0 };
  const seen = [];
  const sources = mkClockSources(seen, clockRef, { gsc: 20000, keywords: 50000, crawl: 25000 });
  const store = fakeStore();
  await runProjectSync({}, { ...args, deadlineMs: T0 + 100000 }, { store, sources, now: () => new Date(clockRef.t), loadProject: async () => ({ user_id: 1, project_id: 'p1' }) });
  assert.deepEqual(seen.map((s) => s[0]), ['gsc', 'crawl', 'pagespeed']);
  assert.ok(seen.find((s) => s[0] === 'crawl')[1] >= 20000);
  assert.ok(store.log.finishedSources.some((f) => f.summary?.skipped === 'deadline'));
  assert.deepEqual(store.log.releases[0].resume.scope, ['keywords']);
});

test('A5 I1: resume slice order is pagespeed, crawl, keywords; keywords last gets the remainder; chain ends', async () => {
  const clockRef = { t: T0 };
  const seen = [];
  const sources = mkClockSources(seen, clockRef, { gsc: 0, keywords: 1000, crawl: 10000 });
  const normal = new Date(T0 + 3600000).toISOString();
  const store = fakeStore();
  await runProjectSync({}, { ...args, deadlineMs: T0 + 100000, settings: { ...kwSettingsBase(), crawlEnabled: true, integrations: ['pagespeed'], resumeScope: ['keywords', 'crawl', 'pagespeed'], normalNextRunAt: normal } },
    { store, sources, now: () => new Date(clockRef.t), loadProject: async () => ({ user_id: 1, project_id: 'p1' }) });
  assert.deepEqual(seen.map((s) => s[0]), ['pagespeed', 'crawl', 'keywords']);
  assert.equal(store.log.releases[0].resume, null); // nothing pending: no infinite chain
});

test('A5 I2: keywords failure alone resumes ONLY keywords under backoff; gsc/crawl are not re-run', async () => {
  const store = fakeStore();
  const calls = [];
  const sources = [
    src('gsc', async () => { calls.push('gsc'); return { status: 'completed' }; }),
    src('keywords', async () => { calls.push('keywords'); return { status: 'failed', error: 'x', summary: {} }; }),
    src('crawl', async () => { calls.push('crawl'); return { status: 'completed' }; })
  ];
  await runProjectSync({}, args, deps(store, sources));
  const rel = store.log.releases[0];
  assert.deepEqual(rel.resume.scope, ['keywords']);
  assert.equal(rel.failed, true);
  assert.ok(rel.nextRunAt.getTime() === rel.resume.normalNextRunAt.getTime()); // failed release uses the normal slot (SQL LEAST backoff)
  calls.length = 0;
  const store2 = fakeStore();
  await runProjectSync({}, { ...args, settings: { ...baseSettings, resumeScope: ['keywords'], normalNextRunAt: new Date(NOW.getTime() + 3600000).toISOString() } }, deps(store2, sources));
  assert.deepEqual(calls, ['keywords']);
});
