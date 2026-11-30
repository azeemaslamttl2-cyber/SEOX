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
  // part done, the rest queued, none running right now: "queued", never "running" (nothing is running)
  assert.equal(groupStages([{ stage: 'topics', status: 'done' }, { stage: 'topics', status: 'pending' }])[0].status, 'queued');
  assert.equal(groupStages([{ stage: 'topics', status: 'done' }, { stage: 'topics', status: 'pending' }, { stage: 'topics', status: 'running' }])[0].status, 'running');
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

// ---- live progress ----
import { isRunActive, runProgress, currentStep, elapsedText, bumpedCounts } from './studioOverviewModel.js';

test('isRunActive is true only while work can still happen', () => {
  for (const s of ['queued', 'running', 'awaiting']) assert.equal(isRunActive({ status: s }), true, s);
  for (const s of ['paused', 'completed', 'failed', 'cancelled']) assert.equal(isRunActive({ status: s }), false, s);
  assert.equal(isRunActive(null), false);
});

test('runProgress counts done over non-cancelled stages and never exceeds 100', () => {
  assert.deepEqual(runProgress([]), { done: 0, total: 0, percent: 0 });
  const rows = [{ status: 'done' }, { status: 'completed' }, { status: 'running' }, { status: 'pending' }, { status: 'cancelled' }];
  assert.deepEqual(runProgress(rows), { done: 2, total: 4, percent: 50 });
  assert.equal(runProgress([{ status: 'done' }]).percent, 100);
});

test('runProgress never shows 100% while a step is still open (374/375 is 99%)', () => {
  const rows = [...Array.from({ length: 374 }, () => ({ status: 'done' })), { status: 'pending' }];
  assert.deepEqual(runProgress(rows), { done: 374, total: 375, percent: 99 });
});

test('currentStep names the running stage and its topic, else the next pending one', () => {
  const rows = [
    { stage: 'crawl', status: 'done' },
    { stage: 'competitors', status: 'running', topicName: 'seo company lahore' },
    { stage: 'prompts', status: 'pending' }
  ];
  assert.equal(currentStep(rows), 'Competitor analysis: "seo company lahore"');
  assert.equal(currentStep([{ stage: 'crawl', status: 'done' }, { stage: 'profile', status: 'pending' }]), 'Business profile');
  assert.equal(currentStep([{ stage: 'crawl', status: 'done' }]), null);
  assert.equal(currentStep([{ stage: 'topics', status: 'awaiting' }]), null, 'awaiting is a wait, not work in progress');
});

test('elapsedText formats seconds, minutes and hours; invalid input is empty', () => {
  const t0 = '2026-11-12T10:00:00.000Z';
  const at = (ms) => new Date(Date.parse(t0) + ms);
  assert.equal(elapsedText(t0, at(45000)), '45s');
  assert.equal(elapsedText(t0, at(125000)), '2m 5s');
  assert.equal(elapsedText(t0, at(3720000)), '1h 2m');
  assert.equal(elapsedText(null, at(1000)), '');
  assert.equal(elapsedText(t0, at(-5000)), '0s');
});

test('bumpedCounts lists only counters that increased', () => {
  assert.deepEqual(bumpedCounts({ prompts: 1, articles: 2 }, { prompts: 3, articles: 2, mainTopics: 4 }).sort(), ['mainTopics', 'prompts']);
  assert.deepEqual(bumpedCounts(null, { prompts: 3 }), [], 'first load never highlights');
  assert.deepEqual(bumpedCounts({ prompts: 3 }, { prompts: 1 }), []);
});

test('every pipeline stage has a readable label and sits in pipeline order', () => {
  assert.equal(stageLabel('gsc'), 'Search Console keywords');
  assert.equal(stageLabel('keywords'), 'Keyword selection');
  assert.equal(stageLabel('topic_research'), 'Topic research');
  const g = groupStages([{ stage: 'topics', status: 'done' }, { stage: 'keywords', status: 'done' }, { stage: 'gsc', status: 'done' }, { stage: 'profile', status: 'done' }]);
  assert.deepEqual(g.map((x) => x.stage), ['profile', 'gsc', 'keywords', 'topics']);
});

import { retryableStages, actionsNeeded } from './studioOverviewModel.js';
test('blocked stages (for example maxArticlesPerRun reached) can be retried after the setting is fixed; awaiting and done cannot', () => {
  const rows = [{ stage: 'a', status: 'failed' }, { stage: 'b', status: 'blocked' }, { stage: 'c', status: 'awaiting' }, { stage: 'd', status: 'done' }, { stage: 'e', status: 'pending' }];
  assert.deepEqual(retryableStages(rows).map((r) => r.stage), ['a', 'b']);
  assert.equal(runActions({ status: 'running' }, [{ stage: 'b', status: 'blocked' }]).retry, true);
  assert.equal(runActions({ status: 'running' }, [{ stage: 'c', status: 'awaiting' }]).retry, false);
  assert.equal(runActions({ status: 'cancelled' }, [{ stage: 'b', status: 'blocked' }]).retry, false);
});

