import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
  GtmetrixError, gtmetrixRequest, resolveGtmetrixUrl, getAccountStatus, startTest, getTest, getReport,
} from '../functions/_lib/gtmetrix-client.js';
import { normalizeReport, normalizeRecommendations, normalizeWaterfall, normalizeSummary, metricStatus, METRICS } from '../functions/_lib/gtmetrix-normalize.js';
import * as service from '../functions/_lib/gtmetrix-service.js';
import { encryptWithKey } from '../functions/_lib/secret-crypto.js';
import { handleGtmetrixRequest } from '../functions/api/gtmetrix.js';
import { GTMETRIX_STATEMENTS, GTMETRIX_TABLES, toSqlDate } from '../functions/_lib/gtmetrix-store.js';

const KEY = 'sk_test_gtmetrix_secret_key_123';
const res = (status, body, headers = {}) => new Response(body === null ? null : typeof body === 'string' ? body : JSON.stringify(body), { status, headers });

// ------------------------------------------------------------------ client

test('request: Basic auth with the key as username and a blank password, JSON:API headers, GTmetrix host only', async () => {
  let seen;
  const fetchImpl = async (url, init) => { seen = { url, init }; return res(200, { data: { attributes: { api_credits: 12, account_type: 'Basic' } } }); };
  const status = await getAccountStatus(KEY, { fetchImpl });
  assert.equal(seen.url, 'https://gtmetrix.com/api/2.0/status');
  assert.equal(seen.init.headers.Authorization, `Basic ${Buffer.from(`${KEY}:`).toString('base64')}`);
  assert.equal(seen.init.headers.Accept, 'application/vnd.api+json');
  assert.equal(status.apiCredits, 12);
  assert.equal(status.accountType, 'Basic');
  assert.throws(() => resolveGtmetrixUrl('https://evil.example.com/api/2.0/status'), /non-GTmetrix host/);
  assert.throws(() => resolveGtmetrixUrl('http://gtmetrix.com/api/2.0/status'), /non-GTmetrix host/);
  assert.equal(resolveGtmetrixUrl('/api/2.0/reports/abc/resources/har'), 'https://gtmetrix.com/api/2.0/reports/abc/resources/har');
  assert.equal(resolveGtmetrixUrl('reports/abc'), 'https://gtmetrix.com/api/2.0/reports/abc');
});

test('startTest sends only documented attributes in a JSON:API body and reads the 202', async () => {
  let body;
  const fetchImpl = async (url, init) => {
    body = JSON.parse(init.body);
    assert.equal(init.method, 'POST');
    assert.equal(init.headers['Content-Type'], 'application/vnd.api+json');
    return res(202, { data: { type: 'test', id: 'tst1', attributes: { state: 'queued' } }, meta: { credits_left: 121.2, credits_used: 2.8 } }, { location: '/api/2.0/tests/tst1' });
  };
  const out = await startTest(KEY, { url: 'https://example.com', location: '2', browser: '3' }, { fetchImpl });
  assert.deepEqual(body, { data: { type: 'test', attributes: { url: 'https://example.com', report: 'lighthouse', location: '2', browser: '3' } } });
  assert.deepEqual(out, { testId: 'tst1', state: 'queued', creditsLeft: 121.2, creditsUsed: 2.8 });
});

test('getTest: 200 while running, 303 means completed, state error carries the message', async () => {
  const running = await getTest(KEY, 't1', { fetchImpl: async () => res(200, { data: { attributes: { state: 'started' } } }, { 'retry-after': '3' }) });
  assert.equal(running.state, 'started');
  assert.equal(running.retryAfterMs, 3000);
  assert.equal(running.reportId, null);

  const done = await getTest(KEY, 't1', { fetchImpl: async () => new Response(null, { status: 303, headers: { location: '/api/2.0/reports/rep99' } }) });
  assert.equal(done.state, 'completed');
  assert.equal(done.reportId, 'rep99');

  const failed = await getTest(KEY, 't1', { fetchImpl: async () => res(200, { data: { attributes: { state: 'error', error: 'The page returned an error: 404 Not Found' } } }) });
  assert.equal(failed.state, 'error');
  assert.match(failed.error, /404 Not Found/);
});

test('error mapping: invalid key, no credits, concurrent limit, rate limit; key is never in messages', async () => {
  const err = (status, code, detail) => async () => res(status, { errors: [{ status: String(status), code, title: 'x', detail: `${detail} ${KEY}` }] });
  await assert.rejects(getAccountStatus(KEY, { fetchImpl: err(401, 'E40100', 'bad') }), (e) => e.kind === 'invalid_key' && !e.message.includes(KEY));
  await assert.rejects(startTest(KEY, { url: 'https://a.com' }, { fetchImpl: err(402, 'E40201', 'no credits') }), (e) => e.kind === 'no_credits');
  await assert.rejects(startTest(KEY, { url: 'https://a.com' }, { fetchImpl: err(429, 'E42900', 'busy') }), (e) => e.kind === 'concurrent_limit' && e.retryable);
  await assert.rejects(getAccountStatus(KEY, { fetchImpl: err(429, 'E42901', 'slow down') }), (e) => e.kind === 'rate_limited' && e.retryable);
  await assert.rejects(getAccountStatus(KEY, { fetchImpl: err(404, 'E40404', `missing ${KEY}`) }), (e) => e.kind === 'not_found' && !e.message.includes(KEY));
  await assert.rejects(getAccountStatus(KEY, { fetchImpl: async () => { throw Object.assign(new Error(`down ${KEY}`), { name: 'TypeError' }); } }), (e) => e.kind === 'upstream' && !e.message.includes(KEY));
  await assert.rejects(gtmetrixRequest({ apiKey: '', path: 'status' }), (e) => e.kind === 'invalid_key');
});

