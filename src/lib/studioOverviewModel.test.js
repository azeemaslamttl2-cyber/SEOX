import test from 'node:test';
import assert from 'node:assert/strict';
import {
  groupStages, stageTone, runTone, integrationTone, integrationLabel, runActions, failedStages, overviewEmptyState, stageLabel, STAGE_ORDER
} from './studioOverviewModel.js';

test('groupStages aggregates per-topic rows under one stage in pipeline order', () => {
  const g = groupStages([
    { stage: 'articles', topicId: 2, status: 'done' },
    { stage: 'init', topicId: null, status: 'done' },
    { stage: 'articles', topicId: 1, status: 'failed', error: 'x' },
    { stage: 'crawl', topicId: null, status: 'running' }
  ]);
  assert.deepEqual(g.map((x) => x.stage), ['init', 'crawl', 'articles']);
  const a = g[2];
  assert.equal(a.total, 2);
  assert.equal(a.counts.done, 1);
  assert.equal(a.counts.failed, 1);
  assert.equal(a.status, 'failed');
  assert.equal(g[1].status, 'running');
  assert.equal(g[0].status, 'done');
});

test('groupStages status precedence and unknown stages', () => {
  assert.equal(groupStages([{ stage: 'topics', status: 'done' }, { stage: 'topics', status: 'pending' }])[0].status, 'running');
  assert.equal(groupStages([{ stage: 'topics', status: 'pending' }])[0].status, 'pending');
  assert.equal(groupStages([{ stage: 'serp', status: 'awaiting' }, { stage: 'serp', status: 'done' }])[0].status, 'awaiting');
  const g = groupStages([{ stage: 'zzz', status: 'done' }, { stage: 'crawl', status: 'done' }]);
  assert.deepEqual(g.map((x) => x.stage), ['crawl', 'zzz']);
  assert.deepEqual(groupStages(null), []);
});

test('tones and labels', () => {
  assert.equal(stageTone('done'), 'success');
  assert.equal(stageTone('failed'), 'danger');
  assert.equal(stageTone('running'), 'info');
  assert.equal(stageTone('awaiting'), 'warning');
  assert.equal(stageTone('blocked'), 'warning');
  assert.equal(stageTone('pending'), 'neutral');
  assert.equal(stageTone('whatever'), 'neutral');
  assert.equal(runTone('completed'), 'success');
  assert.equal(runTone('paused'), 'warning');
  assert.equal(runTone('failed'), 'danger');
  assert.equal(integrationTone('connected'), 'success');
  assert.equal(integrationTone('not_configured'), 'neutral');
  assert.equal(integrationTone('error'), 'danger');
  assert.equal(integrationTone('pending'), 'warning');
  assert.equal(integrationLabel('not_configured'), 'Not configured');
  assert.equal(integrationLabel('connected'), 'Connected');
  assert.equal(stageLabel('serp'), 'SERP research');
  assert.equal(stageLabel('mystery'), 'mystery');
});

test('runActions per run status', () => {
  assert.deepEqual(runActions(null, []), { start: true, pause: false, resume: false, cancel: false, retry: false });
  assert.equal(runActions({ status: 'running' }, []).pause, true);
  assert.equal(runActions({ status: 'running' }, []).start, false);
  assert.equal(runActions({ status: 'queued' }, []).cancel, true);
  assert.equal(runActions({ status: 'paused' }, []).resume, true);
  assert.equal(runActions({ status: 'paused' }, []).pause, false);
  assert.equal(runActions({ status: 'paused' }, []).cancel, true);
  assert.equal(runActions({ status: 'awaiting' }, []).pause, true);
  for (const s of ['completed', 'failed', 'cancelled']) {
    const a = runActions({ status: s }, []);
    assert.equal(a.start, true);
    assert.equal(a.pause, false);
    assert.equal(a.cancel, false);
  }
  assert.equal(runActions({ status: 'failed' }, [{ stage: 'x', status: 'failed' }]).retry, true);
  assert.equal(runActions({ status: 'cancelled' }, [{ stage: 'x', status: 'failed' }]).retry, false);
  assert.equal(runActions({ status: 'running' }, [{ stage: 'x', status: 'done' }]).retry, false);
});

test('failedStages returns only failed rows', () => {
  const rows = [{ stage: 'a', topicId: 1, status: 'failed' }, { stage: 'b', status: 'done' }, { stage: 'c', status: 'blocked' }];
  assert.deepEqual(failedStages(rows).map((r) => r.stage), ['a']);
});

test('overviewEmptyState', () => {
  const empty = { articles: 0, mainTopics: 0, supportingTopics: 0, prompts: 0 };
  assert.equal(overviewEmptyState({ projectId: '', loading: false, error: null, data: null }), 'no-project');
  assert.equal(overviewEmptyState({ projectId: 'p', loading: true, error: null, data: null }), 'loading');
  assert.equal(overviewEmptyState({ projectId: 'p', loading: false, error: 'x', data: null }), 'error');
  assert.equal(overviewEmptyState({ projectId: 'p', loading: false, error: null, data: { run: null, counts: empty } }), 'not-started');
  assert.equal(overviewEmptyState({ projectId: 'p', loading: false, error: null, data: { run: { id: 1 }, counts: empty } }), 'no-content');
  assert.equal(overviewEmptyState({ projectId: 'p', loading: false, error: null, data: { run: { id: 1 }, counts: { articles: 2 } } }), 'ready');
});

test('weightsTotal', async () => {
  const { weightsTotal } = await import('./studioOverviewModel.js');
  assert.equal(weightsTotal({ intent: 15, entities: 15, semantic: 15, supporting: 15, completeness: 15, structure: 10, grammar: 5, keywords: 5, onpage: 5 }), 100);
  assert.equal(weightsTotal({ intent: 'x', entities: 20 }), 20);
  assert.equal(weightsTotal(null), 0);
});

test('the keyword and competitor analysis stages are labelled and ordered between competitors and semantic', () => {
  assert.equal(stageLabel('keyword_analysis'), 'Website keyword analysis');
  assert.equal(stageLabel('competitor_analysis'), 'Competitor page analysis');
  const i = (s) => STAGE_ORDER.indexOf(s);
  assert.ok(i('competitors') < i('keyword_analysis') && i('keyword_analysis') < i('competitor_analysis') && i('competitor_analysis') < i('semantic'));
  const grouped = groupStages([{ stage: 'semantic', status: 'done' }, { stage: 'competitor_analysis', status: 'done' }, { stage: 'keyword_analysis', status: 'running' }, { stage: 'competitors', status: 'done' }]);
  assert.deepEqual(grouped.map((g) => g.stage), ['competitors', 'keyword_analysis', 'competitor_analysis', 'semantic']);
});
