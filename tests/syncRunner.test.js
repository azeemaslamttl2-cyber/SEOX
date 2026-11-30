import test from 'node:test';
import assert from 'node:assert/strict';
import { MODULE_KEYS, seedModules } from '../functions/_lib/sync-modules.js';
import { runProjectSync, runSyncTick, SOURCES, SYNC_SOURCE_KEYS, __resetPruneTimerForTests } from '../functions/_lib/sync-runner.js';

const NOW = new Date('2026-06-01T10:00:00Z');
const baseSettings = {
  enabled: true, gscEnabled: true, integrations: [], frequency: 'daily', customIntervalMinutes: null,
  startAt: null, timezone: 'UTC', mode: 'incremental', lastRunAt: null,
  includePatterns: [], excludePatterns: []
};

function fakeStore(overrides = {}) {
  const log = { runs: [], finishedRuns: [], sourceRuns: [], finishedSources: [], releases: [], records: [] };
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
    modules: null,
    ensureModuleSchedules: async (u, p, settings) => {
      if (!store.modules) {
        const seeded = seedModules({ ...settings, crawlEnabled: true, gscEnabled: true, integrations: [...MODULE_KEYS], nextRunAt: NOW.toISOString() });
        store.modules = Object.fromEntries(MODULE_KEYS.map((k) => [k, { ...seeded[k], enabled: true, frequency: 'daily' }]));
      }
      return structuredClone(store.modules);
    },
    recordModuleRun: async (u, p, key, patch, o) => {
      log.records.push({ key, patch, ...o });
      if (store.modules && !o?.keepSchedule) store.modules[key] = { ...store.modules[key], ...patch };
    },
    releaseModuleLease: async (u, p, t) => { log.releases.push({ u, p, t, perModule: true }); },
    ...overrides
  };
  return store;
}
const recordOf = (store, key) => store.log.records.find((r) => r.key === key);
const mods = (over = {}) => {
  const base = { enabled: true, frequency: 'daily', customIntervalMinutes: null, startAt: null, nextRunAt: NOW.toISOString(), consecutiveFailures: 0, resumeSources: [], normalNextRunAt: null };
  return Object.fromEntries(MODULE_KEYS.map((k) => [k, { ...base, ...(over[k] === undefined ? { enabled: false } : over[k]) }]));
};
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

test('one failure + one success => completed_with_errors, both rows', async () => {
  const store = fakeStore();
  const r = await runProjectSync({}, args, deps(store, [
    src('gsc', async () => { throw new Error('boom Bearer abc123'); }),
    src('crawl', async () => ({ status: 'completed', recordsProcessed: 3, recordsChanged: 2, summary: {} }))
  ]));
  assert.equal(r.status, 'completed_with_errors');
  assert.equal(store.log.sourceRuns.length, 2);
  assert.equal(store.log.finishedSources[0].status, 'failed');
  assert.ok(!JSON.stringify(store.log.finishedSources[0]).includes('abc123'));
  assert.equal(recordOf(store, 'gsc').patch.lastStatus, 'failed');
  assert.equal(recordOf(store, 'crawl').patch.lastStatus, 'completed');
});

test('all failing => failed and lease failed flag', async () => {
  const store = fakeStore();
  const r = await runProjectSync({}, args, deps(store, [
    src('gsc', async () => { throw new Error('x'); }),
    src('crawl', async () => ({ status: 'needs_reauth', error: 'reauth' }))
  ]));
  assert.equal(r.status, 'failed');
  assert.equal(recordOf(store, 'gsc').patch.consecutiveFailures, 1);
  assert.equal(recordOf(store, 'crawl').patch.lastStatus, 'needs_reauth');
});

test('needs_reauth with a success => completed_with_errors, called once', async () => {
  const store = fakeStore();
  let calls = 0;
  const r = await runProjectSync({}, args, deps(store, [
    src('gsc', async () => { calls += 1; return { status: 'needs_reauth', error: 'x' }; }),
    src('crawl', async () => ({ status: 'completed' }))
  ]));
  assert.equal(r.status, 'completed_with_errors');
  assert.equal(calls, 1);
});

