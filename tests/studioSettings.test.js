import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STUDIO_DEFAULTS, SCORE_WEIGHTS, validateStudioSettings, getStudioSettings, saveStudioSettings
} from '../functions/_lib/studio-settings.js';

function fakeDb({ owned = true, stored = null } = {}) {
  const calls = [];
  return {
    calls,
    query: async () => [],
    queryOne: async (sql, params) => {
      calls.push({ kind: 'queryOne', sql, params });
      if (/FROM user_projects/.test(sql)) return owned ? { project_id: params[1] } : null;
      if (/FROM studio_settings/.test(sql)) return stored ? { settings: stored } : null;
      return null;
    },
    insert: async (sql, params) => { calls.push({ kind: 'insert', sql, params }); return { insertId: 1 }; },
    update: async () => ({ affectedRows: 1 })
  };
}

test('defaults match the brief and are frozen', () => {
  assert.ok(Object.isFrozen(STUDIO_DEFAULTS));
  assert.equal(STUDIO_DEFAULTS.requirePromptApproval, false);
  assert.equal(STUDIO_DEFAULTS.requireArticleApproval, true);
  assert.equal(STUDIO_DEFAULTS.autoPublish, false);
  assert.equal(STUDIO_DEFAULTS.targetScore, 95);
  assert.equal(STUDIO_DEFAULTS.maxIterations, 3);
  assert.equal(STUDIO_DEFAULTS.minImprovement, 1);
  assert.equal(STUDIO_DEFAULTS.maxArticlesPerRun, 20);
  assert.equal(STUDIO_DEFAULTS.maxMainTopics, 8);
  assert.equal(STUDIO_DEFAULTS.maxSupportingPerMain, 6);
  assert.equal(STUDIO_DEFAULTS.geo, '');
  assert.equal(STUDIO_DEFAULTS.syncFrequencyDays, 7);
  assert.equal(STUDIO_DEFAULTS.model, 'deepseek-chat');
  assert.ok(Object.values(STUDIO_DEFAULTS.stages).every((v) => v === true));
  assert.equal(Object.values(SCORE_WEIGHTS).reduce((a, b) => a + b, 0), 100);
  assert.equal(SCORE_WEIGHTS.intent, 15);
  assert.equal(SCORE_WEIGHTS.onpage, 5);
});

test('validate: clamps targetScore 50-100 and maxIterations 0-10', () => {
  assert.equal(validateStudioSettings({ targetScore: 10 }).value.targetScore, 50);
  assert.equal(validateStudioSettings({ targetScore: 500 }).value.targetScore, 100);
  assert.equal(validateStudioSettings({ targetScore: 88 }).value.targetScore, 88);
  assert.equal(validateStudioSettings({ maxIterations: -3 }).value.maxIterations, 0);
  assert.equal(validateStudioSettings({ maxIterations: 99 }).value.maxIterations, 10);
  assert.equal(validateStudioSettings({ maxIterations: 0 }).value.maxIterations, 0);
});

test('validate: rejects wrong types, drops unknown keys', () => {
  assert.equal(validateStudioSettings({ targetScore: 'x' }).ok, false);
  assert.equal(validateStudioSettings({ autoPublish: 'yes' }).ok, false);
  assert.equal(validateStudioSettings(null).ok, false);
  assert.equal(validateStudioSettings([]).ok, false);
  const r = validateStudioSettings({ targetScore: 90, evil: 1, __proto__x: 2 });
  assert.deepEqual(r.value, { targetScore: 90 });
});

test('validate: score weights must be numbers; stages only known keys', () => {
  assert.equal(validateStudioSettings({ scoreWeights: { intent: -1 } }).ok, false);
  assert.equal(validateStudioSettings({ scoreWeights: { intent: 'a' } }).ok, false);
  assert.deepEqual(validateStudioSettings({ scoreWeights: { intent: 20, bogus: 5 } }).value.scoreWeights, { intent: 20 });
  assert.deepEqual(validateStudioSettings({ stages: { crawl: false, nope: true } }).value.stages, { crawl: false });
  assert.equal(validateStudioSettings({ stages: { crawl: 'no' } }).ok, false);
});

test('getStudioSettings: defaults for owned project without row; null for foreign project', async () => {
  const s = await getStudioSettings(1, 'p1', { db: fakeDb() });
  assert.deepEqual(s, { ...STUDIO_DEFAULTS, stages: { ...STUDIO_DEFAULTS.stages }, scoreWeights: { ...SCORE_WEIGHTS } });
  assert.notEqual(s.stages, STUDIO_DEFAULTS.stages); // mutable copy
  assert.equal(await getStudioSettings(1, 'p1', { db: fakeDb({ owned: false }) }), null);
});

