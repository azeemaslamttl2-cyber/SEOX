import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as core from '../functions/_lib/alerts-core.js';
import { handleAlertsRequest } from '../functions/api/alerts.js';
import { handleAlertsClientRequest } from '../functions/api/alerts-client.js';
import { configureMysqlConnection } from '../functions/_lib/mysql.js';
import { moduleForApiPath } from '../functions/_lib/acl-registry.js';

// ---------- pure ----------

test('sanitizeText scrubs secrets, tokens and emails', () => {
  const dirty = 'fail Bearer abcdefghijklmnop1234 key=sk-live-abcdefghijklmnopqrstu password: hunter2hunter2 mail bob@example.com AIzaSyA1234567890abcdefghijklmnop eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcdEFGH';
  const clean = core.sanitizeText(dirty);
  for (const leak of ['abcdefghijklmnop1234', 'sk-live', 'hunter2', 'bob@example.com', 'AIzaSy', 'eyJhbGci']) assert.ok(!clean.includes(leak), `leaked ${leak}`);
  assert.ok(core.sanitizeText('ab '.repeat(2000), 100).length === 100);
});

test('sanitizeContext drops sensitive keys and caps size', () => {
  const ctx = core.sanitizeContext({ provider: 'deepseek', token: 'abc', body: 'secret form', password: 'p', note: 'a@b.com' });
  assert.deepEqual(Object.keys(ctx).sort(), ['note', 'provider']);
  assert.equal(ctx.note, '[email]');
});

