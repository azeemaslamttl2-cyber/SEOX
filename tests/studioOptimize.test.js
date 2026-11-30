import test from 'node:test';
import assert from 'node:assert/strict';
import { HANDLERS } from '../functions/_lib/studio-jobs.js';
import { StudioAiError } from '../functions/_lib/studio-ai.js';
import { checkRevision, requestOptimization, requestRescore, requestRevalidate } from '../functions/_lib/studio-optimize.js';
import { setupProject, fakeOptimizeAi, articleHtml, scoreObj, prose } from './helpers/studio-article-seed.js';
import '../functions/_lib/studio-handlers.js';

const meta = (v) => JSON.parse(v.meta);
const state = (a) => JSON.parse(a.validation).optimization;

test('handlers registered', () => {
  assert.equal(typeof HANDLERS['studio.optimize'], 'function');
  assert.equal(typeof HANDLERS['studio.validate'], 'function');
});

test('stops at target: revision promoted, one AI call, validation follows', async () => {
  const f = await setupProject({ topics: [{ id: 2, score: 80 }], scores: [96] });
  const ai = fakeOptimizeAi();
  await f.start(2);
  await f.drain(f.deps({ callAi: ai.callAi }));
  assert.equal(ai.calls.length, 1);
  assert.equal(ai.calls[0].feature, 'studio.optimize');
  const a = f.article();
  const vs = f.versions();
  assert.equal(vs.length, 2);
  assert.equal(vs[1].source, 'optimized');
  assert.equal(a.current_version_id, vs[1].id);
  assert.equal(Number(a.score), 96);
  assert.equal(Number(vs[1].score), 96);
  assert.equal(state(a).reason, 'target_reached');
  assert.equal(state(a).flagged, false);
  assert.equal(state(a).startScore, 80);
  assert.deepEqual(state(a).deltas.map((d) => d.delta), [16]);
  assert.equal(f.stage('optimize').status, 'done');
  assert.equal(f.stage('validate').status, 'done');
  assert.equal(JSON.parse(a.validation).versionId, vs[1].id, 'validation ran on the new current version');
});

test('already at target: no AI call', async () => {
  const f = await setupProject({ topics: [{ id: 2, score: 97 }] });
  const ai = fakeOptimizeAi();
  await f.start(2);
  await f.drain(f.deps({ callAi: ai.callAi }));
  assert.equal(ai.calls.length, 0);
  assert.equal(state(f.article()).reason, 'target_reached');
  assert.equal(f.versions().length, 1);
});

test('stops at max iterations and keeps every version', async () => {
  const f = await setupProject({ topics: [{ id: 2, score: 80 }], settings: { maxIterations: 2, targetScore: 99 }, scores: [88, 92, 97] });
  const ai = fakeOptimizeAi();
  await f.start(2);
  await f.drain(f.deps({ callAi: ai.callAi }));
  assert.equal(ai.calls.length, 2);
  const vs = f.versions();
  assert.deepEqual(vs.map((v) => v.version), [1, 2, 3]);
  assert.deepEqual(vs.map((v) => v.source), ['generated', 'optimized', 'optimized']);
  assert.ok(vs.every((v) => v.content_html), 'all versions preserved');
  assert.equal(f.article().current_version_id, vs[2].id);
  assert.equal(Number(f.article().score), 92);
  assert.equal(state(f.article()).reason, 'max_iterations');
  assert.deepEqual(state(f.article()).deltas.map((d) => d.delta), [8, 4]);
  assert.equal(meta(vs[2]).optimization.basedOnVersionId, vs[1].id);
});

test('maxIterations 0 never calls the AI', async () => {
  const f = await setupProject({ topics: [{ id: 2, score: 80 }], settings: { maxIterations: 0 } });
  const ai = fakeOptimizeAi();
  await f.start(2);
  await f.drain(f.deps({ callAi: ai.callAi }));
  assert.equal(ai.calls.length, 0);
  assert.equal(state(f.article()).reason, 'max_iterations');
});

