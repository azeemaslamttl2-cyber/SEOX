import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as core from '../functions/_lib/alerts-core.js';
import * as audit from '../functions/_lib/alerts-audit.js';
import { extractToolFindings } from '../functions/_lib/jira-eligible-sources.js';
import { configureMysqlConnection } from '../functions/_lib/mysql.js';

const f = (title, severity = 'warning', url = '') => ({ title, severity, url });

test('summariseFindings: counts, ordering (errors first), de-duplication and truncation', () => {
  const findings = [f('Missing alt text', 'warning'), f('Broken canonical', 'error', 'https://x.test/a'), f('Missing alt text', 'warning'), f('Thin content', 'notice')];
  const s = audit.summariseFindings('EEAT Audit', 'x.test', findings);
  assert.equal(s.total, 4);
  assert.equal(s.severity, 'high');
  assert.match(s.title, /EEAT Audit: 4 issues found on x\.test/);
  const lines = s.summary.split('\n');
  assert.match(lines[0], /4 issues found by EEAT Audit on x\.test: 1 errors, 2 warnings, 1 notices/);
  assert.ok(lines[1].startsWith('- [Error] Broken canonical'));
  assert.equal(lines.filter((l) => l.includes('Missing alt text')).length, 1);
  const many = audit.summariseFindings('Site Audit', 'x.test', Array.from({ length: 40 }, (_, i) => f(`Issue ${i}`)));
  assert.match(many.summary, /and 25 more/);
  assert.equal(audit.summariseFindings('A', 'x', [f('n', 'notice')]).severity, 'low');
});

test('real extractor output feeds the summary (EEAT failed checks become findings)', () => {
  const result = { url: 'https://x.test', sections: [{ id: 'trust', title: 'Trust', checks: [{ id: 'about', name: 'About page', status: 'fail', desc: 'No about page' }, { id: 'ok', name: 'HTTPS', status: 'pass' }] }] };
  const findings = extractToolFindings('eeat', result);
  assert.ok(findings.length >= 1, 'a failed check yields a finding');
  assert.equal(extractToolFindings('eeat', { sections: [{ id: 's', checks: [{ name: 'HTTPS', status: 'pass' }] }] }).length, 0);
  assert.equal(extractToolFindings('gsc', { anything: true }).length, 0);
});

test('unsupported tools and incomplete crawls are ignored without touching the database', async () => {
  const none = { queryOne: async () => { throw new Error('db must not be used'); }, query: async () => { throw new Error('db must not be used'); } };
  assert.deepEqual(await audit.reportToolAudit({ userId: 1, projectId: 'p', toolKey: 'gsc', result: {} }, { db: none }), { skipped: 'unsupported' });
  assert.deepEqual(await audit.reportCrawlAudit({ userId: 1, projectId: 'p', crawlState: { status: 'running' } }, { db: none }), { skipped: 'incomplete' });
});

function loadEnv() {
  const env = {};
  for (const file of ['.env', '.env.local']) {
    try {
      for (const line of fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').split(/\r?\n/)) {
        const m = line.match(/^([A-Z_0-9]+)=(.*)$/);
        if (m) env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
      }
    } catch { /* none */ }
  }
  return env;
}
const env = loadEnv();
const dbOk = Boolean(env.MYSQL_HOST === '127.0.0.1' && env.MYSQL_DATABASE);

test('MySQL: audit alert lifecycle (notify, no repeat, worse -> notify, clean -> resolve, reopen)', { skip: !dbOk }, async () => {
  configureMysqlConnection(env);
  core.__resetAlertsMemoForTests();
  const db = core.defaultDb;
  await core.ensureAlertTables();
  const MOD = 'audit.eeat';
  const EMAIL = 'zz-audit-test@example.test';
  const PROJECT = 'zz-audit-project.test';
  const fp = core.fingerprintFor({ module: MOD, errorClass: 'audit-findings', target: 'EEAT Audit', scope: `987654:${PROJECT}` });
  const cleanup = async () => {
    const i = await db.queryOne('SELECT id FROM alert_issues WHERE fingerprint = ?', [fp]);
    if (i) for (const t of ['alert_events', 'alert_status_history', 'alert_notifications', 'alert_comments']) await db.update(`DELETE FROM ${t} WHERE issue_id = ?`, [i.id]);
    await db.update('DELETE FROM alert_issues WHERE fingerprint = ?', [fp]);
    await db.update('DELETE FROM alert_assignments WHERE person_id IN (SELECT id FROM alert_people WHERE email = ?)', [EMAIL]).catch(() => {});
    await db.update('DELETE FROM alert_people WHERE email = ?', [EMAIL]);
  };
  await cleanup();
  const priorAssign = await db.query('SELECT person_id, role FROM alert_assignments WHERE module_key = ?', [MOD]);
  try {
    const personId = await core.savePerson({ name: 'ZZ Audit', email: EMAIL });
    await db.insert('INSERT INTO alert_assignments (module_key, person_id, role) VALUES (?,?,?)', [MOD, personId, 'primary']);
    const run = (findings) => audit.reportAudit({ auditKey: 'eeat', userId: 987654, projectId: PROJECT, findings }, { force: true, quiet: true });
    const queued = async () => Number((await db.queryOne("SELECT COUNT(*) AS c FROM alert_notifications n JOIN alert_issues i ON i.id = n.issue_id WHERE i.fingerprint = ? AND n.to_email = ?", [fp, EMAIL])).c);

    const two = [f('Missing about page', 'error'), f('No author bio', 'warning')];
    await run(two);
    assert.equal(await queued(), 1, 'first audit with issues emails the assigned person');
    const issue = await db.queryOne('SELECT * FROM alert_issues WHERE fingerprint = ?', [fp]);
    assert.match(issue.title, /EEAT Audit: 2 issues found on /);
    assert.equal(issue.severity, 'high');
    assert.equal(issue.source, 'audit');

    core.__resetAlertsMemoForTests();
    await run(two);
    assert.equal(await queued(), 1, 'same result again does not email again');

    core.__resetAlertsMemoForTests();
    await run([...two, f('No contact page', 'warning')]);
    assert.equal(await queued(), 2, 'more issues than last time emails again');
    assert.match((await db.queryOne('SELECT title FROM alert_issues WHERE fingerprint = ?', [fp])).title, /3 issues/);

    core.__resetAlertsMemoForTests();
    assert.deepEqual(await run([]), { resolved: true });
    assert.equal((await db.queryOne('SELECT status FROM alert_issues WHERE fingerprint = ?', [fp])).status, 'Resolved');

    core.__resetAlertsMemoForTests();
    await run([f('Missing about page', 'error')]);
    assert.equal((await db.queryOne('SELECT status FROM alert_issues WHERE fingerprint = ?', [fp])).status, 'Reopened');
    assert.equal(await queued(), 3, 'a regression after a clean audit emails again');
  } finally {
    await cleanup();
    for (const a of priorAssign) await db.query('INSERT IGNORE INTO alert_assignments (module_key, person_id, role) VALUES (?,?,?)', [MOD, a.person_id, a.role]);
  }
});

test.after(async () => {
  try {
    const { getPool } = await import('../functions/_lib/mysql.js');
    if (dbOk) await getPool().end();
  } catch { /* ignore */ }
});
