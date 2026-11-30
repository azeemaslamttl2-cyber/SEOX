import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRobotsResult } from './robotsAnalysis.js';
import { cardFromModuleResult, checkRobots } from './projectToolChecks.js';

const URL_ = 'https://example.test';
const PROJECT = { id: 'p1', fullUrl: URL_ };
const TEXT = 'User-agent: *\nDisallow: /wp-admin\nSitemap: https://example.test/sitemap.xml\n';
const analysis = () => buildRobotsResult(URL_, { status: 200, rawText: TEXT }, false);

function fakes({ stored = null, loadFails = false } = {}) {
  const saved = [];
  let analyzed = 0;
  return {
    saved,
    analyzed: () => analyzed,
    deps: {
      load: async () => { if (loadFails) throw new Error('db down'); return stored; },
      save: async (userId, body) => { saved.push(body); },
      analyze: async () => { analyzed += 1; return analysis(); },
    },
  };
}

test('with nothing saved, the dashboard runs the page analysis and stores it for the page', async () => {
  const f = fakes();
  const card = await checkRobots(PROJECT, URL_, 'u1', f.deps);
  const page = analysis();
  assert.equal(page.totalChecks, 15);
  assert.equal(card.summary, `${page.passed}/15 robots.txt checks passed`);
  assert.equal(card.source, 'module');
  assert.equal(f.saved.length, 1);
  assert.equal(f.saved[0].toolKey, 'robots');
  assert.equal(f.saved[0].projectId, 'p1');
  assert.equal(cardFromModuleResult('robots', f.saved[0].result).summary, card.summary);
});

test('a saved analysis is shown as is and never overwritten', async () => {
  const stored = { totalChecks: 19, passed: 12, checks: [] };
  const f = fakes({ stored });
  const card = await checkRobots(PROJECT, URL_, 'u1', f.deps);
  assert.equal(card.summary, '12/19 robots.txt checks passed');
  assert.equal(f.analyzed(), 0);
  assert.equal(f.saved.length, 0);
});

test('when the saved copy cannot be read, nothing is written over it', async () => {
  const f = fakes({ loadFails: true });
  const card = await checkRobots(PROJECT, URL_, 'u1', f.deps);
  assert.match(card.summary, /\/15 robots\.txt checks passed/);
  assert.equal(f.saved.length, 0);
});