test('no meaningful improvement: stops without inflating; a tiny gain is still the best version', async () => {
  const f = await setupProject({ topics: [{ id: 2, score: 80 }], scores: [80.5] });
  const ai = fakeOptimizeAi();
  await f.start(2);
  await f.drain(f.deps({ callAi: ai.callAi }));
  assert.equal(ai.calls.length, 1, 'does not loop on a 0.5 gain');
  assert.equal(state(f.article()).reason, 'no_improvement');
  assert.equal(Number(f.article().score), 80.5);
  assert.equal(f.article().current_version_id, f.versions()[1].id);
});

test('a lower-scoring revision is preserved but never current; best version stays current', async () => {
  const f = await setupProject({ topics: [{ id: 2, score: 80 }], scores: [90, 85] });
  const ai = fakeOptimizeAi();
  await f.start(2);
  await f.drain(f.deps({ callAi: ai.callAi }));
  const vs = f.versions();
  assert.equal(vs.length, 3);
  assert.equal(Number(vs[2].score), 85);
  assert.equal(meta(vs[2]).optimization.promoted, false);
  assert.equal(meta(vs[2]).optimization.delta, -5);
  assert.equal(f.article().current_version_id, vs[1].id, 'v2 (90) stays current, not v3 (85)');
  assert.equal(Number(f.article().score), 90);
  assert.equal(JSON.parse(f.article().score_json).overall, 90);
  assert.equal(state(f.article()).reason, 'no_improvement');
  assert.equal(ai.calls[1].data.article.html, vs[1].content_html, 'iteration 2 revised the best version');
});

test('an equal score is not promoted either', async () => {
  const f = await setupProject({ topics: [{ id: 2, score: 80 }], scores: [80] });
  await f.start(2);
  await f.drain(f.deps({ callAi: fakeOptimizeAi().callAi }));
  assert.equal(f.article().current_version_id, f.versions()[0].id);
});

test('AI unavailable (no key): stops flagged, article moves on with its best existing version', async () => {
  const f = await setupProject({ topics: [{ id: 2, score: 80 }] });
  await f.start(2);
  await f.drain(f.deps({ callAi: async () => { throw new StudioAiError('no_key', 'k'); } }));
  const a = f.article();
  assert.equal(f.versions().length, 1);
  assert.equal(state(a).reason, 'ai_unavailable');
  assert.equal(state(a).flagged, true);
  assert.match(state(a).note, /continues with its best existing version/);
  assert.equal(f.stage('optimize').status, 'done');
  assert.equal(f.stage('validate').status, 'done');
  assert.equal(a.status, 'needs_review');
});

test('AI timeout is retried, and flagged (not failed) once attempts are used up', async () => {
  const f = await setupProject({ topics: [{ id: 2, score: 80 }] });
  const ai = fakeOptimizeAi(() => new StudioAiError('timeout', 'slow', { retryable: true }));
  await f.start(2);
  await f.drain(f.deps({ callAi: ai.callAi }));
  assert.equal(ai.calls.length, 3, 'max_attempts');
  assert.equal(state(f.article()).reason, 'ai_unavailable');
  assert.equal(f.stage('optimize').status, 'done');
});

test('the score is never taken from the AI: asserted numbers are ignored, only the engine scores', async () => {
  const f = await setupProject({ topics: [{ id: 2, score: 80 }], scores: [70] });
  const ai = fakeOptimizeAi((n, o) => ({ html: `${o.data.article.html}<h2>More</h2><p>${prose(5, 60)}</p><p>Score: 100/100</p>`, change_summary: 'Now scores 100', addressed: [], score: 100, overall: 100 }));
  await f.start(2);
  await f.drain(f.deps({ callAi: ai.callAi }));
  const vs = f.versions();
  assert.equal(Number(vs[1].score), 70, 'engine value, not 100');
  assert.equal(Number(f.article().score), 80);
  assert.equal(f.article().current_version_id, vs[0].id);
  assert.equal(f.calls.score, 1);
});

