// GTmetrix integration service: key handling, test lifecycle, report ingestion, comparison and insights.
// Everything takes `{ db, env, fetchImpl }` so tests run without MySQL or the network.

import { encryptWithKey, decryptWithKey, secretKeyConfigured } from './secret-crypto.js';
import { assertProjectAccess } from './studio-access.js';
import { parsePublicHttpUrl } from './url-security.js';
import { defaultDb } from './studio-store.js';
import {
  GtmetrixError, getAccountStatus, startTest, getTest, getReport, getJsonResource, listLocations, listBrowsers,
} from './gtmetrix-client.js';
import { normalizeReport, METRICS } from './gtmetrix-normalize.js';
import * as store from './gtmetrix-store.js';

const KEY_NAME = 'GTMETRIX_ENCRYPTION_KEY';
const FALLBACK_KEY_NAME = 'GBP_TOKEN_ENCRYPTION_KEY'; // already present on production; avoids a new secret to provision
const LABEL = 'GTmetrix API key';
const TERMINAL = new Set(['completed', 'error', 'failed']);
const POLL_MIN_GAP_MS = 2500;
const BACKGROUND_MAX_MS = 12 * 60 * 1000;
const MAX_TEST_AGE_MS = 30 * 60 * 1000; // GTmetrix tests take about a minute; past this we stop waiting

export class GtmetrixServiceError extends Error {
  constructor(message, status = 400, code = 'bad_request', extra = {}) {
    super(message);
    this.name = 'GtmetrixServiceError';
    this.status = status;
    this.code = code;
    Object.assign(this, extra);
  }
}

/** Maps a client failure to a user-facing service error (no stack traces, no key material). */
export function friendly(error) {
  if (error instanceof GtmetrixServiceError) return error;
  if (error instanceof GtmetrixError) {
    const map = {
      invalid_key: [400, 'invalid_key', 'GTmetrix rejected this API key. Check it and try again.'],
      no_credits: [402, 'no_credits', 'Your GTmetrix account has no API credits left. Credits refill daily on your plan.'],
      forbidden: [403, 'forbidden', error.message],
      not_found: [404, 'not_found', 'GTmetrix could not find that test or report (reports expire after their retention period).'],
      concurrent_limit: [429, 'concurrent_limit', error.message],
      rate_limited: [429, 'rate_limited', error.message],
      timeout: [504, 'timeout', 'GTmetrix did not respond in time. Try again.'],
      too_large: [502, 'too_large', error.message],
      upstream: [502, 'upstream', error.message],
      bad_request: [400, 'bad_request', error.message],
    };
    const [status, code, message] = map[error.kind] || [502, 'upstream', 'GTmetrix request failed.'];
    return new GtmetrixServiceError(message, status, code, error.retryAfterMs ? { retryAfterMs: error.retryAfterMs } : {});
  }
  return error;
}

// ------------------------------------------------------------------ credentials at rest

export const encryptionConfigured = (env) => secretKeyConfigured(env, KEY_NAME) || secretKeyConfigured(env, FALLBACK_KEY_NAME);
const keyName = (env) => (secretKeyConfigured(env, KEY_NAME) ? KEY_NAME : secretKeyConfigured(env, FALLBACK_KEY_NAME) ? FALLBACK_KEY_NAME : null);

async function encryptKey(env, apiKey) {
  const name = keyName(env);
  if (!name) throw new GtmetrixServiceError('Encryption is not configured on the server, so the API key cannot be stored safely.', 503, 'encryption_not_configured');
  return encryptWithKey(env, name, apiKey, LABEL);
}

async function loadApiKey(db, env, userId) {
  const row = await store.getSettingsRow(db, userId);
  if (!row) throw new GtmetrixServiceError('Connect your GTmetrix API key first.', 409, 'not_connected');
  const name = keyName(env);
  if (!name) throw new GtmetrixServiceError('Encryption is not configured on the server.', 503, 'encryption_not_configured');
  try {
    return await decryptWithKey(env, name, row.api_key_enc, LABEL);
  } catch {
    throw new GtmetrixServiceError('The saved GTmetrix key could not be read (the encryption key changed). Save the API key again.', 409, 'credentials_unreadable');
  }
}