test('getReport requires a report resource', async () => {
  await assert.rejects(getReport(KEY, 'x', { fetchImpl: async () => res(200, { data: { type: 'test', id: 'x' } }) }), GtmetrixError);
  const r = await getReport(KEY, 'rep1', { fetchImpl: async () => res(200, { data: { type: 'report', id: 'rep1', attributes: { gtmetrix_grade: 'B' }, links: { har: '/api/2.0/reports/rep1/resources/har' } } }) });
  assert.equal(r.attributes.gtmetrix_grade, 'B');
  assert.equal(r.links.har, '/api/2.0/reports/rep1/resources/har');
});

// ------------------------------------------------------------------ normalisation

const REPORT = {
  id: 'rep1',
  attributes: {
    url: 'https://example.com/', gtmetrix_grade: 'B', gtmetrix_score: 85, performance_score: 78, structure_score: 91,
    largest_contentful_paint: 3100, cumulative_layout_shift: 0.05, first_contentful_paint: 1200, total_blocking_time: 700,
    speed_index: 2000, fully_loaded_time: 5200, page_bytes: 2048000, page_requests: 64, html_bytes: 51200, created: 1730000000,
    location: 2, browser: 3, test: 'tst1',
  },
  links: {},
};

test('summary: documented attributes only, units and Google bands, absent metrics are null and listed as missing', () => {
  const { summary, missing } = normalizeSummary(REPORT);
  assert.equal(summary.grade, 'B');
  assert.equal(summary.performanceScore, 78);
  assert.equal(summary.metrics.lcp.value, 3100);
  assert.equal(summary.metrics.lcp.status, 'needs-improvement');
  assert.equal(summary.metrics.cls.status, 'good');
  assert.equal(summary.metrics.tbt.status, 'poor');
  assert.equal(summary.metrics.tti.value, null); // GTmetrix did not send it: not invented
  assert.ok(missing.includes('time_to_interactive'));
  assert.ok(!METRICS.some((m) => m.key === 'inp'), 'INP is never fabricated from TBT');
  assert.equal(metricStatus(METRICS[0], null), null);
});

const LIGHTHOUSE = {
  categories: { performance: { title: 'Performance', auditRefs: [{ id: 'uses-optimized-images', group: 'load-opportunities' }, { id: 'render-blocking-resources', group: 'load-opportunities' }, { id: 'viewport' }] } },
  audits: {
    'uses-optimized-images': { title: 'Efficiently encode images', description: 'Optimized images load faster. [Learn more](https://web.dev/x).', score: 0.2, scoreDisplayMode: 'numeric', displayValue: 'Potential savings of 300 KiB', details: { overallSavingsMs: 450, overallSavingsBytes: 307200, items: [{ url: 'https://example.com/a.png', totalBytes: 400000, wastedBytes: 300000 }] } },
    'render-blocking-resources': { title: 'Eliminate render-blocking resources', score: 0.7, scoreDisplayMode: 'numeric', details: { overallSavingsMs: 200, items: [{ url: 'https://example.com/app.css' }] } },
    'is-on-https': { title: 'Uses HTTPS', score: 1, scoreDisplayMode: 'binary' },
    viewport: { title: 'Has viewport', score: null, scoreDisplayMode: 'notApplicable' },
    'unused-javascript': { title: 'Reduce unused JavaScript', score: null, scoreDisplayMode: 'informative', details: { overallSavingsBytes: 90000, items: [] } },
    'manual-check': { title: 'Manual', score: null, scoreDisplayMode: 'manual' },
  },
};

test('recommendations: only audits that did not pass, severity from the audit score, evidence kept, markdown links removed', () => {
  const recs = normalizeRecommendations(LIGHTHOUSE);
  assert.deepEqual(recs.map((r) => r.auditId), ['uses-optimized-images', 'render-blocking-resources', 'unused-javascript']);
  assert.equal(recs[0].severity, 'high');
  assert.equal(recs[1].severity, 'medium');
  assert.equal(recs[2].severity, 'info');
  assert.equal(recs[0].category, 'load-opportunities');
  assert.equal(recs[0].resourceUrl, 'https://example.com/a.png');
  assert.equal(recs[0].savingsMs, 450);
  assert.doesNotMatch(recs[0].description, /\]\(|https:\/\/web\.dev/);
  assert.deepEqual(normalizeRecommendations(null), []);
  assert.deepEqual(normalizeRecommendations({ audits: 'nope' }), []);
});