import { articleLimitFix } from './studioOverviewModel.js';
test('articleLimitFix detects the maxArticlesPerRun block and suggests a limit that covers every article, capped at 200', () => {
  const blocked = (n) => Array.from({ length: n }, (_, i) => ({ stage: 'article', topicId: i + 1, status: i < 3 ? 'blocked' : 'pending', error: i < 3 ? 'maxArticlesPerRun reached — raise the limit in Settings and retry' : null }));
  const rows = [{ stage: 'prompt', status: 'done' }, ...blocked(41)];
  assert.deepEqual(articleLimitFix(rows), { needed: 41, suggested: 60 });
  assert.deepEqual(articleLimitFix([...blocked(150)]), { needed: 150, suggested: 150 });
  assert.deepEqual(articleLimitFix([...blocked(250)]), { needed: 250, suggested: 200 });
  assert.equal(articleLimitFix([{ stage: 'article', status: 'failed', error: 'timeout' }]), null);
  assert.equal(articleLimitFix([{ stage: 'article', status: 'done' }]), null);
  assert.equal(articleLimitFix(null), null);
});

test('actionsNeeded lists awaiting stages that carry a message, once each, with a fix link for Search Console', () => {
  const rows = [
    { stage: 'gsc', status: 'awaiting', error: 'Action needed: reconnect' },
    { stage: 'gsc', status: 'awaiting', error: 'dup' },
    { stage: 'semantic', status: 'awaiting', error: 'AI API key is not configured' },
    { stage: 'crawl', status: 'done', error: null },
    { stage: 'topics', status: 'awaiting', error: null },
  ];
  const a = actionsNeeded(rows);
  assert.deepEqual(a.map((x) => x.stage), ['gsc', 'semantic']);
  assert.equal(a[0].link.to, '/gsc');
  assert.equal(a[1].link, null);
  assert.deepEqual(actionsNeeded(undefined), []);
});

test('semanticToolRows: one row per tool in display order with done/failed/awaiting/queued/pending status', async () => {
  const { semanticToolRows, stageLabel, groupStages } = await import('./studioOverviewModel.js');
  const rows = semanticToolRows([
    { tool: 'entities_extractor', done: 41, failed: 0, awaiting: 0 },
    { tool: 'ngrams', done: 10, failed: 0, awaiting: 0 },
    { tool: 'nlp', done: 0, failed: 3, awaiting: 0, error: 'No competitor or own page text is available to analyse.' },
    { tool: 'skip_gram', done: 0, failed: 0, awaiting: 41, error: 'AI API key is not configured' },
  ], 41);
  assert.deepEqual(rows.map((r) => r.label), ['Entities Extractor', 'N-Grams Extractor', 'NLP Extractor', 'Unique N-Grams', 'Skip Gram Words', 'Entities Generator', 'Grammar Generator']);
  assert.deepEqual(rows.map((r) => r.status), ['done', 'queued', 'failed', 'pending', 'awaiting', 'pending', 'pending']);
  assert.equal(rows[0].done, 41);
  assert.match(rows[2].error, /No competitor or own page text/);
  assert.equal(semanticToolRows(undefined, 0).every((r) => r.status === 'pending'), true);
  assert.equal(stageLabel('article'), 'Article generation');
  assert.deepEqual(groupStages(['prompt', 'article', 'score', 'optimize', 'validate', 'semantic'].map((stage) => ({ stage, status: 'done' }))).map((g) => g.stage), ['semantic', 'prompt', 'article', 'score', 'optimize', 'validate']);
});

test('integrationRows lists Claude beside DeepSeek and flags the provider in use; the standby one is not required', async () => {
  const { integrationRows, integrationSummary } = await import('./studioOverviewModel.js');
  const rows = integrationRows({
    gsc: { status: 'connected', lastSyncedAt: '2026-11-18T06:00:00Z' },
    deepseek: { status: 'connected', model: 'deepseek-chat', active: false },
    claude: { status: 'connected', model: 'claude-sonnet-5-5', active: true },
    serp: { status: 'connected' },
  });
  assert.deepEqual(rows.map((r) => r.key), ['gsc', 'openai', 'gemini', 'llama', 'grok', 'deepseek', 'claude', 'serp', 'cms']);
  assert.equal(rows.find((r) => r.key === 'claude').active, true);
  assert.equal(rows.find((r) => r.key === 'claude').model, 'claude-sonnet-5-5');
  assert.equal(rows.find((r) => r.key === 'cms').status, 'not_configured'); // missing entry is honest, not "connected"
  // DeepSeek is standby, so it does not count as required; cms is missing
  assert.deepEqual(integrationSummary(rows), { connected: 3, total: 4, allReady: false });
  const ready = integrationRows({ gsc: { status: 'connected' }, deepseek: { status: 'not_configured', active: false }, claude: { status: 'connected', active: true }, serp: { status: 'connected' }, cms: { status: 'connected' } });
  assert.deepEqual(integrationSummary(ready), { connected: 4, total: 4, allReady: true });
  // the ACTIVE provider without a key is a real gap
  const gap = integrationRows({ gsc: { status: 'connected' }, deepseek: { status: 'not_configured', active: false }, claude: { status: 'not_configured', active: true }, serp: { status: 'connected' }, cms: { status: 'connected' } });
  assert.equal(integrationSummary(gap).allReady, false);
  assert.deepEqual(integrationSummary(undefined), { connected: 0, total: 0, allReady: false });
  // any provider can be the active one, and then it (and only it) is required
  const grok = integrationRows({ gsc: { status: 'connected' }, grok: { status: 'connected', model: 'grok-4', active: true }, deepseek: { status: 'not_configured', active: false }, serp: { status: 'connected' }, cms: { status: 'connected' } });
  assert.deepEqual(integrationSummary(grok), { connected: 4, total: 4, allReady: true });
});