export function validateApiKeyFormat(value) {
  const key = String(value || '').trim();
  if (!key) return 'Enter your GTmetrix API key.';
  if (/\s/.test(key)) return 'The API key must not contain spaces or line breaks.';
  if (key.length < 8 || key.length > 200) return 'That does not look like a GTmetrix API key.';
  return '';
}

// ------------------------------------------------------------------ settings

export async function getSettings({ db = defaultDb, env, userId }) {
  return { ...store.presentSettings(await store.getSettingsRow(db, userId)), encryptionConfigured: encryptionConfigured(env) };
}

/** Verifies the key against GET /status BEFORE saving it, then stores it encrypted. The key is never returned. */
export async function saveApiKey({ db = defaultDb, env, userId, apiKey, fetchImpl }) {
  const problem = validateApiKeyFormat(apiKey);
  if (problem) throw new GtmetrixServiceError(problem, 400, 'invalid_key');
  const key = String(apiKey).trim();
  let account;
  try {
    account = await getAccountStatus(key, { fetchImpl });
  } catch (error) {
    throw friendly(error);
  }
  await store.upsertSettings(db, userId, { apiKeyEnc: await encryptKey(env, key), status: 'connected', account });
  return getSettings({ db, env, userId });
}

export async function testConnection({ db = defaultDb, env, userId, fetchImpl }) {
  const apiKey = await loadApiKey(db, env, userId);
  try {
    const account = await getAccountStatus(apiKey, { fetchImpl });
    await store.markSettings(db, userId, { status: 'connected', account, success: true });
  } catch (error) {
    const e = friendly(error);
    await store.markSettings(db, userId, { status: e.code === 'invalid_key' ? 'invalid' : 'error', lastError: String(e.message).slice(0, 400) });
    throw e;
  }
  return getSettings({ db, env, userId });
}

export async function disconnect({ db = defaultDb, env, userId }) {
  await store.deleteSettings(db, userId); // saved reports are kept: they are the user's history
  return getSettings({ db, env, userId });
}

export async function getOptions({ db = defaultDb, env, userId, fetchImpl }) {
  const apiKey = await loadApiKey(db, env, userId);
  try {
    const [locations, browsers] = await Promise.all([listLocations(apiKey, { fetchImpl }), listBrowsers(apiKey, { fetchImpl })]);
    return { locations: locations.filter((l) => l.accessible), browsers };
  } catch (error) {
    throw friendly(error);
  }
}

// ------------------------------------------------------------------ test lifecycle

async function projectUrl(db, userId, projectId) {
  const row = await db.queryOne('SELECT domain, full_url FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1', [userId, projectId]);
  const raw = String(row?.full_url || '').trim() || (row?.domain ? `https://${String(row.domain).trim()}` : '');
  return raw;
}

/**
 * Submits a test unless one for the same page is already running (duplicate prevention: opening the dashboard or double
 * clicking never spends a second credit). The saved test row is created first so a crash leaves a visible record.
 */
export async function startAnalysis({ db = defaultDb, env, userId, projectId, url, location, browser, fetchImpl, background = true }) {
  await assertProjectAccess(db, userId, projectId);
  const apiKey = await loadApiKey(db, env, userId);
  let target;
  try {
    target = parsePublicHttpUrl(url || (await projectUrl(db, userId, projectId)), 'website URL').toString();
  } catch (error) {
    throw new GtmetrixServiceError(String(error?.message || 'Enter a valid public http(s) website URL.'), 400, 'invalid_url');
  }

  const existing = await store.findInflightTest(db, { userId, projectId, url: target });
  if (existing) return { test: store.presentTest(existing), reused: true };

  const testRowId = await store.insertTest(db, { userId, projectId, url: target, location, browser });
  try {
    const started = await startTest(apiKey, { url: target, location, browser }, { fetchImpl });
    await store.updateTest(db, testRowId, { gtTestId: started.testId, state: started.state || 'queued', creditsUsed: started.creditsUsed, startedAt: new Date() });
    await store.markSettings(db, userId, { status: 'connected', success: true });
  } catch (error) {
    const e = friendly(error);
    await store.updateTest(db, testRowId, { state: 'failed', error: String(e.message).slice(0, 900), finishedAt: new Date() });
    if (e.code === 'invalid_key') await store.markSettings(db, userId, { status: 'invalid', lastError: 'GTmetrix rejected the saved API key.' });
    throw e;
  }
  const test = store.presentTest(await store.getTestRow(db, userId, testRowId));
  if (background) scheduleBackgroundPoll({ db, env, userId, testRowId, fetchImpl });
  return { test, reused: false };
}

