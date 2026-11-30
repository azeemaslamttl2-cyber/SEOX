import test from 'node:test';
import assert from 'node:assert/strict';
import { KW_DEFAULTS, validateKwSettings, getKwSettings, saveKwSettings } from '../functions/_lib/kw-settings.js';

function fakeDb(handlers = {}) {
  const calls = [];
  const mk = (kind, dflt) => async (sql, params = []) => {
    calls.push({ kind, sql: sql.replace(/\s+/g, ' ').trim(), params });
    const h = handlers[kind];
    return h ? h(sql, params, calls) : dflt;
  };
  return {
    calls,
    query: mk('query', []),
    queryOne: mk('queryOne', null),
    insert: mk('insert', { insertId: 1, affectedRows: 1 }),
    update: mk('update', { affectedRows: 1 })
  };
}

test('KW_DEFAULTS are frozen and match the brief', () => {
  assert.ok(Object.isFrozen(KW_DEFAULTS));
  assert.equal(KW_DEFAULTS.lowHangingMinPosition, 4);
  assert.equal(KW_DEFAULTS.lowHangingMaxPosition, 20);
  assert.equal(KW_DEFAULTS.minImpressions, 50);
  assert.equal(KW_DEFAULTS.lostMinPrevImpressions, 50);
  assert.equal(KW_DEFAULTS.lostConfirmChecks, 2);
  assert.equal(KW_DEFAULTS.declinePct, 50);
  assert.equal(KW_DEFAULTS.visibleMinScore, 60);
  assert.equal(KW_DEFAULTS.partialMinScore, 40);
  assert.equal(KW_DEFAULTS.defaultLimit, 10);
  assert.equal(KW_DEFAULTS.aiBatchesPerRun, 3);
  assert.deepEqual(KW_DEFAULTS.brandVariations, []);
  assert.equal(KW_DEFAULTS.description, null);
});

test('validateKwSettings: bounds', () => {
  assert.equal(validateKwSettings({ lowHangingMinPosition: 0 }).ok, false);
  assert.equal(validateKwSettings({ lowHangingMaxPosition: 101 }).ok, false);
  assert.equal(validateKwSettings({ lowHangingMinPosition: 10, lowHangingMaxPosition: 10 }).ok, false);
  assert.equal(validateKwSettings({ lowHangingMinPosition: 12, lowHangingMaxPosition: 5 }).ok, false);
  assert.equal(validateKwSettings({ lowHangingMinPosition: 1, lowHangingMaxPosition: 100 }).ok, true);
  assert.equal(validateKwSettings({ minImpressions: -1 }).ok, false);
  assert.equal(validateKwSettings({ minImpressions: 0 }).ok, true);
  assert.equal(validateKwSettings({ defaultLimit: 4 }).ok, false);
  assert.equal(validateKwSettings({ defaultLimit: 51 }).ok, false);
  assert.equal(validateKwSettings({ defaultLimit: 5 }).ok, true);
  assert.equal(validateKwSettings({ defaultLimit: 50 }).ok, true);
  assert.equal(validateKwSettings({ defaultLimit: 'x' }).ok, false);
  assert.equal(validateKwSettings({ brandVariations: Array(51).fill('a') }).ok, false);
  assert.equal(validateKwSettings({ brandVariations: ['a'.repeat(101)] }).ok, false);
  assert.equal(validateKwSettings({ brandVariations: 'nope' }).ok, false);
  assert.equal(validateKwSettings({ brandVariations: Array(50).fill('a'.repeat(100)) }).ok, true);
  assert.equal(validateKwSettings({ bogus: 1 }).ok, false);
  assert.equal(validateKwSettings({ visibleMinScore: 101 }).ok, false);
});

test('validateKwSettings: normalises brand variations', () => {
  const v = validateKwSettings({ brandVariations: [' Acme ', 'acme', '', 'Acme Corp'], description: '  hi  ' });
  assert.equal(v.ok, true);
  assert.deepEqual(v.value.brandVariations, ['Acme', 'Acme Corp']);
  assert.equal(v.value.description, 'hi');
});