test('fingerprint is stable across volatile parts (ids, numbers, query strings)', () => {
  const a = core.fingerprintFor({ module: 'sync', errorClass: 'x', target: '/api/projects/123?token=1' });
  const b = core.fingerprintFor({ module: 'sync', errorClass: 'x', target: '/api/projects/456?token=2' });
  const c = core.fingerprintFor({ module: 'gbp', errorClass: 'x', target: '/api/projects/123' });
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test('validateConfig bounds values and rejects bad severities', () => {
  const v = core.validateConfig({ enabled: true, throttlePerHour: 99999, digestHours: 0, reminderHours: { critical: 2 } });
  assert.equal(v.enabled, true);
  assert.equal(v.throttlePerHour, 500);
  assert.equal(v.digestHours, 1);
  assert.equal(v.reminderHours.critical, 2);
  assert.equal(v.reminderHours.high, core.DEFAULT_CONFIG.reminderHours.high);
  assert.throws(() => core.validateConfig({ immediateMin: 'urgent' }), (e) => e.status === 400);
});

test('buildIssueEmail has the required fields, no secrets, and hides technical detail for security modules', () => {
  const issue = { public_id: 'ALR-00007', title: 'DB down', module_key: 'infra', severity: 'critical', status: 'New', first_seen_at: '2026-01-01 10:00:00', last_seen_at: '2026-01-01 10:05:00', occurrences: 3, url: '/api/x', summary: 'boom' };
  const events = [{ context: JSON.stringify({ stack: 'Error: boom\n at fn' }) }];
  const mail = core.buildIssueEmail(issue, events, 'immediate', { env: { APP_BASE_URL: 'https://app.test/' }, moduleName: 'Infra' });
  assert.match(mail.subject, /CRITICAL: DB down/);
  assert.equal(mail.ctaUrl, 'https://app.test/admin/alerts?issue=ALR-00007');
  const text = mail.lines.join('\n');
  for (const part of ['Section: Infra', 'Severity: CRITICAL', 'Detected: 2026-01-01T10:00:00', 'Affected page', 'Technical log']) assert.ok(text.includes(part), part);
  const sec = core.buildIssueEmail(issue, events, 'immediate', { securityClass: true }).lines.join('\n');
  assert.ok(!sec.includes('Technical log') && sec.includes('Security-related'));
});

test('registry: /api/alerts is guarded by admin.alerts, client endpoint is not module-gated', () => {
  assert.equal(moduleForApiPath('/api/alerts')?.key, 'admin.alerts');
  assert.equal(moduleForApiPath('/api/alerts-client'), null);
});

test('reportIssue is a silent no-op when alerts are disabled and never throws', async () => {
  core.__resetAlertsMemoForTests();
  const db = { query: async () => [], queryOne: async () => null, insert: async () => { throw new Error('must not write'); }, update: async () => { throw new Error('must not write'); } };
  const r = await core.reportIssue({ module: 'sync', title: 'x' }, { db: { ...db, queryOne: async () => null }, quiet: true });
  assert.ok(r.ok === false);
  const broken = await core.reportIssue({ title: 'y' }, { db: { query: async () => { throw new Error('db down'); } }, quiet: true });
  assert.equal(broken.ok, false);
});

// ---------- API authorization ----------

const call = (method, qs, body, deps) =>
  handleAlertsRequest({ request: new Request(`http://x/api/alerts${qs}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }), env: {} }, deps);

test('API: requires admin.alerts permissions; view vs edit vs manage are separate', async () => {
  const attempts = [];
  const mk = (perms) => ({
    requireUser: async () => ({ id: 7, admin: false }),
    acl: { resolveAccess: async () => ({ isSuper: false }), can: (_a, mod, action) => perms.includes(`${mod}:${action}`), recordAttempt: async (...x) => attempts.push(x), auditEvent: async () => {} },
    core: { overview: async () => ({ ok: 1 }), setStatus: async () => 'Resolved', saveConfig: async () => ({ before: {}, after: {} }), runTick: async () => ({}) },
  });
  assert.equal((await call('GET', '?view=overview', null, mk([]))).status, 403);
  assert.equal((await call('GET', '?view=overview', null, mk(['admin.alerts:view']))).status, 200);
  assert.equal((await call('POST', '', { action: 'status', id: 1, status: 'Resolved' }, mk(['admin.alerts:view']))).status, 403);
  assert.equal((await call('POST', '', { action: 'status', id: 1, status: 'Resolved' }, mk(['admin.alerts:edit']))).status, 200);
  assert.equal((await call('POST', '', { action: 'save-config', config: {} }, mk(['admin.alerts:edit']))).status, 403);
  assert.equal((await call('POST', '', { action: 'tick' }, mk(['admin.alerts:manage']))).status, 200);
  assert.ok(attempts.length >= 3);
});

test('client endpoint: always 204, rate-limited, forwards scrubbed data, never throws', async () => {
  const seen = [];
  const deps = { requireUser: async () => ({ id: 'u1' }), core: { sanitizeText: core.sanitizeText, reportIssue: async (r) => seen.push(r) } };
  const send = (body) => handleAlertsClientRequest({ request: new Request('http://x/api/alerts-client', { method: 'POST', body: JSON.stringify(body) }), env: {} }, deps);
  const r = await send({ kind: 'http', status: 502, endpoint: '/api/x', message: 'Bearer abcdefghijklmnop1234 failed' });
  assert.equal(r.status, 204);
  assert.equal(seen[0].module, 'frontend');
  assert.ok(!seen[0].message.includes('abcdefghijklmnop1234'));
  for (let i = 0; i < 20; i++) await send({ kind: 'js', message: `m${i}` });
  assert.ok(seen.length <= 12, 'rate limited');
  const bad = await handleAlertsClientRequest({ request: new Request('http://x/api/alerts-client', { method: 'POST', body: '{' }), env: {} }, { requireUser: async () => { throw new Error('401'); } });
  assert.equal(bad.status, 204);
});

// ---------- MySQL: dedup, notifications, lifecycle ----------

function loadEnv() {
  const env = {};
  for (const f of ['.env', '.env.local']) {
    try {
      for (const line of fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').split(/\r?\n/)) {
        const m = line.match(/^([A-Z_0-9]+)=(.*)$/);
        if (m) env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
      }
    } catch { /* none */ }
  }
  return env;
}
const env = loadEnv();
const dbOk = Boolean(env.MYSQL_HOST === '127.0.0.1' && env.MYSQL_DATABASE);

test('MySQL: dedup, notification queue, outbox, lifecycle, reminders', { skip: !dbOk }, async () => {
  configureMysqlConnection(env);
  core.__resetAlertsMemoForTests();
  const db = core.defaultDb;
  await core.ensureAlertTables();
  const MOD = 'zz.test';
  const EMAIL = 'zz-alerts-test@example.test';
  const cleanup = async () => {
    const ids = (await db.query('SELECT id FROM alert_issues WHERE module_key = ?', [MOD])).map((r) => r.id);
    for (const id of ids) for (const t of ['alert_events', 'alert_comments', 'alert_status_history', 'alert_notifications']) await db.update(`DELETE FROM ${t} WHERE issue_id = ?`, [id]);
    await db.update('DELETE FROM alert_issues WHERE module_key = ?', [MOD]);
    await db.update('DELETE FROM alert_assignments WHERE module_key = ?', [MOD]);
    await db.update('DELETE FROM alert_modules WHERE module_key = ?', [MOD]);
    await db.update('DELETE FROM alert_people WHERE email = ?', [EMAIL]);
  };
  await cleanup();
  try {
    await db.query('INSERT IGNORE INTO alert_modules (module_key, name, enabled, default_severity, created_at) VALUES (?,?,1,?,UTC_TIMESTAMP())', [MOD, 'ZZ test', 'medium']);
    const personId = await core.savePerson({ name: 'ZZ Tester', email: EMAIL });
    await core.setAssignments(MOD, [{ personId, role: 'primary' }]);
    const force = { force: true, quiet: true };

    // off => nothing written
    const off = await core.reportIssue({ module: MOD, errorClass: 'e1', title: 'Disabled' }, { quiet: true });
    assert.equal(off.skipped, true);
    assert.equal((await db.queryOne('SELECT COUNT(*) AS c FROM alert_issues WHERE module_key = ?', [MOD])).c, 0);

    // new high issue => 1 issue, assigned, 1 queued mail
    const first = await core.reportIssue({ module: MOD, errorClass: 'e1', target: '/x/1', title: 'Boom password=hunter2hunter2', severity: 'high', message: 'token=abcdefghij1234', stack: 'Error\n at x' }, force);
    assert.equal(first.ok, true);
    let issue = await db.queryOne('SELECT * FROM alert_issues WHERE id = ?', [first.issueId]);
    assert.match(issue.public_id, /^ALR-\d{5}$/);
    assert.ok(!issue.title.includes('hunter2'));
    assert.equal(issue.status, 'Assigned');
    assert.equal((await db.queryOne("SELECT COUNT(*) AS c FROM alert_notifications WHERE issue_id = ? AND to_email = ?", [issue.id, EMAIL])).c, 1);

    // duplicate => same row, occurrences++, NO new mail
    await new Promise((r) => setTimeout(r, 1600));
    const dup = await core.reportIssue({ module: MOD, errorClass: 'e1', target: '/x/2', title: 'Boom', severity: 'high' }, force);
    assert.equal(dup.issueId, first.issueId);
    issue = await db.queryOne('SELECT * FROM alert_issues WHERE id = ?', [first.issueId]);
    assert.equal(Number(issue.occurrences), 2);
    assert.equal((await db.queryOne('SELECT COUNT(*) AS c FROM alert_notifications WHERE issue_id = ?', [issue.id])).c, 1);

    // low severity => digest only (no immediate mail)
    const low = await core.reportIssue({ module: MOD, errorClass: 'minor', title: 'Minor', severity: 'low' }, force);
    assert.equal((await db.queryOne('SELECT COUNT(*) AS c FROM alert_notifications WHERE issue_id = ?', [low.issueId])).c, 0);

    // outbox: stub mail send marks sent and moves status
    const sent = [];
    const stats = await core.processOutbox({ deps: { sendNotification: async (m) => { sent.push(m); return { ok: true }; } } });
    assert.ok(stats.sent >= 1);
    assert.ok(sent.some((m) => m.to === EMAIL && /Boom/.test(m.subject)));
    assert.equal((await db.queryOne('SELECT status FROM alert_issues WHERE id = ?', [first.issueId])).status, 'Notification Sent');

    // failed send => retried with backoff, not lost
    const again = await core.reportIssue({ module: MOD, errorClass: 'e2', title: 'Second', severity: 'critical' }, force);
    await core.processOutbox({ deps: { sendNotification: async () => ({ ok: false, error: 'smtp down' }) } });
    const q = await db.queryOne("SELECT status, attempts FROM alert_notifications WHERE issue_id = ?", [again.issueId]);
    assert.equal(q.status, 'queued');
    assert.equal(Number(q.attempts), 1);

    // lifecycle: ignore needs a reason; resolve then recurrence reopens + mails
    await assert.rejects(() => core.setStatus(first.issueId, 'Ignored', {}), (e) => e.status === 400);
    await core.setStatus(first.issueId, 'In Progress', { actor: '1' });
    await core.setStatus(first.issueId, 'Resolved', { actor: '1' });
    await new Promise((r) => setTimeout(r, 1600));
    await core.reportIssue({ module: MOD, errorClass: 'e1', target: '/x/3', title: 'Boom', severity: 'high' }, force);
    issue = await db.queryOne('SELECT * FROM alert_issues WHERE id = ?', [first.issueId]);
    assert.equal(issue.status, 'Reopened');
    const detail = await core.getIssue(first.issueId);
    assert.ok(detail.history.map((h) => h.to).includes('Reopened'));
    assert.ok(detail.notifications.length >= 2);

    // reminders: simulate an old unacknowledged critical issue
    await db.update("UPDATE alert_issues SET last_notified_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 5 HOUR), notify_count = 1, escalated_at = UTC_TIMESTAMP(), status = 'Notification Sent' WHERE id = ?", [again.issueId]);
    const esc = await core.runEscalations({});
    assert.ok(esc.reminders >= 1);

    // listing filters
    const listed = await core.listIssues({ module: MOD, status: 'open' });
    assert.ok(listed.total >= 2);
    assert.ok((await core.overview()).severity);
  } finally {
    await cleanup();
  }
});

test.after(async () => {
  try {
    const { getPool } = await import('../functions/_lib/mysql.js');
    if (dbOk) await getPool().end();
  } catch { /* ignore */ }
});
