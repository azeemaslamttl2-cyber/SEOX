import test from 'node:test';
import assert from 'node:assert/strict';
import { cardFromModuleResult, applyModuleCards, cardKeyForModule, MODULE_KEY_FOR_CARD } from '../src/lib/projectToolChecks.js';
import { isFailedToolResult } from '../src/lib/toolResultGuards.js';

test('speed card mirrors the saved module result (mobile + desktop), and ignores empty/failed ones', () => {
  const c = cardFromModuleResult('speed', { mobile: { score: 85 }, desktop: { score: 91 }, metrics: [{ metric: 'LCP', value: '2.1 s' }] }, '2026-11-25T10:00:00Z');
  assert.equal(c.status, 'complete');
  assert.equal(c.score, 85);
  assert.equal(c.summary, 'Mobile 85 · Desktop 91');
  assert.equal(c.updatedAt, '2026-11-25T10:00:00.000Z');
  assert.equal(c.source, 'module');
  assert.equal(cardFromModuleResult('speed', { mobile: { score: 0 }, desktop: { score: 0 } }), null, 'the empty default is not a result');
  assert.equal(cardFromModuleResult('speed', { mobile: { score: 80 }, error: 'boom' }), null);
  assert.equal(cardFromModuleResult('speed', null), null);
});

test('eeat / semantic / robots / crawl / w3c / duplicate / plagiarism cards use only fields the module produced', () => {
  const eeat = cardFromModuleResult('eeat', { score: 91, passedChecks: 10, totalAutomated: 11, sections: [{ checks: [{ name: 'About page', status: 'fail' }] }] });
  assert.equal(eeat.score, 91);
  assert.equal(eeat.summary, '10/11 trust signals passed');
  assert.match(eeat.detail, /About page/);

  const sem = cardFromModuleResult('semantic', { semanticScore: 100, seoScore: 90, performanceScore: 80, summaryAlert: 'ok' });
  assert.equal(sem.score, 100);
  assert.match(sem.summary, /Semantic 100 · SEO 90 · Performance 80/);

  const robots = cardFromModuleResult('robots', { totalChecks: 4, passed: 3, checks: [{ name: 'Sitemap', status: 'notfound' }] });
  assert.equal(robots.score, 75);

  const crawl = cardFromModuleResult('crawlOptimization', { totalChecks: 10, clean: 8, highPriority: 1, medium: 1, low: 0 });
  assert.equal(crawl.score, 80);
  assert.equal(crawl.summary, '8/10 crawl checks clean');

  const w3c = cardFromModuleResult('w3c', { status: 'issues', totalErrors: 4, totalWarnings: 2 });
  assert.equal(w3c.score, 86);
  assert.equal(cardFromModuleResult('w3c', { status: 'idle' }), null);

  assert.equal(cardFromModuleResult('duplicate', { status: 'completed', summary: { uniquePercent: 92, pagesScanned: 6, pagesWithDups: 1 } }).score, 92);
  assert.equal(cardFromModuleResult('duplicate', { status: 'failed', summary: { uniquePercent: 0 } }), null);
  assert.equal(cardFromModuleResult('plagiarism', { status: 'completed', uniqueScore: 88, totalPhrases: 8, phrasesWithMatches: 1 }).score, 88);
  assert.equal(cardFromModuleResult('plagiarism', { status: 'insufficient_content', uniqueScore: 0 }), null);
  assert.equal(cardFromModuleResult('gsc', { clicks: 5 }), null, 'unmapped tools are left to the dashboard');
});

test('module-key mapping is a bijection and applyModuleCards only touches the cards it was given', () => {
  assert.equal(cardKeyForModule('w3c-validation'), 'w3c');
  assert.equal(cardKeyForModule('unknown'), null);
  assert.equal(new Set(Object.values(MODULE_KEY_FOR_CARD)).size, Object.keys(MODULE_KEY_FOR_CARD).length);

  const checks = { status: 'complete', tools: { speed: { status: 'complete', score: 69, summary: 'Mobile 69 · Desktop 67' }, eeat: { status: 'complete', score: 91 }, gsc: { status: 'skipped' } } };
  const card = cardFromModuleResult('speed', { mobile: { score: 85 }, desktop: { score: 91 } }, '2026-11-25T10:00:00Z');
  const next = applyModuleCards(checks, { speed: card });
  assert.equal(next.tools.speed.score, 85);
  assert.equal(next.tools.eeat.score, 91);
  assert.equal(next.tools.gsc.status, 'skipped');
  assert.equal(checks.tools.speed.score, 69, 'input is not mutated');
  assert.equal(applyModuleCards(next, { speed: card }), next, 'no change -> same object (no needless re-render)');
});

test('a failed run is never treated as a result worth saving over a good one', () => {
  assert.equal(isFailedToolResult('duplicate', { status: 'failed' }), true);
  assert.equal(isFailedToolResult('speed', { mobile: { score: 0 }, desktop: { score: 0 } }), true);
  assert.equal(isFailedToolResult('speed', { mobile: { score: 70 }, desktop: { score: 0 } }), false);
  assert.equal(isFailedToolResult('eeat', { score: 50 }), false);
  assert.equal(isFailedToolResult('eeat', null), true);
});

test('Overall averages only the cards shown on the dashboard', async () => {
  const { overallDashboardScore } = await import('../src/lib/projectToolChecks.js');
  const done = (score) => ({ status: 'complete', score });
  const tools = {
    speed: done(65), eeat: done(82), semantic: done(90), crawlOptimization: done(52), robots: done(47), gsc: done(100), w3c: done(40),
    // no card on the dashboard, so they must not move the number
    plagiarism: done(100), duplicate: done(96), backlinks: { status: 'skipped', score: null },
  };
  assert.equal(overallDashboardScore(tools), 68);
  assert.equal(overallDashboardScore({ ...tools, w3c: { status: 'running', score: null } }), 73);
  assert.equal(overallDashboardScore({}), 0);
});