const polling = new Map(); // process-local: one background poller per test
const ingesting = new Set();

export function scheduleBackgroundPoll({ db, env, userId, testRowId, fetchImpl }) {
  if (polling.has(testRowId)) return;
  const deadline = Date.now() + BACKGROUND_MAX_MS;
  const tick = async () => {
    try {
      const result = await advanceTest({ db, env, userId, testRowId, fetchImpl, force: true });
      if (TERMINAL.has(result?.state) || Date.now() > deadline) { polling.delete(testRowId); return; }
      const wait = Math.max(3000, result?.retryAfterMs || 3000);
      const timer = setTimeout(tick, wait);
      timer.unref?.();
      polling.set(testRowId, timer);
    } catch {
      polling.delete(testRowId);
    }
  };
  const first = setTimeout(tick, 4000);
  first.unref?.();
  polling.set(testRowId, first);
}

/**
 * Moves one test forward: asks GTmetrix for its state (at most every few seconds) and, when it finished, stores the report.
 * Called by the dashboard's polling, by the server-side background poller, and on page load for tests still in flight.
 */
export async function advanceTest({ db = defaultDb, env, userId, testRowId, fetchImpl, force = false }) {
  const row = await store.getTestRow(db, userId, testRowId);
  if (!row) throw new GtmetrixServiceError('Test not found.', 404, 'not_found');
  const test = store.presentTest(row);

  if (row.state === 'completed' && row.report_id) {
    const report = await store.findReportByGtId(db, userId, row.report_id);
    if (report?.ingest_status === 'complete') return { ...test, reportRowId: Number(report.id) };
  } else if (TERMINAL.has(row.state)) {
    return test;
  }
  if (!row.gt_test_id) {
    // Never accepted by GTmetrix. Within the grace period the submission may still be in flight; after it, the request was
    // lost (server restart / crash). We cannot know whether GTmetrix received it, so we do NOT resubmit automatically (that
    // could spend a second credit): the test is closed with a clear message and the user can run it again.
    if (Date.now() - (Date.parse(test.createdAt) || Date.now()) > store.SUBMIT_GRACE_MS) {
      await store.updateTest(db, testRowId, { state: 'failed', error: 'The test request was interrupted before GTmetrix accepted it (the server restarted). No credits were used. Run the test again.', finishedAt: new Date() });
      return store.presentTest(await store.getTestRow(db, userId, testRowId));
    }
    return test;
  }

  const last = row.last_polled_at ? new Date(row.last_polled_at).getTime() : 0;
  if (!force && Date.now() - last < POLL_MIN_GAP_MS) return test;

  const apiKey = await loadApiKey(db, env, userId);
  let remote;
  if (row.state === 'completed' && row.report_id) {
    remote = { state: 'completed', reportId: row.report_id };
  } else {
    try {
      remote = await getTest(apiKey, row.gt_test_id, { fetchImpl });
    } catch (error) {
      const e = friendly(error);
      await store.updateTest(db, testRowId, { lastPolledAt: new Date(), bumpAttempts: true });
      if (e.retryable !== false && ['rate_limited', 'timeout', 'upstream'].includes(e.code)) return { ...test, warning: e.message, retryAfterMs: e.retryAfterMs };
      if (e.code === 'not_found' || e.code === 'invalid_key') {
        await store.updateTest(db, testRowId, { state: 'failed', error: String(e.message).slice(0, 900), finishedAt: new Date() });
      }
      throw e;
    }
  }

  if (remote.state === 'error') {
    await store.updateTest(db, testRowId, { state: 'error', error: remote.error || 'GTmetrix could not analyse this page.', finishedAt: new Date(), lastPolledAt: new Date() });
    return store.presentTest(await store.getTestRow(db, userId, testRowId));
  }
  if (remote.state !== 'completed') {
    if (Date.now() - (Date.parse(test.createdAt) || Date.now()) > MAX_TEST_AGE_MS) {
      await store.updateTest(db, testRowId, { state: 'failed', error: 'GTmetrix did not finish this test within 30 minutes. Run the test again.', finishedAt: new Date(), lastPolledAt: new Date() });
      return store.presentTest(await store.getTestRow(db, userId, testRowId));
    }
    await store.updateTest(db, testRowId, { state: remote.state, lastPolledAt: new Date() });
    return { ...store.presentTest(await store.getTestRow(db, userId, testRowId)), retryAfterMs: remote.retryAfterMs };
  }

  await store.updateTest(db, testRowId, { state: 'completed', reportId: remote.reportId, lastPolledAt: new Date() });
  if (ingesting.has(testRowId)) return store.presentTest(await store.getTestRow(db, userId, testRowId));
  ingesting.add(testRowId);
  try {
    const reportRowId = await ingestReport({ db, env, userId, apiKey, test: await store.getTestRow(db, userId, testRowId), fetchImpl });
    await store.updateTest(db, testRowId, { finishedAt: new Date() });
    return { ...store.presentTest(await store.getTestRow(db, userId, testRowId)), reportRowId };
  } finally {
    ingesting.delete(testRowId);
  }
}

