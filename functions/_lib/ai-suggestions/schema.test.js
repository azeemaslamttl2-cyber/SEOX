import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateAnalysis, fingerprintResult, SEVERITIES, STATUSES } from './schema.js';

const sample = () => ({
  module: 'x', overall_assessment: 'Poor', health_status: 'Needs work', summary: 'Sum',
  recommendations: [{
    id: 'r1', title: 'Fix LCP', severity: 'High', category: 'Speed',
    problem: 'p', why_it_matters: 'w', recommended_solution: 's',
    implementation_steps: ['a', 'b'], expected_impact: 'big', priority: 1,
    implementation_complexity: 'Low',
  }],
});

test('enums', () => {
  assert.deepEqual([...SEVERITIES], ['Critical', 'High', 'Medium', 'Low', 'Passed']);
  assert.deepEqual([...STATUSES], ['Pending', 'In Progress', 'Resolved', 'Ignored']);
  assert.ok(Object.isFrozen(SEVERITIES) && Object.isFrozen(STATUSES));
});

test('valid sample ok and module forced', () => {
  const r = validateAnalysis(sample(), 'Speed Audit');
  assert.equal(r.ok, true);
  assert.equal(r.value.module, 'Speed Audit');
  assert.equal(r.value.recommendations[0].severity, 'High');
});

test('unknown severity rejected', () => {
  const s = sample(); s.recommendations[0].severity = 'Urgent';
  assert.equal(validateAnalysis(s, 'M').ok, false);
});

test('missing recommendations rejected', () => {
  const s = sample(); delete s.recommendations;
  assert.equal(validateAnalysis(s, 'M').ok, false);
  assert.equal(validateAnalysis(null, 'M').ok, false);
});

test('strings clamped', () => {
  const s = sample(); const r0 = s.recommendations[0];
  r0.title = 't'.repeat(500);
  r0.problem = r0.why_it_matters = r0.recommended_solution = 'x'.repeat(5000);
  r0.implementation_steps = Array.from({ length: 15 }, () => 'y'.repeat(900));
  const r = validateAnalysis(s, 'M').value.recommendations[0];
  assert.equal(r.title.length, 160);
  assert.equal(r.problem.length, 1200);
  assert.equal(r.why_it_matters.length, 1200);
  assert.equal(r.recommended_solution.length, 1200);
  assert.equal(r.implementation_steps.length, 10);
  assert.equal(r.implementation_steps[0].length, 400);
});

test('priority coerced to integer >= 1', () => {
  const s = sample();
  s.recommendations[0].priority = '3.7';
  s.recommendations.push({ ...s.recommendations[0], id: 'r2', priority: -4 });
  s.recommendations.push({ ...s.recommendations[0], id: 'r3', priority: 'abc' });
  const rs = validateAnalysis(s, 'M').value.recommendations;
  assert.deepEqual(rs.map((r) => r.priority), [3, 1, 1]);
});

test('fingerprint stable and sensitive', () => {
  assert.equal(fingerprintResult({ a: 1, b: 2 }), fingerprintResult({ b: 2, a: 1 }));
  assert.notEqual(fingerprintResult({ a: 1, b: 2 }), fingerprintResult({ a: 1, b: 3 }));
  assert.equal(fingerprintResult({ a: { c: 1, d: 2 } }), fingerprintResult({ a: { d: 2, c: 1 } }));
  assert.match(fingerprintResult({}), /^[0-9a-f]{64}$/);
});

const bad = (mut) => { const s = sample(); mut(s); return validateAnalysis(s, 'M'); };

test('rejects missing/empty/non-string required fields', () => {
  assert.equal(bad((s) => { delete s.recommendations[0].title; }).ok, false);
  assert.equal(bad((s) => { s.recommendations[0].recommended_solution = '  '; }).ok, false);
  assert.equal(bad((s) => { s.recommendations[0].problem = { a: 1 }; }).ok, false);
});

test('rejects wrong-typed optional fields, defaults absent ones', () => {
  assert.equal(bad((s) => { s.recommendations[0].implementation_steps = 'do x'; }).ok, false);
  assert.equal(bad((s) => { s.recommendations[0].why_it_matters = ['x']; }).ok, false);
  assert.equal(bad((s) => { s.recommendations[0].id = 5; }).ok, false);
  assert.equal(bad((s) => { s.summary = { a: 1 }; }).ok, false);
  const r = bad((s) => { delete s.recommendations[0].expected_impact; delete s.recommendations[0].implementation_steps; });
  assert.equal(r.ok, true);
  assert.equal(r.value.recommendations[0].expected_impact, '');
  assert.deepEqual(r.value.recommendations[0].implementation_steps, []);
});

test('rejects non-object recommendation', () => {
  assert.equal(bad((s) => { s.recommendations.push('oops'); }).ok, false);
});

test('ids unique; empty recommendations ok', () => {
  const r = bad((s) => {
    s.recommendations.push({ ...s.recommendations[0] }, { ...s.recommendations[0] }, { ...s.recommendations[0], id: undefined });
  });
  assert.deepEqual(r.value.recommendations.map((x) => x.id), ['r1', 'r1-2', 'r1-3', 'rec-4']);
  assert.equal(bad((s) => { s.recommendations = []; }).ok, true);
});

test('severity is normalised case-insensitively', () => {
  for (const [input, want] of [['high', 'High'], ['PASSED', 'Passed'], ['cRiTiCaL', 'Critical']]) {
    const s = sample(); s.recommendations[0].severity = input;
    const r = validateAnalysis(s, 'M');
    assert.equal(r.ok, true, input);
    assert.equal(r.value.recommendations[0].severity, want);
  }
  for (const bad of ['Urgent', '', 'hig h', 5, null]) {
    const s = sample(); s.recommendations[0].severity = bad;
    assert.equal(validateAnalysis(s, 'M').ok, false, String(bad));
  }
});