test('validateKwSettings is pure on the patch', () => {
  const patch = Object.freeze({ defaultLimit: 20 });
  assert.deepEqual(validateKwSettings(patch).value, { defaultLimit: 20 });
});

test('getKwSettings: defaults when no row, null when project not owned', async () => {
  const db = fakeDb({
    queryOne: (sql) => (/FROM user_projects/.test(sql) ? { project_id: 'p1' } : null)
  });
  const s = await getKwSettings(1, 'p1', db);
  assert.deepEqual(s, { ...KW_DEFAULTS, brandVariations: [] });
  assert.notEqual(s.brandVariations, KW_DEFAULTS.brandVariations);

  const none = await getKwSettings(1, 'zz', fakeDb());
  assert.equal(none, null);
});

test('getKwSettings maps a stored row and tolerates bad JSON', async () => {
  const row = {
    brand_variations: '["acme"]', low_hanging_min_position: 5, low_hanging_max_position: 15, min_impressions: 10,
    lost_min_prev_impressions: 20, lost_confirm_checks: 3, decline_pct: 40, visible_min_score: 70,
    partial_min_score: 30, default_limit: 25, ai_batches_per_run: 2, description: 'biz'
  };
  const db = fakeDb({ queryOne: (sql) => (/FROM project_keyword_settings/.test(sql) ? row : { project_id: 'p1' }) });
  const s = await getKwSettings(1, 'p1', db);
  assert.deepEqual(s.brandVariations, ['acme']);
  assert.equal(s.lowHangingMinPosition, 5);
  assert.equal(s.defaultLimit, 25);
  assert.equal(s.description, 'biz');
  const q = db.calls.find((c) => /FROM project_keyword_settings/.test(c.sql));
  assert.deepEqual(q.params, [1, 'p1']);

  const db2 = fakeDb({ queryOne: (sql) => (/FROM project_keyword_settings/.test(sql) ? { ...row, brand_variations: '{bad' } : { project_id: 'p1' }) });
  assert.deepEqual((await getKwSettings(1, 'p1', db2)).brandVariations, []);
});

test('saveKwSettings rejects invalid input before touching the db', async () => {
  const db = fakeDb();
  const r = await saveKwSettings(1, 'p1', { defaultLimit: 1 }, db);
  assert.equal(r.ok, false);
  assert.equal(db.calls.length, 0);
});

test('saveKwSettings rejects a project the user does not own', async () => {
  const db = fakeDb();
  const r = await saveKwSettings(1, 'p1', { defaultLimit: 20 }, db);
  assert.deepEqual(r, { ok: false, errors: ['Project not found'] });
  assert.equal(db.calls.filter((c) => c.kind === 'insert').length, 0);
  const own = db.calls.find((c) => /FROM user_projects/.test(c.sql));
  assert.deepEqual(own.params, [1, 'p1']);
});

test('saveKwSettings merges patch over existing and upserts', async () => {
  const db = fakeDb({
    queryOne: (sql) => (/FROM user_projects/.test(sql) ? { project_id: 'p1' } : null)
  });
  const r = await saveKwSettings(1, 'p1', { defaultLimit: 20, brandVariations: ['Acme'] }, db);
  assert.equal(r.ok, true);
  assert.equal(r.settings.defaultLimit, 20);
  assert.equal(r.settings.minImpressions, 50);
  const ins = db.calls.find((c) => c.kind === 'insert');
  assert.match(ins.sql, /INSERT INTO project_keyword_settings/);
  assert.match(ins.sql, /ON DUPLICATE KEY UPDATE/);
  assert.equal(ins.params[0], 1);
  assert.equal(ins.params[1], 'p1');
  assert.ok(ins.params.includes('["Acme"]'));
});

test('saveKwSettings validates merged result (min<max across patch and stored)', async () => {
  const db = fakeDb({
    queryOne: (sql) => (/FROM user_projects/.test(sql) ? { project_id: 'p1' } : null)
  });
  const r = await saveKwSettings(1, 'p1', { lowHangingMinPosition: 30 }, db); // default max is 20
  assert.equal(r.ok, false);
  assert.equal(db.calls.filter((c) => c.kind === 'insert').length, 0);
});