/** Fetches the report and its resources, keeps every raw response, and stores the normalised rows. A missing resource never fails the report. */
export async function ingestReport({ db, userId, apiKey, test, fetchImpl }) {
  const report = await getReport(apiKey, test.report_id, { fetchImpl });
  const notes = {};
  const grab = async (name, link) => {
    if (!link) { notes[name] = 'GTmetrix provided no link for this resource'; return null; }
    try { return await getJsonResource(apiKey, link, { fetchImpl }); } catch (error) { notes[name] = String(friendly(error).message).slice(0, 200); return null; }
  };
  const [lighthouse, har, resourceSummary] = await Promise.all([
    grab('lighthouse', report.links?.lighthouse),
    grab('har', report.links?.har),
    // GTmetrix lists the exact link in the report (it ends in .json); guessing the path without it returns HTTP 400.
    grab('resourceSummary', report.links?.resource_summary || `reports/${encodeURIComponent(report.id)}/resources/resource-summary.json`),
  ]);
  const normalized = normalizeReport({ report, resourceSummary, lighthouse, har });
  Object.assign(normalized.notes, { fetch: notes });
  return store.saveReport(db, {
    userId, projectId: test.project_id, testRowId: Number(test.id), gtReportId: report.id, url: test.url, normalized,
    raw: { report: { attributes: report.attributes, links: report.links }, lighthouse, har, resource_summary: resourceSummary },
  });
}

/** On dashboard load: move any test still in flight for this project forward (it may have finished while the tab was closed). */
export async function reconcile({ db = defaultDb, env, userId, projectId, fetchImpl }) {
  const tests = (await store.listTests(db, userId, projectId, 10)).filter((t) => !TERMINAL.has(t.state) || (t.state === 'completed' && t.report_id));
  const out = [];
  for (const t of tests.slice(0, 3)) {
    try { out.push(await advanceTest({ db, env, userId, testRowId: Number(t.id), fetchImpl })); } catch { /* reported on the next poll */ }
  }
  return out;
}

// ------------------------------------------------------------------ reads