test('getStudioSettings: merges stored (string or object), re-validates garbage', async () => {
  const a = await getStudioSettings(1, 'p', { db: fakeDb({ stored: JSON.stringify({ targetScore: 80, stages: { crawl: false } }) }) });
  assert.equal(a.targetScore, 80);
  assert.equal(a.stages.crawl, false);
  assert.equal(a.stages.profile, true);
  assert.equal(a.maxIterations, 3);
  const b = await getStudioSettings(1, 'p', { db: fakeDb({ stored: { targetScore: 9999, junk: 1, autoPublish: 'x' } }) });
  assert.equal(b.targetScore, 100);
  assert.equal(b.autoPublish, false);
  assert.equal('junk' in b, false);
  const c = await getStudioSettings(1, 'p', { db: fakeDb({ stored: 'not json' }) });
  assert.equal(c.targetScore, 95);
  const d = await getStudioSettings(1, 'p', { db: fakeDb({ stored: { scoreWeights: { intent: 90 } } }) });
  assert.deepEqual(d.scoreWeights, SCORE_WEIGHTS); // stored weights that do not total 100 fall back
});

test('saveStudioSettings: merges, upserts scoped by user+project, returns settings', async () => {
  const db = fakeDb({ stored: { targetScore: 80 } });
  const r = await saveStudioSettings(7, 'proj', { maxIterations: 5, autoPublish: true, evil: 1 }, { db });
  assert.equal(r.ok, true);
  assert.equal(r.settings.targetScore, 80);
  assert.equal(r.settings.maxIterations, 5);
  assert.equal(r.settings.autoPublish, true);
  assert.equal('evil' in r.settings, false);
  const ins = db.calls.find((c) => c.kind === 'insert');
  assert.match(ins.sql, /INSERT INTO studio_settings/);
  assert.match(ins.sql, /ON DUPLICATE KEY UPDATE/);
  assert.equal(ins.params[0], 7);
  assert.equal(ins.params[1], 'proj');
  assert.equal(JSON.parse(ins.params[2]).maxIterations, 5);
});

test('saveStudioSettings: weights must sum to 100 else rejected and nothing written', async () => {
  const db = fakeDb();
  const bad = await saveStudioSettings(1, 'p', { scoreWeights: { intent: 25 } }, { db });
  assert.equal(bad.ok, false);
  assert.match(bad.errors[0], /sum to 100/);
  assert.equal(db.calls.some((c) => c.kind === 'insert'), false);
  const good = await saveStudioSettings(1, 'p', { scoreWeights: { intent: 25, entities: 5 } }, { db });
  assert.equal(good.ok, true);
  assert.equal(good.settings.scoreWeights.intent, 25);
});

test('saveStudioSettings: foreign project and invalid patch write nothing', async () => {
  const db = fakeDb({ owned: false });
  const r = await saveStudioSettings(1, 'p', { targetScore: 90 }, { db });
  assert.deepEqual(r, { ok: false, errors: ['Project not found'] });
  assert.equal(db.calls.some((c) => c.kind === 'insert'), false);
  assert.equal((await saveStudioSettings(1, 'p', { targetScore: 'a' }, { db: fakeDb() })).ok, false);
});

test('autoStart defaults to true, validates as boolean and can be turned off', async () => {
  const { STUDIO_DEFAULTS, validateStudioSettings } = await import('../functions/_lib/studio-settings.js');
  assert.equal(STUDIO_DEFAULTS.autoStart, true);
  assert.deepEqual(validateStudioSettings({ autoStart: false }), { ok: true, value: { autoStart: false } });
  assert.equal(validateStudioSettings({ autoStart: 'no' }).ok, false);
});

test('I5: stages.intelligence is a real, validated, default-on setting', () => {
  assert.equal(STUDIO_DEFAULTS.stages.intelligence, true);
  assert.deepEqual(validateStudioSettings({ stages: { intelligence: false } }).value.stages, { intelligence: false });
  assert.equal(validateStudioSettings({ stages: { intelligence: 'no' } }).ok, false);
});

import { validateStudioSettings as __vs, STUDIO_DEFAULTS as __sd } from '../functions/_lib/studio-settings.js';
import { assemblePromptText as __asm, normalizeStructured as __ns } from '../functions/_lib/studio-prompts.js';

test('promptRules: validated, trimmed, empty dropped, ids unique, defaults empty', () => {
  assert.deepEqual(__sd.promptRules, []);
  const r = __vs({ promptRules: [{ title: ' A ', text: ' keep tone ', enabled: false }, { text: '   ' }, { id: 'x', text: 'one' }, { id: 'x', text: 'two' }] });
  assert.equal(r.ok, true);
  assert.deepEqual(r.value.promptRules.map((x) => [x.id, x.title, x.text, x.enabled]), [['rule-1', 'A', 'keep tone', false], ['x', 'one', 'one', true], ['x-x', 'two', 'two', true]]);
  assert.equal(__vs({ promptRules: 'nope' }).ok, false);
});

test('project prompt rules reach the final writer prompt', () => {
  const text = __asm({ project_prompt_rules: [{ title: 'Tone', rule: 'Write formally.' }], quality_rules: ['Original content'] });
  assert.match(text, /PROJECT PROMPT RULES[\s\S]*1\. Tone: Write formally\./);
  assert.doesNotMatch(__asm({ quality_rules: [] }), /PROJECT PROMPT RULES/);
  assert.equal(typeof __ns, 'function');
});