test('getKwSettings is scoped by user: another user gets null, never the row', async () => {
  const rows = { '1|p1': { low_hanging_min_position: 9, default_limit: 40 } };
  const db = fakeDb({
    queryOne: (sql, params) => (/FROM project_keyword_settings/.test(sql) ? rows[params.join('|')] || null : null)
  });
  assert.equal((await getKwSettings(1, 'p1', db)).defaultLimit, 40);
  assert.equal(await getKwSettings(2, 'p1', db), null);
});

test('saveKwSettings runs the ownership query once', async () => {
  const db = fakeDb({ queryOne: (sql) => (/FROM user_projects/.test(sql) ? { project_id: 'p1' } : null) });
  await saveKwSettings(1, 'p1', { defaultLimit: 20 }, db);
  assert.equal(db.calls.filter((c) => /FROM user_projects/.test(c.sql)).length, 1);
});

const ownedDb = (extra = {}) => fakeDb({ queryOne: (sql) => (/FROM user_projects/.test(sql) ? { project_id: 'p1' } : null), ...extra });

test('saveKwSettings reports changed keys and clears kw_progress when brand/thresholds change', async () => {
  const db = ownedDb();
  const r = await saveKwSettings(1, 'p1', { defaultLimit: 20, brandVariations: ['Acme'], minImpressions: 50 }, db);
  assert.equal(r.ok, true);
  assert.deepEqual(r.changed.sort(), ['brandVariations', 'defaultLimit']);
  const up = db.calls.find((c) => c.kind === 'update');
  assert.match(up.sql, /UPDATE project_keyword_settings SET kw_progress = NULL WHERE user_id = \? AND project_id = \?/);
  assert.deepEqual(up.params, [1, 'p1']);
});

test('saveKwSettings does not clear kw_progress for description-only or no-op saves', async () => {
  const db = ownedDb();
  const r = await saveKwSettings(1, 'p1', { description: 'hello' }, db);
  assert.deepEqual(r.changed, ['description']);
  assert.equal(db.calls.filter((c) => c.kind === 'update').length, 0);
  const db2 = ownedDb();
  const r2 = await saveKwSettings(1, 'p1', { minImpressions: 50, brandVariations: [] }, db2);
  assert.deepEqual(r2.changed, []);
  assert.equal(db2.calls.filter((c) => c.kind === 'update').length, 0);
});

test('saveKwSettings never fails the save when the kw_progress clear fails (logs instead)', async () => {
  const missing = ownedDb({ update: async () => { const e = new Error('Unknown column'); e.code = 'ER_BAD_FIELD_ERROR'; throw e; } });
  const r = await saveKwSettings(1, 'p1', { declinePct: 40 }, missing);
  assert.equal(r.ok, true);
  assert.deepEqual(r.changed, ['declinePct']);
  const broken = ownedDb({ update: async () => { const e = new Error('boom'); e.code = 'ER_LOCK'; throw e; } });
  const logged = [];
  const orig = console.error;
  console.error = (...a) => logged.push(a.join(' '));
  let r2;
  try { r2 = await saveKwSettings(1, 'p1', { declinePct: 40 }, broken); } finally { console.error = orig; }
  assert.equal(r2.ok, true);
  assert.deepEqual(r2.changed, ['declinePct']);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /kw_progress/);
});

test('saveKwSettings compares against stored values', async () => {
  const db = ownedDb({ queryOne: (sql) => (/FROM user_projects/.test(sql) ? { project_id: 'p1' } : { brand_variations: '["Acme"]', decline_pct: 40 }) });
  const r = await saveKwSettings(1, 'p1', { brandVariations: ['Acme'], declinePct: 40 }, db);
  assert.deepEqual(r.changed, []);
});