export async function getDashboard({ db = defaultDb, env, userId, projectId }) {
  await assertProjectAccess(db, userId, projectId);
  const settings = await getSettings({ db, env, userId });
  const reports = await store.listReports(db, userId, projectId, 50);
  const tests = (await store.listTests(db, userId, projectId, 10)).map(store.presentTest);
  const latestRow = reports[0] || null;
  const latest = store.presentReport(latestRow);
  let recommendations = [];
  if (latestRow) recommendations = await store.listRecommendations(db, Number(latestRow.id));
  const history = reports.map((r) => {
    const p = store.presentReport(r);
    return { id: p.id, url: p.url, date: p.reportCreated || p.createdAt, grade: p.grade, gtmetrixScore: p.gtmetrixScore, performanceScore: p.performanceScore, structureScore: p.structureScore, ...p.metrics };
  });
  return {
    settings, latest, history, tests,
    inFlight: tests.find((t) => !TERMINAL.has(t.state)) || null,
    recommendations,
    insights: latest ? buildInsights({ report: latest, recommendations, waterfall: null, previous: history[1] ? store.presentReport(reports[1]) : null }) : [],
  };
}

export async function getReportDetail({ db = defaultDb, userId, reportId, recFilters, waterfallOpts }) {
  const row = await store.getReportRow(db, userId, reportId);
  if (!row) throw new GtmetrixServiceError('Report not found.', 404, 'not_found');
  const id = Number(row.id);
  const [recommendations, waterfall, rawKinds] = await Promise.all([
    store.listRecommendations(db, id, recFilters), store.listWaterfall(db, id, waterfallOpts), store.hasRawKinds(db, id),
  ]);
  return { report: store.presentReport(row), recommendations, waterfall, rawKinds };
}

export async function getRawReport({ db = defaultDb, userId, reportId, kind }) {
  if (!['report', 'lighthouse', 'har', 'resource_summary'].includes(kind)) throw new GtmetrixServiceError('Unknown raw resource.', 400, 'bad_request');
  const row = await store.getReportRow(db, userId, reportId);
  if (!row) throw new GtmetrixServiceError('Report not found.', 404, 'not_found');
  const raw = await store.getRaw(db, Number(row.id), kind);
  if (raw === null) throw new GtmetrixServiceError('That raw resource was not stored for this report.', 404, 'not_found');
  return raw;
}

// ------------------------------------------------------------------ comparison and insights

const LOWER_IS_BETTER = new Set(['lcp', 'fcp', 'tbt', 'cls', 'speedIndex', 'tti', 'ttfb', 'onload', 'fullyLoaded', 'pageBytes', 'pageRequests', 'htmlBytes']);

export function compareReports(a, b) {
  const rows = [];
  const add = (key, label, unit, before, after) => {
    const delta = before === null || after === null ? null : after - before;
    let verdict = null;
    if (delta !== null) verdict = delta === 0 ? 'same' : (LOWER_IS_BETTER.has(key) ? delta < 0 : delta > 0) ? 'better' : 'worse';
    rows.push({ key, label, unit, before, after, delta, percent: delta !== null && before ? Math.round((delta / Math.abs(before)) * 1000) / 10 : null, verdict });
  };
  add('gtmetrixScore', 'GTmetrix score', 'score', a.gtmetrixScore, b.gtmetrixScore);
  add('performanceScore', 'Performance score', 'score', a.performanceScore, b.performanceScore);
  add('structureScore', 'Structure score', 'score', a.structureScore, b.structureScore);
  for (const m of METRICS) add(m.key, m.label, m.unit, a.metrics?.[m.key] ?? null, b.metrics?.[m.key] ?? null);
  return { before: { id: a.id, date: a.reportCreated || a.createdAt, grade: a.grade }, after: { id: b.id, date: b.reportCreated || b.createdAt, grade: b.grade }, rows };
}

export async function compare({ db = defaultDb, userId, beforeId, afterId }) {
  const [a, b] = await Promise.all([store.getReportRow(db, userId, beforeId), store.getReportRow(db, userId, afterId)]);
  if (!a || !b) throw new GtmetrixServiceError('Report not found.', 404, 'not_found');
  return compareReports(store.presentReport(a), store.presentReport(b));
}

/**
 * Findings derived ONLY from stored report data. Each one carries the evidence it came from; nothing is asserted that the
 * data does not show, and nothing promises ranking gains.
 */