const HAR = {
  log: {
    entries: [
      { startedDateTime: '2025-01-01T00:00:00.000Z', time: 320, request: { method: 'GET', url: 'https://example.com/' }, response: { status: 200, content: { size: 51200, mimeType: 'text/html' }, bodySize: 12000 }, timings: { dns: 10, connect: 20, ssl: 15, wait: 200, receive: 30, blocked: -1 } },
      { startedDateTime: '2025-01-01T00:00:00.400Z', time: 1500, request: { method: 'GET', url: 'https://example.com/a.png' }, response: { status: 200, content: { size: 400000, mimeType: 'image/png' }, _transferSize: 390000 }, _initiator: { url: 'https://example.com/' }, timings: { wait: 100, receive: 1400 } },
      { startedDateTime: '2025-01-01T00:00:00.500Z', time: 80, request: { method: 'GET', url: 'https://cdn.example.com/app.js' }, response: { status: 200, content: { size: 90000, mimeType: 'application/javascript' }, bodySize: 30000 }, timings: {} },
    ],
  },
};

test('waterfall: HAR entries become rows with relative start, timings (negatives dropped), types and sizes', () => {
  const rows = normalizeWaterfall(HAR);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].resourceType, 'document');
  assert.equal(rows[1].resourceType, 'image');
  assert.equal(rows[2].resourceType, 'script');
  assert.equal(rows[1].startMs, 400);
  assert.equal(rows[1].transferBytes, 390000);
  assert.equal(rows[1].initiator, 'https://example.com/');
  assert.equal(rows[0].timings.blocked, null);
  assert.equal(rows[0].timings.dns, 10);
  assert.deepEqual(normalizeWaterfall({}), []);
});

test('normalizeReport: resource breakdown from GTmetrix when present, derived from the HAR otherwise, gaps are noted', () => {
  const summary = { image: { label: 'Images', count: 20, size_transferred: 1000, size_uncompressed: 2000 }, script: { label: 'JavaScript', count: 5, size_transferred: 500, size_uncompressed: 900 } };
  const a = normalizeReport({ report: REPORT, resourceSummary: summary, lighthouse: LIGHTHOUSE, har: HAR });
  assert.equal(a.resourcesSource, 'gtmetrix');
  assert.equal(a.resources.find((r) => r.type === 'image').transferred, 1000);
  assert.equal(a.recommendations.filter((r) => r.category !== 'security').length, 3, 'Lighthouse audits');
  assert.ok(a.recommendations.some((r) => r.category === 'security'), 'security findings from the HAR are listed too');
  assert.equal(a.waterfall.length, 3);

  const b = normalizeReport({ report: REPORT, resourceSummary: null, lighthouse: null, har: HAR });
  assert.equal(b.resourcesSource, 'har');
  assert.equal(b.notes.resourceSummary, 'derived from the HAR');
  assert.equal(b.notes.lighthouse, 'not available');
  assert.ok(b.recommendations.every((r) => r.category === 'security'), 'no Lighthouse data: only security findings');

  const c = normalizeReport({ report: REPORT, resourceSummary: null, lighthouse: null, har: null });
  assert.equal(c.resources, null);
  assert.equal(c.notes.resourceSummary, 'not available');
});

test('normalizeReport records how many Lighthouse audits were evaluated, so "no recommendations" can be explained', () => {
  const withLh = normalizeReport({ report: REPORT, resourceSummary: null, lighthouse: LIGHTHOUSE, har: HAR });
  // scored audits: uses-optimized-images (0.2), render-blocking-resources (0.7), is-on-https (1); viewport is notApplicable, manual/informative have no score
  assert.deepEqual(withLh.notes.lighthouseAudits, { evaluated: 3, passed: 1, total: 6 });
  const perfect = normalizeReport({ report: REPORT, resourceSummary: null, lighthouse: { audits: { a: { score: 1, scoreDisplayMode: 'binary' }, b: { score: 1, scoreDisplayMode: 'numeric' }, c: { score: null, scoreDisplayMode: 'notApplicable' }, d: { score: null, scoreDisplayMode: 'informative' } } }, har: null });
  assert.deepEqual(perfect.recommendations, []);
  assert.deepEqual(perfect.notes.lighthouseAudits, { evaluated: 2, passed: 2, total: 4 });
  assert.equal(perfect.notes.lighthouse, undefined, 'not flagged as missing');
  const none = normalizeReport({ report: REPORT, resourceSummary: null, lighthouse: null, har: null });
  assert.equal(none.notes.lighthouse, 'not available');
  assert.equal('lighthouseAudits' in none.notes, false);
});

// ------------------------------------------------------------------ service

const ENV = { GTMETRIX_ENCRYPTION_KEY: randomBytes(32).toString('base64') };

