import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as mailer from '../functions/_lib/mailer.js';
import { handleEmailSettingsRequest } from '../functions/api/email-settings.js';
import { configureMysqlConnection } from '../functions/_lib/mysql.js';
import { sealingKeyAvailable } from '../functions/_lib/ai-secrets.js';

const good = { host: 'SMTP.Example.com', port: '587', security: 'starttls', user: 'bot', password: 'p@ss-word-1', fromEmail: 'notify@example.com', fromName: 'AI Smart' };

// ---------- pure ----------

test('validateSmtpInput normalises and rejects bad input', () => {
  const v = mailer.validateSmtpInput(good);
  assert.equal(v.host, 'smtp.example.com');
  assert.equal(v.port, 587);
  for (const bad of [{ host: 'not a host' }, { host: '' }, { port: 0 }, { port: 70000 }, { security: 'weird' }, { fromEmail: 'nope' }, { replyTo: 'bad' }, { password: '' }]) {
    assert.throws(() => mailer.validateSmtpInput({ ...good, ...bad }), (e) => e.status === 400, JSON.stringify(bad));
  }
  // blank password allowed only when one is already stored
  assert.doesNotThrow(() => mailer.validateSmtpInput({ ...good, password: '' }, { passwordSealed: 'enc1:x' }));
});

test('publicConfig never exposes the password', () => {
  const pub = mailer.publicConfig({ host: 'h', port: 25, security: 'none', user: 'u', passwordSealed: 'enc1:SECRET', fromEmail: 'a@b.co' });
  assert.equal(pub.passwordSet, true);
  assert.ok(!JSON.stringify(pub).includes('SECRET'));
});

test('describeMailError is safe and credential-free', () => {
  assert.match(mailer.describeMailError({ code: 'EAUTH' }, {}), /username or password/);
  assert.match(mailer.describeMailError({ code: 'ECONNREFUSED' }, {}), /refused/);
  const leaked = mailer.describeMailError({ code: 'X', message: 'whatever' }, { password: 'hunter2hunter2', user: 'bot-user' });
  assert.ok(!leaked.includes('hunter2'));
});