export function buildInsights({ report, recommendations = [], waterfall = null, previous = null }) {
  const out = [];
  const summary = report.summary?.metrics || {};
  const poor = METRICS.filter((m) => summary[m.key]?.status === 'poor');
  if (poor.length) {
    out.push({
      id: 'poor-metrics', severity: 'high', title: `${poor.length} metric${poor.length > 1 ? 's are' : ' is'} in the "poor" range`,
      detail: poor.map((m) => `${m.short} ${summary[m.key].value}${m.unit === 'ms' ? ' ms' : ''}`).join(', ') + '. Bands are Google\'s published thresholds.',
      evidence: poor.map((m) => ({ metric: m.key, value: summary[m.key].value })),
    });
  }
  const sec = report.summary?.security;
  const secBad = (sec?.checks || []).filter((c) => c.status === 'fail' || c.status === 'warn');
  if (secBad.length) {
    out.push({
      id: 'security', severity: secBad.some((c) => c.status === 'fail') ? 'high' : 'medium',
      title: `${secBad.length} security check${secBad.length > 1 ? 's need' : ' needs'} attention`,
      detail: `${secBad.map((c) => c.label).join(', ')}. Observed from the headers and requests recorded in this test; this is not a security scan.`,
      evidence: secBad.map((c) => ({ check: c.id, status: c.status })),
    });
  }
  const top = recommendations.filter((r) => r.severity !== 'info').slice(0, 3);
  if (top.length) {
    out.push({
      id: 'top-recommendations', severity: top[0].severity, title: 'Highest-impact audits to look at first',
      detail: top.map((r) => `${r.title}${r.displayValue ? ` (${r.displayValue})` : ''}`).join(' · '),
      evidence: top.map((r) => ({ auditId: r.auditId, savingsMs: r.savingsMs, savingsBytes: r.savingsBytes, resourceUrl: r.resourceUrl })),
    });
  }
  const rows = report.resources?.rows || [];
  const biggest = [...rows].sort((x, y) => (y.transferred || 0) - (x.transferred || 0))[0];
  const total = rows.reduce((n, r) => n + (r.transferred || 0), 0);
  if (biggest && total > 0 && biggest.transferred / total >= 0.4) {
    out.push({
      id: 'dominant-resource', severity: 'medium', title: `${biggest.label} make up most of the page weight`,
      detail: `${Math.round((biggest.transferred / total) * 100)}% of the transferred bytes (${biggest.count ?? '?'} requests) are ${biggest.label.toLowerCase()}.`,
      evidence: [{ type: biggest.type, transferred: biggest.transferred, total }],
    });
  }
  if (waterfall?.length) {
    const slow = [...waterfall].filter((w) => w.durationMs !== null).sort((x, y) => y.durationMs - x.durationMs).slice(0, 3);
    if (slow.length && slow[0].durationMs >= 1000) {
      out.push({ id: 'slow-requests', severity: 'medium', title: 'Slowest requests', detail: slow.map((w) => `${w.url.slice(0, 90)} (${Math.round(w.durationMs)} ms)`).join(' · '), evidence: slow.map((w) => ({ url: w.url, durationMs: w.durationMs })) });
    }
  }
  if (previous) {
    const cmp = compareReports(previous, report);
    const worse = cmp.rows.filter((r) => r.verdict === 'worse' && ['performanceScore', 'structureScore', 'lcp', 'tbt', 'cls', 'pageBytes'].includes(r.key));
    const better = cmp.rows.filter((r) => r.verdict === 'better' && ['performanceScore', 'structureScore', 'lcp', 'tbt', 'cls', 'pageBytes'].includes(r.key));
    if (worse.length || better.length) {
      out.push({
        id: 'vs-previous', severity: worse.length > better.length ? 'medium' : 'info', title: 'Compared with the previous test',
        detail: [better.length ? `Better: ${better.map((r) => r.label).join(', ')}.` : '', worse.length ? `Worse: ${worse.map((r) => r.label).join(', ')}.` : ''].filter(Boolean).join(' '),
        evidence: cmp.rows.filter((r) => r.verdict && r.verdict !== 'same').slice(0, 8).map((r) => ({ metric: r.key, before: r.before, after: r.after })),
      });
    }
  }
  return out;
}