test('saveApiKey verifies with GTmetrix first, stores it encrypted and never returns it; a rejected key stores nothing', async () => {
  const writes = [];
  const db = { query: async () => [], queryOne: async () => null, insert: async () => ({}), update: async (sql, params) => { writes.push({ sql, params }); return {}; } };
  const bad = async () => res(401, { errors: [{ status: '401', code: 'E40100', title: 'Invalid' }] });
  await assert.rejects(service.saveApiKey({ db, env: ENV, userId: 7, apiKey: KEY, fetchImpl: bad }), (e) => e.code === 'invalid_key' && e.status === 400);
  assert.equal(writes.filter((w) => /INSERT INTO gtmetrix_settings/.test(w.sql)).length, 0);

  const good = async () => res(200, { data: { attributes: { api_credits: 50, account_type: 'Basic' } } });
  const out = await service.saveApiKey({ db, env: ENV, userId: 7, apiKey: KEY, fetchImpl: good });
  const insert = writes.find((w) => /INSERT INTO gtmetrix_settings/.test(w.sql));
  assert.ok(insert);
  assert.ok(!JSON.stringify(insert.params).includes(KEY), 'plaintext key must not be written');
  assert.match(String(insert.params[1]), /^v1\./);
  assert.ok(!JSON.stringify(out).includes(KEY));

  assert.match(service.validateApiKeyFormat(''), /Enter/);
  assert.match(service.validateApiKeyFormat('has space in it'), /spaces/);
  assert.equal(service.validateApiKeyFormat(KEY), '');
  await assert.rejects(service.saveApiKey({ db, env: {}, userId: 7, apiKey: KEY, fetchImpl: good }), (e) => e.code === 'encryption_not_configured');
});

test('startAnalysis reuses a test that is already running instead of spending another credit', async () => {
  const enc = await encryptWithKey(ENV, 'GTMETRIX_ENCRYPTION_KEY', KEY, 'GTmetrix API key');
  const running = { id: 5, user_id: 7, project_id: 'p1', url: 'https://example.com/', gt_test_id: 'tst1', state: 'started', report_id: null, created_at: new Date() };
  const db = {
    query: async () => [],
    queryOne: async (sql) => {
      if (/FROM user_projects/.test(sql)) return { project_id: 'p1', domain: 'example.com', full_url: 'https://example.com/' };
      if (/FROM gtmetrix_settings/.test(sql)) return { user_id: 7, api_key_enc: enc, status: 'connected' };
      if (/FROM gtmetrix_tests/.test(sql) && /state IN/.test(sql)) return running;
      return null;
    },
    insert: async () => { throw new Error('must not insert a second test'); },
    update: async () => ({}),
  };
  let calls = 0;
  const out = await service.startAnalysis({ db, env: ENV, userId: 7, projectId: 'p1', url: 'https://example.com/', fetchImpl: async () => { calls += 1; return res(500, {}); }, background: false });
  assert.equal(out.reused, true);
  assert.equal(out.test.gtTestId, 'tst1');
  assert.equal(calls, 0);
});

test('startAnalysis rejects private and invalid URLs before any GTmetrix call', async () => {
  const enc = await encryptWithKey(ENV, 'GTMETRIX_ENCRYPTION_KEY', KEY, 'GTmetrix API key');
  const db = {
    query: async () => [],
    queryOne: async (sql) => (/FROM user_projects/.test(sql) ? { project_id: 'p1' } : /FROM gtmetrix_settings/.test(sql) ? { user_id: 7, api_key_enc: enc } : null),
    insert: async () => { throw new Error('no test row for an invalid URL'); }, update: async () => ({}),
  };
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return res(200, {}); };
  for (const url of ['http://localhost/admin', 'ftp://example.com', 'not a url', 'http://127.0.0.1']) {
    await assert.rejects(service.startAnalysis({ db, env: ENV, userId: 7, projectId: 'p1', url, fetchImpl, background: false }), (e) => e.code === 'invalid_url');
  }
  assert.equal(calls, 0);
});

test('compareReports: direction depends on the metric (lower is better for times, higher for scores)', () => {
  const mk = (id, perf, lcp, cls) => ({ id, grade: 'B', reportCreated: '2025-01-0' + id, gtmetrixScore: perf, performanceScore: perf, structureScore: 90, metrics: { lcp, cls, pageBytes: 1000 } });
  const out = service.compareReports(mk(1, 70, 3000, 0.2), mk(2, 80, 2000, 0.3));
  const row = (k) => out.rows.find((r) => r.key === k);
  assert.equal(row('performanceScore').verdict, 'better');
  assert.equal(row('lcp').verdict, 'better');
  assert.equal(row('lcp').delta, -1000);
  assert.equal(row('cls').verdict, 'worse');
  assert.equal(row('pageBytes').verdict, 'same');
  assert.equal(row('tti').verdict, null); // missing on both sides: no verdict
});