test('relativeTime and activityTone', async () => {
  const { relativeTime, activityTone } = await import('./studioOverviewModel.js');
  const now = Date.parse('2026-11-18T10:00:00Z');
  assert.equal(relativeTime('2026-11-18T09:59:40Z', now), 'just now');
  assert.equal(relativeTime('2026-11-18T09:55:00Z', now), '5 min ago');
  assert.equal(relativeTime('2026-11-18T07:00:00Z', now), '3 h ago');
  assert.equal(relativeTime('2026-11-16T10:00:00Z', now), '2 d ago');
  assert.equal(relativeTime('2026-10-01T10:00:00Z', now), null);
  assert.equal(relativeTime('', now), null);
  assert.equal(relativeTime('2026-11-18T10:05:00Z', now), 'just now'); // clock skew never shows a negative time
  assert.deepEqual(['error', 'warn', 'info', undefined].map(activityTone), ['danger', 'warning', 'info', 'info']);
});

test('keyword_sources stage has a label and runs after topic research, before the analyses', async () => {
  const { stageLabel, STAGE_ORDER, groupStages } = await import('./studioOverviewModel.js');
  assert.equal(stageLabel('keyword_sources'), 'Keyword sources');
  assert.ok(STAGE_ORDER.indexOf('keyword_sources') > STAGE_ORDER.indexOf('topic_research'));
  assert.ok(STAGE_ORDER.indexOf('keyword_sources') < STAGE_ORDER.indexOf('keyword_analysis'));
  assert.deepEqual(groupStages(['semantic', 'keyword_sources', 'topic_research'].map((stage) => ({ stage, status: 'done' }))).map((g) => g.stage), ['topic_research', 'keyword_sources', 'semantic']);
});

test('keyword source cards: counts per source and availability of the two fetched sources', async () => {
  const { keywordSourceCards, sourceShares, describeCollection, keywordSourceLabel } = await import('./studioOverviewModel.js');
  const cards = keywordSourceCards({ bySource: { project: 5, topic: 9, ubersuggest: 40, autocomplete: 22 }, sourceStatus: { ubersuggest: { done: 3, unavailable: 1 }, autocomplete: { done: 4, unavailable: 0 } } });
  assert.deepEqual(cards.map((c) => [c.key, c.count, c.state]), [['project', 5, 'ok'], ['topic', 9, 'ok'], ['ubersuggest', 40, 'partial'], ['autocomplete', 22, 'ok']]);
  assert.equal(keywordSourceCards({ sourceStatus: { ubersuggest: { done: 0, unavailable: 2 }, autocomplete: { done: 0, unavailable: 0 } } }).find((c) => c.key === 'ubersuggest').state, 'unavailable');
  assert.equal(keywordSourceCards(undefined).find((c) => c.key === 'autocomplete').state, 'pending');
  assert.deepEqual(keywordSourceCards(undefined).map((c) => c.count), [0, 0, 0, 0]);
  const shares = sourceShares({ project: 1, topic: 1, ubersuggest: 2, autocomplete: 0 });
  assert.deepEqual(shares.map((s) => s.percent), [25, 25, 50, 0]);
  assert.deepEqual(sourceShares({}).map((s) => s.percent), [0, 0, 0, 0]);
  assert.deepEqual(describeCollection({ total: 31, duplicatesRemoved: 4, status: { ubersuggest: { status: 'unavailable' }, autocomplete: { status: 'done' } } }),
    { text: '31 unique · 4 duplicates merged', unavailable: ['Ubersuggest'], degraded: true });
  assert.equal(describeCollection({ total: 5, duplicatesRemoved: 1 }).text, '5 unique · 1 duplicate merged');
  assert.equal(describeCollection({ total: 5 }).degraded, false);
  assert.equal(keywordSourceLabel('autocomplete'), 'Google Autocomplete');
});