test('brand variations: reorder or case-only change is not a change; add/remove is', async () => {
  const stored = { brand_variations: '["Acme","Beta"]' };
  const mk = () => ownedDb({ queryOne: (sql) => (/FROM user_projects/.test(sql) ? { project_id: 'p1' } : stored) });
  const db = mk();
  assert.deepEqual((await saveKwSettings(1, 'p1', { brandVariations: ['beta', 'ACME'] }, db)).changed, []);
  assert.equal(db.calls.filter((c) => c.kind === 'update').length, 0);
  assert.deepEqual((await saveKwSettings(1, 'p1', { brandVariations: ['Acme'] }, mk())).changed, ['brandVariations']);
  assert.deepEqual((await saveKwSettings(1, 'p1', { brandVariations: ['Acme', 'Beta', 'Gamma'] }, mk())).changed, ['brandVariations']);
});

test('saveKwSettings re-derives categories and rollup visibility when a score threshold changes', async () => {
  const db = ownedDb();
  const r = await saveKwSettings(1, 'p1', { visibleMinScore: 70 }, db);
  assert.equal(r.ok, true);
  assert.deepEqual(r.changed, ['visibleMinScore']);
  assert.equal(r.rederiveFailed, undefined);
  const ups = db.calls.filter((c) => c.kind === 'update' && /relevance_category = CASE|project_keyword_rollups/.test(c.sql));
  assert.equal(ups.length, 2);
  assert.match(ups[0].sql, /UPDATE project_keywords SET relevance_category = CASE WHEN relevance_score >= \? THEN 'highly_relevant' WHEN relevance_score >= \? THEN 'relevant' WHEN relevance_score >= \? THEN 'partially_relevant' ELSE 'irrelevant' END WHERE user_id = \? AND project_id = \? AND override_state IS NULL AND relevance_score IS NOT NULL AND relevance_method IN \('rules','ai'\)/);
  assert.deepEqual(ups[0].params, [80, 70, 40, 1, 'p1']);
  assert.match(ups[1].sql, /UPDATE project_keyword_rollups r JOIN project_keywords k ON k\.id = r\.keyword_id SET r\.visible = CASE/);
  assert.match(ups[1].sql, /WHERE r\.user_id = \? AND r\.project_id = \?/);
  assert.ok(!/user_projects|COLLATE/.test(ups[1].sql));
  assert.deepEqual(ups[1].params, [1, 'p1']);
  // not-yet-judged keywords stay visible, exactly like isVisible()
  assert.match(ups[1].sql, /k\.relevance_category IN \('highly_relevant','relevant','needs_review'\)/);
});

test('saveKwSettings visibleMin above 80 raises the highly_relevant band like categoryForScore', async () => {
  const db = ownedDb();
  await saveKwSettings(1, 'p1', { visibleMinScore: 90 }, db);
  const up = db.calls.find((c) => /relevance_category = CASE/.test(c.sql));
  assert.deepEqual(up.params.slice(0, 3), [90, 90, 40]);
});

test('saveKwSettings does not re-derive when thresholds are unchanged', async () => {
  const db = ownedDb();
  await saveKwSettings(1, 'p1', { visibleMinScore: 60, partialMinScore: 40, declinePct: 40 }, db);
  assert.equal(db.calls.filter((c) => /relevance_category = CASE|project_keyword_rollups/.test(c.sql)).length, 0);
});

test('saveKwSettings tolerates a failed re-derive (sanitised log, ok with rederiveFailed)', async () => {
  const db = ownedDb({ update: async (sql) => { if (/relevance_category = CASE/.test(sql)) { const e = new Error('secret detail'); e.code = 'ER_LOCK'; throw e; } return { affectedRows: 1 }; } });
  const logged = [];
  const orig = console.error;
  console.error = (...a) => logged.push(a.join(' '));
  let r;
  try { r = await saveKwSettings(1, 'p1', { partialMinScore: 30 }, db); } finally { console.error = orig; }
  assert.equal(r.ok, true);
  assert.equal(r.rederiveFailed, true);
  assert.deepEqual(r.changed, ['partialMinScore']);
  assert.match(logged[0], /re-derive/);
  assert.ok(!/secret detail/.test(logged[0]));
});