test('buildInsights only reports what the data shows', () => {
  const { summary } = normalizeSummary(REPORT);
  const report = { summary, resources: { rows: [{ type: 'image', label: 'Images', count: 30, transferred: 900 }, { type: 'script', label: 'JavaScript', count: 5, transferred: 100 }] } };
  const recs = normalizeRecommendations(LIGHTHOUSE).map((r) => ({ ...r }));
  const insights = service.buildInsights({ report, recommendations: recs, waterfall: normalizeWaterfall(HAR) });
  const ids = insights.map((i) => i.id);
  assert.ok(ids.includes('poor-metrics'));
  assert.ok(ids.includes('top-recommendations'));
  assert.ok(ids.includes('dominant-resource'));
  assert.ok(ids.includes('slow-requests'));
  assert.ok(!ids.includes('vs-previous'));
  assert.match(insights.find((i) => i.id === 'poor-metrics').detail, /TBT 700/);
  assert.deepEqual(service.buildInsights({ report: { summary: { metrics: {} }, resources: null }, recommendations: [] }), []);
  assert.ok(!JSON.stringify(insights).match(/ranking (will|improve)|guarantee/i));
});

// ------------------------------------------------------------------ handler + schema

test('handler: 401 without a user, GET settings never exposes a key, unknown action is a 400, errors carry a code', async () => {
  const req = (method, url, body) => new Request(`https://x.test${url}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const anon = await handleGtmetrixRequest({ request: req('GET', '/api/gtmetrix'), env: {} }, { requireUser: async () => null });
  assert.equal(anon.status, 401);

  const fakeService = { ...service, getSettings: async () => ({ connected: true, status: 'connected', account: { apiCredits: 5 }, encryptionConfigured: true }) };
  const ok = await handleGtmetrixRequest({ request: req('GET', '/api/gtmetrix?view=settings'), env: {} }, { requireUser: async () => ({ uid: 7 }), service: fakeService, db: {} });
  const text = await ok.text();
  assert.equal(ok.status, 200);
  assert.ok(!/api_?key|apiKeyEnc|secret/i.test(text.replace('encryptionConfigured', '')));

  const bad = await handleGtmetrixRequest({ request: req('POST', '/api/gtmetrix', { action: 'nope' }), env: {} }, { requireUser: async () => ({ uid: 7 }), db: {} });
  assert.equal(bad.status, 400);

  const creditsService = { ...service, startAnalysis: async () => { throw new service.GtmetrixServiceError('No credits', 402, 'no_credits'); } };
  const noCredits = await handleGtmetrixRequest({ request: req('POST', '/api/gtmetrix', { action: 'start', projectId: 'p1' }), env: {} }, { requireUser: async () => ({ uid: 7 }), service: creditsService, db: {} });
  assert.equal(noCredits.status, 402);
  assert.equal((await noCredits.json()).code, 'no_credits');

  const missing = await handleGtmetrixRequest({ request: req('GET', '/api/gtmetrix?view=dashboard'), env: {} }, { requireUser: async () => ({ uid: 7 }), db: {} });
  assert.equal(missing.status, 400);
});

test('schema: additive, per-user scoping columns, unique keys for idempotency, explicit collations, no destructive SQL', () => {
  assert.equal(GTMETRIX_STATEMENTS.length, GTMETRIX_TABLES.length);
  const all = GTMETRIX_STATEMENTS.join('\n');
  for (const t of GTMETRIX_TABLES) assert.match(all, new RegExp(`CREATE TABLE IF NOT EXISTS ${t}\\b`));
  assert.doesNotMatch(all, /DROP|ALTER|FOREIGN KEY|REFERENCES|TRUNCATE/i);
  assert.match(all, /UNIQUE KEY uq_gtmetrix_reports_gt \(user_id, gt_report_id\)/);
  assert.match(all, /UNIQUE KEY uq_gtmetrix_tests_gt \(user_id, gt_test_id\)/);
  assert.match(all, /UNIQUE KEY uq_gtmetrix_reco \(report_row_id, audit_id\)/);
  assert.match(all, /UNIQUE KEY uq_gtmetrix_waterfall \(report_row_id, seq\)/);
  assert.match(all, /UNIQUE KEY uq_gtmetrix_raw \(report_row_id, kind\)/);
  for (const stmt of GTMETRIX_STATEMENTS) {
    for (const line of stmt.split('\n')) {
      if (/\b(VARCHAR|CHAR|TEXT)\b/.test(line) && !/CHARSET/.test(line)) assert.match(line, /COLLATE utf8mb4_general_ci/, line);
    }
  }
});

test('toSqlDate accepts ISO strings, epoch seconds and epoch milliseconds; junk becomes null', () => {
  const iso = toSqlDate('2025-01-02T03:04:05Z');
  assert.match(iso, /^2025-01-02/);
  assert.equal(toSqlDate(1735787045), toSqlDate(1735787045000));
  assert.equal(toSqlDate(null), null);
  assert.equal(toSqlDate('not a date'), null);
});

// ------------------------------------------------------------------ recovery from an interrupted submission

// A tiny in-memory gtmetrix_tests table: applies `UPDATE gtmetrix_tests SET a = ?, b = ? WHERE id = ?`.
function testsDb(initial, { settings } = {}) {
  const row = { id: 4, user_id: 7, project_id: 'p1', url: 'https://example.com/', gt_test_id: null, state: 'pending', report_id: null, error: null, attempts: 0, last_polled_at: null, ...initial };
  const calls = { updates: [], queries: [] };
  return {
    row, calls,
    query: async () => [],
    queryOne: async (sql, params) => {
      calls.queries.push({ sql, params });
      if (/FROM gtmetrix_tests WHERE id = \?/.test(sql)) return { ...row };
      if (/FROM gtmetrix_settings/.test(sql)) return settings || null;
      return null;
    },
    insert: async () => ({ insertId: 99 }),
    update: async (sql, params) => {
      calls.updates.push({ sql, params });
      const m = sql.match(/UPDATE gtmetrix_tests SET (.*) WHERE id = \?/);
      if (m) m[1].split(', ').filter((p) => p.includes('= ?')).forEach((part, i) => { row[part.split(' = ')[0]] = params[i] instanceof Date ? params[i].toISOString() : params[i]; });
      return {};
    },
  };
}
// DATETIME columns hold UTC wall-clock text; the app's isoFromSql reads them as UTC, so the fixture uses that same form.
const agoSql = (ms) => new Date(Date.now() - ms).toISOString().slice(0, 19).replace('T', ' ');

test('a test that never reached GTmetrix (server restarted mid-submit) is closed with a clear message and NO GTmetrix call', async () => {
  const db = testsDb({ created_at: agoSql(5 * 60 * 1000) });
  let calls = 0;
  const out = await service.advanceTest({ db, env: ENV, userId: 7, testRowId: 4, force: true, fetchImpl: async () => { calls += 1; return res(200, {}); } });
  assert.equal(calls, 0, 'nothing is sent to GTmetrix, so no credit can be spent twice');
  assert.equal(db.row.state, 'failed');
  assert.match(db.row.error, /interrupted before GTmetrix accepted it/);
  assert.match(db.row.error, /No credits were used/);
  assert.equal(out.state, 'failed');
  // and polling it again is a no-op (terminal)
  const again = await service.advanceTest({ db, env: ENV, userId: 7, testRowId: 4, force: true, fetchImpl: async () => { calls += 1; return res(200, {}); } });
  assert.equal(again.state, 'failed');
  assert.equal(calls, 0);
});

test('a submission still inside the grace period is left alone (it may be mid-flight)', async () => {
  const db = testsDb({ created_at: agoSql(10 * 1000) });
  const out = await service.advanceTest({ db, env: ENV, userId: 7, testRowId: 4, force: true, fetchImpl: async () => { throw new Error('must not call GTmetrix'); } });
  assert.equal(out.state, 'pending');
  assert.equal(db.calls.updates.length, 0);
});

test('findInflightTest no longer reuses an orphaned pending row, but still reuses a real running test', async () => {
  const { findInflightTest, SUBMIT_GRACE_MS } = await import('../functions/_lib/gtmetrix-store.js');
  const db = testsDb({});
  await findInflightTest(db, { userId: 7, projectId: 'p1', url: 'https://example.com/' });
  const q = db.calls.queries.find((c) => /state IN/.test(c.sql));
  assert.match(q.sql, /\(gt_test_id IS NOT NULL OR created_at >= \?\)/);
  assert.equal(q.params.length, 8); // user, project, hash, 3 states, window, submit grace
  assert.equal(SUBMIT_GRACE_MS, 60000);
});

test('a test that GTmetrix still reports as running after 30 minutes is closed; a young one keeps waiting', async () => {
  const enc = await encryptWithKey(ENV, 'GTMETRIX_ENCRYPTION_KEY', KEY, 'GTmetrix API key');
  const settings = { user_id: 7, api_key_enc: enc, status: 'connected' };
  const started = async () => res(200, { data: { attributes: { state: 'started' } } }, { 'retry-after': '3' });

  const old = testsDb({ gt_test_id: 'tstOld', state: 'started', created_at: agoSql(45 * 60 * 1000) }, { settings });
  const out = await service.advanceTest({ db: old, env: ENV, userId: 7, testRowId: 4, force: true, fetchImpl: started });
  assert.equal(old.row.state, 'failed');
  assert.match(old.row.error, /within 30 minutes/);
  assert.equal(out.state, 'failed');

  const young = testsDb({ gt_test_id: 'tstNew', state: 'queued', created_at: agoSql(60 * 1000) }, { settings });
  const still = await service.advanceTest({ db: young, env: ENV, userId: 7, testRowId: 4, force: true, fetchImpl: started });
  assert.equal(young.row.state, 'started');
  assert.equal(still.state, 'started');
});

// ------------------------------------------------------------------ security observations (from the HAR)

import { normalizeSecurity, securityRecommendations } from '../functions/_lib/gtmetrix-security.js';

const entry = (url, { status = 200, mime = 'text/html', headers = {}, type = 'document', version = 'HTTP/2.0' } = {}) => ({
  startedDateTime: '2025-01-01T00:00:00.000Z', time: 100, _resourceType: type,
  request: { method: 'GET', url },
  response: { status, httpVersion: version, content: { mimeType: mime, size: 1000 }, headers: Object.entries(headers).flatMap(([name, v]) => (Array.isArray(v) ? v : [v]).map((value) => ({ name, value }))) },
});
const har = (...entries) => ({ log: { entries } });
const byId = (sec) => Object.fromEntries(sec.checks.map((c) => [c.id, c]));
const HARDENED = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains', 'Content-Security-Policy': "default-src 'self'; frame-ancestors 'self'",
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'Permissions-Policy': 'camera=()',
  'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Resource-Policy': 'same-site', Server: 'cloudflare',
};

test('security: a hardened HTTPS page passes every check and recommends nothing', () => {
  const s = normalizeSecurity(har(entry('https://example.com/', { headers: HARDENED }), entry('https://example.com/a.js', { mime: 'text/javascript', type: 'script' })));
  const c = byId(s);
  for (const id of ['https', 'mixed-content', 'hsts', 'csp', 'nosniff', 'clickjacking', 'referrer-policy', 'disclosure']) assert.equal(c[id].status, 'pass', id);
  assert.equal(c['optional-headers'].status, 'info');
  assert.equal(s.counts.fail + s.counts.warn, 0);
  assert.deepEqual(securityRecommendations(s), []);
  assert.equal(s.source, 'har');
  assert.match(s.note, /not a vulnerability, certificate or malware scan/);
});

test('security: missing headers are warnings with a fix, not failures; each is named', () => {
  const s = normalizeSecurity(har(entry('https://example.com/', { headers: { Server: 'cloudflare', 'X-Content-Type-Options': 'nosniff' } })));
  const c = byId(s);
  assert.equal(c.https.status, 'pass');
  for (const id of ['hsts', 'csp', 'clickjacking', 'referrer-policy']) { assert.equal(c[id].status, 'warn', id); assert.ok(c[id].fix, id + ' has a fix'); }
  assert.equal(c.nosniff.status, 'pass');
  const recs = securityRecommendations(s);
  assert.deepEqual(recs.map((r) => r.auditId).sort(), ['security-clickjacking', 'security-csp', 'security-hsts', 'security-referrer-policy']);
  assert.ok(recs.every((r) => r.category === 'security' && r.severity === 'medium'));
  assert.match(recs.find((r) => r.auditId === 'security-hsts').description, /How to fix: Send Strict-Transport-Security/);
});

test('security: plain HTTP page and mixed content are failures (high); the list of insecure URLs is kept and capped', () => {
  const http = normalizeSecurity(har(entry('http://example.com/', { headers: HARDENED })));
  assert.equal(byId(http).https.status, 'fail');
  assert.equal(byId(http)['mixed-content'].status, 'info');
  assert.equal(byId(http).hsts.status, 'info');

  const many = Array.from({ length: 14 }, (_, i) => entry(`http://cdn.example.com/${i}.png`, { mime: 'image/png', type: 'image' }));
  const mixed = normalizeSecurity(har(entry('https://example.com/', { headers: HARDENED }), ...many));
  const m = byId(mixed)['mixed-content'];
  assert.equal(m.status, 'fail');
  assert.equal(m.evidence.total, 14);
  assert.equal(m.evidence.urls.length, 10);
  const rec = securityRecommendations(mixed).find((r) => r.auditId === 'security-mixed-content');
  assert.equal(rec.severity, 'high');
  assert.equal(rec.resourceUrl, 'http://cdn.example.com/0.png');
});

test('security: redirect to HTTPS is recognised and the main document is the first successful HTML entry', () => {
  const s = normalizeSecurity(har(entry('http://example.com/', { status: 301, mime: 'text/html', headers: { Location: 'https://example.com/' } }), entry('https://example.com/', { headers: HARDENED })));
  assert.equal(byId(s).https.status, 'pass');
  assert.match(byId(s).https.detail, /redirected to HTTPS/);
  assert.equal(s.pageUrl, 'https://example.com/');
});

test('security: weak HSTS / CSP / referrer policy and software version disclosure are flagged', () => {
  const s = normalizeSecurity(har(entry('https://example.com/', { headers: {
    'Strict-Transport-Security': 'max-age=300', 'Content-Security-Policy': "script-src 'self' 'unsafe-inline'", 'X-Content-Type-Options': 'sniff', 'Referrer-Policy': 'unsafe-url', Server: 'Apache/2.4.41 (Ubuntu)', 'X-Powered-By': 'PHP/8.1',
  } })));
  const c = byId(s);
  assert.equal(c.hsts.status, 'warn'); assert.match(c.hsts.detail, /short \(300 s\)/);
  assert.equal(c.csp.status, 'warn'); assert.match(c.csp.detail, /unsafe-inline/);
  assert.equal(c.nosniff.status, 'warn');
  assert.equal(c['referrer-policy'].status, 'warn');
  assert.equal(c.disclosure.status, 'warn');
  assert.equal(c.disclosure.evidence.server, 'Apache/2.4.41 (Ubuntu)');
  assert.equal(byId(normalizeSecurity(har(entry('https://example.com/', { headers: { Server: 'nginx' } }))))['disclosure'].status, 'pass', 'a server name without a version is fine');
});

test('security: cookies without Secure on an HTTPS page are flagged; header values are not invented', () => {
  const s = normalizeSecurity(har(
    entry('https://example.com/', { headers: { ...HARDENED, 'Set-Cookie': ['sid=abc; Path=/; HttpOnly; Secure; SameSite=Lax', 'tracker=1; Path=/'] } }),
    entry('https://example.com/p.gif', { mime: 'image/gif', type: 'image', headers: { 'Set-Cookie': 'pref=2; Path=/' } })));
  const ck = byId(s).cookies;
  assert.equal(ck.status, 'warn');
  assert.deepEqual([...ck.evidence.cookies].sort(), ['pref', 'tracker']);
  assert.equal(ck.evidence.total, 3);
  assert.equal(s.cookies.find((c) => c.name === 'sid').secure, true);
  assert.equal(s.headers.find((h) => h.name === 'content-security-policy').value, "default-src 'self'; frame-ancestors 'self'");
  assert.equal(s.headers.find((h) => h.name === 'x-powered-by').value, null);
  assert.equal(byId(normalizeSecurity(har(entry('https://example.com/', { headers: HARDENED }))))['cookies'].status, 'info');
});

test('security: third-party hosts are context only; no HAR or empty HAR means no analysis (never a fabricated pass)', () => {
  const s = normalizeSecurity(har(entry('https://www.example.com/', { headers: HARDENED }), entry('https://cdn.example.com/a.js', { type: 'script', mime: 'text/javascript' }), entry('https://analytics.other.net/t.js', { type: 'script', mime: 'text/javascript' })));
  assert.deepEqual(s.thirdPartyHosts, ['analytics.other.net']);
  assert.equal(byId(s)['third-parties'].status, 'info');
  assert.equal(normalizeSecurity(null), null);
  assert.equal(normalizeSecurity({ log: { entries: [] } }), null);
  assert.deepEqual(securityRecommendations(null), []);
  const none = normalizeReport({ report: REPORT, resourceSummary: null, lighthouse: LIGHTHOUSE, har: null });
  assert.equal(none.summary.security, null);
  assert.match(none.notes.security, /needs the HAR/);
});

test('normalizeReport stores the security analysis in the summary and merges its findings into the recommendations, worst first', () => {
  const r = normalizeReport({ report: REPORT, resourceSummary: null, lighthouse: LIGHTHOUSE, har: har(entry('https://example.com/', { headers: {} }), entry('http://old.example.com/x.png', { mime: 'image/png', type: 'image' })) });
  assert.equal(r.summary.security.counts.fail, 1);
  assert.ok(r.recommendations.some((x) => x.auditId === 'security-mixed-content'));
  const rank = { high: 0, medium: 1, low: 2, info: 3 };
  const order = r.recommendations.map((x) => x.severity);
  assert.deepEqual(order, [...order].sort((a, b) => rank[a] - rank[b]));
  assert.ok(r.recommendations.some((x) => x.auditId === 'uses-optimized-images'), 'Lighthouse findings are kept');
});

test('buildInsights: security findings appear (high when something failed), with the not-a-scan caveat; clean reports add nothing', () => {
  const { summary } = normalizeSummary(REPORT);
  const bad = normalizeSecurity({ log: { entries: [
    { request: { url: 'https://example.com/' }, response: { status: 200, headers: [], content: { mimeType: 'text/html' } }, _resourceType: 'document' },
    { request: { url: 'http://old.example.com/x.png' }, response: { status: 200, headers: [], content: { mimeType: 'image/png' } }, _resourceType: 'image' },
  ] } });
  const insights = service.buildInsights({ report: { summary: { ...summary, security: bad }, resources: null }, recommendations: [] });
  const sec = insights.find((i) => i.id === 'security');
  assert.equal(sec.severity, 'high');
  assert.match(sec.title, /security checks need attention/);
  assert.match(sec.detail, /Page served over HTTPS|No insecure requests on the page|Content Security Policy/);
  assert.match(sec.detail, /not a security scan/);
  assert.ok(sec.evidence.some((e) => e.check === 'mixed-content' && e.status === 'fail'));

  const clean = normalizeSecurity({ log: { entries: [{ request: { url: 'https://example.com/' }, response: { status: 200, content: { mimeType: 'text/html' }, headers: [
    { name: 'Strict-Transport-Security', value: 'max-age=31536000' }, { name: 'Content-Security-Policy', value: "default-src 'self'; frame-ancestors 'self'" },
    { name: 'X-Content-Type-Options', value: 'nosniff' }, { name: 'Referrer-Policy', value: 'no-referrer' }, { name: 'Server', value: 'cloudflare' }] }, _resourceType: 'document' }] } });
  assert.equal(service.buildInsights({ report: { summary: { ...summary, security: clean }, resources: null }, recommendations: [] }).some((i) => i.id === 'security'), false);
  assert.equal(service.buildInsights({ report: { summary: { ...summary, security: null }, resources: null }, recommendations: [] }).some((i) => i.id === 'security'), false);
});