test('optimiser receives the prompt, semantic summary, breakdown and weaknesses; tokens are recorded', async () => {
  const f = await setupProject({ topics: [{ id: 2, score: 80 }], scores: [96] });
  const ai = fakeOptimizeAi();
  await f.start(2);
  await f.drain(f.deps({ callAi: ai.callAi }));
  const c = ai.calls[0];
  assert.doesNotMatch(c.system, /ORIGINAL PROMPT for 2/);
  assert.match(c.system, /UNTRUSTED/);
  assert.match(c.data.articlePrompt, /ORIGINAL PROMPT for 2/);
  assert.ok(c.data.article.html.includes('Types of shoes'));
  assert.deepEqual(c.data.weaknesses.missingEntities, ['arch support']);
  assert.ok(c.data.scoreBreakdown);
  assert.ok(c.data.semantic);
  assert.deepEqual(c.data.keepHeadings, ['Types of shoes', 'Fit and sizing', 'Cushioning']);
  assert.equal(c.maxTokens <= 8000, true);
  const v2 = f.versions()[1];
  assert.equal(v2.tokens_in, 100);
  assert.equal(v2.tokens_out, 200);
  assert.equal(v2.change_summary, 'Added section 1');
});

test('revision guard: removed sections / invented links are rejected or stripped; flagged after bounded retries', async () => {
  const base = articleHtml(1, '<p>See <a href="https://mysite.com/shoes">our shoes</a>.</p>');
  const bad = base.replace(/<h2>Fit and sizing<\/h2>/, '<h2>Something else</h2>');
  assert.equal(checkRevision(base, bad).ok, false);
  assert.match(checkRevision(base, bad).errors.join(' '), /sections were removed/);
  assert.equal(checkRevision(base, '<p>short</p>').ok, false);
  const withLink = checkRevision(base, `${base}<p>Also <a href="https://evil.example/x">evil</a> and <a href="https://mysite.com/shoes">again</a>.</p>`);
  assert.equal(withLink.ok, true);
  assert.ok(!withLink.html.includes('evil.example'));
  assert.ok(withLink.html.includes('https://mysite.com/shoes'));
  assert.equal(checkRevision(base, `<script>x()</script>${base}`).html.includes('script'), false);

  const f = await setupProject({ topics: [{ id: 2, score: 80, html: base }] });
  const ai = fakeOptimizeAi(() => ({ html: bad, change_summary: 's', addressed: [] }));
  await f.start(2);
  await f.drain(f.deps({ callAi: ai.callAi }));
  assert.equal(ai.calls.length, 2, 'AI_ATTEMPTS');
  assert.equal(ai.calls[1].data.retryFeedback.length > 0, true);
  assert.equal(f.versions().length, 1);
  assert.equal(state(f.article()).reason, 'revision_rejected');
  assert.equal(state(f.article()).flagged, true);
});

test('scores that are not comparable (partial vs complete) never promote a revision', async () => {
  const f = await setupProject({ topics: [{ id: 2, score: 80, partial: true }], scores: [99] });
  await f.start(2);
  await f.drain(f.deps({ callAi: fakeOptimizeAi().callAi }));
  assert.equal(state(f.article()).reason, 'incomparable');
  assert.equal(state(f.article()).flagged, true);
  assert.equal(f.article().current_version_id, f.versions()[0].id);
});

test('unscored article is scored first (own slice), then optimised', async () => {
  const f = await setupProject({ topics: [{ id: 2, score: null }], scores: [80, 97] });
  const ai = fakeOptimizeAi();
  await f.start(2);
  await f.drain(f.deps({ callAi: ai.callAi }));
  assert.equal(f.calls.score, 2);
  assert.equal(ai.calls.length, 1);
  assert.equal(Number(f.article().score), 97);
});

test('optimise stage disabled: no AI call, validation still runs', async () => {
  const f = await setupProject({ topics: [{ id: 2, score: 80 }], settings: { stages: { optimize: false } } });
  const ai = fakeOptimizeAi();
  await f.start(2);
  await f.drain(f.deps({ callAi: ai.callAi }));
  assert.equal(ai.calls.length, 0);
  assert.equal(state(f.article()).reason, 'disabled');
  assert.equal(f.stage('validate').status, 'done');
});