test('skipped sources are not errors', async () => {
  const store = fakeStore();
  const r = await runProjectSync({}, args, deps(store, [
    src('gsc', async () => ({ status: 'completed', summary: { skipped: 'not_connected' } }))
  ]));
  assert.equal(r.status, 'completed');
  assert.equal(store.log.finishedSources[0].status, 'skipped');
});

test('lease released in finally even when createRun throws; error not masked', async () => {
  const store = fakeStore({ createRun: async () => { throw new Error('db down'); } });
  await assert.rejects(runProjectSync({}, args, deps(store, [src('gsc', async () => ({ status: 'completed' }))])), /db down/);
  assert.equal(store.log.releases.length, 1);
});

test('a throwing releaseLease does not mask the result', async () => {
  const store = fakeStore({ releaseLease: async () => { throw new Error('release broke'); } });
  const orig = console.error; console.error = () => {};
  try {
    const r = await runProjectSync({}, args, deps(store, [src('gsc', async () => ({ status: 'completed' }))]));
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
  store.modules = mods();
  const r = await runProjectSync({}, args, deps(store, [src('gsc', async () => ({}))]));
  assert.deepEqual(r, { runId: null, status: 'skipped' });
  assert.equal(store.log.runs.length, 0);
  assert.equal(store.log.releases.length, 1);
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
    ...deps(store, [src('gsc', async () => { n += 1; if (n === 1) throw new Error('x'); return { status: 'completed' }; })]),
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
  const r = await runProjectSync({}, args, deps(store, [src('gsc', async () => ({ status: 'needs_reauth', error: 'x' }))]));
  assert.equal(r.status, 'failed');
  assert.deepEqual([recordOf(store, 'gsc').patch.consecutiveFailures, recordOf(store, 'gsc').patch.resumeSources], [0, []]);
});

test('lease lost between sources stops the run', async () => {
  let n = 0;
  const store = fakeStore({ extendLease: async () => { n += 1; return n < 2; } });
  const ran = [];
  const r = await runProjectSync({}, args, deps(store, [
    src('gsc', async () => { ran.push('a'); return { status: 'completed' }; }),
    src('crawl', async () => { ran.push('b'); return { status: 'completed' }; })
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
    out = await runSyncTick({}, {}, { ...deps(store, [src('gsc', async () => ({ status: 'completed' }))]), recordHeartbeat: async () => {} });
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

test('applicableSources respects scope, enabled and manual explicit scope', async () => {
  const { applicableSources } = await import('../functions/_lib/sync-runner.js');
  const off = [src('gsc', async () => ({}), () => false)];
  assert.equal(applicableSources({}, 'all', 'manual', off).length, 0);
  assert.equal(applicableSources({}, 'gsc', 'manual', off).length, 1);
  assert.equal(applicableSources({}, 'gsc', 'scheduled', off).length, 0);
});

const MIN5 = 270000; // resume delay: 4.5 minutes
const ok = (summary) => async () => ({ status: 'completed', summary });

test('robotsUnavailable is a warning: completed_with_errors, recorded in source summary', async () => {
  const store = fakeStore();
  const r = await runProjectSync({}, args, deps(store, [src('crawl', ok({ robotsUnavailable: true }))]));
  assert.equal(r.status, 'completed_with_errors');
  assert.equal(store.log.finishedSources[0].status, 'completed');
  assert.deepEqual(store.log.finishedSources[0].summary.warnings, ['robots_unavailable']);
  assert.equal(recordOf(store, 'crawl').patch.consecutiveFailures, 0);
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
    ...deps(store, [src('gsc', async (ctx) => { seen.push(ctx.options.budgetMs); return { status: 'completed' }; })]),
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
  assert.deepEqual(['crawl', 'pagespeed'].map((k) => recordOf(store, k).patch.resumeSources), [['crawl'], ['pagespeed']]);
  assert.equal(Date.parse(recordOf(store, 'crawl').patch.nextRunAt), T0 + MIN5);
  assert.equal(recordOf(store, 'gsc').patch.resumeSources.length, 0);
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
  assert.deepEqual(['crawl', 'pagespeed'].map((k) => recordOf(store, k).patch.resumeSources), [['crawl'], ['pagespeed']]);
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

// ---- re-review fixes ----
test('N5: resume slices run PageSpeed first; full runs keep registry order', async () => {
  const order = [];
  const mk = (k) => src(k, async () => { order.push(k); return { status: 'completed' }; });
  const sources = [mk('gsc'), mk('crawl'), mk('pagespeed')];
  const normal = new Date(T0 + 3600000).toISOString();
  const resumed = fakeStore();
  resumed.modules = mods({ crawl: { resumeSources: ['crawl'], normalNextRunAt: normal }, pagespeed: { resumeSources: ['pagespeed'], normalNextRunAt: normal } });
  await runProjectSync({}, args,
    { store: resumed, sources, now: () => NOW, loadProject: async () => ({ user_id: 1, project_id: 'p1' }) });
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
  assert.equal(recordOf(store, 'pagespeed').patch.consecutiveFailures, 1);
  store = fakeStore();
  await runProjectSync({}, args, deps(store, [src('pagespeed', async () => ({ status: 'completed', summary: { skipped: ['x'] } }))]));
  assert.equal(store.log.finishedSources[0].status, 'completed');
});

test('tick passes its start time so resume slices are due on the next tick', async () => {
  __resetPruneTimerForTests();
  let calls = 0;
  const store = fakeStore({ claimDueProjects: async () => [{ userId: 1, projectId: 'p1', settings: { ...baseSettings } }] });
  await runSyncTick({}, {}, {
    store, sources: [src('gsc', ok({ hasMore: true }))],
    now: () => new Date(calls++ === 0 ? T0 : T0 + 7000), // later calls (inside the run) see a later clock
    loadProject: async () => ({ user_id: 1, project_id: 'p1' }),
    recordHeartbeat: async () => {}, reapStaleRuns: async () => {}, pruneOldRuns: async () => {}
  });
  assert.equal(Date.parse(recordOf(store, 'gsc').patch.nextRunAt), T0 + MIN5);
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
  assert.ok(store.log.records.every((r) => r.patch.resumeSources.length === 0));
});

test('unconfigured PageSpeed (skipped: not_configured) is a skip: no failure, no chain', async () => {
  const store = fakeStore();
  const r = await runProjectSync({}, args, deps(store, [src('pagespeed', async () => ({ status: 'completed', summary: { skipped: 'not_configured', pages: [] } }))]));
  assert.equal(r.status, 'completed');
  assert.equal(store.log.finishedSources[0].status, 'skipped');
  assert.ok(store.log.records.every((r) => r.patch.resumeSources.length === 0));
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
  assert.deepEqual(recordOf(store, 'gsc').patch.resumeSources, ['keywords']);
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
  const { patch } = recordOf(store, 'gsc');
  assert.deepEqual(patch.resumeSources, ['keywords']);
  assert.equal(patch.consecutiveFailures, 1);
  assert.equal(Date.parse(patch.nextRunAt), NOW.getTime() + 5 * 60000); // backoff
  calls.length = 0;
  const store2 = fakeStore();
  store2.modules = mods({ gsc: { resumeSources: ['keywords'], normalNextRunAt: new Date(NOW.getTime() + 3600000).toISOString() } });
  await runProjectSync({}, args, deps(store2, sources));
  assert.deepEqual(calls, ['keywords']);
});

// ---- per-module schedules ----
const day = 86400000;
const iso = (ms) => new Date(ms).toISOString();
const recorder = (ran, keys, results = {}) => keys.map((k) => src(k, async (ctx) => { ran.push(`${k}:${ctx.mode}`); const r = results[k]; if (r instanceof Error) throw r; return { status: 'completed', summary: r || {} }; }));
const scheduled = async (modules, sources, store = fakeStore(), extra = {}) => {
  store.modules = modules;
  const out = await runProjectSync({}, { ...args, settings: { ...baseSettings, mode: 'full' }, ...extra }, deps(store, sources));
  return { store, out };
};

test('a scheduled run executes only the due modules; keywords goes with Search Console', async () => {
  const ran = [];
  const { store } = await scheduled(
    mods({ gsc: {}, eeat: { nextRunAt: iso(T0 + 60000) }, w3c: {} }),
    recorder(ran, ['gsc', 'keywords', 'crawl', 'eeat', 'w3c']));
  assert.deepEqual(ran, ['gsc:full', 'keywords:full', 'w3c:full']);
  assert.deepEqual(store.log.records.map((r) => r.key), ['gsc', 'w3c']);
  assert.equal(store.log.records[0].claimedAt.getTime(), T0);
  assert.equal(Date.parse(recordOf(store, 'w3c').patch.nextRunAt), T0 + day);
  assert.deepEqual(store.log.releases.map((r) => r.perModule), [true]);
});

test('each module keeps its own frequency and grid', async () => {
  const claimed = '2026-05-27T09:58:30.000Z';
  const { store } = await scheduled(
    mods({ eeat: { frequency: 'weekly', nextRunAt: claimed }, w3c: { frequency: '6h', nextRunAt: claimed } }),
    recorder([], ['eeat', 'w3c']));
  assert.equal(recordOf(store, 'eeat').patch.nextRunAt, '2026-06-03T09:58:30.000Z');
  assert.equal(recordOf(store, 'w3c').patch.nextRunAt, '2026-06-01T15:58:30.000Z');
});

test('a resume runs only the unfinished source, incrementally', async () => {
  const ran = [];
  const normal = iso(T0 + 3600000);
  const { store } = await scheduled(
    mods({ gsc: { resumeSources: ['keywords'], normalNextRunAt: normal } }), recorder(ran, ['gsc', 'keywords']));
  assert.deepEqual(ran, ['keywords:incremental']);
  assert.deepEqual([recordOf(store, 'gsc').patch.nextRunAt, recordOf(store, 'gsc').patch.resumeSources], [normal, []]);
});

test('resumed work goes first and keywords last, so nothing is starved', async () => {
  const ran = [];
  const normal = iso(T0 + 3600000);
  await scheduled(
    mods({ gsc: { resumeSources: ['keywords'], normalNextRunAt: normal }, crawl: {}, eeat: {}, w3c: { resumeSources: ['w3c'], normalNextRunAt: normal } }),
    recorder(ran, ['keywords', 'crawl', 'eeat', 'w3c']));
  assert.deepEqual(ran.map((x) => x.split(':')[0]), ['w3c', 'crawl', 'eeat', 'keywords']);
});

test('more due modules than fit in one tick: the rest run next time and finished ones do not rerun', async () => {
  let clock = T0;
  const ran = [];
  const keys = ['crawl', 'eeat', 'semantic', 'w3c'];
  const sources = keys.map((k) => src(k, async () => { ran.push(k); clock += 40000; return { status: 'completed' }; }));
  const store = fakeStore();
  store.modules = mods({ crawl: {}, eeat: {}, semantic: {}, w3c: {} });
  const tick = (at) => runProjectSync({}, { ...args, now: new Date(at), deadlineMs: at + 100000 }, { store, sources, now: () => new Date(clock), loadProject: async () => ({ user_id: 1, project_id: 'p1' }) });
  await tick(T0);
  assert.deepEqual(ran, ['crawl', 'eeat']);
  clock = T0 + MIN5;
  await tick(T0 + MIN5);
  assert.deepEqual(ran, ['crawl', 'eeat', 'semantic', 'w3c']);
});

test('a crash part-way pushes every due module back instead of re-running it every tick', async () => {
  const store = fakeStore({ createRun: async () => { throw new Error('db down'); } });
  store.modules = mods({ pagespeed: {}, gtmetrix: {} });
  await assert.rejects(runProjectSync({}, args, deps(store, recorder([], ['pagespeed', 'gtmetrix']))), /db down/);
  assert.equal(Date.parse(recordOf(store, 'pagespeed').patch.nextRunAt), T0 + 5 * 60000);
  assert.equal(Date.parse(recordOf(store, 'gtmetrix').patch.nextRunAt), T0 + day); // never retry a paid test early
  assert.equal(recordOf(store, 'pagespeed').patch.lastStatus, 'failed');
  assert.equal(store.log.releases.length, 1);
});

test('a missing project also pushes the due modules back', async () => {
  const store = fakeStore();
  store.modules = mods({ eeat: {} });
  await assert.rejects(runProjectSync({}, args, { ...deps(store, recorder([], ['eeat'])), loadProject: async () => null }), /Project not found/);
  assert.ok(Date.parse(recordOf(store, 'eeat').patch.nextRunAt) > T0);
});

test('a due module with nothing to run is moved on, not left due or marked failed', async () => {
  for (const sources of [recorder([], ['eeat']), []]) {
    const store = fakeStore();
    store.modules = mods({ eeat: {}, w3c: { lastStatus: 'completed' } });
    await runProjectSync({}, args, deps(store, sources));
    const w3c = recordOf(store, 'w3c').patch;
    assert.deepEqual([Date.parse(w3c.nextRunAt), w3c.lastStatus, w3c.consecutiveFailures], [T0 + day, 'completed', 0]);
  }
});

test('once the regular slot has passed, a half-finished module runs in full again', async () => {
  const ran = [];
  const { store } = await scheduled(
    mods({ gsc: { resumeSources: ['keywords'], normalNextRunAt: iso(T0 - 1000), consecutiveFailures: 4 } }), recorder(ran, ['gsc', 'keywords']));
  assert.deepEqual(ran, ['gsc:full', 'keywords:full']);
  assert.equal(recordOf(store, 'gsc').patch.consecutiveFailures, 0);
});

test('a module that has waited longest goes before a long-running chain', async () => {
  const ran = [];
  const normal = iso(T0 + 3600000);
  await scheduled(mods({
    crawl: { resumeSources: ['crawl'], normalNextRunAt: normal, lastRunAt: iso(T0 - MIN5) },
    semantic: { resumeSources: ['semantic'], normalNextRunAt: normal, lastRunAt: null },
  }), recorder(ran, ['crawl', 'semantic']));
  assert.deepEqual(ran.map((x) => x.split(':')[0]), ['semantic', 'crawl']);
});

test('nothing due: no run row, lease released', async () => {
  const { store, out } = await scheduled(mods({ eeat: { nextRunAt: iso(T0 + 60000) } }), recorder([], ['eeat']));
  assert.deepEqual(out, { runId: null, status: 'skipped' });
  assert.equal(store.log.runs.length, 0);
  assert.equal(store.log.records.length, 0);
  assert.equal(store.log.releases.length, 1);
});

test('a manual run records the result only and leaves every schedule alone', async () => {
  const store = fakeStore();
  const ran = [];
  const sources = recorder(ran, ['gsc', 'keywords', 'eeat']);
  await runProjectSync({}, { ...args, trigger: 'manual', scope: 'gsc', withFollowers: true }, deps(store, sources));
  assert.deepEqual(ran.map((x) => x.split(':')[0]), ['gsc', 'keywords']);
  assert.deepEqual(store.log.records.map((r) => [r.key, r.keepSchedule]), [['gsc', true]]);
  assert.equal(store.log.releases[0].keepSchedule, true);
  ran.length = 0;
  await runProjectSync({}, { ...args, trigger: 'manual', scope: 'gsc' }, deps(fakeStore(), sources));
  assert.deepEqual(ran.map((x) => x.split(':')[0]), ['gsc']);
});