test('renderNotification escapes HTML and only allows http(s) links', () => {
  const { html, text } = mailer.renderNotification({ heading: '<b>Hi</b>', lines: ['<script>alert(1)</script>'], ctaUrl: 'javascript:alert(1)', ctaLabel: 'Go' });
  assert.ok(!html.includes('<script>') && !html.includes('javascript:'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(!text.includes('javascript:'));
  assert.ok(mailer.renderNotification({ heading: 'x', ctaUrl: 'https://ok.example/p' }).html.includes('https://ok.example/p'));
});

// ---------- sendMail with a fake transport + fake db ----------

function fakeDb() {
  const rows = [];
  return {
    rows,
    query: async (sql, p) => { if (/INSERT INTO email_log/.test(sql)) rows.push(p); return []; },
    queryOne: async () => ({ c: 0 }),
  };
}

test('sendMail: records sent/failed, blocks header injection and bad recipients, never throws', async () => {
  const db = fakeDb();
  const sent = [];
  const cfg = { enabled: true, host: 'h', port: 587, security: 'starttls', user: 'u', password: 'secretsecret', fromEmail: 'from@example.com', fromName: 'N', replyTo: '' };
  const ok = await mailer.sendMail({ to: 'a@example.com', subject: 'Hello\r\nBcc: evil@x.com', text: 'hi', kind: 'notification' }, {}, {
    db, config: cfg, transportFactory: () => ({ sendMail: async (m) => { sent.push(m); return { messageId: '<id1>' }; } }),
  });
  assert.equal(ok.ok, true);
  assert.ok(!/[\r\n]/.test(sent[0].subject), 'CR/LF stripped from subject');
  assert.equal(sent[0].to, 'a@example.com');
  assert.equal(db.rows[0][3], 'sent');

  const failing = await mailer.sendMail({ to: 'a@example.com', subject: 's', text: 't' }, {}, {
    db, config: cfg, transportFactory: () => ({ sendMail: async () => { throw Object.assign(new Error('535 bad secretsecret'), { code: 'EAUTH' }); } }),
  });
  assert.equal(failing.ok, false);
  assert.ok(!failing.error.includes('secretsecret'));
  assert.equal(db.rows[1][3], 'failed');

  assert.equal((await mailer.sendMail({ to: 'a@x.com\r\nbcc:b@x.com', subject: 's' }, {}, { db, config: cfg })).ok, false);
  assert.equal((await mailer.sendMail({ to: 'a@example.com', subject: 's' }, {}, { db, config: null })).ok, false);
  assert.equal((await mailer.sendMail({ to: 'a@example.com', subject: 's' }, {}, { db, config: { ...cfg, enabled: false } })).ok, false);
});

// ---------- API authorization ----------

const call = (method, qs, body, deps) =>
  handleEmailSettingsRequest({ request: new Request(`http://x/api/email-settings${qs}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }), env: {} }, deps);

test('API: requires admin.email permission; super admin passes; password never in responses', async () => {
  const attempts = [];
  const denyAcl = { resolveAccess: async () => ({ isSuper: false, permissions: new Set() }), can: (a) => a.isSuper, recordAttempt: async (...x) => attempts.push(x), auditEvent: async () => {} };
  const deny = { requireUser: async () => ({ id: 7, admin: false }), acl: denyAcl };
  assert.equal((await call('GET', '?view=config', null, deny)).status, 403);
  assert.equal((await call('POST', '', { action: 'save', ...good }, deny)).status, 403);
  assert.equal((await call('POST', '', { action: 'test', to: 'a@example.com' }, deny)).status, 403);
  assert.equal(attempts.length, 3);

  const allow = {
    requireUser: async () => ({ id: 1, admin: true }),
    acl: { resolveAccess: async () => ({ isSuper: true }), can: () => true, recordAttempt: async () => {}, auditEvent: async () => {} },
    mailer: { getSmtpPublicConfig: async () => mailer.publicConfig({ host: 'h', passwordSealed: 'enc1:SECRET', fromEmail: 'a@b.co' }), sendTestEmail: async () => ({ ok: false, error: 'boom' }) },
  };
  const cfg = await (await call('GET', '?view=config', null, allow)).text();
  assert.ok(!cfg.includes('SECRET'));
  const t = await (await call('POST', '', { action: 'test', to: 'a@example.com' }, allow)).json();
  assert.deepEqual(t, { ok: false, error: 'boom' });
  assert.equal((await call('POST', '', { action: 'test', to: 'nope' }, allow)).status, 400);
});

// ---------- MySQL: sealing round trip ----------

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

test('MySQL: password is sealed at rest, kept on blank save, and log is written', { skip: !dbOk }, async () => {
  configureMysqlConnection(env);
  const db = mailer.defaultDb;
  const before = await db.queryOne("SELECT setting_value FROM admin_settings WHERE setting_key = 'smtp_config'");
  if (!sealingKeyAvailable(env)) return; // no local sealing key: nothing to assert
  try {
    const saved = await mailer.saveSmtpConfig(1, good, env);
    assert.equal(saved.config.passwordSet, true);
    const raw = await db.queryOne("SELECT setting_value FROM admin_settings WHERE setting_key = 'smtp_config'");
    const text = typeof raw.setting_value === 'string' ? raw.setting_value : JSON.stringify(raw.setting_value);
    assert.ok(!text.includes('p@ss-word-1'), 'plaintext password must not be stored');
    assert.ok(text.includes('enc1:'));
    assert.equal((await mailer.loadSmtpConfig(env)).password, 'p@ss-word-1');
    await mailer.saveSmtpConfig(1, { ...good, password: '', host: 'smtp2.example.com' }, env); // blank keeps
    const kept = await mailer.loadSmtpConfig(env);
    assert.equal(kept.password, 'p@ss-word-1');
    assert.equal(kept.host, 'smtp2.example.com');
    await mailer.ensureEmailTables();
    const r = await mailer.sendMail({ to: 'a@example.com', subject: 'zz-test', text: 't', kind: 'zz_test' }, env, { transportFactory: () => ({ sendMail: async () => ({ messageId: '<m>' }) }) });
    assert.equal(r.ok, true);
    assert.ok((await mailer.listEmailLog({ pageSize: 5 })).items.some((i) => i.subject === 'zz-test' && i.status === 'sent'));
  } finally {
    await db.update("DELETE FROM email_log WHERE kind = 'zz_test'");
    if (before) await db.update("UPDATE admin_settings SET setting_value = ? WHERE setting_key = 'smtp_config'", [typeof before.setting_value === 'string' ? before.setting_value : JSON.stringify(before.setting_value)]);
    else await db.update("DELETE FROM admin_settings WHERE setting_key = 'smtp_config'");
  }
});

test.after(async () => {
  try {
    const { getPool } = await import('../functions/_lib/mysql.js');
    if (dbOk) await getPool().end();
  } catch { /* ignore */ }
});