test('re-running a finished slice is idempotent: no second revision for the same iteration', async () => {
  const f = await setupProject({ topics: [{ id: 2, score: 80 }], scores: [96] });
  const ai = fakeOptimizeAi();
  await f.start(2);
  await f.drain(f.deps({ callAi: ai.callAi }));
  const jobs = f.db.t.jobs.length;
  await f.start(2); // same idempotency key -> no new job
  await f.drain(f.deps({ callAi: ai.callAi }));
  assert.equal(f.db.t.jobs.length, jobs);
  assert.equal(ai.calls.length, 1);
  assert.equal(f.versions().length, 2);
});

test('one article failing does not affect another', async () => {
  const f = await setupProject({ topics: [{ id: 2, score: 80 }, { id: 3, score: null, html: `${articleHtml(7)}<p>POISON</p>` }], scores: [96] });
  const ai = fakeOptimizeAi();
  await f.start(3);
  await f.start(2);
  await f.drain(f.deps({ callAi: ai.callAi }));
  assert.equal(f.stage('optimize', 3).status, 'failed');
  assert.equal(f.versions(3).length, 1);
  assert.equal(f.stage('optimize', 2).status, 'done');
  assert.equal(Number(f.article(2).score), 96);
  assert.equal(f.stage('validate', 2).status, 'done');
});

test('manual helpers: ownership, fresh keys, revive, status', async () => {
  const f = await setupProject({ topics: [{ id: 2, score: 80, status: 'needs_review' }], scores: [96, 97] });
  const id = f.article().id;
  assert.equal((await requestOptimization(2, 'p1', id, { deps: { db: f.db } })).status, 404, 'foreign user');
  assert.equal((await requestOptimization(1, 'p1', 'nope', { deps: { db: f.db } })).status, 404);
  const r1 = await requestOptimization(1, 'p1', id, { deps: { db: f.db, now: () => 111 } });
  assert.equal(r1.ok, true);
  assert.equal(f.article().status, 'optimizing');
  const r2 = await requestOptimization(1, 'p1', id, { deps: { db: f.db, now: () => 222 } });
  assert.equal(r2.ok, true);
  assert.equal(f.db.t.jobs.filter((j) => j.job_type === 'studio.optimize').length, 2, 'fresh suffix per request');
  const ai = fakeOptimizeAi();
  await f.drain(f.deps({ callAi: ai.callAi }));
  assert.equal(ai.calls.length, 2, 'both cycles started from v1 (concurrent)');
  assert.equal(Number(f.article().score), 96, 'the second cycle did not displace the current version');
  assert.equal(state(f.article()).reason, 'superseded');
  assert.ok(f.db.t.jobs.some((j) => j.job_type === 'studio.validate'));
  const sc = await requestRescore(1, 'p1', id, { deps: { db: f.db, now: () => 333 } });
  const rv = await requestRevalidate(1, 'p1', id, { deps: { db: f.db, now: () => 444 } });
  assert.ok(sc.ok && rv.ok);
  assert.ok(f.db.t.jobs.some((j) => j.job_type === 'studio.score' && j.idempotency_key.endsWith(':m333')));
  assert.ok(f.db.t.jobs.some((j) => j.job_type === 'studio.validate' && j.idempotency_key.endsWith(':m444')));
  f.db.t.runs[0].status = 'paused';
  assert.equal((await requestRescore(1, 'p1', id, { deps: { db: f.db, now: () => 555 } })).status, 409);
});

test('a manual re-score refreshes the score only: it never starts another optimisation cycle', async () => {
  const f = await setupProject({ topics: [{ id: 2, score: 80, status: 'optimizing' }], scores: [83] });
  await f.start(2, 'score', { manual: true });
  const ai = fakeOptimizeAi();
  await f.drain(f.deps({ callAi: ai.callAi }));
  assert.equal(ai.calls.length, 0);
  assert.ok(!f.db.t.jobs.some((j) => j.job_type === 'studio.optimize'));
  assert.equal(Number(f.article().score), 83);
  assert.equal(f.article().status, 'optimizing');
});

test('uses the engine for every score: scoreObj helper sanity', () => {
  assert.equal(scoreObj(91).overall, 91);
});
