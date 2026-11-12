import test from 'node:test';
import assert from 'node:assert/strict';
import { StudioAiError } from '../functions/_lib/studio-ai.js';
import { suggestCompetitors, isOnTopic, MAX_CANDIDATES, DISCOVERY_FEATURE } from '../functions/_lib/studio-competitor-discovery.js';

const topic = { id: 7, name: 'Best schools in Lahore', primary_keyword: 'best school in lahore', secondary_keywords: ['top schools lahore'], intent: 'informational' };
const profile = { name: 'Example School', industry: 'education', geo_targeting: 'Pakistan' };
const base = { db: {}, env: {}, userId: 1, projectId: 'p1', topic, profile, geo: 'Pakistan', ownDomain: 'mysite.com' };
const ai = (candidates, seen = []) => async (opts) => { seen.push(opts); return { json: { candidates } }; };

test('keeps valid candidates, dedupes by domain and caps at MAX_CANDIDATES', async () => {
  const many = Array.from({ length: 20 }, (_, i) => ({ domain: `d${i % 12}.com`, url: `https://d${i % 12}.com/guide-${i}`, why: 'ranks' }));
  const seen = [];
  const out = await suggestCompetitors({ ...base, deps: { callAi: ai(many, seen) } });
  assert.equal(out.candidates.length, MAX_CANDIDATES);
  assert.equal(new Set(out.candidates.map((c) => c.domain)).size, MAX_CANDIDATES);
  assert.equal(seen[0].feature, DISCOVERY_FEATURE);
  assert.equal(seen[0].data.topic.primaryKeyword, 'best school in lahore');
  assert.match(seen[0].system, /no (?:live )?web access/i);
});

test('rejects non-public, non-http, own-domain and blocklisted candidates; a bad URL on a good domain becomes domain-only', async () => {
  const candidates = [
    { domain: 'localhost', url: 'http://localhost/x', why: '' },
    { domain: '10.0.0.1', url: 'http://10.0.0.1/a', why: '' },
    { domain: '169.254.169.254', url: 'http://169.254.169.254/latest', why: '' },
    { domain: 'mysite.com', url: 'https://www.mysite.com/blog', why: 'own site' },
    { domain: 'wikipedia.org', url: 'https://en.wikipedia.org/wiki/Lahore', why: 'aggregator' },
    { domain: 'bad-url.com', url: 'javascript:alert(1)', why: 'junk url, real domain' },
    { domain: 'file-url.com', url: 'file:///etc/passwd', why: 'junk url, real domain' },
    { domain: 'other-host.com', url: 'https://different.com/page', why: 'url host != domain' },
    { domain: 'good.com', url: 'https://www.good.com/best-schools', why: 'ok' },
    { domain: 'only.com', why: 'domain only' }
  ];
  const out = await suggestCompetitors({ ...base, deps: { callAi: ai(candidates) } });
  const byDomain = Object.fromEntries(out.candidates.map((c) => [c.domain, c]));
  assert.deepEqual(Object.keys(byDomain).sort(), ['bad-url.com', 'file-url.com', 'good.com', 'only.com', 'other-host.com']);
  assert.equal(byDomain['good.com'].url, 'https://www.good.com/best-schools');
  assert.equal(byDomain['only.com'].url, null);
  assert.equal(byDomain['bad-url.com'].url, null);
  assert.equal(byDomain['file-url.com'].url, null);
  assert.equal(byDomain['other-host.com'].url, null);
});

test('no DeepSeek key -> unavailable, no candidates; other AI errors propagate', async () => {
  const noKey = await suggestCompetitors({ ...base, deps: { callAi: async () => { throw new StudioAiError('no_key', 'DeepSeek API key is not configured.'); } } });
  assert.deepEqual(noKey, { candidates: [], unavailable: 'no_key' });
  await assert.rejects(
    suggestCompetitors({ ...base, deps: { callAi: async () => { throw new StudioAiError('invalid_output', 'bad json', { retryable: true }); } } }),
    (e) => e.code === 'invalid_output'
  );
});

test('isOnTopic: keyword tokens must appear in title/H1/start of text', () => {
  const kws = ['best school in lahore'];
  assert.equal(isOnTopic({ title: 'Best Schools in Lahore 2026', h1: 'Top schools', text: 'x' }, kws).ok, true);
  assert.equal(isOnTopic({ title: 'Pizza recipes', h1: 'Dough', text: 'flour water yeast '.repeat(50) }, kws).ok, false);
  assert.equal(isOnTopic({ title: '', h1: '', text: '' }, kws).ok, false);
  assert.equal(isOnTopic({ title: '', h1: '', text: '' }, kws).score, 0);
  const partial = isOnTopic({ title: 'School fees', h1: '', text: 'lahore admissions' }, kws);
  assert.ok(partial.score > 0 && partial.score < 1);
  assert.equal(isOnTopic({ title: 'Lahore school', h1: '', text: '' }, []).ok, false);
});

test('I1: isOnTopic needs the keyword in the title or H1, not only in nav/body text (soft-404, homepage, shell)', () => {
  const kws = ['best school in lahore'];
  const soft = isOnTopic({ title: 'Page not found', h1: '404', text: 'Home About Schools Lahore campus Contact best' }, kws);
  assert.equal(soft.ok, false);
  assert.equal(soft.headingScore, 0);
  assert.ok(soft.score > 0);
  const good = isOnTopic({ title: 'Best school in Lahore', h1: 'Our Lahore campus', text: '' }, kws);
  assert.equal(good.ok, true);
  assert.equal(good.headingScore, 1);
});
